"""Motor de Visão Computacional e Análise de Thumbnails — Thumb Lab.

Módulos:
1. Visão Computacional Pura (Pillow + NumPy): CIELAB, Delta-E,
   paleta dominante, saliência/heatmap, sobrevivência 168x94, contraste WCAG
   em Dark Mode (#0f0f0f) e sinergia Título x Capa.
2. Módulo 1 — Feed Scan & Visual Gap do Tema (`run_feed_scan`).
3. Módulo 3 — Auditor A/B/C + Heatmap + Sobrevivência 168px (`run_audit`).
4. Módulo 4 — Autópsia Visual do Canal (`run_channel_autopsy`).
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import hashlib
import io
import json
import math
import re
import sqlite3
import sys
import threading
import time
import unicodedata
from collections import Counter
from importlib.util import module_from_spec, spec_from_file_location
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# The dashboard loads this file by spec, not via sys.path or a package import.
_runtime_spec = spec_from_file_location("_genie_studio_worker_runtime", Path(__file__).with_name("_worker_runtime.py"))
if _runtime_spec is None or _runtime_spec.loader is None:
    raise ImportError("Genie Studio worker runtime was not found.")
_runtime = module_from_spec(_runtime_spec)
_runtime_spec.loader.exec_module(_runtime)
_workspace: Optional[Path] = None
_key_reader: Optional[Callable[[], str]] = None


def configure_workspace(path: Path) -> None:
    """Bind this module instance to a backend-authorized state directory before use."""
    global _workspace
    root = _runtime.workspace_path("_ideas", workspace=path).parent
    _runtime.workspace_path("_analytics", workspace=root)
    _workspace = root


def configure_key_reader(reader: Optional[Callable[[], str]]) -> None:
    """Configure this instance's scoped YouTube Data API key reader (no ambient fallback)."""
    global _key_reader
    if reader is not None and not callable(reader):
        raise TypeError("YouTube API key reader must be callable or None.")
    _key_reader = reader


def _state_path(relative: str, override: Optional[Path] = None) -> Path:
    return _runtime.workspace_path(relative, override, workspace=_workspace)


MAX_SCANS = 20
SCAN_CACHE_TTL_SECONDS = 12 * 3600  # 12 horas
MAX_UPLOAD_BYTES = 6 * 1024 * 1024  # 6 MiB
MAX_IMAGE_PIXELS = 16_000_000
SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,120}$")
SAFE_SCAN_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")

ALLOWED_FORMATS = {
    "PNG": ("png", "image/png"),
    "JPEG": ("jpg", "image/jpeg"),
    "WEBP": ("webp", "image/webp"),
    "AVIF": ("avif", "image/avif"),
}

STOPWORDS = {
    "a", "o", "as", "os", "um", "uma", "de", "do", "da", "dos", "das", "em", "no", "na",
    "nos", "nas", "por", "para", "pra", "com", "sem", "sobre", "que", "quem", "qual",
    "como", "quando", "onde", "porque", "se", "mas", "mais", "menos", "muito", "todo",
    "toda", "voce", "seu", "sua", "esse", "essa", "este", "esta", "isso", "nao", "sim",
    "ja", "ainda", "sempre", "nunca", "tambem", "apenas", "ser", "estar", "ter", "fazer",
    "vai", "pode", "the", "and", "for", "that", "this", "with", "from", "your", "you",
    "are", "not", "but", "what", "why", "how",
}


# =============================================================================
# Utilitários seguros (chaves, escrita atômica, SQLite Windows-safe)
# =============================================================================

def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def clamp(val: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, float(val)))


def load_youtube_api_key() -> str:
    if _key_reader is not None:
        try:
            return (_key_reader() or "").strip()
        except Exception:
            raise RuntimeError("Could not read the configured YouTube API key.") from None
    return _runtime.youtube_api_key() if _workspace is None else ""


def sanitize_secrets(text: str, secrets: Sequence[str] = ()) -> str:
    out = str(text or "")
    for secret in secrets:
        if secret and len(secret) >= 8:
            out = out.replace(secret, "[REDACTED]")
    return re.sub(r"([?&]key=)[^&\s\"']+", r"\1[REDACTED]", out, flags=re.I)


