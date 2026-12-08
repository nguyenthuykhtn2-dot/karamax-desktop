#!/usr/bin/env python3
"""
Karamax Sync Global — Qwen3-ForcedAligner-0.6B (Apache 2.0) Alignment Engine.

Commercial-clean word & CJK-character forced alignment for 11 global languages
(English, Chinese, Cantonese, Japanese, Korean, French, German, Spanish,
Italian, Portuguese, Russian) using local `qwen3_asr_backend`.
"""

import gc
import os
import re
import threading
import unicodedata
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np

from ctc_common import (
    compute_vocal_rms_10ms,
    emit_progress,
    is_predominantly_vietnamese,
)

QWEN3_ALIGNER_REPO = os.environ.get("KARASTUDIO_QWEN3_ALIGNER_REPO", "Qwen/Qwen3-ForcedAligner-0.6B")
CANTONESE_HINT_RE = re.compile(r"[嘅咗喺唔佢咁啲嘢冇嚟畀睇諗搵]")
KANA_RE = re.compile(r"[\u3040-\u30FF\u31F0-\u31FF]")
HANGUL_RE = re.compile(r"[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]")
CYRILLIC_RE = re.compile(r"[\u0400-\u04FF]")
CJK_RE = re.compile(r"[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]")

_QWEN3_LOCK = threading.RLock()
_QWEN3_CACHE: Optional[Dict[str, Any]] = None


def is_cjk_or_kana_char(ch: str) -> bool:
    code = ord(ch)
    return (
        0x4E00 <= code <= 0x9FFF
        or 0x3400 <= code <= 0x4DBF
        or 0xF900 <= code <= 0xFAFF
        or 0x3040 <= code <= 0x30FF
        or 0x31F0 <= code <= 0x31FF
        or 0x20000 <= code <= 0x2CEAF
    )


def detect_qwen3_global_language(lines: List[Dict[str, Any]]) -> Optional[str]:
    """Return one of Qwen3's 11 global languages, or None for Vietnamese ([NT 30K] stays primary)."""
    if not lines or is_predominantly_vietnamese(lines):
        return None
    sample = " ".join(str(l.get("text") or "") for l in lines[:80]).strip()
    if not sample:
        return None
    if KANA_RE.search(sample):
        return "Japanese"
    if HANGUL_RE.search(sample):
        return "Korean"
    if CJK_RE.search(sample):
        return "Cantonese" if CANTONESE_HINT_RE.search(sample) else "Chinese"
    if CYRILLIC_RE.search(sample):
        return "Russian"
    low = sample.lower()
    if re.search(r"[äöüß]", low) or len(re.findall(r"\b(der|die|das|dem|den|ich|nicht|und|mit|auf|bitte|mir|damit|ein|eine|ist)\b", low)) >= 2:
        return "German"
    if re.search(r"[ñ¿¡]", low) or len(re.findall(r"\b(el|los|las|muy|por|para|pero|hoy|hace|buen|tiempo|con|una|podemos|juntos|quiero)\b", low)) >= 2:
        return "Spanish"
    if re.search(r"[çœæ]", low) or len(re.findall(r"\b(je|vous|nous|avec|dans|pour|mais|les|des|une|par|être|toujours|parfois|la|le)\b", low)) >= 2:
        return "French"
    if re.search(r"[ãõ]", low) or len(re.findall(r"\b(você|não|como|meu|minha|hoje|depois|escola|para|que|era|só|mais|também|com|uma)\b", low)) >= 2:
        return "Portuguese"
    if len(re.findall(r"\b(sono|amore|perché|sempre|cuore|tutto|per|favore|il|sul|che|vorrei|una|con|libro)\b", low)) >= 2:
        return "Italian"
    return "English" if re.search(r"[a-zA-Z]", sample) else None


def _clean_align_token(token: str) -> str:
    return "".join(
        ch for ch in token.replace("\u2019", "'")
        if ch == "'" or unicodedata.category(ch).startswith(("L", "N"))
    )


