#!/usr/bin/env python3
"""
Karamax — Native PyTorch CUDA Mel-Band RoFormer Vocal Separation Engine (MIT License).
Zero extra dependencies beyond torch, einops, librosa, and numpy.
Supports:
  - Vocal separation SOTA (MIT): model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt (SDR 11.43 dB)
Runs natively on NVIDIA CUDA (cuDNN / Flash / Efficient SDPA + BF16/FP16 autocast).
"""

import gc
import os
import urllib.request
from functools import partial
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import torch
import torch.nn.functional as F
from einops import pack, rearrange, reduce, repeat, unpack
from einops.layers.torch import Rearrange
from librosa import filters
from torch import Tensor, nn
from torch.nn import Module, ModuleList

try:
    from torch.nn.attention import SDPBackend, sdpa_kernel

    _INFERENCE_SDPA_BACKENDS = [
        SDPBackend.CUDNN_ATTENTION,
        SDPBackend.FLASH_ATTENTION,
        SDPBackend.EFFICIENT_ATTENTION,
        SDPBackend.MATH,
    ]
    _HAS_SDPA_KERNEL = True
except Exception:
    _INFERENCE_SDPA_BACKENDS = []
    _HAS_SDPA_KERNEL = False


ROFORMER_MODELS: Dict[str, Dict[str, Any]] = {
    "vocal_viperx_1143": {
        "filename": "model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
        "url": "https://huggingface.co/Eddycrack864/Music-Source-Separation-Training/resolve/main/model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
        "size_hint_mb": 961,
        "chunk_size": 352800,
        "overlap": 2,
        "target_stem": "vocals",
        "model_cfg": {
            "dim": 384,
            "depth": 12,
            "stereo": True,
            "num_stems": 1,
            "time_transformer_depth": 1,
            "freq_transformer_depth": 1,
            "num_bands": 60,
            "dim_head": 64,
            "heads": 8,
            "attn_dropout": 0.0,
            "ff_dropout": 0.0,
            "flash_attn": True,
            "dim_freqs_in": 1025,
            "sample_rate": 44100,
            "stft_n_fft": 2048,
            "stft_hop_length": 441,
            "stft_win_length": 2048,
            "stft_normalized": False,
            "mask_estimator_depth": 2,
        },
    },
}


def _exists(val: Any) -> bool:
    return val is not None


def _default(v: Any, d: Any) -> Any:
    return v if _exists(v) else d


def _pack_one(t: Tensor, pattern: str):
    return pack([t], pattern)


def _unpack_one(t: Tensor, ps: Any, pattern: str) -> Tensor:
    return unpack(t, ps, pattern)[0]


def _l2norm(t: Tensor) -> Tensor:
    return F.normalize(t, dim=-1, p=2)