def normalize_text(text: str) -> str:
    s = unicodedata.normalize("NFD", str(text or "").lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def tokenize_significant(text: str, min_len: int = 4) -> List[str]:
    return [w for w in normalize_text(text).split() if len(w) >= min_len and w not in STOPWORDS and not w.isdigit()]


class ThumbLabCache:
    """Cache SQLite com fechamento explícito de conexões (seguro no Windows)."""

    def __init__(self, db_path: Optional[Path] = None) -> None:
        self.db_path = _runtime.sqlite_path("_ideas/thumb_lab_cache.sqlite", db_path, workspace=_workspace)
        self._lock = threading.Lock()
        self._init_db()

    def _init_db(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            conn = sqlite3.connect(str(self.db_path), timeout=10.0)
            try:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS cache (
                        cache_key TEXT PRIMARY KEY,
                        kind TEXT,
                        mtime REAL,
                        payload TEXT,
                        created_at REAL
                    )
                    """
                )
                conn.commit()
            finally:
                conn.close()

    def get_ttl(
        self,
        cache_key: str,
        *,
        ttl_seconds: int = SCAN_CACHE_TTL_SECONDS,
        force_refresh: bool = False,
        now_ts: Optional[float] = None,
    ) -> Optional[Any]:
        if force_refresh:
            return None
        ts = time.time() if now_ts is None else now_ts
        with self._lock:
            conn = sqlite3.connect(str(self.db_path), timeout=10.0)
            try:
                row = conn.execute(
                    "SELECT payload, created_at FROM cache WHERE cache_key = ?",
                    (cache_key,),
                ).fetchone()
            finally:
                conn.close()
        if not row:
            return None
        payload_str, created_at = row
        if (ts - float(created_at)) > ttl_seconds:
            return None
        try:
            return json.loads(payload_str)
        except json.JSONDecodeError:
            return None

    def get_by_mtime(self, cache_key: str, expected_mtime: float, *, force_refresh: bool = False) -> Optional[Any]:
        if force_refresh:
            return None
        with self._lock:
            conn = sqlite3.connect(str(self.db_path), timeout=10.0)
            try:
                row = conn.execute(
                    "SELECT payload, mtime FROM cache WHERE cache_key = ?",
                    (cache_key,),
                ).fetchone()
            finally:
                conn.close()
        if not row:
            return None
        payload_str, stored_mtime = row
        if stored_mtime is None or abs(float(stored_mtime) - float(expected_mtime)) > 1e-3:
            return None
        try:
            return json.loads(payload_str)
        except json.JSONDecodeError:
            return None

    def set(
        self,
        cache_key: str,
        kind: str,
        payload: Any,
        *,
        mtime: Optional[float] = None,
        now_ts: Optional[float] = None,
    ) -> None:
        ts = time.time() if now_ts is None else now_ts
        payload_str = json.dumps(payload, ensure_ascii=False)
        with self._lock:
            conn = sqlite3.connect(str(self.db_path), timeout=10.0)
            try:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO cache (cache_key, kind, mtime, payload, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (cache_key, kind, mtime, payload_str, ts),
                )
                conn.commit()
            finally:
                conn.close()


# =============================================================================
# 1. Visão Computacional Pura (Pillow + NumPy)
# =============================================================================

def srgb_to_lab(rgb_arr: np.ndarray) -> np.ndarray:
    """Converte array RGB [0..255] (H, W, 3) para CIELAB (D65) em numpy."""
    rgb = np.asarray(rgb_arr, dtype=np.float32) / 255.0
    rgb = np.clip(rgb, 0.0, 1.0)
    mask = rgb > 0.04045
    lin = np.where(mask, np.power((rgb + 0.055) / 1.055, 2.4), rgb / 12.92)

    # sRGB -> XYZ (D65)
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
    x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
    y = (0.2126729 * r + 0.7151522 * g + 0.0721750 * b) / 1.00000
    z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883

    eps = 0.008856
    kappa = 903.3

    def f(t: np.ndarray) -> np.ndarray:
        return np.where(t > eps, np.cbrt(np.maximum(t, 0.0)), (kappa * t + 16.0) / 116.0)

    fx, fy, fz = f(x), f(y), f(z)
    L = 116.0 * fy - 16.0
    a = 500.0 * (fx - fy)
    b_ch = 200.0 * (fy - fz)
    return np.stack([L, a, b_ch], axis=-1)


def delta_e_cie76(lab1: Sequence[float], lab2: Sequence[float]) -> float:
    """Distância perceptual Delta-E (CIE76) entre duas cores CIELAB."""
    dL = float(lab1[0]) - float(lab2[0])
    da = float(lab1[1]) - float(lab2[1])
    db = float(lab1[2]) - float(lab2[2])
    return round(math.sqrt(dL * dL + da * da + db * db), 2)


def extract_dominant_colors(img: Image.Image, n_colors: int = 4) -> List[str]:
    """Extrai 3-4 cores dominantes em hex via quantização Pillow (120x68, 6 cores)."""
    small = img.convert("RGB").resize((120, 68), Image.Resampling.BILINEAR)
    quant = small.quantize(colors=6, method=Image.Quantize.MEDIANCUT)
    palette = quant.getpalette() or []
    counts = Counter(np.asarray(quant).ravel().tolist())
    hex_colors: List[str] = []
    for idx, _ in counts.most_common(6):
        base = idx * 3
        if base + 2 >= len(palette):
            continue
        r, g, b = palette[base], palette[base + 1], palette[base + 2]
        hx = f"#{r:02x}{g:02x}{b:02x}"
        if hx not in hex_colors:
            hex_colors.append(hx)
        if len(hex_colors) >= n_colors:
            break
    return hex_colors


def _relative_luminance_wcag(rgb_0_255: np.ndarray) -> float:
    rgb = np.clip(np.asarray(rgb_0_255, dtype=np.float32) / 255.0, 0.0, 1.0)
    lin = np.where(rgb <= 0.03928, rgb / 12.92, np.power((rgb + 0.055) / 1.055, 2.4))
    lums = 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]
    return float(np.mean(lums))


def compute_border_dark_mode_contrast(rgb_arr: np.ndarray) -> float:
    """Contraste WCAG entre faixa de borda de 5% da imagem e o fundo Dark Mode (#0f0f0f)."""
    h, w, _ = rgb_arr.shape
    bh = max(1, int(round(h * 0.05)))
    bw = max(1, int(round(w * 0.05)))
    border_pixels = np.concatenate(
        [
            rgb_arr[:bh, :, :].reshape(-1, 3),
            rgb_arr[-bh:, :, :].reshape(-1, 3),
            rgb_arr[:, :bw, :].reshape(-1, 3),
            rgb_arr[:, -bw:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    l_border = _relative_luminance_wcag(border_pixels)
    l_dark = _relative_luminance_wcag(np.array([[15.0, 15.0, 15.0]], dtype=np.float32))
    hi = max(l_border, l_dark)
    lo = min(l_border, l_dark)
    return round((hi + 0.05) / (lo + 0.05), 2)


def analyze_image_metrics(img: Image.Image) -> Dict[str, Any]:
    """Calcula métricas visuais fundamentais em 320x180."""
    rgb_img = img.convert("RGB")
    resized = rgb_img.resize((320, 180), Image.Resampling.BILINEAR)
    arr = np.asarray(resized, dtype=np.float32)

    lab = srgb_to_lab(arr)
    lab_mean = [
        round(float(np.mean(lab[..., 0])), 2),
        round(float(np.mean(lab[..., 1])), 2),
        round(float(np.mean(lab[..., 2])), 2),
    ]
    luma = 0.2126 * arr[..., 0] + 0.7152 * arr[..., 1] + 0.0722 * arr[..., 2]
    mean_luma = round(float(np.mean(luma)), 2)
    contrast_std = round(float(np.std(luma)), 2)

    max_c = np.max(arr, axis=-1)
    min_c = np.min(arr, axis=-1)
    sat = np.where(max_c > 1e-5, (max_c - min_c) / np.maximum(max_c, 1e-5), 0.0)
    mean_saturation = round(float(np.mean(sat)), 3)

    if mean_luma < 85.0:
        brightness_bucket = "escuro"
    elif mean_luma <= 155.0:
        brightness_bucket = "medio"
    else:
        brightness_bucket = "claro"

    dominant_colors = extract_dominant_colors(rgb_img, n_colors=4)
    dark_mode_border_contrast = compute_border_dark_mode_contrast(arr)

    return {
        "mean_luma": mean_luma,
        "contrast_std": contrast_std,
        "mean_saturation": mean_saturation,
        "brightness_bucket": brightness_bucket,
        "lab_mean": lab_mean,
        "dominant_colors": dominant_colors,
        "dark_mode_border_contrast": dark_mode_border_contrast,
    }


def _apply_warm_lut(sal_0_1: np.ndarray) -> np.ndarray:
    """Mapeia saliência [0,1] para paleta quente RGB (azul escuro -> ciano -> amarelo -> vermelho)."""
    s = np.clip(sal_0_1, 0.0, 1.0)
    r = np.clip((s - 0.35) * 2.2, 0.0, 1.0)
    g = np.where(s < 0.55, np.clip(s * 1.9, 0.0, 1.0), np.clip((1.0 - s) * 2.1, 0.0, 1.0))
    b = np.clip((0.55 - s) * 2.0, 0.0, 1.0)
    return np.stack([r, g, b], axis=-1) * 255.0


def _image_to_data_url(img: Image.Image, fmt: str = "JPEG", quality: int = 84) -> str:
    buf = io.BytesIO()
    if fmt.upper() == "PNG":
        img.save(buf, format="PNG", optimize=True)
        mime = "image/png"
    else:
        img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
        mime = "image/jpeg"
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:{mime};base64,{b64}"


def _gaussian_blur_2d(arr: np.ndarray, sigma: float) -> np.ndarray:
    """Desfoque gaussiano 2D puro via Pillow mode='L' com normalização (sem dependência de scipy)."""
    a = np.asarray(arr, dtype=np.float32)
    lo = float(np.min(a))
    hi = float(np.max(a))
    if hi - lo < 1e-6 or sigma <= 0.0:
        return a.copy()
    scaled = np.clip((a - lo) / (hi - lo) * 255.0, 0.0, 255.0).astype(np.uint8)
    blurred = Image.fromarray(scaled, mode="L").filter(ImageFilter.GaussianBlur(radius=float(sigma)))
    out = np.asarray(blurred, dtype=np.float32) / 255.0 * (hi - lo) + lo
    return out.astype(np.float32)


def _sobel_magnitude(arr: np.ndarray) -> np.ndarray:
    """Magnitude Sobel 3x3 vetorizada em numpy (sem dependência de scipy)."""
    a = np.asarray(arr, dtype=np.float32)
    p = np.pad(a, ((1, 1), (1, 1)), mode="edge")
    gx = (
        -p[:-2, :-2] + p[:-2, 2:]
        - 2.0 * p[1:-1, :-2] + 2.0 * p[1:-1, 2:]
        - p[2:, :-2] + p[2:, 2:]
    )
    gy = (
        -p[:-2, :-2] - 2.0 * p[:-2, 1:-1] - p[:-2, 2:]
        + p[2:, :-2] + 2.0 * p[2:, 1:-1] + p[2:, 2:]
    )
    return np.hypot(gx, gy).astype(np.float32)


def compute_saliency_map(
    img: Image.Image,
    asset_id: str,
    *,
    assets_dir: Optional[Path] = None,
    save_asset: bool = True,
) -> Dict[str, Any]:
    """Calcula mapa de saliência 320x180, energia na zona do timestamp e gera heatmap 640x360."""
    rgb_img = img.convert("RGB")
    small = rgb_img.resize((320, 180), Image.Resampling.BILINEAR)
    arr = np.asarray(small, dtype=np.float32)
    lab = srgb_to_lab(arr)
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]

    lum_local = np.abs(L - _gaussian_blur_2d(L, sigma=9.0)) + 0.5 * np.abs(L - _gaussian_blur_2d(L, sigma=3.0))
    chroma_standout = np.sqrt((a - np.mean(a)) ** 2 + (b - np.mean(b)) ** 2)
    edges = _sobel_magnitude(L)

    def norm01(x: np.ndarray) -> np.ndarray:
        lo, hi = float(np.min(x)), float(np.max(x))
        if hi - lo < 1e-6:
            return np.zeros_like(x, dtype=np.float32)
        return ((x - lo) / (hi - lo)).astype(np.float32)

    sal = 0.45 * norm01(lum_local) + 0.30 * norm01(chroma_standout) + 0.25 * norm01(edges)
    sal = norm01(_gaussian_blur_2d(sal, sigma=2.2))

    h, w = sal.shape
    x0 = int(round(w * 0.78))
    y0 = int(round(h * 0.75))
    total_energy = float(np.sum(sal))
    ts_energy = float(np.sum(sal[y0:, x0:]))
    timestamp_saliency_pct = round((ts_energy / total_energy) * 100.0, 1) if total_energy > 1e-6 else 0.0

    # Render heatmap 640x360
    base_640 = rgb_img.resize((640, 360), Image.Resampling.LANCZOS)
    sal_pil = Image.fromarray(np.uint8(np.clip(sal * 255.0, 0, 255)), mode="L").resize((640, 360), Image.Resampling.BILINEAR)
    sal_640 = np.asarray(sal_pil, dtype=np.float32) / 255.0
    lut_rgb = _apply_warm_lut(sal_640)
    base_arr = np.asarray(base_640, dtype=np.float32)
    alpha = (0.48 * np.clip(sal_640 * 1.15, 0.12, 1.0))[..., None]
    blended = np.clip(base_arr * (1.0 - alpha) + lut_rgb * alpha, 0, 255).astype(np.uint8)
    hm_img = Image.fromarray(blended, mode="RGB").convert("RGBA")

    # Retângulo semi-transparente na zona do timestamp (canto inferior direito)
    overlay = Image.new("RGBA", hm_img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    rx0, ry0 = int(640 * 0.78), int(360 * 0.75)
    draw.rectangle([rx0, ry0, 636, 356], fill=(15, 15, 15, 130), outline=(255, 200, 60, 220), width=2)
    hm_final = Image.alpha_composite(hm_img, overlay).convert("RGB")

    hm_filename = f"hm-{asset_id}.jpg"
    if save_asset:
        target = _resolve_asset_path(hm_filename, assets_dir)
        if target is None:
            raise ValueError("Nome de asset inválido.")
        with io.BytesIO() as output:
            hm_final.save(output, format="JPEG", quality=84, optimize=True)
            _runtime.atomic_bytes(target, output.getvalue())

    return {
        "timestamp_saliency_pct": timestamp_saliency_pct,
        "heatmap_asset": hm_filename,
        "heatmap_data_url": _image_to_data_url(hm_final, fmt="JPEG", quality=84),
    }


def compute_survival_168(
    img: Image.Image,
    asset_id: str,
    *,
    assets_dir: Optional[Path] = None,
    save_asset: bool = True,
) -> Dict[str, Any]:
    """Mede sobrevivência visual em 168x94 (Sugeridos) e gera preview PNG."""
    small = img.convert("RGB").resize((168, 94), Image.Resampling.LANCZOS)
    arr = np.asarray(small, dtype=np.float32)
    luma = 0.2126 * arr[..., 0] + 0.7152 * arr[..., 1] + 0.0722 * arr[..., 2]

    mean_luma = float(np.mean(luma))
    p90 = float(np.percentile(luma, 90))
    p10 = float(np.percentile(luma, 10))
    p90_p10 = round(p90 - p10, 2)

    smooth = _gaussian_blur_2d(luma, sigma=1.2)
    macro_edge = round(float(np.mean(_sobel_magnitude(smooth))), 2)
    hf_noise = round(float(np.mean(np.abs(luma - _gaussian_blur_2d(luma, sigma=1.0)))), 2)

    # Separação figura-fundo + silhueta macro
    sep_score = clamp((p90_p10 / 165.0) * 55.0, 0.0, 55.0)
    sil_score = clamp((macro_edge / 55.0) * 35.0, 0.0, 35.0)
    balance_score = 10.0 if 60.0 <= mean_luma <= 195.0 else (5.0 if 45.0 <= mean_luma <= 215.0 else 0.0)

    penalty = 0.0
    if mean_luma < 45.0 and p90_p10 < 95.0:
        penalty += 30.0
    if hf_noise > 22.0:
        penalty += min(25.0, (hf_noise - 22.0) * 1.4)

    survival_score = round(clamp(sep_score + sil_score + balance_score - penalty, 0.0, 100.0), 1)

    p168_filename = f"p168-{asset_id}.png"
    if save_asset:
        target = _resolve_asset_path(p168_filename, assets_dir)
        if target is None:
            raise ValueError("Nome de asset inválido.")
        with io.BytesIO() as output:
            small.save(output, format="PNG", optimize=True)
            _runtime.atomic_bytes(target, output.getvalue())

    return {
        "survival_168_score": survival_score,
        "p90_p10": p90_p10,
        "macro_edge": macro_edge,
        "hf_noise": hf_noise,
        "preview_168_asset": p168_filename,
        "preview_168_data_url": _image_to_data_url(small, fmt="PNG"),
    }


def analyze_title_thumb_synergy(title: str, overlay_text: str) -> Dict[str, Any]:
    """Analisa sinergia Título x Texto da Capa (corte em 52 chars, 0-3 palavras, zero repetição)."""
    t_clean = str(title or "").strip()
    o_clean = str(overlay_text or "").strip()
    title_chars = len(t_clean)
    title_truncated_suggested = title_chars > 52
    overlay_words = len([w for w in o_clean.split() if w])

    title_toks = set(tokenize_significant(t_clean, min_len=4))
    overlay_toks = set(tokenize_significant(o_clean, min_len=4))
    repeated_words = sorted(title_toks & overlay_toks)

    score = 100.0
    if title_chars == 0:
        score -= 35.0
    elif title_chars > 65:
        score -= 22.0
    elif title_chars > 52:
        score -= 12.0

    if overlay_words == 4:
        score -= 8.0
    elif overlay_words == 5:
        score -= 18.0
    elif overlay_words >= 6:
        score -= 30.0

    score -= min(35.0, len(repeated_words) * 15.0)
    return {
        "title_chars": title_chars,
        "title_truncated_suggested": title_truncated_suggested,
        "overlay_words": overlay_words,
        "repeated_words": repeated_words,
        "synergy_score": round(clamp(score, 0.0, 100.0), 1),
    }


# =============================================================================
# Helpers de persistência, upload e assets seguros
# =============================================================================

def load_scans(scans_path: Optional[Path] = None) -> List[Dict[str, Any]]:
    scans_path = _state_path("_ideas/thumb_lab_scans.json", scans_path)
    if not scans_path.exists():
        return []
    try:
        data = json.loads(scans_path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_scans(scans: List[Dict[str, Any]], scans_path: Optional[Path] = None) -> None:
    _runtime.atomic_json(_state_path("_ideas/thumb_lab_scans.json", scans_path), scans[:MAX_SCANS])


def delete_scan(scan_id: str, scans_path: Optional[Path] = None) -> bool:
    if not SAFE_SCAN_ID_RE.fullmatch(str(scan_id or "")):
        return False
    scans = load_scans(scans_path)
    new_scans = [s for s in scans if s.get("id") != scan_id]
    if len(new_scans) == len(scans):
        return False
    save_scans(new_scans, scans_path)
    return True


def _resolve_asset_path(filename: str, assets_dir: Optional[Path] = None) -> Optional[Path]:
    if not SAFE_FILENAME_RE.fullmatch(str(filename or "")) or filename in {".", ".."}:
        return None
    root = _state_path("_ideas/thumb_lab_assets", assets_dir)
    target = root / filename
    if target.resolve() != target:
        return None
    return target


def _decode_image(content: bytes) -> Tuple[Image.Image, str]:
    if not content or len(content) > MAX_UPLOAD_BYTES:
        raise ValueError("Arquivo vazio ou excede o limite de 6 MiB.")
    with Image.open(io.BytesIO(content)) as img:
        fmt = (img.format or "").upper()
        if fmt not in ALLOWED_FORMATS:
            raise ValueError("Use PNG, JPEG, WebP ou AVIF.")
        if img.width * img.height > MAX_IMAGE_PIXELS:
            raise ValueError("Imagem excede o limite de 16 megapixels.")
        return img.convert("RGB"), fmt


def _read_image_file(path: Path) -> Image.Image:
    with path.open("rb") as f:
        img, _ = _decode_image(f.read(MAX_UPLOAD_BYTES + 1))
    return img


def save_uploaded_image(content_bytes: bytes, assets_dir: Optional[Path] = None) -> Dict[str, Any]:
    """Validate and save a candidate to the configured local workspace."""
    img, fmt = _decode_image(content_bytes)
    ext, mime = ALLOWED_FORMATS[fmt]
    sha12 = hashlib.sha256(content_bytes).hexdigest()[:12]
    filename = f"cand-{sha12}.{ext}"
    target = _resolve_asset_path(filename, assets_dir)
    if target is None:
        raise ValueError("Nome de asset inválido.")
    _runtime.atomic_bytes(target, content_bytes)
    width, height = img.size
    data_url = f"data:{mime};base64,{base64.b64encode(content_bytes).decode('ascii')}"
    return {
        "asset": filename,
        "width": int(width),
        "height": int(height),
        "data_url": data_url,
    }


def load_asset_data_url(filename: str, assets_dir: Optional[Path] = None) -> Optional[str]:
    target = _resolve_asset_path(filename, assets_dir)
    if target is None or not target.exists() or not target.is_file():
        return None
    ext = target.suffix.lower().lstrip(".")
    mime_map = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp", "avif": "image/avif"}
    mime = mime_map.get(ext, "application/octet-stream")
    with target.open("rb") as f:
        raw = f.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES or ext not in mime_map:
        return None
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


# =============================================================================
# 2. Módulo 1 — Feed Scan & Visual Gap (`run_feed_scan`)
# =============================================================================

def _parse_iso8601_duration(dur: Optional[str]) -> int:
    if not dur:
        return 0
    m = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", str(dur).strip().upper())
    if not m:
        return 0
    d, h, mn, s = [int(x or 0) for x in m.groups()]
    return d * 86400 + h * 3600 + mn * 60 + s


def _format_duration_mmss(sec: int) -> str:
    if sec <= 0:
        return "12:00"
    h = sec // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def _fetch_feed_videos_api(query: str, region: str, max_videos: int, api_key: str) -> List[Dict[str, Any]]:
    if not api_key:
        return []
    base = "https://www.googleapis.com/youtube/v3"
    rel_lang = "pt" if region.upper() == "BR" else "en"
    r = _runtime.http_get(
        f"{base}/search",
        params={
            "part": "snippet",
            "type": "video",
            "q": query,
            "regionCode": region.upper(),
            "relevanceLanguage": rel_lang,
            "videoDuration": "medium",
            "maxResults": max(6, min(20, max_videos)),
            "order": "relevance",
        },
        headers={"X-Goog-Api-Key": api_key},
        timeout=10,
    )
    if r.status_code != 200:
        return []
    ids = [
        (it.get("id") or {}).get("videoId")
        for it in (r.json().get("items") or [])
        if (it.get("id") or {}).get("videoId")
    ]
    if not ids:
        return []

    rv = _runtime.http_get(
        f"{base}/videos",
        params={"part": "snippet,contentDetails,statistics", "id": ",".join(ids[:20])},
        headers={"X-Goog-Api-Key": api_key},
        timeout=10,
    )
    if rv.status_code != 200:
        return []
    v_items = rv.json().get("items") or []
    ch_ids = list({(it.get("snippet") or {}).get("channelId") for it in v_items if (it.get("snippet") or {}).get("channelId")})

    ch_map: Dict[str, int] = {}
    if ch_ids:
        rc = _runtime.http_get(
            f"{base}/channels",
            params={"part": "statistics", "id": ",".join(ch_ids[:20])},
            headers={"X-Goog-Api-Key": api_key},
            timeout=10,
        )
        if rc.status_code == 200:
            for cit in rc.json().get("items") or []:
                ch_map[cit.get("id", "")] = int((cit.get("statistics") or {}).get("subscriberCount") or 0)

    out: List[Dict[str, Any]] = []
    for it in v_items:
        vid = it.get("id")
        if not vid:
            continue
        snip = it.get("snippet") or {}
        stats = it.get("statistics") or {}
        dur_sec = _parse_iso8601_duration((it.get("contentDetails") or {}).get("duration"))
        if dur_sec > 0 and dur_sec < 120:
            continue
        out.append(
            {
                "video_id": vid,
                "url": f"https://www.youtube.com/watch?v={vid}",
                "title": str(snip.get("title") or "").strip(),
                "channel": str(snip.get("channelTitle") or "").strip(),
                "views": int(stats.get("viewCount") or 0),
                "subscribers": ch_map.get(snip.get("channelId") or "", 0),
                "duration_sec": dur_sec,
                "duration_text": _format_duration_mmss(dur_sec),
                "published_at": str(snip.get("publishedAt") or ""),
                "thumbnail_url": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg",
            }
        )
        if len(out) >= max_videos:
            break
    return out


def _fetch_feed_videos_ytdlp(query: str, max_videos: int) -> List[Dict[str, Any]]:
    try:
        info = _runtime.ytdlp_metadata(f"ytsearch{max_videos + 4}:{query}", flat=True, workspace=_workspace)
        out: List[Dict[str, Any]] = []
        for entry in (info or {}).get("entries") or []:
            if not isinstance(entry, dict):
                continue
            vid = str(entry.get("id") or "").strip()
            if not vid:
                continue
            dur_sec = int(entry.get("duration") or 0)
            if 0 < dur_sec < 120:
                continue
            out.append(
                {
                    "video_id": vid,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "title": str(entry.get("title") or "").strip(),
                    "channel": str(entry.get("channel") or entry.get("uploader") or "").strip(),
                    "views": int(entry.get("view_count") or 0),
                    "subscribers": int(entry.get("channel_follower_count") or 0),
                    "duration_sec": dur_sec,
                    "duration_text": _format_duration_mmss(dur_sec),
                    "published_at": "",
                    "thumbnail_url": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg",
                }
            )
            if len(out) >= max_videos:
                break
        return out
    except Exception:
        return []


def _download_and_analyze_thumb(video: Dict[str, Any]) -> Dict[str, Any]:
    rec = dict(video)
    vid = str(rec.get("video_id") or "")
    try:
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            raw = _runtime.thumbnail_bytes(f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg", timeout=6)
            img, _ = _decode_image(raw)
            rec["thumb_metrics"] = analyze_image_metrics(img)
            rec["thumb_data_url"] = _image_to_data_url(img.resize((320, 180), Image.Resampling.LANCZOS), fmt="JPEG", quality=80)
            return rec
    except Exception:
        pass
    rec["thumb_metrics"] = None
    rec["thumb_data_url"] = ""
    return rec


def build_feed_dna(videos: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    analyzed = [v["thumb_metrics"] for v in videos if isinstance(v.get("thumb_metrics"), dict)]
    n = len(analyzed)
    if n == 0:
        return {
            "videos_analyzed": 0,
            "dark_pct": 0.0,
            "medium_pct": 0.0,
            "light_pct": 0.0,
            "avg_luma": 95.0,
            "avg_contrast": 45.0,
            "avg_saturation": 0.35,
            "avg_lab": [50.0, 0.0, 0.0],
            "saturated_palette": [],
            "visual_gap_recommendations": [
                {
                    "title": "Fundo claro matte ou alto contraste editorial",
                    "reason": "Sem capas concorrentes suficientes; priorize silhueta forte em 168×94 e alto contraste de borda no Dark Mode.",
                    "recommended_palette": ["#EAE0C8", "#18181C", "#FF4F00"],
                    "impact": "alto",
                }
            ],
        }

    dark_pct = round(sum(1 for m in analyzed if m["brightness_bucket"] == "escuro") / n * 100.0, 1)
    medium_pct = round(sum(1 for m in analyzed if m["brightness_bucket"] == "medio") / n * 100.0, 1)
    light_pct = round(sum(1 for m in analyzed if m["brightness_bucket"] == "claro") / n * 100.0, 1)
    avg_luma = round(sum(m["mean_luma"] for m in analyzed) / n, 1)
    avg_contrast = round(sum(m["contrast_std"] for m in analyzed) / n, 1)
    avg_saturation = round(sum(m["mean_saturation"] for m in analyzed) / n, 3)
    avg_lab = [
        round(sum(m["lab_mean"][i] for m in analyzed) / n, 2)
        for i in range(3)
    ]

    color_counts: Counter[str] = Counter()
    for m in analyzed:
        for hx in m.get("dominant_colors") or []:
            color_counts[hx] += 1
    saturated_palette = [hx for hx, _ in color_counts.most_common(5)]

    recs: List[Dict[str, Any]] = []
    if dark_pct >= 55.0:
        recs.append(
            {
                "title": "Quebre o mar escuro com fundo claro matte (papel/creme)",
                "reason": f"{dark_pct}% das capas concorrentes são escuras (luma médio {avg_luma}). Um fundo claro gera Delta-E imediato no Dark Mode e em Sugeridos 168×94.",
                "recommended_palette": ["#EAE0C8", "#18181C", "#FF4F00"],
                "impact": "alto",
            }
        )
    elif light_pct >= 50.0:
        recs.append(
            {
                "title": "Contraste com obsidiana limpa + 1 ponto de luz quente",
                "reason": f"{light_pct}% do feed já está claro; uma capa escura com rim light forte e foco único se destaca sem poluição.",
                "recommended_palette": ["#12141A", "#F5F2EB", "#E85D04"],
                "impact": "alto",
            }
        )
    else:
        recs.append(
            {
                "title": "Aposte em contraste tonal extremo (p90-p10 alto) com 1 silhueta",
                "reason": f"O feed está dividido ({dark_pct}% escuro, {medium_pct}% médio, {light_pct}% claro). Separação figura-fundo limpa vence em 168×94.",
                "recommended_palette": ["#F2E8CF", "#1A1A24", "#D62828"],
                "impact": "alto",
            }
        )

    if avg_saturation < 0.35:
        recs.append(
            {
                "title": "Insira 1 acento cromático puro (regra 60-30-10)",
                "reason": f"A saturação média do feed é baixa ({avg_saturation:.2f}). Um único objeto/acento em laranja ou ciano cria captura instantânea em 0,5s.",
                "recommended_palette": ["#18181C", "#EAE0C8", "#00B4D8"],
                "impact": "medio",
            }
        )
    else:
        recs.append(
            {
                "title": "Reduza ruído com paleta editorial contida (duotone + 1 acento)",
                "reason": f"O feed concorrente tem saturação elevada ({avg_saturation:.2f}). Simplicidade gráfica aumenta legibilidade em Sugeridos 168×94.",
                "recommended_palette": ["#EAE0C8", "#141418", "#C1121F"],
                "impact": "medio",
            }
        )

    return {
        "videos_analyzed": n,
        "dark_pct": dark_pct,
        "medium_pct": medium_pct,
        "light_pct": light_pct,
        "avg_luma": avg_luma,
        "avg_contrast": avg_contrast,
        "avg_saturation": avg_saturation,
        "avg_lab": avg_lab,
        "saturated_palette": saturated_palette,
        "visual_gap_recommendations": recs,
    }


def run_feed_scan(
    query: str,
    region: str = "BR",
    max_videos: int = 12,
    force_refresh: bool = False,
    *,
    cache_path: Optional[Path] = None,
    scans_path: Optional[Path] = None,
) -> Dict[str, Any]:
    q_clean = str(query or "").strip()
    if not q_clean:
        raise ValueError("query não pode ser vazia.")

    if not 1 <= max_videos <= 20:
        raise ValueError("max_videos deve estar entre 1 e 20.")
    scans_path = _state_path("_ideas/thumb_lab_scans.json", scans_path)
    cache = ThumbLabCache(cache_path)
    cache_key = f"feed_scan:v1:{normalize_text(q_clean)}:{region.upper()}:{max_videos}"
    cached = cache.get_ttl(cache_key, ttl_seconds=SCAN_CACHE_TTL_SECONDS, force_refresh=force_refresh)
    if cached is not None:
        return {"ok": True, "cached": True, "scan": cached}

    api_key = load_youtube_api_key()
    try:
        raw_videos = _fetch_feed_videos_api(q_clean, region, max_videos, api_key) if api_key else []
    except Exception:
        raw_videos = []
    source = "youtube_api" if raw_videos else "unavailable"
    if len(raw_videos) < 4:
        existing = {v["video_id"] for v in raw_videos}
        for dv in _fetch_feed_videos_ytdlp(q_clean, max_videos):
            if dv["video_id"] not in existing:
                source = "youtube_api+yt_dlp" if source.startswith("youtube_api") else "yt_dlp"
                raw_videos.append(dv)
                existing.add(dv["video_id"])
            if len(raw_videos) >= max_videos:
                break

    analyzed_videos: List[Dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(_download_and_analyze_thumb, v) for v in raw_videos[:max_videos]]
        for fut in concurrent.futures.as_completed(futs):
            try:
                analyzed_videos.append(fut.result())
            except Exception:
                continue

    # Preserva ordem por views decrescente
    analyzed_videos.sort(key=lambda x: int(x.get("views") or 0), reverse=True)
    feed_dna = build_feed_dna(analyzed_videos)

    now_iso = utc_now_iso()
    scan_hash = hashlib.sha1(f"{q_clean}:{region}:{now_iso}".encode("utf-8")).hexdigest()[:6]
    scan_entry = {
        "id": f"scan-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}-{scan_hash}",
        "created_at": now_iso,
        "query": q_clean,
        "region": region.upper(),
        "source": source,
        "feed_dna": feed_dna,
        "videos": analyzed_videos,
    }

    if analyzed_videos:
        cache.set(cache_key, "feed_scan", scan_entry)
    scans = load_scans(scans_path)
    scans.insert(0, scan_entry)
    save_scans(scans, scans_path)
    return {"ok": True, "cached": False, "scan": scan_entry}


# =============================================================================
# 3. Módulo 3 — Auditor A/B/C + Heatmap + Sobrevivência 168px (`run_audit`)
# =============================================================================

def run_audit(
    variants: Sequence[Dict[str, Any]],
    scan_id: Optional[str] = None,
    query: str = "",
    *,
    assets_dir: Optional[Path] = None,
    scans_path: Optional[Path] = None,
) -> Dict[str, Any]:
    if not variants or len(variants) > 3:
        raise ValueError("Informe entre 1 e 3 variantes para auditoria.")

    assets_dir = _state_path("_ideas/thumb_lab_assets", assets_dir)
    scans_path = _state_path("_ideas/thumb_lab_scans.json", scans_path)
    reference = "heuristic_baseline"
    feed_dna: Dict[str, Any] = {
        "videos_analyzed": 0,
        "dark_pct": 50.0,
        "medium_pct": 30.0,
        "light_pct": 20.0,
        "avg_luma": 95.0,
        "avg_contrast": 48.0,
        "avg_saturation": 0.35,
        "avg_lab": [50.0, 0.0, 0.0],
        "saturated_palette": [],
    }
    used_query = query
    if scan_id:
        for s in load_scans(scans_path):
            if s.get("id") == scan_id:
                scan_dna = s.get("feed_dna") or {}
                if scan_dna.get("videos_analyzed"):
                    feed_dna = scan_dna
                    reference = "feed_scan"
                used_query = used_query or str(s.get("query") or "")
                break

    avg_lab = feed_dna.get("avg_lab") or [50.0, 0.0, 0.0]
    audited: List[Dict[str, Any]] = []

    for idx, var in enumerate(variants):
        label = str(var.get("label") or chr(ord("A") + idx)).strip().upper()[:4]
        asset_name = str(var.get("asset") or "").strip()
        title = str(var.get("title") or "").strip()
        overlay_text = str(var.get("overlay_text") or "").strip()

        asset_path = _resolve_asset_path(asset_name, assets_dir)
        if asset_path is None or not asset_path.exists():
            raise FileNotFoundError(f"Asset não encontrado: {asset_name}")

        img = _read_image_file(asset_path)
        metrics = analyze_image_metrics(img)
        aid = hashlib.sha1(f"{asset_name}:{label}".encode("utf-8")).hexdigest()[:10]
        sal = compute_saliency_map(img, aid, assets_dir=assets_dir, save_asset=True)
        surv = compute_survival_168(img, aid, assets_dir=assets_dir, save_asset=True)
        syn = analyze_title_thumb_synergy(title, overlay_text)

        delta_e = delta_e_cie76(metrics["lab_mean"], avg_lab)
        survival_168 = surv["survival_168_score"]
        feed_standout_delta_e = round(clamp(delta_e * 2.1, 0.0, 100.0), 1)
        contrast_dark_mode = round(clamp((metrics["dark_mode_border_contrast"] - 1.0) * 14.0, 0.0, 100.0), 1)
        timestamp_safety = round(clamp(100.0 - max(0.0, sal["timestamp_saliency_pct"] - 6.0) * 4.5, 0.0, 100.0), 1)
        title_thumb_synergy = syn["synergy_score"]

        suggested_score = round(
            0.35 * survival_168
            + 0.25 * feed_standout_delta_e
            + 0.20 * contrast_dark_mode
            + 0.10 * timestamp_safety
            + 0.10 * title_thumb_synergy,
            1,
        )
        home_score = round(
            0.30 * feed_standout_delta_e
            + 0.20 * survival_168
            + 0.20 * contrast_dark_mode
            + 0.20 * title_thumb_synergy
            + 0.10 * timestamp_safety,
            1,
        )
        overall_score = round(0.55 * suggested_score + 0.45 * home_score, 1)

        issues: List[str] = []
        strengths: List[str] = []

        if survival_168 < 55.0:
            issues.append(f"Baixa legibilidade em Sugeridos 168×94 (score {survival_168}; p90-p10={surv['p90_p10']}).")
        elif survival_168 >= 75.0:
            strengths.append(f"Excelente sobrevivência em 168×94 (score {survival_168}, silhueta clara).")

        if delta_e < 16.0:
            issues.append(f"Baixa diferenciação visual contra o feed (Delta-E {delta_e} — se mistura aos concorrentes).")
        elif delta_e >= 28.0:
            strengths.append(f"Forte destaque cromático contra o feed concorrente (Delta-E {delta_e}).")

        if metrics["dark_mode_border_contrast"] < 2.0:
            issues.append(f"Borda se funde ao YouTube Dark Mode (#0f0f0f; contraste WCAG {metrics['dark_mode_border_contrast']}:1).")
        elif metrics["dark_mode_border_contrast"] >= 4.0:
            strengths.append(f"Borda recorta com clareza no Dark Mode (contraste WCAG {metrics['dark_mode_border_contrast']}:1).")

        if sal["timestamp_saliency_pct"] > 14.0:
            issues.append(f"{sal['timestamp_saliency_pct']}% da saliência está na zona do timestamp (canto inferior direito).")
        else:
            strengths.append(f"Zona do timestamp limpa ({sal['timestamp_saliency_pct']}% de saliência).")

        if syn["title_truncated_suggested"]:
            issues.append(f"Título longo ({syn['title_chars']} chars): sofre corte em Vídeos Sugeridos (> 52 chars).")
        if syn["overlay_words"] > 3:
            issues.append(f"Texto na capa com {syn['overlay_words']} palavras (ideal: 0–3 palavras grandes).")
        if syn["repeated_words"]:
            issues.append(f"Palavras repetidas entre título e capa: {', '.join(syn['repeated_words'])}.")
        if title_thumb_synergy >= 88.0:
            strengths.append("Alta sinergia Título × Capa sem redundância verbal.")

        audited.append(
            {
                "label": label,
                "asset": asset_name,
                "title": title,
                "overlay_text": overlay_text,
                "overall_score": overall_score,
                "suggested_score": suggested_score,
                "home_score": home_score,
                "subscores": {
                    "survival_168": survival_168,
                    "feed_standout_delta_e": feed_standout_delta_e,
                    "contrast_dark_mode": contrast_dark_mode,
                    "timestamp_safety": timestamp_safety,
                    "title_thumb_synergy": title_thumb_synergy,
                },
                "metrics": {
                    **metrics,
                    "delta_e_vs_feed": delta_e,
                    "timestamp_saliency_pct": sal["timestamp_saliency_pct"],
                    "p90_p10": surv["p90_p10"],
                },
                "synergy": syn,
                "issues": issues,
                "strengths": strengths,
                "heatmap_asset": sal["heatmap_asset"],
                "heatmap_data_url": sal["heatmap_data_url"],
                "preview_168_asset": surv["preview_168_asset"],
                "preview_168_data_url": surv["preview_168_data_url"],
            }
        )

    winner_suggested_obj = max(audited, key=lambda x: x["suggested_score"])
    winner_home_obj = max(audited, key=lambda x: x["home_score"])
    summary = (
        f"Variante {winner_suggested_obj['label']} vence em Sugeridos 168×94 ({winner_suggested_obj['suggested_score']}/100) "
        f"e Variante {winner_home_obj['label']} lidera na Home ({winner_home_obj['home_score']}/100)."
    )

    return {
        "ok": True,
        "scan_id": scan_id,
        "query": used_query,
        "feed_reference": reference,
        "feed_dna": feed_dna,
        "winner_suggested": winner_suggested_obj["label"],
        "winner_home": winner_home_obj["label"],
        "summary": summary,
        "variants": audited,
    }


# =============================================================================
# 4. Módulo 4 — Autópsia Visual do Canal (`run_channel_autopsy`)
# =============================================================================

def _resolve_local_thumb_for_record(rec: Dict[str, Any], thumbs_dir: Path) -> Optional[Path]:
    thumb_info = rec.get("thumbnail") or {}
    raw_path = str(thumb_info.get("arquivo") or "").strip()
    if raw_path:
        # Legacy records may store absolute paths. Only use their basename in this workspace.
        name = raw_path.replace("\\", "/").rsplit("/", 1)[-1]
        candidate = thumbs_dir / name
        if name not in {"", ".", ".."} and candidate.resolve() == candidate and candidate.is_file():
            return candidate
    vid = str(rec.get("youtube_video_id") or "").strip()
    slug = str(rec.get("id") or "").strip()
    if thumbs_dir.is_dir():
        for cand in thumbs_dir.iterdir():
            if cand.resolve() != cand or not cand.is_file():
                continue
            if (vid and vid in cand.name) or (slug and slug[:25] in cand.name):
                return cand
    return None


def _analyze_local_thumb_cached(path: Path, cache: ThumbLabCache, force_refresh: bool) -> Dict[str, Any]:
    mtime = path.stat().st_mtime
    ck = f"autopsy_thumb:v1:{path.name}"
    cached = cache.get_by_mtime(ck, mtime, force_refresh=force_refresh)
    if cached is not None:
        return cached

    img = _read_image_file(path)
    metrics = analyze_image_metrics(img)
    surv = compute_survival_168(img, path.stem[:16], save_asset=False)
    thumb_168 = img.resize((168, 94), Image.Resampling.LANCZOS)
    payload = {
        **metrics,
        "survival_168_score": surv["survival_168_score"],
        "p90_p10": surv["p90_p10"],
        "thumb_data_url": _image_to_data_url(thumb_168, fmt="JPEG", quality=76),
    }
    cache.set(ck, "autopsy_thumb", payload, mtime=mtime)
    return payload


def _compare_groups(top_items: Sequence[Dict[str, Any]], bottom_items: Sequence[Dict[str, Any]], ctr_key: str) -> Dict[str, Any]:
    def avg_of(items: Sequence[Dict[str, Any]], key: str) -> float:
        vals = [float(it.get(key, 0.0)) for it in items if it.get(key) is not None]
        return round(sum(vals) / len(vals), 2) if vals else 0.0

    return {
        "top_count": len(top_items),
        "bottom_count": len(bottom_items),
        "top_avg_ctr": avg_of(top_items, ctr_key),
        "bottom_avg_ctr": avg_of(bottom_items, ctr_key),
        "top_avg_luma": avg_of(top_items, "mean_luma"),
        "bottom_avg_luma": avg_of(bottom_items, "mean_luma"),
        "top_avg_contrast": avg_of(top_items, "contrast_std"),
        "bottom_avg_contrast": avg_of(bottom_items, "contrast_std"),
        "top_avg_survival_168": avg_of(top_items, "survival_168_score"),
        "bottom_avg_survival_168": avg_of(bottom_items, "survival_168_score"),
        "top_avg_saturation": avg_of(top_items, "mean_saturation"),
        "bottom_avg_saturation": avg_of(bottom_items, "mean_saturation"),
    }


def run_channel_autopsy(
    force_refresh: bool = False,
    *,
    videos_db: Optional[Path] = None,
    thumbs_dir: Optional[Path] = None,
    cache_path: Optional[Path] = None,
) -> Dict[str, Any]:
    videos_db = _state_path("_analytics/videos.jsonl", videos_db)
    thumbs_dir = _state_path("_analytics/thumbnails", thumbs_dir)
    cache = ThumbLabCache(cache_path)
    records: List[Dict[str, Any]] = []
    if videos_db.exists():
        for raw_line in videos_db.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw_line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
                if isinstance(record, dict):
                    records.append(record)
            except json.JSONDecodeError:
                continue

    nav_imp_total = 0
    nav_clicks_est = 0.0
    sug_imp_total = 0
    sug_clicks_est = 0.0
    ignored_anomalies = 0

    analyzed_items: List[Dict[str, Any]] = []

    for rec in records:
        imp_orig = rec.get("impressoes_por_origem") or {}
        ctr_orig = rec.get("ctr_por_origem") or {}
        metricas = rec.get("metricas") or {}

        nav_imp = int(imp_orig.get("navegacao") or 0)
        nav_ctr = float(ctr_orig.get("navegacao") or 0.0)
        sug_imp = int(imp_orig.get("videos_sugeridos") or 0)
        sug_ctr = float(ctr_orig.get("videos_sugeridos") or 0.0)

        # Ignora valores suspeitos de CTR (ex.: > 25% em sugeridos com >= 100 impressões)
        sug_ctr_valid = True
        if sug_ctr > 25.0 and sug_imp >= 100:
            sug_ctr_valid = False
            ignored_anomalies += 1

        if nav_imp > 0 and 0.0 <= nav_ctr <= 35.0:
            nav_imp_total += nav_imp
            nav_clicks_est += nav_imp * (nav_ctr / 100.0)

        if sug_imp > 0 and sug_ctr_valid and sug_ctr >= 0.0:
            sug_imp_total += sug_imp
            sug_clicks_est += sug_imp * (sug_ctr / 100.0)

        thumb_path = _resolve_local_thumb_for_record(rec, thumbs_dir)
        if not thumb_path:
            continue

        try:
            vis = _analyze_local_thumb_cached(thumb_path, cache, force_refresh=force_refresh)
        except Exception:
            continue

        analyzed_items.append(
            {
                "id": str(rec.get("id") or thumb_path.stem),
                "youtube_video_id": str(rec.get("youtube_video_id") or ""),
                "title": str(rec.get("titulo") or rec.get("id") or ""),
                "formato": str(rec.get("formato") or "longo"),
                "views": int(metricas.get("views") or 0),
                "total_ctr": float(metricas.get("ctr") or 0.0),
                "nav_impressions": nav_imp,
                "nav_ctr": round(nav_ctr, 2),
                "suggested_impressions": sug_imp,
                "suggested_ctr": round(sug_ctr, 2) if sug_ctr_valid else None,
                "mean_luma": vis["mean_luma"],
                "contrast_std": vis["contrast_std"],
                "mean_saturation": vis["mean_saturation"],
                "brightness_bucket": vis["brightness_bucket"],
                "dominant_colors": vis["dominant_colors"],
                "dark_mode_border_contrast": vis["dark_mode_border_contrast"],
                "survival_168_score": vis["survival_168_score"],
                "thumb_data_url": vis["thumb_data_url"],
            }
        )

    nav_weighted_ctr = round((nav_clicks_est / nav_imp_total) * 100.0, 2) if nav_imp_total > 0 else 0.0
    suggested_weighted_ctr = round((sug_clicks_est / sug_imp_total) * 100.0, 2) if sug_imp_total > 0 else 0.0
    total_feed_imp = nav_imp_total + sug_imp_total
    suggested_share_pct = round((sug_imp_total / total_feed_imp) * 100.0, 1) if total_feed_imp > 0 else 0.0

    diagnosis_headline = (
        f"Navegação {nav_weighted_ctr:.2f}% vs Sugeridos {suggested_weighted_ctr:.2f}% "
        f"({suggested_share_pct:.1f}% das impressões vêm de Sugeridos 168×94)"
    )

    nav_eligible = sorted(
        [it for it in analyzed_items if it["nav_impressions"] >= 50],
        key=lambda x: x["nav_ctr"],
        reverse=True,
    )
    sug_eligible = sorted(
        [it for it in analyzed_items if it["suggested_impressions"] >= 200 and it["suggested_ctr"] is not None],
        key=lambda x: float(x["suggested_ctr"]),
        reverse=True,
    )

    top_nav = nav_eligible[:5]
    bottom_nav = list(reversed(nav_eligible[-5:])) if len(nav_eligible) >= 2 else []
    top_suggested = sug_eligible[:5]
    bottom_suggested = list(reversed(sug_eligible[-5:])) if len(sug_eligible) >= 2 else []

    p_nav = _compare_groups(top_nav, bottom_nav, "nav_ctr")
    p_sug = _compare_groups(top_suggested, bottom_suggested, "suggested_ctr")

    insights: List[str] = []
    if total_feed_imp > 0:
        insights.append(
            f"Sugeridos concentram {suggested_share_pct:.1f}% das impressões ({sug_imp_total:,}), mas convertem a {suggested_weighted_ctr:.2f}% contra {nav_weighted_ctr:.2f}% na Navegação (Home).".replace(",", ".")
        )
    if p_sug["top_count"] > 0 and p_sug["bottom_count"] > 0:
        diff_surv = round(p_sug["top_avg_survival_168"] - p_sug["bottom_avg_survival_168"], 1)
        insights.append(
            f"Em Sugeridos (168×94), as Top capas têm CTR médio de {p_sug['top_avg_ctr']:.2f}% vs {p_sug['bottom_avg_ctr']:.2f}% nas piores, com Survival 168px de {p_sug['top_avg_survival_168']} vs {p_sug['bottom_avg_survival_168']} ({'+' if diff_surv >= 0 else ''}{diff_surv} pts)."
        )
    if p_nav["top_count"] > 0 and p_nav["bottom_count"] > 0:
        insights.append(
            f"Na Navegação (Home), as Top capas atingem {p_nav['top_avg_ctr']:.2f}% de CTR médio (luma médio {p_nav['top_avg_luma']}, contraste {p_nav['top_avg_contrast']}) contra {p_nav['bottom_avg_ctr']:.2f}% nas piores (luma {p_nav['bottom_avg_luma']})."
        )
    if ignored_anomalies > 0:
        insights.append(
            f"Higiene de dados: {ignored_anomalies} registro(s) com CTR anômalo (>25% em Sugeridos com ≥100 impressões) foram descartados para evitar distorção estatística."
        )
    if len(insights) < 3:
        insights.append(
            f"Base analisada: {len(analyzed_items)} capas locais verificadas de {len(records)} registros em videos.jsonl."
        )

    return {
        "ok": True,
        "videos_total": len(records),
        "videos_with_thumb": len(analyzed_items),
        "ignored_ctr_anomalies": ignored_anomalies,
        "nav_impressions": nav_imp_total,
        "nav_weighted_ctr": nav_weighted_ctr,
        "suggested_impressions": sug_imp_total,
        "suggested_weighted_ctr": suggested_weighted_ctr,
        "suggested_share_pct": suggested_share_pct,
        "diagnosis_headline": diagnosis_headline,
        "top_nav": top_nav,
        "bottom_nav": bottom_nav,
        "top_suggested": top_suggested,
        "bottom_suggested": bottom_suggested,
        "patterns": {
            "top_vs_bottom_nav": p_nav,
            "top_vs_bottom_suggested": p_sug,
        },
        "insights": insights[:5],
    }


# =============================================================================
# CLI (--action feed-scan|audit|autopsy)
# =============================================================================

def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Thumb Lab — Motor CV de Thumbnails do YouTube.")
    parser.add_argument("--action", choices=["feed-scan", "audit", "autopsy"], required=True)
    parser.add_argument("--query", default="")
    parser.add_argument("--region", default="BR")
    parser.add_argument("--max-videos", type=int, default=12)
    parser.add_argument("--force-refresh", action="store_true", default=False)
    parser.add_argument("--scan-id", default=None)
    parser.add_argument("--variants-json", default="[]")
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    _runtime.utf8_cli()
    try:
        if args.action == "feed-scan":
            res = run_feed_scan(
                query=args.query,
                region=args.region,
                max_videos=args.max_videos,
                force_refresh=args.force_refresh,
            )
        elif args.action == "audit":
            variants = json.loads(args.variants_json)
            res = run_audit(variants=variants, scan_id=args.scan_id, query=args.query)
        else:
            res = run_channel_autopsy(force_refresh=args.force_refresh)
        print(json.dumps(res, ensure_ascii=False))
        return 0
    except Exception as exc:
        err = sanitize_secrets(str(exc))
        print(json.dumps({"ok": False, "error": err}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