_TRAILING_PUNCT_RE = re.compile(r"^[、。，！？；：」』）】》,.!?;:]+$")


def tokenize_line_to_units(line: Dict[str, Any]) -> Tuple[List[str], List[str], List[int]]:
    """Split line into display units & Qwen3 query tokens (per-char for CJK/Kana, words for Latin/Hangul)."""
    raw_sylls = line.get("syllables") or []
    raw_pieces = (
        [str(s.get("text") or "").strip() for s in raw_sylls if str(s.get("text") or "").strip()]
        if raw_sylls
        else str(line.get("text") or "").strip().split()
    )
    display_units: List[str] = []
    for piece in raw_pieces:
        if any(is_cjk_or_kana_char(ch) for ch in piece):
            buf: List[str] = []
            for ch in piece:
                if is_cjk_or_kana_char(ch):
                    if buf:
                        joined = "".join(buf)
                        if _TRAILING_PUNCT_RE.match(joined) and display_units:
                            display_units[-1] += joined
                        else:
                            display_units.append(joined)
                        buf = []
                    display_units.append(ch)
                elif ch.isspace():
                    if buf:
                        joined = "".join(buf)
                        if _TRAILING_PUNCT_RE.match(joined) and display_units:
                            display_units[-1] += joined
                        else:
                            display_units.append(joined)
                        buf = []
                else:
                    buf.append(ch)
            if buf:
                joined = "".join(buf)
                if _TRAILING_PUNCT_RE.match(joined) and display_units:
                    display_units[-1] += joined
                else:
                    display_units.append(joined)
        else:
            if _TRAILING_PUNCT_RE.match(piece) and display_units:
                display_units[-1] += piece
            else:
                display_units.append(piece)

    align_tokens: List[str] = []
    display_to_align: List[int] = []
    for u in display_units:
        cleaned = _clean_align_token(u)
        if cleaned:
            display_to_align.append(len(align_tokens))
            align_tokens.append(cleaned)
        else:
            display_to_align.append(-1)
    return display_units, align_tokens, display_to_align


def fix_timestamps_lis(raw_ms: np.ndarray) -> List[int]:
    """Official Qwen3 LIS monotonic repair for predicted 80ms slot timestamps."""
    data = [int(round(float(x))) for x in raw_ms.tolist()]
    n = len(data)
    if n <= 1:
        return data
    dp = [1] * n
    parent = [-1] * n
    for i in range(1, n):
        di = data[i]
        best_len, best_prev = 1, -1
        for j in range(i):
            if data[j] <= di and dp[j] + 1 > best_len:
                best_len, best_prev = dp[j] + 1, j
        dp[i], parent[i] = best_len, best_prev

    idx = dp.index(max(dp))
    is_normal = [False] * n
    while idx != -1:
        is_normal[idx] = True
        idx = parent[idx]

    result = list(data)
    i = 0
    while i < n:
        if is_normal[i]:
            i += 1
            continue
        j = i
        while j < n and not is_normal[j]:
            j += 1
        cnt = j - i
        left_val = next((result[k] for k in range(i - 1, -1, -1) if is_normal[k]), None)
        right_val = next((result[k] for k in range(j, n) if is_normal[k]), None)
        if cnt <= 2:
            for k in range(i, j):
                if left_val is None:
                    result[k] = right_val if right_val is not None else 0
                elif right_val is None:
                    result[k] = left_val
                else:
                    result[k] = left_val if (k - (i - 1)) <= (j - k) else right_val
        elif left_val is not None and right_val is not None:
            step = (right_val - left_val) / float(cnt + 1)
            for k in range(i, j):
                result[k] = int(round(left_val + step * (k - i + 1)))
        else:
            fill = left_val if left_val is not None else (right_val if right_val is not None else 0)
            for k in range(i, j):
                result[k] = fill
        i = j
    return [max(0, int(v)) for v in result]


