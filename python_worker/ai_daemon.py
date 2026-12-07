#!/usr/bin/env python3
"""
KaraStudio AI — Persistent Warm GPU Worker Daemon (JSON-RPC 2.0 over stdin/stdout).

Key guarantees:
  1) Strict FD1 stdout isolation BEFORE importing any AI library:
     - Original FD1 is duplicated to `_RPC_OUT` exclusively for newline-delimited JSON-RPC.
     - FD1 and `sys.stdout` are redirected to `sys.stderr` so C/C++/PyTorch/ONNX/tqdm logs
       never corrupt the JSON-RPC pipe.
  2) Deterministic `sys.path` & DLL ordering via `ctc_common.bootstrap_runtime_paths()` so
     `onnxruntime-gpu` (`CUDAExecutionProvider`), `transformers 5.3.0`, `torch`, and
     `faster_whisper` coexist cleanly in the same process.
  3) `VramLifecycleManager` with thread-safe `RLock` + `is_busy` + `idle_generation` guard:
     - Shares single Wav2Vec2-VN / MMS_FA instance in `ctc_common.py` across `ctc_align` & `ctc_spot`.
     - Automatically unloads models + `gc.collect()` + `torch.cuda.empty_cache()` when switching
       GPU stage groups (`roformer` / `mdx` / `whisper` / `ctc`) or after `idle_timeout_sec` (default 60s).
     - Runs CPU-only `acoustic_repeat` without evicting warm GPU models.
"""

from __future__ import annotations

import argparse
from collections import OrderedDict
import gc
import json
import logging
import os
from pathlib import Path
import sys
import threading
import traceback
import types
from typing import Any, Callable, Dict, List, Optional, TextIO, Tuple


def _setup_stdio_isolation() -> TextIO:
    """Duplicate FD1 for exclusive JSON-RPC output and redirect FD1 + sys.stdout to stderr."""
    try:
        stdout_fd = sys.stdout.fileno()
        stderr_fd = sys.stderr.fileno()
        rpc_fd = os.dup(stdout_fd)
        rpc_out = os.fdopen(rpc_fd, "w", encoding="utf-8", errors="replace", buffering=1)
        os.dup2(stderr_fd, stdout_fd)
        sys.stdout = sys.stderr
    except Exception:
        rpc_out = sys.stdout
        sys.stdout = sys.stderr

    for stream in (sys.stderr,):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    return rpc_out


_RPC_OUT: TextIO = _setup_stdio_isolation()
_RPC_WRITE_LOCK = threading.Lock()

logging.basicConfig(
    stream=sys.stderr,
    level=logging.INFO,
    format="[ai_daemon] %(levelname)s: %(message)s",
    force=True,
)

# Stub `av` before importing faster_whisper if PyAV is absent from runtime
if "av" not in sys.modules:
    try:
        import av  # noqa: F401
    except ImportError:
        sys.modules["av"] = types.ModuleType("av")

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import ctc_common  # noqa: E402

SHARED_MODELS_ROOT = ctc_common.bootstrap_runtime_paths()

import acoustic_repeat_match  # noqa: E402
import beat_grid  # noqa: E402
import ctc_forced_align  # noqa: E402
import ctc_phrase_spotter  # noqa: E402
import separate  # noqa: E402
import vocal_transcribe_align  # noqa: E402


def _send_rpc_line(payload: Dict[str, Any]) -> None:
    line = json.dumps(payload, ensure_ascii=False)
    with _RPC_WRITE_LOCK:
        _RPC_OUT.write(line + "\n")
        _RPC_OUT.flush()


def _send_rpc_result(req_id: Any, result: Dict[str, Any]) -> None:
    _send_rpc_line({"jsonrpc": "2.0", "id": req_id, "result": result})


def _send_rpc_error(req_id: Any, code: int, message: str, data: Optional[Any] = None) -> None:
    err: Dict[str, Any] = {"code": int(code), "message": str(message)}
    if data is not None:
        err["data"] = data
    _send_rpc_line({"jsonrpc": "2.0", "id": req_id, "error": err})


def _make_progress_cb(req_id: Any) -> Callable[[int, str], None]:
    def _cb(percent: int, message: str) -> None:
        _send_rpc_line(
            {
                "jsonrpc": "2.0",
                "method": "progress",
                "params": {
                    "id": req_id,
                    "progress": int(percent),
                    "message": str(message),
                },
            }
        )

    return _cb


