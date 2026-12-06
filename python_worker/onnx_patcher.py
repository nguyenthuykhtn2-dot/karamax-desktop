#!/usr/bin/env python3
"""
KaraStudio AI — Zero-Dependency ONNX Protobuf Batch Patcher & GPU Acceleration Manager.

Provides:
  1. Pure-Python protobuf wire rewriter (`fix_onnx_batch_bytes`, `ensure_fixed_batch_model`)
     converting symbolic ONNX input/output `dim_param` (e.g. "batch_size") to static `dim_value = 1`
     without requiring `import onnx`.
  2. Hardware-fingerprinted `accel.json` state persistence with atomic `.part` writes and
     automatic crash/hang recovery (`trying` -> `bad` promotion on next startup).
  3. DirectML vs CPU chunk-0 verification (`tensors_are_close` L2 + finiteness check,
     `should_accept_gpu` amortization gate).
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import platform
import sys
import time
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

try:
    import numpy as np
except ModuleNotFoundError:
    _THIS_DIR = Path(__file__).resolve().parent
    if str(_THIS_DIR) not in sys.path:
        sys.path.insert(0, str(_THIS_DIR))
    try:
        from ctc_common import bootstrap_runtime_paths as _bootstrap_runtime_paths

        _bootstrap_runtime_paths()
    except Exception:
        pass
    import numpy as np


# ---------------------------------------------------------------------------
# Pure-Python Protobuf Wire-Format Parser / Rewriter (No `onnx` dependency)
# ---------------------------------------------------------------------------

def _read_varint(buf: bytes, pos: int) -> Tuple[int, int]:
    """Decode unsigned base-128 LEB128 varint starting at `pos`."""
    n = len(buf)
    result = 0
    shift = 0
    while True:
        if pos >= n:
            raise ValueError("Truncated protobuf varint")
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, pos
        shift += 7
        if shift > 70:
            raise ValueError("Varint exceeds 64-bit protobuf limit")


def _encode_varint(value: int) -> bytes:
    """Encode non-negative integer as base-128 LEB128 varint."""
    if value < 0:
        value &= (1 << 64) - 1
    out = bytearray()
    while value > 0x7F:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    out.append(value)
    return bytes(out)


def _parse_fields(buf: bytes) -> List[Tuple[int, int, Any, bytes]]:
    """
    Parse a protobuf message into a list of `(field_num, wire_type, value, raw_bytes)`.
    Supports wire types 0 (varint), 1 (64-bit), 2 (length-delimited), and 5 (32-bit).
    """
    n = len(buf)
    pos = 0
    fields: List[Tuple[int, int, Any, bytes]] = []
    while pos < n:
        start = pos
        tag, pos = _read_varint(buf, pos)
        field_num = tag >> 3
        wire_type = tag & 0x07
        if field_num <= 0:
            raise ValueError(f"Invalid protobuf field number {field_num}")

        val: Any = None
        if wire_type == 0:
            val, pos = _read_varint(buf, pos)
        elif wire_type == 1:
            pos += 8
        elif wire_type == 5:
            pos += 4
        elif wire_type == 2:
            length, pos = _read_varint(buf, pos)
            end = pos + length
            if end > n:
                raise ValueError("Truncated length-delimited protobuf field")
            val = buf[pos:end]
            pos = end
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire_type}")

        if pos > n:
            raise ValueError("Protobuf field extends past buffer boundary")

        fields.append((field_num, wire_type, val, buf[start:pos]))
    return fields


def _encode_length_delimited(field_num: int, payload: bytes) -> bytes:
    tag_bytes = _encode_varint((field_num << 3) | 2)
    len_bytes = _encode_varint(len(payload))
    return tag_bytes + len_bytes + payload


def _rewrite_message(buf: bytes, handlers: Dict[int, Callable[[bytes], bytes]]) -> bytes:
    """Rewrite specified wire-type-2 submessages in `buf`, preserving all other fields verbatim."""
    parts: List[bytes] = []
    changed = False
    for field_num, wire_type, val, raw in _parse_fields(buf):
        if wire_type == 2 and field_num in handlers:
            new_val = handlers[field_num](val)
            if new_val is not val and new_val != val:
                parts.append(_encode_length_delimited(field_num, new_val))
                changed = True
                continue
        parts.append(raw)
    if not changed:
        return buf
    return b"".join(parts)


def fix_onnx_batch_bytes(raw_bytes: bytes) -> Tuple[bytes, int]:
    """
    Walk ONNX `ModelProto.graph(7)` -> `input(11)` / `output(12)` -> `type(2)` ->
    `tensor_type(1)` -> `shape(2)` -> `dim(1)` and rewrite any symbolic `dim_param`
    (field 2, e.g. `"batch_size"` or any non-numeric string) to static `dim_value = 1`
    (`b"\\x08\\x01"`) with exact varint length re-encoding.

    Returns `(patched_bytes, num_dims_patched)`. If 0 dims were patched or input is
    not parseable protobuf, returns `(raw_bytes, 0)`.
    """
    if not raw_bytes:
        return raw_bytes, 0

    patched_count = 0

    def _patch_dimension(dim_bytes: bytes) -> bytes:
        nonlocal patched_count
        fields = _parse_fields(dim_bytes)
        has_symbolic_param = False
        for fnum, wtype, val, _raw in fields:
            if fnum == 2 and wtype == 2:
                try:
                    param_str = val.decode("utf-8").strip()
                except UnicodeDecodeError:
                    param_str = ""
                if param_str and not param_str.isdigit():
                    has_symbolic_param = True
                    break
        if has_symbolic_param:
            patched_count += 1
            return b"\x08\x01"
        return dim_bytes

    def _patch_shape(shape_bytes: bytes) -> bytes:
        return _rewrite_message(shape_bytes, {1: _patch_dimension})

    def _patch_tensor_type(tt_bytes: bytes) -> bytes:
        return _rewrite_message(tt_bytes, {2: _patch_shape})

    def _patch_type(type_bytes: bytes) -> bytes:
        return _rewrite_message(type_bytes, {1: _patch_tensor_type})

    def _patch_value_info(vi_bytes: bytes) -> bytes:
        return _rewrite_message(vi_bytes, {2: _patch_type})

    def _patch_graph(graph_bytes: bytes) -> bytes:
        return _rewrite_message(graph_bytes, {11: _patch_value_info, 12: _patch_value_info})

    try:
        rewritten = _rewrite_message(raw_bytes, {7: _patch_graph})
    except Exception:
        return raw_bytes, 0

    if patched_count == 0:
        return raw_bytes, 0
    return rewritten, patched_count


# ---------------------------------------------------------------------------
# UserData Path, Model Cache & Hardware Fingerprint State (`accel.json`)
# ---------------------------------------------------------------------------

def get_user_data_dir() -> Path:
    """Resolve KaraStudio AI writable userData root (`KARASTUDIO_USER_DATA` or `%APPDATA%\\KaraStudioAI_Data`)."""
    env_dir = os.environ.get("KARASTUDIO_USER_DATA", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    app_data = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    return (Path(app_data) / "KaraStudioAI_Data").resolve()


def ensure_fixed_batch_model(model_path: Union[Path, str], cache_dir: Optional[Union[Path, str]] = None) -> Path:
    """
    Ensure an ONNX model has static `batch=1` dimensions for DirectML compatibility.
    Caches patched models under `userData/accel_cache/<sha256_12>_b1.onnx`.
    Returns original `model_path` unchanged if 0 symbolic dimensions were patched.
    """
    src_path = Path(model_path).resolve()
    raw = src_path.read_bytes()
    patched, count = fix_onnx_batch_bytes(raw)
    if count <= 0:
        return src_path

    digest12 = hashlib.sha256(raw).hexdigest()[:12]
    target_dir = Path(cache_dir).resolve() if cache_dir is not None else (get_user_data_dir() / "accel_cache")
    target_dir.mkdir(parents=True, exist_ok=True)

    out_path = target_dir / f"{digest12}_b1.onnx"
    if out_path.exists():
        try:
            if out_path.stat().st_size == len(patched):
                return out_path
        except OSError:
            pass

    part_path = target_dir / f"{digest12}_b1.onnx.{os.getpid()}.part"
    try:
        part_path.write_bytes(patched)
        os.replace(part_path, out_path)
    finally:
        if part_path.exists():
            try:
                part_path.unlink()
            except OSError:
                pass
    return out_path


def _is_basic_render_vendor(vendor_val: Any) -> bool:
    """Return True if vendorId corresponds to Microsoft Basic Render Driver (0x1414 / 5140)."""
    if vendor_val is None:
        return False
    if isinstance(vendor_val, int):
        return vendor_val == 0x1414
    s = str(vendor_val).strip().lower()
    if not s:
        return False
    if s in ("0x1414", "1414", "5140"):
        return True
    try:
        if s.startswith("0x"):
            return int(s, 16) == 0x1414
        return int(s, 10) == 0x1414
    except ValueError:
        return False


def _normalize_gpu_fingerprint(raw_env: str) -> str:
    """Parse `KARASTUDIO_GPU_FINGERPRINT` (JSON array or `vendor:dev:drv,...` string) and drop 0x1414."""
    text = (raw_env or "").strip()
    if not text:
        return ""

    if text.startswith("["):
        try:
            items = json.loads(text)
            if isinstance(items, list):
                cleaned: List[str] = []
                for dev in items:
                    if not isinstance(dev, dict):
                        continue
                    vid = dev.get("vendorId")
                    if _is_basic_render_vendor(vid):
                        continue
                    did = dev.get("deviceId", "")
                    drv = dev.get("driverVersion", "")
                    cleaned.append(f"{vid}:{did}:{drv}")
                return ",".join(cleaned)
        except Exception:
            pass

    entries: List[str] = []
    for part in text.split(","):
        token = part.strip()
        if not token:
            continue
        vendor = token.split(":", 1)[0].strip()
        if _is_basic_render_vendor(vendor):
            continue
        entries.append(token)
    return ",".join(entries)


def build_hw_fingerprint(app_version: str = "1.0.0", ort_version: str = "unknown") -> str:
    """
    Build deterministic hardware + runtime fingerprint key for `accel.json`.
    Incorporates `KARASTUDIO_GPU_FINGERPRINT` (filtering out `0x1414` Microsoft Basic Render),
    platform, arch, OS release, CPU model, app version, and ONNX Runtime version.
    """
    resolved_ort = str(ort_version or "unknown")
    if resolved_ort == "unknown" and "onnxruntime" in sys.modules:
        resolved_ort = str(getattr(sys.modules["onnxruntime"], "__version__", "unknown"))

    gpu_fp = _normalize_gpu_fingerprint(os.environ.get("KARASTUDIO_GPU_FINGERPRINT", ""))
    cpu_model = (platform.processor() or platform.machine() or "").strip()
    os_release = f"{platform.release()}-{platform.version()}".strip("-")

    payload = [
        str(app_version or "1.0.0"),
        sys.platform,
        platform.machine(),
        os_release,
        cpu_model,
        gpu_fp,
        resolved_ort,
    ]
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def save_accel_state(accel_path: Union[Path, str], state: Dict[str, Any]) -> None:
    """Atomically persist `accel.json` via `.part` temp file + `os.replace`."""
    target = Path(accel_path)
    target.parent.mkdir(parents=True, exist_ok=True)

    payload = dict(state)
    payload.setdefault("version", 1)
    payload["updatedAt"] = int(time.time() * 1000)

    part_path = target.with_name(f"{target.name}.part")
    data = json.dumps(payload, ensure_ascii=False, indent=2)
    try:
        with open(part_path, "w", encoding="utf-8") as f:
            f.write(data)
            f.flush()
            try:
                os.fsync(f.fileno())
            except OSError:
                pass
        os.replace(part_path, target)
    finally:
        if part_path.exists():
            try:
                part_path.unlink()
            except OSError:
                pass


def load_accel_state(accel_path: Union[Path, str], hw_key: str) -> Dict[str, Any]:
    """
    Load `accel.json` for `hw_key`.
    If `key` matches and `state.get("trying")` is non-null (indicating a prior GPU driver crash
    or watchdog kill), automatically promote `trying` into `bad`, clear `trying` & `choice`,
    and persist atomically.
    """
    target = Path(accel_path)
    fresh: Dict[str, Any] = {
        "version": 1,
        "key": hw_key,
        "choice": None,
        "bad": [],
        "trying": None,
        "ms": {},
        "updatedAt": int(time.time() * 1000),
    }

    if not target.exists():
        return fresh

    try:
        loaded = json.loads(target.read_text(encoding="utf-8"))
    except Exception:
        return fresh

    if not isinstance(loaded, dict) or loaded.get("key") != hw_key or not isinstance(loaded.get("bad"), list):
        return fresh

    state: Dict[str, Any] = {
        "version": int(loaded.get("version", 1)),
        "key": hw_key,
        "choice": loaded.get("choice"),
        "bad": [str(x) for x in loaded.get("bad", []) if x],
        "trying": loaded.get("trying"),
        "ms": loaded.get("ms") if isinstance(loaded.get("ms"), dict) else {},
        "updatedAt": int(loaded.get("updatedAt") or int(time.time() * 1000)),
    }

    trying_ep = state.get("trying")
    if trying_ep:
        trying_str = str(trying_ep)
        if trying_str not in state["bad"]:
            state["bad"].append(trying_str)
        state["trying"] = None
        state["choice"] = None
        save_accel_state(target, state)

    return state


# ---------------------------------------------------------------------------
# Numerical Parity & Benchmark Acceptance Gates
# ---------------------------------------------------------------------------

def tensors_are_close(gpu_out: np.ndarray, cpu_out: np.ndarray) -> bool:
    """
    Verify GPU output contains only finite values and matches CPU reference within
    relative L2 tolerance: `sum((gpu - cpu)^2) <= 0.001 * sum(cpu^2) + 1e-6 * size`.
    """
    g = np.asarray(gpu_out, dtype=np.float64)
    c = np.asarray(cpu_out, dtype=np.float64)
    if g.shape != c.shape:
        return False
    if g.size == 0:
        return True
    if not bool(np.all(np.isfinite(g))) or not bool(np.all(np.isfinite(c))):
        return False
    diff = g - c
    err_sq = float(np.sum(diff * diff))
    ref_sq = float(np.sum(c * c))
    return bool(err_sq <= 0.001 * ref_sq + 1e-6 * g.size)


def should_accept_gpu(open_ms: float, gpu_ms: float, cpu_ms: float, n_chunks: int = 40) -> bool:
    """
    Accept GPU execution provider only when total amortized cost (session open + `n_chunks`
    inference chunks) beats CPU by at least 20%: `open_ms + n_chunks * gpu_ms < 0.8 * n_chunks * cpu_ms`.
    """
    try:
        o = float(open_ms)
        g = float(gpu_ms)
        c = float(cpu_ms)
        k = int(n_chunks)
    except (TypeError, ValueError):
        return False
    if not (np.isfinite(o) and np.isfinite(g) and np.isfinite(c)):
        return False
    if o < 0.0 or g < 0.0 or c <= 0.0 or k <= 0:
        return False
    return bool((o + k * g) < (0.8 * k * c))