def unload_qwen3_forced_aligner() -> bool:
    """Release cached Qwen3-ForcedAligner-0.6B from RAM/VRAM cleanly."""
    global _QWEN3_CACHE
    with _QWEN3_LOCK:
        if _QWEN3_CACHE is None:
            return False
        cache = _QWEN3_CACHE
        _QWEN3_CACHE = None
        try:
            model = cache.get("model")
            if model is not None and hasattr(model, "to"):
                model.to("cpu")
            cache.clear()
            del model
        except Exception:
            pass
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            if hasattr(torch.cuda, "ipc_collect"):
                torch.cuda.ipc_collect()
    except Exception:
        pass
    return True


def load_qwen3_forced_aligner(device: Any, use_cache: bool = True) -> Dict[str, Any]:
    """Load & cache Qwen/Qwen3-ForcedAligner-0.6B via local Apache-2.0 qwen3_asr_backend."""
    global _QWEN3_CACHE
    import torch
    from transformers import AutoConfig, AutoModel, AutoProcessor
    from qwen3_asr_backend import Qwen3ASRConfig, Qwen3ASRForConditionalGeneration, Qwen3ASRProcessor

    repo = os.environ.get("KARASTUDIO_QWEN3_ALIGNER_REPO", QWEN3_ALIGNER_REPO).strip() or QWEN3_ALIGNER_REPO
    device_str = str(device)

    with _QWEN3_LOCK:
        if use_cache and _QWEN3_CACHE and _QWEN3_CACHE.get("repo") == repo and _QWEN3_CACHE.get("device") == device_str:
            emit_progress(76, f"Reusing cached Karamax Sync Global ({device.type.upper()})...")
            return _QWEN3_CACHE

        if _QWEN3_CACHE is not None:
            unload_qwen3_forced_aligner()
        try:
            from ctc_common import unload_ctc_backend

            unload_ctc_backend(include_qwen3=False)
        except Exception:
            pass

        AutoConfig.register("qwen3_asr", Qwen3ASRConfig, exist_ok=True)
        AutoModel.register(Qwen3ASRConfig, Qwen3ASRForConditionalGeneration, exist_ok=True)
        AutoProcessor.register(Qwen3ASRConfig, Qwen3ASRProcessor, exist_ok=True)

        dtype = (
            torch.bfloat16
            if (device.type == "cuda" and torch.cuda.is_bf16_supported())
            else (torch.float16 if device.type == "cuda" else torch.float32)
        )
        emit_progress(75, f"Loading Karamax Sync Global (Qwen3-ForcedAligner-0.6B on {device.type.upper()})...")
        cfg = AutoConfig.from_pretrained(repo)
        try:
            processor = AutoProcessor.from_pretrained(repo, fix_mistral_regex=True)
        except Exception:
            processor = AutoProcessor.from_pretrained(repo)

        model = Qwen3ASRForConditionalGeneration.from_pretrained(repo, config=cfg, dtype=dtype).to(device)
        model.eval()
        bundle = {
            "engine": "qwen3_global",
            "repo": repo,
            "device": device_str,
            "dtype": dtype,
            "model": model,
            "processor": processor,
            "timestamp_token_id": int(getattr(cfg, "timestamp_token_id", 151705)),
            "timestamp_segment_time": float(getattr(cfg, "timestamp_segment_time", 80.0)),
        }
        if use_cache:
            _QWEN3_CACHE = bundle
        return bundle