def _cuda_and_onnx_info() -> Dict[str, Any]:
    info: Dict[str, Any] = {
        "torchVersion": None,
        "cudaAvailable": False,
        "gpuName": None,
        "vramTotalMb": 0,
        "vramFreeMb": 0,
        "vramAllocatedMb": 0,
        "vramReservedMb": 0,
        "onnxProviders": [],
    }
    try:
        import torch

        info["torchVersion"] = str(getattr(torch, "__version__", ""))
        cuda_ok = bool(torch.cuda.is_available())
        info["cudaAvailable"] = cuda_ok
        if cuda_ok:
            try:
                info["gpuName"] = str(torch.cuda.get_device_name(0))
            except Exception:
                info["gpuName"] = "CUDA GPU"
            try:
                free_b, total_b = torch.cuda.mem_get_info(0)
                info["vramFreeMb"] = int(free_b // (1024 * 1024))
                info["vramTotalMb"] = int(total_b // (1024 * 1024))
            except Exception:
                pass
            try:
                info["vramAllocatedMb"] = int(torch.cuda.memory_allocated(0) // (1024 * 1024))
                info["vramReservedMb"] = int(torch.cuda.memory_reserved(0) // (1024 * 1024))
            except Exception:
                pass
    except Exception:
        pass

    try:
        import onnxruntime as ort

        info["onnxProviders"] = list(ort.get_available_providers())
    except Exception:
        pass
    return info


class VramLifecycleManager:
    """
    Thread-safe GPU VRAM lifecycle manager with stage-group switching and idle auto-unload.
    Groups: "roformer", "mdx", "whisper", "ctc".
    """

    def __init__(self, idle_timeout_sec: float = 60.0) -> None:
        self._lock = threading.RLock()
        self.active_group: Optional[str] = None
        self.active_cache_key: Optional[str] = None
        self.active_model_key: Optional[str] = None
        self.roformer_cache: "OrderedDict[str, Any]" = OrderedDict()
        self.mdx_cache: "OrderedDict[str, Any]" = OrderedDict()
        self.whisper_cache: Dict[str, Tuple[Any, str]] = {}
        self.is_busy: bool = False
        self.idle_generation: int = 0
        self.idle_timer: Optional[threading.Timer] = None
        self.idle_timeout_sec: float = max(0.0, float(idle_timeout_sec))
        self.roformer_max_cache: int = self._compute_roformer_max_cache()
        self.can_coexist_whisper_ctc: bool = self._compute_can_coexist_whisper_ctc()

    @staticmethod
    def _should_keep_warm() -> bool:
        for key in ("KARAMAX_KEEP_MODELS_WARM", "KARAMAX_FORCE_CPU"):
            if os.environ.get(key, "0").strip().lower() in ("1", "true", "yes"):
                return True
        return False

    @classmethod
    def _compute_can_coexist_whisper_ctc(cls) -> bool:
        if cls._should_keep_warm():
            return True
        try:
            import torch

            if torch.cuda.is_available():
                _, total_b = torch.cuda.mem_get_info(0)
                return (total_b // (1024 * 1024)) >= 10240
        except Exception:
            pass
        return False

    @staticmethod
    def _compute_roformer_max_cache() -> int:
        try:
            import torch

            if torch.cuda.is_available():
                _, total_b = torch.cuda.mem_get_info(0)
                total_mb = total_b // (1024 * 1024)
                return 2 if total_mb >= 8192 else 1
        except Exception:
            pass
        return 1

    def _cancel_timer_locked(self) -> None:
        if self.idle_timer is not None:
            try:
                self.idle_timer.cancel()
            except Exception:
                pass
            self.idle_timer = None
        self.idle_generation += 1

    def _schedule_timer_locked(self) -> None:
        self._cancel_timer_locked()
        if self.active_group is None or self.idle_timeout_sec <= 0.0:
            return
        gen = self.idle_generation
        timer = threading.Timer(self.idle_timeout_sec, self._on_idle_timeout, args=(gen,))
        timer.daemon = True
        timer.start()
        self.idle_timer = timer

    def _on_idle_timeout(self, expected_gen: int) -> None:
        if self._should_keep_warm():
            return
        with self._lock:
            if self.is_busy or expected_gen != self.idle_generation or self.active_group is None:
                return
            prev = self._unload_locked()
            sys.stderr.write(
                f"[ai_daemon] Idle timeout ({self.idle_timeout_sec:.1f}s) -> unloaded VRAM group '{prev}'\n"
            )
            sys.stderr.flush()

    def _unload_locked(self) -> Optional[str]:
        self._cancel_timer_locked()
        prev = self.active_group

        # 1. RoFormer cache
        if self.roformer_cache:
            try:
                from mel_band_roformer import unload_roformer_cache

                unload_roformer_cache(self.roformer_cache)
            except Exception:
                self.roformer_cache.clear()

        # 2. ONNX MDX cache
        if self.mdx_cache:
            for k in list(self.mdx_cache.keys()):
                sess = self.mdx_cache.pop(k, None)
                del sess

        # 3. Whisper / PhoWhisper cache
        if self.whisper_cache:
            for k in list(self.whisper_cache.keys()):
                m, _tag = self.whisper_cache.pop(k)
                vocal_transcribe_align.unload_asr_model(m)
                del m

        # 4. CTC shared cache
        ctc_common.unload_ctc_backend()

        self.active_group = None
        self.active_cache_key = None
        self.active_model_key = None

        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
                if hasattr(torch.cuda, "ipc_collect"):
                    torch.cuda.ipc_collect()
        except Exception:
            pass
        return prev

    def begin_stage(self, target_group: str, target_model_key: Optional[str] = None) -> None:
        keep_warm = self._should_keep_warm()
        coexist_wc = (
            self.can_coexist_whisper_ctc
            and self.active_group in ("whisper", "ctc")
            and target_group in ("whisper", "ctc")
        )
        with self._lock:
            self._cancel_timer_locked()
            self.is_busy = True
            if not keep_warm and not coexist_wc and self.active_group is not None and self.active_group != target_group:
                prev = self._unload_locked()
                sys.stderr.write(
                    f"[ai_daemon] Stage switch '{prev}' -> '{target_group}': VRAM released\n"
                )
                sys.stderr.flush()
            elif target_group == "whisper" and target_model_key:
                evict_keys = [k for k in self.whisper_cache.keys() if k != target_model_key]
                if evict_keys:
                    for k in evict_keys:
                        m, _tag = self.whisper_cache.pop(k)
                        vocal_transcribe_align.unload_asr_model(m)
                        del m
                    gc.collect()
                if target_model_key not in self.whisper_cache:
                    self.active_model_key = None
            self.active_group = target_group
            if target_model_key is not None:
                self.active_cache_key = target_model_key
                if self.active_model_key is None:
                    self.active_model_key = target_model_key

    def begin_cpu_stage(self) -> None:
        """Enter CPU-only stage without evicting active GPU models."""
        with self._lock:
            self._cancel_timer_locked()
            self.is_busy = True

    def end_stage(self, cpu_only: bool = False) -> None:
        with self._lock:
            self.is_busy = False
            if not cpu_only:
                self._sync_active_metadata_locked()
            if self.active_group is not None:
                self._schedule_timer_locked()

    def _sync_active_metadata_locked(self) -> None:
        if self.active_group == "ctc":
            info = ctc_common.get_ctc_cache_info()
            if info is None:
                self.active_group = None
                self.active_cache_key = None
                self.active_model_key = None
            else:
                ck = f"{info['engine']}:{info['device']}"
                self.active_cache_key = ck
                self.active_model_key = ck
        elif self.active_group == "whisper":
            if not self.whisper_cache:
                ctc_info = ctc_common.get_ctc_cache_info()
                if ctc_info is not None:
                    # Qwen3-ASR / PhoWhisper unloaded itself and handed off VRAM cleanly to CTC timestamping
                    self.active_group = "ctc"
                    ck = f"{ctc_info['engine']}:{ctc_info['device']}"
                    self.active_cache_key = ck
                    self.active_model_key = ck
                else:
                    self.active_group = None
                    self.active_cache_key = None
                    self.active_model_key = None
            else:
                k, (_m, tag) = next(iter(self.whisper_cache.items()))
                self.active_cache_key = k
                self.active_model_key = tag or k
        elif self.active_group == "roformer":
            if self.roformer_cache:
                ck = "|".join(self.roformer_cache.keys())
                self.active_cache_key = ck
                self.active_model_key = ck
            elif self.mdx_cache:
                # Fallback happened inside separate.py
                self.active_group = "mdx"
                ck = "|".join(self.mdx_cache.keys())
                self.active_cache_key = ck
                self.active_model_key = ck
            else:
                self.active_group = None
                self.active_cache_key = None
                self.active_model_key = None
        elif self.active_group == "mdx":
            if self.mdx_cache:
                ck = "|".join(self.mdx_cache.keys())
                self.active_cache_key = ck
                self.active_model_key = ck
            else:
                self.active_group = None
                self.active_cache_key = None
                self.active_model_key = None

    def set_idle_timeout(self, sec: float) -> float:
        with self._lock:
            self.idle_timeout_sec = max(0.0, float(sec))
            if not self.is_busy and self.active_group is not None:
                self._schedule_timer_locked()
            return self.idle_timeout_sec

    def unload(self, group: Optional[str] = None) -> Optional[str]:
        with self._lock:
            if group in (None, "", "all") or group == self.active_group:
                return self._unload_locked()
            return None

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            self._sync_active_metadata_locked()
            hw = _cuda_and_onnx_info()
            if self.active_group == "whisper":
                cache_count = len(self.whisper_cache)
            elif self.active_group == "roformer":
                cache_count = len(self.roformer_cache)
            elif self.active_group == "mdx":
                cache_count = len(self.mdx_cache)
            elif self.active_group == "ctc":
                cache_count = 1 if ctc_common.get_ctc_cache_info() is not None else 0
            else:
                cache_count = 0
            return {
                "status": "success",
                "ok": True,
                "pid": os.getpid(),
                "pythonVersion": sys.version.split()[0],
                **hw,
                "loadedGroup": self.active_group,
                "loadedModel": self.active_model_key,
                "loadedCacheKey": self.active_cache_key,
                "whisperWarm": bool(self.whisper_cache),
                "ctcWarm": ctc_common.get_ctc_cache_info() is not None,
                "coexistWhisperCtc": bool(self.can_coexist_whisper_ctc),
                "cacheCount": cache_count,
                "idleTimeoutSec": self.idle_timeout_sec,
            }


def _param_get(params: Dict[str, Any], *keys: str, default: Any = None) -> Any:
    for k in keys:
        if k in params and params[k] is not None:
            return params[k]
    return default


def _parse_cli_args(parser: argparse.ArgumentParser, args_list: Any) -> argparse.Namespace:
    if not isinstance(args_list, list):
        raise ValueError("params.args must be a list of strings")
    str_args = [str(x) for x in args_list]
    try:
        return parser.parse_args(str_args)
    except SystemExit as exc:
        raise ValueError(f"Invalid CLI arguments for worker (exit {exc.code})") from exc


def _handle_separate(params: Dict[str, Any], vram: VramLifecycleManager, progress_cb: Callable[[int, str], None]) -> Dict[str, Any]:
    if "args" in params:
        ns = _parse_cli_args(separate.build_arg_parser(), params["args"])
        kw: Dict[str, Any] = {
            "input_audio": ns.input_audio,
            "output_dir": ns.output_dir,
            "no_dry_vocal": ns.no_dry_vocal,
            "vocal_engine": ns.vocal_engine,
            "stem_format": ns.stem_format,
            "stem_subtype": ns.stem_subtype,
            "dereverb_only": ns.dereverb_only,
            "raw_mix": ns.raw_mix,
            "output_dry": ns.output_dry,
        }
    else:
        enable_dry = _param_get(params, "enable_dry_vocal", "enableDryVocal")
        no_dry = _param_get(params, "no_dry_vocal", "noDryVocal")
        if no_dry is None:
            no_dry_flag = (not bool(enable_dry)) if enable_dry is not None else False
        else:
            no_dry_flag = bool(no_dry)
        kw = {
            "input_audio": _param_get(params, "input_audio", "inputAudio"),
            "output_dir": _param_get(params, "output_dir", "outputDir"),
            "no_dry_vocal": no_dry_flag,
            "vocal_engine": str(_param_get(params, "vocal_engine", "vocalEngine", default="auto")),
            "stem_format": str(_param_get(params, "stem_format", "stemFormat", default="wav")),
            "stem_subtype": str(_param_get(params, "stem_subtype", "stemSubtype", default="PCM_16")),
            "dereverb_only": _param_get(params, "dereverb_only", "dereverbOnly"),
            "raw_mix": _param_get(params, "raw_mix", "rawMix"),
            "output_dry": _param_get(params, "output_dry", "outputDry"),
        }

    if kw["dereverb_only"]:
        voc_in = Path(kw["dereverb_only"]).resolve()
        if not voc_in.exists():
            raise FileNotFoundError(f"Vocals file not found: {voc_in}")
    else:
        if not kw["input_audio"] or not kw["output_dir"]:
            raise ValueError("separate requires 'input_audio' and 'output_dir'")
        if not Path(kw["input_audio"]).resolve().exists():
            raise FileNotFoundError(f"Input audio not found: {kw['input_audio']}")

    target_group = "roformer" if separate._should_use_roformer(kw["vocal_engine"]) else "mdx"
    vram.begin_stage(target_group)
    try:
        res = separate.run_separate_task(
            **kw,
            progress_cb=progress_cb,
            roformer_cache=vram.roformer_cache,
            mdx_cache=vram.mdx_cache,
            roformer_max_cache=vram.roformer_max_cache,
        )
        return res
    finally:
        vram.end_stage(cpu_only=False)


def _handle_transcribe(params: Dict[str, Any], vram: VramLifecycleManager, progress_cb: Callable[[int, str], None]) -> Dict[str, Any]:
    if "args" in params:
        ns = _parse_cli_args(vocal_transcribe_align.build_arg_parser(), params["args"])
        kw: Dict[str, Any] = {
            "vocals_path": ns.vocals,
            "output_json": ns.output_json,
            "lyrics_json": ns.lyrics_json,
            "hotwords_file": ns.hotwords_file,
            "holes_json": ns.holes_json,
            "model_name": ns.model,
            "prompt_hint": ns.prompt,
            "cpu_threads": ns.cpu_threads,
            "ctc_engine": getattr(ns, "ctc_engine", "auto"),
        }
    else:
        kw = {
            "vocals_path": _param_get(params, "vocals", "vocals_path", "vocalsPath"),
            "output_json": _param_get(params, "output_json", "outputJson"),
            "lyrics_json": _param_get(params, "lyrics_json", "lyricsJson"),
            "hotwords_file": _param_get(params, "hotwords_file", "hotwordsFile"),
            "holes_json": _param_get(params, "holes_json", "holesJson"),
            "model_name": str(_param_get(params, "model", "model_name", "modelName", default="small")),
            "prompt_hint": str(_param_get(params, "prompt", "prompt_hint", "promptHint", default="")),
            "cpu_threads": int(_param_get(params, "cpu_threads", "cpuThreads", default=4)),
            "ctc_engine": str(_param_get(params, "ctc_engine", "ctcEngine", default="auto")),
        }
    if not kw["vocals_path"] or not kw["output_json"]:
        raise ValueError("transcribe requires 'vocals' and 'output_json'")

    _cc = ctc_common.get_custom_trained_models_cfg()
    _eff_m = "custom_trained_whisper" if _cc.get("enabled") else (kw["model_name"] or "medium").strip().lower()
    model_key = f"{_eff_m}:{max(1, int(kw['cpu_threads']))}"
    vram.begin_stage("whisper", target_model_key=model_key)
    try:
        return vocal_transcribe_align.run_transcribe_task(
            **kw,
            progress_cb=progress_cb,
            model_cache=vram.whisper_cache,
        )
    finally:
        vram.end_stage(cpu_only=False)


def _handle_ctc_align(params: Dict[str, Any], vram: VramLifecycleManager, progress_cb: Callable[[int, str], None]) -> Dict[str, Any]:
    if "args" in params:
        ns = _parse_cli_args(ctc_forced_align.build_arg_parser(), params["args"])
        kw: Dict[str, Any] = {
            "vocals_path": ns.vocals,
            "output_json": ns.output_json,
            "lines_json": ns.lines_json,
            "mode": ns.mode,
            "ktv_lead_ms": ns.ktv_lead_ms,
            "hole_candidates_json": ns.hole_candidates_json,
            "ctc_engine": ns.ctc_engine,
            "region_start": ns.region_start,
            "region_end": ns.region_end,
            "stanzas_json": ns.stanzas_json,
            "beat_audio_path": ns.beat_audio,
            "beat_grid_json": ns.beat_grid_json,
            "disable_beat_snap": bool(ns.disable_beat_snap),
            "disable_acoustic_onset": bool(ns.disable_acoustic_onset),
            "scorer_mode": ns.scorer_mode,
            "joint_weights_json": ns.joint_weights_json,
            "teacher_priors_json": ns.teacher_priors_json,
        }
    else:
        kw = {
            "vocals_path": _param_get(params, "vocals", "vocals_path", "vocalsPath"),
            "output_json": _param_get(params, "output_json", "outputJson"),
            "lines_input": _param_get(params, "lines_input", "linesInput"),
            "lines_json": _param_get(params, "lines_json", "linesJson"),
            "mode": str(_param_get(params, "mode", default="anchored")),
            "ktv_lead_ms": float(_param_get(params, "ktv_lead_ms", "ktvLeadMs", default=15.0)),
            "hole_candidates": _param_get(params, "hole_candidates", "holeCandidates"),
            "hole_candidates_json": _param_get(params, "hole_candidates_json", "holeCandidatesJson"),
            "ctc_engine": str(_param_get(params, "ctc_engine", "ctcEngine", default="auto")),
            "region_start": _param_get(params, "region_start", "regionStart"),
            "region_end": _param_get(params, "region_end", "regionEnd"),
            "stanzas_input": _param_get(params, "stanzas_input", "stanzasInput"),
            "stanzas_json": _param_get(params, "stanzas_json", "stanzasJson"),
            "beat_audio_path": _param_get(params, "beat_audio", "beat_audio_path", "beatAudioPath"),
            "beat_grid_json": _param_get(params, "beat_grid_json", "beatGridJson"),
            "disable_beat_snap": bool(_param_get(params, "disable_beat_snap", "disableBeatSnap", default=False)),
            "disable_acoustic_onset": bool(_param_get(params, "disable_acoustic_onset", "disableAcousticOnset", default=False)),
            "scorer_mode": str(_param_get(params, "scorer_mode", "scorerMode", default="auto")),
            "joint_weights_json": _param_get(params, "joint_weights_json", "jointWeightsJson"),
            "teacher_priors_json": _param_get(params, "teacher_priors_json", "teacherPriorsJson"),
        }
    if not kw["vocals_path"] or not kw["output_json"]:
        raise ValueError("ctc_align requires 'vocals' and 'output_json'")

    vram.begin_stage("ctc")
    try:
        return ctc_forced_align.run_ctc_align(**kw, progress_cb=progress_cb)
    finally:
        vram.end_stage(cpu_only=False)


def _handle_beat_extract(params: Dict[str, Any], vram: VramLifecycleManager) -> Dict[str, Any]:
    audio_path = _param_get(params, "audio_path", "audioPath", "beat_audio", "beatAudioPath")
    output_json = _param_get(params, "output_json", "outputJson")
    if not audio_path:
        raise ValueError("beat_extract requires 'audioPath'")
    vram.begin_cpu_stage()
    try:
        grid = beat_grid.extract_beat_grid(audio_path, cache_json_path=output_json)
        return {
            "status": "success",
            "bpm": grid.get("bpm", 120.0),
            "periodSec": grid.get("periodSec", 0.5),
            "beats": grid.get("beats", []),
            "onsetFps": grid.get("fps", 100.0),
        }
    finally:
        vram.end_stage(cpu_only=True)


def _handle_extract_learning_features(params: Dict[str, Any], vram: VramLifecycleManager) -> Dict[str, Any]:
    import joint_scorer

    vocals_path = _param_get(params, "vocals", "vocals_path", "vocalsPath")
    out_npz = _param_get(params, "out_npz", "outNpz", "extract_npz", "extractNpz")
    beat_audio = _param_get(params, "beat_audio", "beat_audio_path", "beatAudioPath")
    beat_grid_in = _param_get(params, "beat_grid_in", "beatGridIn")
    beat_grid_out = _param_get(params, "beat_grid_out", "beatGridOut")
    if not vocals_path or not out_npz:
        raise ValueError("extract_learning_features requires 'vocalsPath' and 'outNpz'")
    vram.begin_cpu_stage()
    try:
        return joint_scorer.extract_and_save_compact_features(
            vocals_path=str(vocals_path),
            out_npz_path=str(out_npz),
            beat_audio_path=str(beat_audio) if beat_audio else None,
            beat_grid_in_path=str(beat_grid_in) if beat_grid_in else None,
            beat_grid_out_path=str(beat_grid_out) if beat_grid_out else None,
        )
    finally:
        vram.end_stage(cpu_only=True)


def _handle_ctc_spot(params: Dict[str, Any], vram: VramLifecycleManager, progress_cb: Callable[[int, str], None]) -> Dict[str, Any]:
    if "args" in params:
        ns = _parse_cli_args(ctc_phrase_spotter.build_arg_parser(), params["args"])
        kw: Dict[str, Any] = {
            "audio_path": ns.audio_path,
            "mode": ns.mode,
            "output_json": ns.output_json,
            "input_json": ns.input_json,
            "ctc_engine": ns.ctc_engine,
        }
    else:
        kw = {
            "audio_path": _param_get(params, "audio_path", "audioPath", "vocals"),
            "mode": _param_get(params, "mode"),
            "output_json": _param_get(params, "output_json", "outputJson"),
            "input_json": _param_get(params, "input_json", "inputJson"),
            "payload": _param_get(params, "payload"),
            "ctc_engine": str(_param_get(params, "ctc_engine", "ctcEngine", default="wav2vec2_vi")),
        }
    if not kw["audio_path"] or not kw["mode"] or not kw["output_json"]:
        raise ValueError("ctc_spot requires 'audio_path', 'mode', and 'output_json'")

    vram.begin_stage("ctc")
    try:
        return ctc_phrase_spotter.run_ctc_spot(**kw, progress_cb=progress_cb)
    finally:
        vram.end_stage(cpu_only=False)


def _handle_acoustic_repeat(params: Dict[str, Any], vram: VramLifecycleManager) -> Dict[str, Any]:
    if "args" in params:
        ns = _parse_cli_args(acoustic_repeat_match.build_arg_parser(), params["args"])
        kw: Dict[str, Any] = {
            "vocals_path": ns.vocals,
            "output_json": ns.output_json,
            "lines_json": ns.lines_json,
            "min_sim": ns.min_sim,
            "min_z": ns.min_z,
        }
    else:
        kw = {
            "vocals_path": _param_get(params, "vocals", "vocals_path", "vocalsPath"),
            "output_json": _param_get(params, "output_json", "outputJson"),
            "lines_json": _param_get(params, "lines_json", "linesJson"),
            "lines_input": _param_get(params, "lines_input", "linesInput"),
            "min_sim": float(_param_get(params, "min_sim", "minSim", default=0.38)),
            "min_z": float(_param_get(params, "min_z", "minZ", default=4.0)),
        }
    if not kw["vocals_path"] or not kw["output_json"]:
        raise ValueError("acoustic_repeat requires 'vocals' and 'output_json'")

    vram.begin_cpu_stage()
    try:
        return acoustic_repeat_match.run_acoustic_repeat(**kw)
    finally:
        vram.end_stage(cpu_only=True)


def _handle_prewarm(params: Dict[str, Any], vram: VramLifecycleManager) -> Dict[str, Any]:
    """Pre-load Whisper [NT 30K] + Wav2Vec2-VN CTC [NT 30K] into warm VRAM so job #1 pays 0s load time."""
    import time as _time
    import torch

    t0 = _time.perf_counter()
    model_name = str(_param_get(params, "model", "model_name", "modelName", default="large-v3-turbo"))
    cpu_threads = max(1, int(_param_get(params, "cpu_threads", "cpuThreads", default=4)))
    ctc_engine = str(_param_get(params, "ctc_engine", "ctcEngine", default="wav2vec2_vi"))
    load_whisper = bool(_param_get(params, "whisper", default=True))
    load_ctc = bool(_param_get(params, "ctc", default=True))

    loaded: Dict[str, Any] = {}
    if load_whisper:
        tw0 = _time.perf_counter()
        cc = ctc_common.get_custom_trained_models_cfg()
        eff_m = "custom_trained_whisper" if cc.get("enabled") else model_name.strip().lower()
        cache_key = f"{eff_m}:{cpu_threads}"
        vram.begin_stage("whisper", target_model_key=cache_key)
        try:
            if cache_key not in vram.whisper_cache:
                m, tag = vocal_transcribe_align.load_asr_model(model_name, cpu_threads)
                vram.whisper_cache[cache_key] = (m, tag)
            else:
                tag = vram.whisper_cache[cache_key][1]
            loaded["whisper"] = tag
            loaded["whisperSec"] = round(_time.perf_counter() - tw0, 2)
        finally:
            vram.end_stage(cpu_only=False)

    if load_ctc:
        tc0 = _time.perf_counter()
        force_cpu = os.environ.get("KARAMAX_FORCE_CPU", "0").strip().lower() in ("1", "true", "yes")
        device = torch.device("cpu" if force_cpu else ("cuda" if torch.cuda.is_available() else "cpu"))
        vram.begin_stage("ctc")
        try:
            eng, _m, _v, _b, _tf = ctc_common.load_ctc_backend(ctc_engine, [{"text": "xin chào"}], device, use_cache=True)
            loaded["ctc"] = f"{eng}:{device.type}"
            loaded["ctcSec"] = round(_time.perf_counter() - tc0, 2)
        finally:
            vram.end_stage(cpu_only=False)

    return {
        "status": "success",
        "ok": True,
        "elapsedSec": round(_time.perf_counter() - t0, 2),
        **loaded,
        "daemon": vram.get_status(),
    }


def run_daemon_loop(idle_timeout_sec: float) -> int:
    vram = VramLifecycleManager(idle_timeout_sec=idle_timeout_sec)
    sys.stderr.write(
        f"[ai_daemon] Ready (pid={os.getpid()}, idle_timeout={vram.idle_timeout_sec:.1f}s)\n"
    )
    sys.stderr.flush()

    while True:
        raw_line = sys.stdin.readline()
        if not raw_line:
            break
        line = raw_line.strip()
        if not line:
            continue

        req_id: Any = None
        try:
            req = json.loads(line)
        except Exception as exc:
            _send_rpc_error(None, -32700, f"Parse error: {exc}")
            continue

        if not isinstance(req, dict) or not isinstance(req.get("method"), str):
            _send_rpc_error(req.get("id") if isinstance(req, dict) else None, -32600, "Invalid Request")
            continue

        req_id = req.get("id")
        method = req["method"].strip()
        params = req.get("params")
        if params is None:
            params = {}
        if not isinstance(params, dict):
            _send_rpc_error(req_id, -32602, "Invalid params: must be an object")
            continue

        try:
            if method in ("ping", "health"):
                if "idle_timeout_sec" in params or "idleTimeoutSec" in params:
                    new_idle = _param_get(params, "idle_timeout_sec", "idleTimeoutSec")
                    vram.set_idle_timeout(float(new_idle))
                _send_rpc_result(req_id, vram.get_status())
                continue

            if method == "prewarm":
                _send_rpc_result(req_id, _handle_prewarm(params, vram))
                continue

            if method == "unload":
                prev = vram.unload(_param_get(params, "group"))
                hw = _cuda_and_onnx_info()
                _send_rpc_result(
                    req_id,
                    {
                        "status": "success",
                        "unloadedGroup": prev,
                        "vramFreeMb": hw["vramFreeMb"],
                        "vramAllocatedMb": hw["vramAllocatedMb"],
                    },
                )
                continue

            if method == "shutdown":
                prev = vram.unload("all")
                _send_rpc_result(
                    req_id,
                    {
                        "status": "success",
                        "shutdown": True,
                        "unloadedGroup": prev,
                    },
                )
                break

            progress_cb = _make_progress_cb(req_id)

            if method == "separate":
                res = _handle_separate(params, vram, progress_cb)
                _send_rpc_result(req_id, res)
            elif method == "transcribe":
                res = _handle_transcribe(params, vram, progress_cb)
                _send_rpc_result(req_id, res)
            elif method == "ctc_align":
                res = _handle_ctc_align(params, vram, progress_cb)
                _send_rpc_result(req_id, res)
            elif method == "ctc_spot":
                res = _handle_ctc_spot(params, vram, progress_cb)
                _send_rpc_result(req_id, res)
            elif method == "acoustic_repeat":
                res = _handle_acoustic_repeat(params, vram)
                _send_rpc_result(req_id, res)
            elif method == "beat_extract":
                res = _handle_beat_extract(params, vram)
                _send_rpc_result(req_id, res)
            elif method == "extract_learning_features":
                res = _handle_extract_learning_features(params, vram)
                _send_rpc_result(req_id, res)
            else:
                _send_rpc_error(req_id, -32601, f"Method not found: {method}")
        except ValueError as exc:
            _send_rpc_error(req_id, -32602, str(exc))
        except FileNotFoundError as exc:
            _send_rpc_error(req_id, -32000, str(exc))
        except Exception as exc:
            tb_str = traceback.format_exc()
            if exc.__traceback__ is not None:
                traceback.clear_frames(exc.__traceback__)
            gc.collect()
            sys.stderr.write(f"[ai_daemon] Error in '{method}': {tb_str}\n")
            sys.stderr.flush()
            _send_rpc_error(req_id, -32000, str(exc), data={"method": method})

    vram.unload("all")
    return 0


def main() -> int:
    default_idle = 60.0
    env_idle = os.environ.get("KARASTUDIO_DAEMON_IDLE_SEC")
    if env_idle:
        try:
            default_idle = float(env_idle)
        except ValueError:
            pass

    parser = argparse.ArgumentParser(description="KaraStudio AI — Warm GPU Worker Daemon")
    parser.add_argument(
        "--idle-timeout",
        type=float,
        default=default_idle,
        help="Seconds of inactivity before auto-unloading GPU models (default 60s or KARASTUDIO_DAEMON_IDLE_SEC)",
    )
    args = parser.parse_args()
    return run_daemon_loop(idle_timeout_sec=args.idle_timeout)


if __name__ == "__main__":
    sys.exit(main())