class RotaryEmbedding(Module):
    """Exact state-dict compatible RotaryEmbedding matching lucidrains rotary-embedding-torch."""

    def __init__(self, dim: int, theta: float = 10000.0):
        super().__init__()
        freqs = 1.0 / (theta ** (torch.arange(0, dim, 2)[: (dim // 2)].float() / dim))
        self.freqs = nn.Parameter(freqs, requires_grad=False)
        self.register_buffer("dummy", torch.tensor(0), persistent=False)

    @staticmethod
    def _rotate_half(x: Tensor) -> Tensor:
        x = rearrange(x, "... (d r) -> ... d r", r=2)
        x1, x2 = x.unbind(dim=-1)
        x = torch.stack((-x2, x1), dim=-1)
        return rearrange(x, "... d r -> ... (d r)")

    def rotate_queries_or_keys(self, t: Tensor) -> Tensor:
        seq_len = t.shape[-2]
        device = t.device
        dtype = t.dtype
        seq = torch.arange(seq_len, device=device, dtype=self.freqs.dtype)
        freqs = torch.einsum("n,d->nd", seq, self.freqs.to(device))
        freqs = repeat(freqs, "n d -> n (d r)", r=2)
        cos = freqs.cos().to(dtype)
        sin = freqs.sin().to(dtype)
        return (t * cos) + (self._rotate_half(t) * sin)


class Attend(Module):
    """Fast PyTorch 2.x SDPA attention (cuDNN/Flash/Efficient on CUDA, math fallback on CPU)."""

    def __init__(self, dropout: float = 0.0, flash: bool = True, scale: Optional[float] = None):
        super().__init__()
        self.scale = scale
        self.dropout = dropout
        self.flash = flash

    def forward(self, q: Tensor, k: Tensor, v: Tensor) -> Tensor:
        if _exists(self.scale):
            default_scale = q.shape[-1] ** -0.5
            q = q * (self.scale / default_scale)

        if self.flash:
            if q.is_cuda and not self.training and _HAS_SDPA_KERNEL:
                with sdpa_kernel(_INFERENCE_SDPA_BACKENDS, set_priority=True):
                    return F.scaled_dot_product_attention(q, k, v)
            return F.scaled_dot_product_attention(q, k, v, dropout_p=self.dropout if self.training else 0.0)

        scale = _default(self.scale, q.shape[-1] ** -0.5)
        sim = torch.einsum("b h i d, b h j d -> b h i j", q, k) * scale
        attn = sim.softmax(dim=-1)
        return torch.einsum("b h i j, b h j d -> b h i d", attn, v)


class RMSNorm(Module):
    def __init__(self, dim: int):
        super().__init__()
        self.scale = dim**0.5
        self.gamma = nn.Parameter(torch.ones(dim))

    def forward(self, x: Tensor) -> Tensor:
        return F.normalize(x, dim=-1) * self.scale * self.gamma


class FeedForward(Module):
    def __init__(self, dim: int, mult: int = 4, dropout: float = 0.0):
        super().__init__()
        dim_inner = int(dim * mult)
        self.net = nn.Sequential(
            RMSNorm(dim),
            nn.Linear(dim, dim_inner),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(dim_inner, dim),
            nn.Dropout(dropout),
        )

    def forward(self, x: Tensor) -> Tensor:
        return self.net(x)


class Attention(Module):
    def __init__(
        self,
        dim: int,
        heads: int = 8,
        dim_head: int = 64,
        dropout: float = 0.0,
        rotary_embed: Optional[RotaryEmbedding] = None,
        flash: bool = True,
    ):
        super().__init__()
        self.heads = heads
        self.scale = dim_head**-0.5
        dim_inner = heads * dim_head
        self.rotary_embed = rotary_embed
        self.attend = Attend(flash=flash, dropout=dropout)
        self.norm = RMSNorm(dim)
        self.to_qkv = nn.Linear(dim, dim_inner * 3, bias=False)
        self.to_gates = nn.Linear(dim, heads)
        self.to_out = nn.Sequential(
            nn.Linear(dim_inner, dim, bias=False),
            nn.Dropout(dropout),
        )

    def forward(self, x: Tensor) -> Tensor:
        x = self.norm(x)
        q, k, v = rearrange(self.to_qkv(x), "b n (qkv h d) -> qkv b h n d", qkv=3, h=self.heads)
        if _exists(self.rotary_embed):
            q = self.rotary_embed.rotate_queries_or_keys(q)
            k = self.rotary_embed.rotate_queries_or_keys(k)
        out = self.attend(q, k, v)
        gates = self.to_gates(x)
        out = out * rearrange(gates, "b n h -> b h n 1").sigmoid()
        out = rearrange(out, "b h n d -> b n (h d)")
        return self.to_out(out)


class LinearAttention(Module):
    def __init__(
        self,
        *,
        dim: int,
        dim_head: int = 32,
        heads: int = 8,
        scale: float = 8.0,
        flash: bool = False,
        dropout: float = 0.0,
    ):
        super().__init__()
        dim_inner = dim_head * heads
        self.norm = RMSNorm(dim)
        self.to_qkv = nn.Sequential(
            nn.Linear(dim, dim_inner * 3, bias=False),
            Rearrange("b n (qkv h d) -> qkv b h d n", qkv=3, h=heads),
        )
        self.temperature = nn.Parameter(torch.ones(heads, 1, 1))
        self.attend = Attend(scale=scale, dropout=dropout, flash=flash)
        self.to_out = nn.Sequential(
            Rearrange("b h d n -> b n (h d)"),
            nn.Linear(dim_inner, dim, bias=False),
        )

    def forward(self, x: Tensor) -> Tensor:
        x = self.norm(x)
        q, k, v = self.to_qkv(x)
        q, k = _l2norm(q), _l2norm(k)
        q = q * self.temperature.exp()
        out = self.attend(q, k, v)
        return self.to_out(out)


class Transformer(Module):
    def __init__(
        self,
        *,
        dim: int,
        depth: int,
        dim_head: int = 64,
        heads: int = 8,
        attn_dropout: float = 0.0,
        ff_dropout: float = 0.0,
        ff_mult: int = 4,
        norm_output: bool = True,
        rotary_embed: Optional[RotaryEmbedding] = None,
        flash_attn: bool = True,
        linear_attn: bool = False,
    ):
        super().__init__()
        self.layers = ModuleList([])
        for _ in range(depth):
            if linear_attn:
                attn: Module = LinearAttention(
                    dim=dim, dim_head=dim_head, heads=heads, dropout=attn_dropout, flash=flash_attn
                )
            else:
                attn = Attention(
                    dim=dim,
                    dim_head=dim_head,
                    heads=heads,
                    dropout=attn_dropout,
                    rotary_embed=rotary_embed,
                    flash=flash_attn,
                )
            self.layers.append(ModuleList([attn, FeedForward(dim=dim, mult=ff_mult, dropout=ff_dropout)]))
        self.norm = RMSNorm(dim) if norm_output else nn.Identity()

    def forward(self, x: Tensor) -> Tensor:
        for attn, ff in self.layers:
            x = attn(x) + x
            x = ff(x) + x
        return self.norm(x)


class BandSplit(Module):
    def __init__(self, dim: int, dim_inputs: Tuple[int, ...]):
        super().__init__()
        self.dim_inputs = dim_inputs
        self.to_features = ModuleList([nn.Sequential(RMSNorm(dim_in), nn.Linear(dim_in, dim)) for dim_in in dim_inputs])

    def forward(self, x: Tensor) -> Tensor:
        xs = x.split(self.dim_inputs, dim=-1)
        outs = [to_feat(seg) for seg, to_feat in zip(xs, self.to_features)]
        return torch.stack(outs, dim=-2)


def _build_mlp(dim_in: int, dim_out: int, dim_hidden: Optional[int] = None, depth: int = 1) -> nn.Sequential:
    dh = _default(dim_hidden, dim_in)
    dims = (dim_in, *((dh,) * depth), dim_out)
    net: List[Module] = []
    for ind, (d0, d1) in enumerate(zip(dims[:-1], dims[1:])):
        net.append(nn.Linear(d0, d1))
        if ind != len(dims) - 2:
            net.append(nn.Tanh())
    return nn.Sequential(*net)


class MaskEstimator(Module):
    def __init__(self, dim: int, dim_inputs: Tuple[int, ...], depth: int, mlp_expansion_factor: int = 4):
        super().__init__()
        self.dim_inputs = dim_inputs
        dim_hidden = dim * mlp_expansion_factor
        self.to_freqs = ModuleList(
            [
                nn.Sequential(_build_mlp(dim, dim_in * 2, dim_hidden=dim_hidden, depth=depth), nn.GLU(dim=-1))
                for dim_in in dim_inputs
            ]
        )

    def forward(self, x: Tensor) -> Tensor:
        xs = x.unbind(dim=-2)
        outs = [mlp(band_feat) for band_feat, mlp in zip(xs, self.to_freqs)]
        return torch.cat(outs, dim=-1)


class MelBandRoformer(Module):
    """State-dict compatible Mel-Band RoFormer for inference (Vocal / De-Reverb)."""

    def __init__(
        self,
        dim: int,
        *,
        depth: int,
        stereo: bool = True,
        num_stems: int = 1,
        time_transformer_depth: int = 1,
        freq_transformer_depth: int = 1,
        linear_transformer_depth: int = 0,
        num_bands: int = 60,
        dim_head: int = 64,
        heads: int = 8,
        attn_dropout: float = 0.0,
        ff_dropout: float = 0.0,
        flash_attn: bool = True,
        dim_freqs_in: int = 1025,
        sample_rate: int = 44100,
        stft_n_fft: int = 2048,
        stft_hop_length: int = 441,
        stft_win_length: int = 2048,
        stft_normalized: bool = False,
        zero_dc: bool = True,
        mask_estimator_depth: int = 2,
        mlp_expansion_factor: int = 4,
        skip_connection: bool = False,
    ):
        super().__init__()
        self.stereo = stereo
        self.audio_channels = 2 if stereo else 1
        self.num_stems = num_stems
        self.skip_connection = skip_connection
        self.zero_dc = zero_dc

        self.layers = ModuleList([])
        transformer_kwargs = dict(
            dim=dim,
            heads=heads,
            dim_head=dim_head,
            attn_dropout=attn_dropout,
            ff_dropout=ff_dropout,
            flash_attn=flash_attn,
        )
        time_rotary_embed = RotaryEmbedding(dim=dim_head)
        freq_rotary_embed = RotaryEmbedding(dim=dim_head)

        for _ in range(depth):
            tran_modules: List[Module] = []
            if linear_transformer_depth > 0:
                tran_modules.append(
                    Transformer(depth=linear_transformer_depth, linear_attn=True, **transformer_kwargs)
                )
            tran_modules.append(
                Transformer(depth=time_transformer_depth, rotary_embed=time_rotary_embed, **transformer_kwargs)
            )
            tran_modules.append(
                Transformer(depth=freq_transformer_depth, rotary_embed=freq_rotary_embed, **transformer_kwargs)
            )
            self.layers.append(ModuleList(tran_modules))

        self.stft_window_fn = partial(torch.hann_window, stft_win_length)
        self.stft_kwargs = dict(
            n_fft=stft_n_fft,
            hop_length=stft_hop_length,
            win_length=stft_win_length,
            normalized=stft_normalized,
        )

        freqs = stft_n_fft // 2 + 1
        mel_filter_bank_np = filters.mel(sr=sample_rate, n_fft=stft_n_fft, n_mels=num_bands)
        mel_filter_bank = torch.from_numpy(mel_filter_bank_np)
        mel_filter_bank[0][0] = 1.0
        mel_filter_bank[-1, -1] = 1.0

        freqs_per_band = mel_filter_bank > 0
        assert freqs_per_band.any(dim=0).all(), "Mel filter bank must cover all STFT frequency bins"

        repeated_freq_indices = repeat(torch.arange(freqs), "f -> b f", b=num_bands)
        freq_indices = repeated_freq_indices[freqs_per_band]
        if stereo:
            freq_indices = repeat(freq_indices, "f -> f s", s=2)
            freq_indices = freq_indices * 2 + torch.arange(2)
            freq_indices = rearrange(freq_indices, "f s -> (f s)")

        self.register_buffer("freq_indices", freq_indices, persistent=False)
        self.register_buffer("freqs_per_band", freqs_per_band, persistent=False)

        num_freqs_per_band = reduce(freqs_per_band, "b f -> b", "sum")
        num_bands_per_freq = reduce(freqs_per_band, "b f -> f", "sum")
        self.register_buffer("num_freqs_per_band", num_freqs_per_band, persistent=False)
        self.register_buffer("num_bands_per_freq", num_bands_per_freq, persistent=False)

        freqs_per_bands_with_complex = tuple(2 * int(f) * self.audio_channels for f in num_freqs_per_band.tolist())
        self.band_split = BandSplit(dim=dim, dim_inputs=freqs_per_bands_with_complex)
        self.mask_estimators = ModuleList(
            [
                MaskEstimator(
                    dim=dim,
                    dim_inputs=freqs_per_bands_with_complex,
                    depth=mask_estimator_depth,
                    mlp_expansion_factor=mlp_expansion_factor,
                )
                for _ in range(num_stems)
            ]
        )

    def forward(self, raw_audio: Tensor) -> Tensor:
        device = raw_audio.device
        if raw_audio.ndim == 2:
            raw_audio = rearrange(raw_audio, "b t -> b 1 t")
        batch, channels, raw_audio_length = raw_audio.shape

        # Compute STFT in FP32 outside autocast for full phase precision
        raw_fp32 = raw_audio.float()
        raw_packed, packed_shape = _pack_one(raw_fp32, "* t")
        stft_window = self.stft_window_fn(device=device, dtype=torch.float32)
        stft_complex = torch.stft(raw_packed, **self.stft_kwargs, window=stft_window, return_complex=True)
        stft_repr = torch.view_as_real(stft_complex)
        stft_repr = _unpack_one(stft_repr, packed_shape, "* f t c")
        stft_repr = rearrange(stft_repr, "b s f t c -> b (f s) t c")

        batch_arange = torch.arange(batch, device=device)[..., None]
        x = stft_repr[batch_arange, self.freq_indices]
        x = rearrange(x, "b f t c -> b t (f c)")
        x = self.band_split(x)

        store: List[Optional[Tensor]] = [None] * len(self.layers)
        for i, transformer_block in enumerate(self.layers):
            if len(transformer_block) == 3:
                linear_tf, time_tf, freq_tf = transformer_block
                x, ft_ps = pack([x], "b * d")
                x = linear_tf(x)
                (x,) = unpack(x, ft_ps, "b * d")
            else:
                time_tf, freq_tf = transformer_block

            if self.skip_connection:
                for j in range(i):
                    if store[j] is not None:
                        x = x + store[j]

            x = rearrange(x, "b t f d -> b f t d")
            x, ps = pack([x], "* t d")
            x = time_tf(x)
            (x,) = unpack(x, ps, "* t d")

            x = rearrange(x, "b f t d -> b t f d")
            x, ps = pack([x], "* f d")
            x = freq_tf(x)
            (x,) = unpack(x, ps, "* f d")

            if self.skip_connection:
                store[i] = x

        masks = torch.stack([fn(x) for fn in self.mask_estimators], dim=1)
        masks = rearrange(masks, "b n t (f c) -> b n f t c", c=2).float()

        stft_c = torch.view_as_complex(rearrange(stft_repr.float(), "b f t c -> b 1 f t c").contiguous())
        masks_c = torch.view_as_complex(masks.contiguous()).type(stft_c.dtype)

        scatter_indices = repeat(self.freq_indices, "f -> b n f t", b=batch, n=self.num_stems, t=stft_c.shape[-1])
        stft_expanded = repeat(stft_c, "b 1 ... -> b n ...", n=self.num_stems)
        masks_summed = torch.zeros_like(stft_expanded).scatter_add_(2, scatter_indices, masks_c)
        denom = repeat(self.num_bands_per_freq.float(), "f -> (f r) 1", r=channels)
        masks_avg = masks_summed / denom.clamp(min=1e-8)

        masked_stft = stft_c * masks_avg
        masked_stft = rearrange(masked_stft, "b n (f s) t -> (b n s) f t", s=self.audio_channels)
        if self.zero_dc:
            masked_stft[:, 0] = 0.0

        recon = torch.istft(
            masked_stft,
            **self.stft_kwargs,
            window=stft_window,
            return_complex=False,
            length=raw_audio_length,
        )
        recon = rearrange(recon, "(b n s) t -> b n s t", b=batch, s=self.audio_channels, n=self.num_stems)
        if self.num_stems == 1:
            recon = rearrange(recon, "b 1 s t -> b s t")
        return recon


def resolve_roformer_checkpoint(
    project_root: Path,
    shared_models_root: Path,
    model_key: str,
    allow_download: bool = True,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    progress_pct: int = 8,
) -> Optional[Path]:
    """Locate cached Mel-Band RoFormer checkpoint or download with streaming progress."""
    spec = ROFORMER_MODELS[model_key]
    filename = str(spec["filename"])
    for cand in [
        project_root / "models" / filename,
        shared_models_root / "uvr_models" / filename,
        shared_models_root / "models" / filename,
    ]:
        if cand.exists() and cand.stat().st_size > 100_000_000:
            return cand

    if not allow_download:
        return None

    dest_dir = shared_models_root / "uvr_models"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / filename
    tmp_path = dest_dir / f"{filename}.tmp"
    size_mb = int(spec.get("size_hint_mb", 900))
    if progress_cb:
        progress_cb(progress_pct, f"Đang tải Mel-Band RoFormer {filename} (~{size_mb} MB — chỉ tải 1 lần)...")
    try:
        req = urllib.request.Request(str(spec["url"]), headers={"User-Agent": "KaraStudioAI/1.0"})
        downloaded = 0
        last_pct_report = -10
        with urllib.request.urlopen(req, timeout=300) as resp, open(tmp_path, "wb") as out_f:
            total = int(resp.headers.get("Content-Length") or (size_mb * 1024 * 1024))
            while True:
                buf = resp.read(1024 * 1024)
                if not buf:
                    break
                out_f.write(buf)
                downloaded += len(buf)
                dl_pct = int(min(100, (downloaded * 100) / max(1, total)))
                if progress_cb and dl_pct >= last_pct_report + 10:
                    last_pct_report = dl_pct
                    progress_cb(
                        progress_pct,
                        f"Đang tải {filename}: {downloaded // (1024 * 1024)}/{max(1, total // (1024 * 1024))} MB ({dl_pct}%)...",
                    )
        if tmp_path.stat().st_size > 100_000_000:
            tmp_path.replace(dest_path)
            return dest_path
    except Exception:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
    return None


def _build_fade_window(chunk_size: int, fade_size: int) -> np.ndarray:
    win = np.ones(chunk_size, dtype=np.float32)
    if fade_size > 0 and fade_size * 2 < chunk_size:
        ramp = np.linspace(0.0, 1.0, fade_size, dtype=np.float32)
        win[:fade_size] = ramp
        win[-fade_size:] = ramp[::-1]
    return win


def unload_roformer_cache(model_cache: Optional[Dict[str, Any]]) -> None:
    if not model_cache:
        return
    keys = list(model_cache.keys())
    for k in keys:
        m = model_cache.pop(k, None)
        if m is not None and hasattr(m, "to"):
            try:
                m.to("cpu")
            except Exception:
                pass
        del m
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def run_mel_band_roformer_inference(
    audio_2ch: np.ndarray,
    ckpt_path: Path,
    model_key: str,
    pct_start: int = 15,
    pct_end: int = 60,
    stage_label: str = "Mel-Band RoFormer",
    progress_cb: Optional[Callable[[int, str], None]] = None,
    device_override: Optional[str] = None,
    model_cache: Optional[Dict[str, Any]] = None,
    max_cached_models: int = 2,
) -> Tuple[np.ndarray, str]:
    """
    Run overlap-add Mel-Band RoFormer inference on stereo 44.1kHz float32 audio (shape [2, N]).
    Uses BF16/FP16 autocast on CUDA for ~20x faster throughput than CPU ONNX.
    """
    spec = ROFORMER_MODELS[model_key]
    model_cfg = dict(spec["model_cfg"])
    chunk_size = int(spec.get("chunk_size", 352800))
    overlap = max(2, int(spec.get("overlap", 2)))
    step = chunk_size // overlap
    fade_size = chunk_size // 10

    use_cuda = (device_override == "cuda") or (device_override is None and torch.cuda.is_available())
    device = torch.device("cuda" if use_cuda else "cpu")
    device_tag = "cuda" if use_cuda else "cpu"
    if use_cuda:
        try:
            torch.backends.cuda.matmul.allow_tf32 = True
            torch.backends.cudnn.allow_tf32 = True
            torch.backends.cudnn.benchmark = True
        except Exception:
            pass

    cache_key = f"{model_key}:{device_tag}:{str(ckpt_path)}"
    model: Optional[MelBandRoformer] = None
    from_cache = False

    if model_cache is not None and cache_key in model_cache:
        model = model_cache[cache_key]
        from_cache = True
        if progress_cb:
            progress_cb(pct_start, f"Đang dùng lại {stage_label} đã nạp ({device_tag.upper()})...")
    else:
        if progress_cb:
            progress_cb(pct_start, f"Đang nạp {stage_label} ({device_tag.upper()})...")

        model = MelBandRoformer(**model_cfg)
        try:
            raw_state = torch.load(str(ckpt_path), map_location="cpu", weights_only=True, mmap=True)
        except TypeError:
            raw_state = torch.load(str(ckpt_path), map_location="cpu", weights_only=True)
        if isinstance(raw_state, dict):
            if "state_dict" in raw_state:
                state_dict = raw_state["state_dict"]
            elif "model" in raw_state:
                state_dict = raw_state["model"]
            else:
                state_dict = raw_state
        else:
            del raw_state
            raise RuntimeError(f"Unsupported checkpoint payload in {ckpt_path.name}")

        cleaned_state: Dict[str, Tensor] = {}
        for k, v in state_dict.items():
            nk = k[7:] if k.startswith("module.") else k
            cleaned_state[nk] = v

        missing, _unexpected = model.load_state_dict(cleaned_state, strict=False)
        del raw_state, state_dict, cleaned_state
        real_missing = [k for k in missing if not k.endswith(".dummy") and "rotary_embed" not in k]
        if real_missing:
            del model
            raise RuntimeError(
                f"MelBandRoformer state_dict mismatch ({len(real_missing)} missing keys, e.g. {real_missing[:3]})"
            )

        model.to(device)
        model.eval()
        if model_cache is not None:
            while len(model_cache) >= max(1, int(max_cached_models)):
                oldest_key = next(iter(model_cache))
                old_m = model_cache.pop(oldest_key)
                if hasattr(old_m, "to"):
                    try:
                        old_m.to("cpu")
                    except Exception:
                        pass
                del old_m
                if use_cuda:
                    torch.cuda.empty_cache()
            model_cache[cache_key] = model
            from_cache = True

    try:
        audio = np.asarray(audio_2ch, dtype=np.float32)
        if audio.ndim == 1:
            audio = np.stack([audio, audio], axis=0)
        elif audio.shape[0] != 2:
            audio = audio[:2]
        total_len = audio.shape[1]

        border = max(0, chunk_size - step)
        if total_len > 2 * border and border > 0:
            padded = np.pad(audio, ((0, 0), (border, border)), mode="reflect")
        else:
            border = 0
            padded = audio

        pad_len = padded.shape[1]
        window = _build_fade_window(chunk_size, fade_size)

        starts = list(range(0, max(1, pad_len), step))
        filtered_starts: List[int] = []
        for st in starts:
            filtered_starts.append(st)
            if st + chunk_size >= pad_len:
                break

        n_chunks = max(1, len(filtered_starts))
        amp_dtype = torch.bfloat16 if (use_cuda and torch.cuda.is_bf16_supported()) else torch.float16

        # Choose safe CUDA batch size from GPU VRAM (eliminates per-chunk kernel launch & sync stalls)
        batch_size = 1
        if use_cuda:
            env_bs = os.environ.get("KARAMAX_ROFORMER_BATCH", "").strip()
            if env_bs.isdigit() and int(env_bs) >= 1:
                batch_size = min(8, int(env_bs))
            else:
                try:
                    vram_gb = torch.cuda.get_device_properties(device).total_memory / (1024 ** 3)
                    batch_size = 2 if vram_gb >= 6.0 else 1
                except Exception:
                    batch_size = 2

        # Keep overlap-add accumulator on GPU so we only copy CPU->GPU inputs & 1 final GPU->CPU result
        acc_device = device if (use_cuda and pad_len <= 44100 * 1800) else torch.device("cpu")
        result_t = torch.zeros((2, pad_len), dtype=torch.float32, device=acc_device)
        counter_t = torch.zeros((1, pad_len), dtype=torch.float32, device=acc_device)
        win_full_t = torch.from_numpy(window).to(acc_device)

        def _make_seg(st_idx: int) -> Tuple[np.ndarray, int, int]:
            en_idx = min(st_idx + chunk_size, pad_len)
            s = padded[:, st_idx:en_idx]
            s_len = s.shape[1]
            if s_len < chunk_size:
                s = np.pad(s, ((0, 0), (0, chunk_size - s_len)), mode="reflect" if s_len > 32 else "constant")
            return s, en_idx, s_len

        def _accumulate(st_idx: int, en_idx: int, s_len: int, pred_2ch: Tensor) -> None:
            p = pred_2ch[:, :s_len].float()
            if p.device != acc_device:
                p = p.to(acc_device)
            if st_idx == 0 or en_idx >= pad_len or s_len != chunk_size:
                w = win_full_t[:s_len].clone()
                if st_idx == 0:
                    w[: min(fade_size, s_len)] = 1.0
                if en_idx >= pad_len:
                    w[max(0, s_len - fade_size) :] = 1.0
            else:
                w = win_full_t
            result_t[:, st_idx:en_idx].add_(p * w.unsqueeze(0))
            counter_t[:, st_idx:en_idx].add_(w.unsqueeze(0))

        with torch.inference_mode():
            pos_i = 0
            while pos_i < n_chunks:
                cur_starts = filtered_starts[pos_i : pos_i + batch_size]
                items = [_make_seg(s) for s in cur_starts]
                batch_np = np.stack([it[0] for it in items], axis=0)
                inp = torch.from_numpy(batch_np)
                if use_cuda:
                    inp = inp.pin_memory().to(device, non_blocking=True)
                try:
                    if use_cuda:
                        with torch.amp.autocast("cuda", dtype=amp_dtype):
                            preds = model(inp)
                    else:
                        preds = model(inp)
                except RuntimeError as oom_err:
                    if use_cuda and batch_size > 1 and "out of memory" in str(oom_err).lower():
                        del inp
                        torch.cuda.empty_cache()
                        batch_size = 1
                        continue
                    raise

                for b_idx, st_idx in enumerate(cur_starts):
                    _, en_idx, s_len = items[b_idx]
                    _accumulate(st_idx, en_idx, s_len, preds[b_idx])

                pos_i += len(cur_starts)
                if progress_cb and (pos_i == len(cur_starts) or pos_i >= n_chunks or (pos_i % max(2, batch_size)) == 0):
                    pct = pct_start + int((pos_i / n_chunks) * max(1, pct_end - pct_start))
                    progress_cb(pct, f"{stage_label} ({device_tag.upper()}): {pos_i}/{n_chunks}...")

        out_t = (result_t / counter_t.clamp_min_(1e-6)).clamp_(-1.0, 1.0)
        if border > 0:
            out_t = out_t[:, border : border + total_len]
        else:
            out_t = out_t[:, :total_len]
        out = out_t.cpu().numpy().astype(np.float32, copy=False)
        del result_t, counter_t, win_full_t, out_t
        return out, device_tag
    finally:
        if not from_cache and model is not None:
            del model
            gc.collect()
            if use_cuda:
                torch.cuda.empty_cache()