def _align_audio_slice_tokens(bundle: Dict[str, Any], audio_slice: np.ndarray, tokens: List[str], sr: int = 16000) -> List[Tuple[float, float]]:
    import torch

    if not tokens:
        return []
    slice_dur = max(0.05, len(audio_slice) / float(sr))
    prompt = "<|audio_start|><|audio_pad|><|audio_end|>" + "<timestamp><timestamp>".join(tokens) + "<timestamp><timestamp>"
    model, device, dtype = bundle["model"], bundle["model"].device, bundle["dtype"]
    inputs = bundle["processor"](text=[prompt], audio=[audio_slice.astype(np.float32)], return_tensors="pt", padding=True)
    inputs = {k: (v.to(device=device, dtype=dtype) if torch.is_floating_point(v) else v.to(device)) for k, v in inputs.items()}

    with torch.inference_mode():
        pred_ids = model.thinker(**inputs).logits.argmax(dim=-1)[0]

    mask = inputs["input_ids"][0] == bundle["timestamp_token_id"]
    ts_raw_ms = (pred_ids[mask].float() * bundle["timestamp_segment_time"]).cpu().numpy()
    expected = len(tokens) * 2
    if len(ts_raw_ms) < expected:
        ts_raw_ms = np.concatenate([ts_raw_ms, np.full(expected - len(ts_raw_ms), slice_dur * 1000.0, dtype=np.float32)])
    elif len(ts_raw_ms) > expected:
        ts_raw_ms = ts_raw_ms[:expected]

    fixed_ms = fix_timestamps_lis(ts_raw_ms)
    return [
        (
            min(slice_dur, max(0.0, fixed_ms[i * 2] / 1000.0)),
            min(slice_dur, max(min(slice_dur, max(0.0, fixed_ms[i * 2] / 1000.0)) + 0.04, fixed_ms[i * 2 + 1] / 1000.0)),
        )
        for i in range(len(tokens))
    ]


def _refine_line_edges_rms(sylls: List[Dict[str, Any]], rms_10ms: Optional[np.ndarray], rms_hop: float, total_dur: float) -> None:
    if not sylls or rms_10ms is None or len(rms_10ms) < 5 or rms_hop <= 0:
        return
    peak = float(np.percentile(rms_10ms, 95)) if len(rms_10ms) > 20 else float(np.max(rms_10ms))
    if peak <= 1e-6:
        return
    thr = peak * 0.08

    w0 = sylls[0]
    st0, et0 = float(w0["startTime"]), float(w0["endTime"])
    lo_i, hi_i = max(0, int((st0 - 0.06) / rms_hop)), min(len(rms_10ms) - 1, int(min(et0 - 0.04, st0 + 0.07) / rms_hop))
    if hi_i > lo_i and float(rms_10ms[lo_i]) < thr:
        active = np.where(rms_10ms[lo_i : hi_i + 1] >= thr)[0]
        if len(active) > 0:
            snapped = round(max(0.0, (lo_i + int(active[0])) * rms_hop), 3)
            if snapped < et0 - 0.04:
                w0["startTime"] = snapped

    wl = sylls[-1]
    stl, etl = float(wl["startTime"]), float(wl["endTime"])
    lo_t, hi_t = max(0, int(max(stl + 0.05, etl - 0.07) / rms_hop)), min(len(rms_10ms) - 1, int(min(total_dur, etl) / rms_hop))
    if hi_t > lo_t and float(rms_10ms[hi_t]) < thr * 0.6:
        active = np.where(rms_10ms[lo_t : hi_t + 1] >= thr * 0.7)[0]
        if len(active) > 0:
            snapped_end = round(min(total_dur, (lo_t + int(active[-1]) + 1) * rms_hop), 3)
            if snapped_end > stl + 0.05:
                wl["endTime"] = snapped_end


