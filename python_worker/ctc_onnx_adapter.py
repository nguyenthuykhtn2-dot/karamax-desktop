#!/usr/bin/env python3
"""
Karamax [NT 30K] ONNX Runtime Selective INT8 Adapter for VPS CPU Workers.
Loads `nt30k_ctc_int8_selective.onnx` (~340 MB, keeping feature_extractor /
feature_projection / lm_head in FP32 and MatMul/Gemm in INT8) so Vietnamese
CTC Forced Alignment & Phrase Spotting run at ~0.47s / 10s on 4 CPU threads
with < 0.5ms mean difference vs PyTorch GPU FP32.
"""

import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Optional

import numpy as np


class OnnxCtcModelAdapter:
    is_onnx_ctc = True

    def __init__(self, onnx_path: Path, model_dir: Path, cpu_threads: Optional[int] = None) -> None:
        import onnxruntime as ort

        threads_env = os.environ.get("KARAMAX_CTC_CPU_THREADS") or os.environ.get("KARAMAX_CPU_THREADS") or ""
        if cpu_threads is None:
            try:
                cpu_threads = max(1, int(threads_env)) if threads_env.strip() else 4
            except ValueError:
                cpu_threads = 4

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, int(cpu_threads))
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self.onnx_path = str(onnx_path)
        self.cpu_threads = opts.intra_op_num_threads
        self.session = ort.InferenceSession(
            self.onnx_path,
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )

        cfg_data = {}
        cfg_file = model_dir / "config.json"
        if cfg_file.is_file():
            try:
                cfg_data = json.loads(cfg_file.read_text(encoding="utf-8-sig"))
            except Exception:
                cfg_data = {}
        self.config = SimpleNamespace(pad_token_id=cfg_data.get("pad_token_id", 0))

    def to(self, *_args: Any, **_kwargs: Any) -> "OnnxCtcModelAdapter":
        return self

    def eval(self) -> "OnnxCtcModelAdapter":
        return self

    def run_logits(self, seg_norm_1d: np.ndarray) -> np.ndarray:
        inp = np.asarray(seg_norm_1d, dtype=np.float32)[None, :]
        out = self.session.run(["logits"], {"input_values": inp})[0]
        return np.asarray(out[0], dtype=np.float32)


def try_load_onnx_ctc_adapter(model_dir_str: str, device_type: str) -> Optional[OnnxCtcModelAdapter]:
    if os.environ.get("KARAMAX_CTC_DISABLE_ONNX", "0").strip().lower() in ("1", "true", "yes"):
        return None
    force_onnx = os.environ.get("KARAMAX_CTC_USE_ONNX", "0").strip().lower() in ("1", "true", "yes")
    if device_type != "cpu" and not force_onnx:
        return None
    model_dir = Path(model_dir_str)
    if not model_dir.is_dir():
        return None
    for cand_name in ("nt30k_ctc_int8_selective.onnx", "model_int8_selective.onnx", "model.onnx"):
        cand = model_dir / cand_name
        if cand.is_file() and cand.stat().st_size > 10 * 1024 * 1024:
            try:
                return OnnxCtcModelAdapter(cand, model_dir)
            except Exception as exc:
                print(f"[ctc_onnx_adapter] Fallback to PyTorch ({exc})", flush=True)
                return None
    return None