def _build_anchored_chunks(lines: List[Dict[str, Any]], total_dur: float, max_chunk_sec: float = 120.0) -> List[Tuple[List[int], float, float]]:
    chunks: List[Tuple[List[int], float, float]] = []
    cur_idxs: List[int] = []
    cur_st = cur_et = 0.0
    for idx, ln in enumerate(lines):
        st = float(ln.get("startTime") or 0.0)
        et = max(st + 0.5, float(ln.get("endTime") or st + 1.5))
        if not cur_idxs:
            cur_idxs, cur_st, cur_et = [idx], st, et
            continue
        if (et - cur_st) > max_chunk_sec or ((st - cur_et) >= 2.2 and (et - cur_st) >= 35.0):
            chunks.append((cur_idxs, max(0.0, cur_st - 1.5), min(total_dur, cur_et + 1.5)))
            cur_idxs, cur_st, cur_et = [idx], st, et
        else:
            cur_idxs.append(idx)
            cur_et = max(cur_et, et)
    if cur_idxs:
        chunks.append((cur_idxs, max(0.0, cur_st - 1.5), min(total_dur, cur_et + 1.5)))
    return chunks


def _build_plain_chunks(lines: List[Dict[str, Any]], total_dur: float, max_chunk_sec: float = 220.0) -> List[Tuple[List[int], float, float]]:
    if not lines:
        return []
    if total_dur <= max_chunk_sec:
        return [(list(range(len(lines))), 0.0, total_dur)]
    n_chunks = max(2, int(np.ceil(total_dur / 160.0)))
    step_l = max(1, int(np.ceil(len(lines) / float(n_chunks))))
    return [
        (
            list(range(ci, min(len(lines), ci + step_l))),
            max(0.0, (ci / float(len(lines))) * total_dur - 12.0),
            min(total_dur, (min(len(lines), ci + step_l) / float(len(lines))) * total_dur + 12.0),
        )
        for ci in range(0, len(lines), step_l)
    ]


def run_qwen3_global_alignment(
    audio: np.ndarray,
    sr: int,
    lines_input: List[Dict[str, Any]],
    mode: str,
    device: Any,
    ktv_lead_ms: float = 15.0,
    region_start: Optional[float] = None,
    region_end: Optional[float] = None,
    stanzas_input: Optional[List[Dict[str, Any]]] = None,
    post_clamp_fn: Optional[Callable[[List[Dict[str, Any]], float, float], List[Dict[str, Any]]]] = None,
) -> Tuple[List[Dict[str, Any]], str]:
    total_dur = len(audio) / float(sr)
    bundle = load_qwen3_forced_aligner(device)
    rms_10ms, rms_hop = compute_vocal_rms_10ms(audio, sr)

    work_lines: List[Dict[str, Any]] = []
    chunks: List[Tuple[List[int], float, float]] = []
    if mode == "stanzas" and stanzas_input:
        for stz in stanzas_input:
            s_lo = max(0.0, float(stz.get("startTime") or 0.0) - 0.8)
            s_hi = min(total_dur, float(stz.get("endTime") or total_dur) + 0.8)
            role = str(stz.get("role") or "Nam")
            stz_idxs: List[int] = []
            for raw_t in (stz.get("lines") or []):
                txt = str(raw_t or "").strip()
                if txt:
                    stz_idxs.append(len(work_lines))
                    work_lines.append({"text": txt, "role": role, "startTime": s_lo, "endTime": s_hi})
            if stz_idxs and s_hi > s_lo + 0.1:
                chunks.append((stz_idxs, s_lo, s_hi))
    else:
        work_lines = [dict(l) for l in (lines_input or [])]
        if mode == "region" and region_start is not None and region_end is not None and region_end > region_start:
            chunks = [(list(range(len(work_lines))), max(0.0, float(region_start) - 1.2), min(total_dur, float(region_end) + 1.2))]
        elif mode == "plain" or not any(float(l.get("endTime") or 0) > float(l.get("startTime") or 0) for l in work_lines):
            chunks = _build_plain_chunks(work_lines, total_dur)
        else:
            chunks = _build_anchored_chunks(work_lines, total_dur)

    lang_detected = detect_qwen3_global_language(work_lines) or "Global"
    emit_progress(80, f"Karamax Sync Global ({lang_detected}) — aligning {len(work_lines)} lines...")

    aligned_by_idx: Dict[int, Dict[str, Any]] = {}
    for ci, (idxs, pad_lo, pad_hi) in enumerate(chunks):
        emit_progress(80 + int(15 * (ci + 1) / max(1, len(chunks))), f"Karamax Sync Global ({lang_detected}) — chunk {ci + 1}/{len(chunks)}...")
        audio_slice = audio[int(pad_lo * sr) : int(pad_hi * sr)]
        if len(audio_slice) < int(0.1 * sr):
            continue

        flat_tokens: List[str] = []
        line_plans: List[Tuple[int, List[str], List[int], int]] = []
        for li in idxs:
            disp, toks, d2a = tokenize_line_to_units(work_lines[li])
            line_plans.append((li, disp, d2a, len(flat_tokens)))
            flat_tokens.extend(toks)

        spans = _align_audio_slice_tokens(bundle, audio_slice, flat_tokens, sr=sr)
        for li, disp, d2a, base_off in line_plans:
            orig = work_lines[li]
            sylls: List[Dict[str, Any]] = []
            prev_end = pad_lo
            for u_text, rel_a in zip(disp, d2a):
                if rel_a >= 0 and (base_off + rel_a) < len(spans):
                    st_rel, et_rel = spans[base_off + rel_a]
                    st_abs = round(min(total_dur, max(0.0, pad_lo + st_rel)), 3)
                    et_abs = round(min(total_dur, max(st_abs + 0.04, pad_lo + et_rel)), 3)
                else:
                    st_abs = round(prev_end, 3)
                    et_abs = round(min(total_dur, st_abs + 0.05), 3)
                prev_end = et_abs
                sylls.append({"text": u_text, "startTime": st_abs, "endTime": et_abs, "durationCs": max(4, int(round((et_abs - st_abs) * 100)))})
            if not sylls:
                continue
            _refine_line_edges_rms(sylls, rms_10ms, rms_hop, total_dur)
            for sy in sylls:
                sy["durationCs"] = max(4, int(round((sy["endTime"] - sy["startTime"]) * 100)))
            is_cjk_line = any(is_cjk_or_kana_char(ch) for u in disp for ch in u)
            out_text = str(orig.get("text") or "").strip() or ("".join(disp) if is_cjk_line else " ".join(disp))
            aligned_by_idx[li] = {
                **orig,
                "lineIndex": li + 1,
                "text": out_text,
                "startTime": sylls[0]["startTime"],
                "endTime": sylls[-1]["endTime"],
                "hasTiming": True,
                "syllables": sylls,
                "ctcAligned": True,
                "ctcEngine": "qwen3_global",
                "ctcLanguage": lang_detected,
                "ctcConfidence": 0.92,
            }

    out_lines = [aligned_by_idx[i] for i in range(len(work_lines)) if i in aligned_by_idx]
    for i, ln in enumerate(out_lines):
        ln["lineIndex"] = i + 1
    if post_clamp_fn is not None and out_lines:
        # apply_ktv_lead_and_monotone_clamp expects ktv_lead_sec (seconds) and max_legato_bridge_sec (0.42s)
        lead_sec = max(0.0, min(0.15, float(ktv_lead_ms) / 1000.0))
        out_lines = post_clamp_fn(out_lines, lead_sec, 0.42)
        for ln in out_lines:
            sylls = ln.get("syllables") or []
            for sy in sylls:
                sy["startTime"] = round(min(total_dur, max(0.0, float(sy.get("startTime", 0.0)))), 3)
                sy["endTime"] = round(min(total_dur, max(sy["startTime"] + 0.04, float(sy.get("endTime", sy["startTime"] + 0.04)))), 3)
                sy["durationCs"] = max(4, int(round((sy["endTime"] - sy["startTime"]) * 100)))
            if sylls:
                ln["startTime"] = sylls[0]["startTime"]
                ln["endTime"] = sylls[-1]["endTime"]
    return out_lines, f"qwen3_global:{lang_detected}"
