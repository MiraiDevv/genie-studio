"""Motor híbrido de Gap Content para YouTube (Vídeos Longos + Shorts).

Coleta dados em paralelo de 4 fontes:
1. YouTube Data API v3 (search, videos, channels, commentThreads)
2. yt-dlp + youtube_transcript_api (descoberta complementar e transcrições)
3. YouTube Autocomplete (suggestqueries.google.com)
4. Google Trends (gprop=youtube, BR e US)

Calcula scores determinísticos de Gap Content para Longos e Shorts, identifica
zona saturada, minera comentários em 4 buckets e salva resultados atômicos em
`_ideas/gaps.json` e status ao vivo em `_ideas/gap_status.json`.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import math
import re
import sqlite3
import statistics
import sys
import threading
import time
import unicodedata
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
from urllib.parse import quote_plus

from _worker_runtime import (
    atomic_json, http_get, service_session, sqlite_path, utf8_cli, workspace_path,
    youtube_api_key, ytdlp_metadata,
)

CACHE_TTL_SECONDS = 12 * 3600  # 12 horas
TRENDS_FALLBACK_TTL_SECONDS = 900  # 15 minutos
TRENDS_RSS_TTL_SECONDS = 3600  # 1 hora
MAX_HISTORY_RUNS = 25

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/132.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
}

STOPWORDS = {
    # Português
    "a", "o", "as", "os", "um", "uma", "uns", "umas", "de", "do", "da", "dos", "das",
    "em", "no", "na", "nos", "nas", "por", "para", "pra", "com", "sem", "sob", "sobre",
    "entre", "ate", "desde", "que", "quem", "qual", "quais", "como", "quando", "onde",
    "porque", "por", "se", "mas", "mais", "menos", "muito", "muita", "muitos", "muitas",
    "pouco", "pouca", "todo", "toda", "todos", "todas", "tudo", "nada", "algo", "alguem",
    "voce", "voces", "eu", "ele", "ela", "eles", "elas", "nos", "meu", "minha", "meus",
    "minhas", "seu", "sua", "seus", "suas", "esse", "essa", "esses", "essas", "este",
    "esta", "estes", "estas", "isso", "isto", "aquilo", "aqui", "ali", "la", "nao", "sim",
    "ja", "ainda", "sempre", "nunca", "tambem", "so", "apenas", "ser", "estar", "ter",
    "haver", "fazer", "ir", "vir", "ver", "dar", "saber", "poder", "querer", "dizer",
    "falar", "foi", "era", "sao", "esta", "estao", "tem", "tinha", "vai", "vao", "pode",
    "video", "shorts", "short", "youtube", "canal", "parte", "episodio", "ep", "completo",
    # Inglês
    "the", "and", "for", "that", "this", "with", "from", "your", "you", "are", "was",
    "were", "have", "has", "had", "not", "but", "what", "why", "how", "when", "where",
    "who", "will", "can", "about", "into", "out", "just", "more", "than", "then", "they",
    "them", "their", "our", "its", "all", "one", "two", "new", "best", "full",
}

GAP_TYPE_LABELS = {
    "demanda_vs_oferta": "Demanda Alta vs. Oferta Fraca",
    "sub_angulo": "Sub-ângulo Inexplorado",
    "cross_format_short_to_long": "Gap Cruzado (Short → Vídeo Longo)",
    "cross_format_long_to_short": "Gap Cruzado (Vídeo Longo → Short)",
    "geo_us_to_br": "Tendência US → BR",
    "atualizacao": "Atualização de Vídeos Antigos",
}

AUTOCOMPLETE_LETTERS = ["a", "c", "d", "e", "m", "n", "o", "p", "q", "s"]


# =============================================================================
# Utilidades seguras (chaves, escrita atômica, tempo, normalização)
# =============================================================================

def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def sanitize_secrets(text: str, secrets: Sequence[str]) -> str:
    """Remove qualquer ocorrência de chaves secretas antes de logar ou serializar."""
    out = str(text or "")
    for secret in secrets:
        if secret and len(secret) >= 8:
            out = out.replace(secret, "[REDACTED]")
    out = re.sub(r"([?&]key=)[^&\s\"']+", r"\1[REDACTED]", out, flags=re.I)
    return out


def normalize_text(text: str) -> str:
    s = unicodedata.normalize("NFD", str(text or "").lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def tokenize_meaningful(text: str, min_len: int = 3) -> List[str]:
    norm = normalize_text(text)
    return [w for w in norm.split() if len(w) >= min_len and w not in STOPWORDS and not w.isdigit()]


def parse_iso8601_duration(duration_str: Optional[str]) -> int:
    """Converte duração ISO-8601 do YouTube (ex: PT1H2M10S, PT15M33S, PT45S) em segundos."""
    if not duration_str:
        return 0
    s = str(duration_str).strip().upper()
    m = re.fullmatch(
        r"P(?:(?P<days>\d+)D)?(?:T(?:(?P<hours>\d+)H)?(?:(?P<minutes>\d+)M)?(?:(?P<seconds>\d+(?:\.\d+)?)S)?)?",
        s,
    )
    if not m:
        return 0
    days = int(m.group("days") or 0)
    hours = int(m.group("hours") or 0)
    minutes = int(m.group("minutes") or 0)
    seconds = int(round(float(m.group("seconds") or 0)))
    return days * 86400 + hours * 3600 + minutes * 60 + seconds


def parse_iso_datetime(dt_str: Optional[str]) -> Optional[datetime]:
    if not dt_str:
        return None
    s = str(dt_str).strip()
    if not s:
        return None
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        pass
    # Formato YYYYMMDD comum do yt-dlp
    if re.fullmatch(r"\d{8}", s):
        try:
            return datetime.strptime(s, "%Y%m%d").replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


def format_compact_ptbr(n: float) -> str:
    n_int = int(round(n))
    if n_int >= 1_000_000_000:
        return f"{n_int / 1_000_000_000:.1f} bi".replace(".", ",").replace(",0 ", " ")
    if n_int >= 1_000_000:
        return f"{n_int / 1_000_000:.1f} mi".replace(".", ",").replace(",0 ", " ")
    if n_int >= 1_000:
        val = n_int / 1_000.0
        if val >= 100:
            return f"{int(round(val))} mil"
        return f"{val:.1f} mil".replace(".", ",").replace(",0 ", " ")
    return str(n_int)


def clamp(val: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, float(val)))


# =============================================================================
# Cache SQLite (TTL 12h)
# =============================================================================

class GapCache:
    """Cache SQLite persistente com TTL configurável e suporte a --force-refresh."""

    def __init__(self, db_path: Optional[Path] = None, ttl_seconds: int = CACHE_TTL_SECONDS) -> None:
        self.db_path = sqlite_path("_ideas/gap_cache.sqlite", db_path)
        self.ttl_seconds = ttl_seconds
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
                        source TEXT,
                        payload TEXT,
                        created_at REAL
                    )
                    """
                )
                conn.commit()
            finally:
                conn.close()

    def get(
        self,
        cache_key: str,
        *,
        force_refresh: bool = False,
        ttl_seconds: Optional[int] = None,
        now_ts: Optional[float] = None,
    ) -> Optional[Any]:
        if force_refresh:
            return None
        ts = time.time() if now_ts is None else now_ts
        effective_ttl = self.ttl_seconds if ttl_seconds is None else ttl_seconds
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
        if (ts - float(created_at)) > effective_ttl:
            return None
        try:
            return json.loads(payload_str)
        except json.JSONDecodeError:
            return None

    def set(self, cache_key: str, source: str, payload: Any, *, now_ts: Optional[float] = None) -> None:
        ts = time.time() if now_ts is None else now_ts
        payload_str = json.dumps(payload, ensure_ascii=False)
        with self._lock:
            conn = sqlite3.connect(str(self.db_path), timeout=10.0)
            try:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO cache (cache_key, source, payload, created_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (cache_key, source, payload_str, ts),
                )
                conn.commit()
            finally:
                conn.close()


# =============================================================================
# Gerenciador thread-safe de gap_status.json
# =============================================================================

class StatusTracker:
    def __init__(self, query: str, mode: str, status_path: Optional[Path] = None) -> None:
        self.status_path = workspace_path("_ideas/gap_status.json", status_path)
        self._lock = threading.Lock()
        self.data: Dict[str, Any] = {
            "state": "running",
            "query": query,
            "mode": mode,
            "phase": "Inicializando coletores de Gap Content...",
            "progress": 5,
            "sources": {
                "youtube_api": {"status": "pending", "items": 0, "quota_est": 0},
                "yt_dlp": {"status": "pending", "items": 0},
                "autocomplete": {"status": "pending", "items": 0},
                "google_trends": {"status": "pending", "items": 0},
            },
            "last_run_id": None,
            "last_error": None,
            "updated_at": utc_now_iso(),
        }
        self._flush()

    def _flush(self) -> None:
        self.data["updated_at"] = utc_now_iso()
        try:
            atomic_json(self.status_path, self.data)
        except OSError:
            pass

    def update(self, **kwargs: Any) -> None:
        with self._lock:
            for k, v in kwargs.items():
                self.data[k] = v
            self._flush()

    def update_source(self, source_name: str, **kwargs: Any) -> None:
        with self._lock:
            src = self.data["sources"].setdefault(source_name, {"status": "pending", "items": 0})
            for k, v in kwargs.items():
                src[k] = v
            self._flush()


# =============================================================================
# Coletor 1: YouTube Data API v3
# =============================================================================

def collect_youtube_api(
    query: str,
    mode: str,
    region: str,
    compare_us: bool,
    max_videos: int,
    api_key: str,
    cache: GapCache,
    force_refresh: bool,
    tracker: Optional[StatusTracker] = None,
) -> Dict[str, Any]:
    if tracker:
        tracker.update_source("youtube_api", status="running", items=0, quota_est=0)

    cache_key = f"yt_api:v1:{normalize_text(query)}:{mode}:{region.upper()}:{int(compare_us)}:{max_videos}"
    cached = cache.get(cache_key, force_refresh=force_refresh)
    if cached is not None:
        cached_copy = dict(cached)
        cached_copy["quota_est"] = 0
        cached_copy["cached"] = True
        if tracker:
            tracker.update_source(
                "youtube_api",
                status=cached_copy.get("status", "ok"),
                items=len(cached_copy.get("videos", [])),
                quota_est=0,
            )
        return cached_copy

    if not api_key:
        res = {
            "status": "fallback",
            "quota_est": 0,
            "videos": [],
            "us_videos": [],
            "comments": [],
            "note": "GENIE_STUDIO_YOUTUBE_API_KEY ausente; operando com fallback yt-dlp.",
        }
        if tracker:
            tracker.update_source("youtube_api", status="fallback", items=0, quota_est=0)
        return res

    base_url = "https://www.googleapis.com/youtube/v3"
    quota_est = 0
    secrets = [api_key]

    def api_get(endpoint: str, params: Dict[str, Any], cost: int) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        nonlocal quota_est
        req_params = dict(params)
        try:
            r = http_get(f"{base_url}/{endpoint}", params=req_params, headers={"X-Goog-Api-Key": api_key}, timeout=12)
            quota_est += cost
            if r.status_code == 200:
                return r.json(), None
            try:
                err_json = r.json()
                reason = (
                    (err_json.get("error") or {}).get("errors", [{}])[0].get("reason")
                    or (err_json.get("error") or {}).get("message")
                    or f"HTTP {r.status_code}"
                )
            except Exception:
                reason = f"HTTP {r.status_code}"
            return None, sanitize_secrets(f"{r.status_code}:{reason}", secrets)
        except Exception as exc:
            return None, sanitize_secrets(str(exc), secrets)

    long_ids: List[str] = []
    short_ids: List[str] = []
    us_ids: List[str] = []
    errors: List[str] = []

    rel_lang = "pt" if region.upper() == "BR" else "en"
    per_search = max(5, min(25, max_videos))

    if mode in ("ambos", "longos"):
        data, err = api_get(
            "search",
            {
                "part": "snippet",
                "type": "video",
                "q": query,
                "regionCode": region.upper(),
                "relevanceLanguage": rel_lang,
                "videoDuration": "medium",
                "maxResults": per_search,
                "order": "relevance",
            },
            100,
        )
        if err:
            errors.append(f"search_long:{err}")
        elif data:
            for item in data.get("items") or []:
                vid = (item.get("id") or {}).get("videoId")
                if vid and vid not in long_ids:
                    long_ids.append(vid)

    if mode in ("ambos", "shorts"):
        q_short = query if "#shorts" in query.lower() else f"{query} #shorts"
        data, err = api_get(
            "search",
            {
                "part": "snippet",
                "type": "video",
                "q": q_short,
                "regionCode": region.upper(),
                "relevanceLanguage": rel_lang,
                "videoDuration": "short",
                "maxResults": per_search,
                "order": "relevance",
            },
            100,
        )
        if err:
            errors.append(f"search_short:{err}")
        elif data:
            for item in data.get("items") or []:
                vid = (item.get("id") or {}).get("videoId")
                if vid and vid not in short_ids:
                    short_ids.append(vid)

    if compare_us and region.upper() != "US":
        data, err = api_get(
            "search",
            {
                "part": "snippet",
                "type": "video",
                "q": query,
                "regionCode": "US",
                "relevanceLanguage": "en",
                "maxResults": min(10, per_search),
                "order": "relevance",
            },
            100,
        )
        if err:
            errors.append(f"search_us:{err}")
        elif data:
            for item in data.get("items") or []:
                vid = (item.get("id") or {}).get("videoId")
                if vid and vid not in us_ids:
                    us_ids.append(vid)

    all_ids: List[str] = []
    for vid in long_ids + short_ids + us_ids:
        if vid not in all_ids:
            all_ids.append(vid)

    if not all_ids:
        is_quota = any("quota" in e.lower() or "403" in e for e in errors)
        res = {
            "status": "fallback" if is_quota or errors else "ok",
            "quota_est": quota_est,
            "videos": [],
            "us_videos": [],
            "comments": [],
            "note": "; ".join(errors) if errors else "Nenhum vídeo retornado pela API.",
        }
        if tracker:
            tracker.update_source("youtube_api", status=res["status"], items=0, quota_est=quota_est)
        return res

    # Batch videos.list
    raw_video_map: Dict[str, Dict[str, Any]] = {}
    channel_ids: List[str] = []
    for i in range(0, len(all_ids), 50):
        batch = all_ids[i : i + 50]
        vdata, verr = api_get(
            "videos",
            {"part": "snippet,contentDetails,statistics", "id": ",".join(batch)},
            1,
        )
        if verr:
            errors.append(f"videos:{verr}")
            continue
        for item in (vdata or {}).get("items") or []:
            vid = item.get("id")
            if not vid:
                continue
            raw_video_map[vid] = item
            ch_id = (item.get("snippet") or {}).get("channelId")
            if ch_id and ch_id not in channel_ids:
                channel_ids.append(ch_id)

    # Batch channels.list
    channel_map: Dict[str, Dict[str, Any]] = {}
    for i in range(0, len(channel_ids), 50):
        batch = channel_ids[i : i + 50]
        cdata, cerr = api_get(
            "channels",
            {"part": "statistics,snippet", "id": ",".join(batch)},
            1,
        )
        if cerr:
            errors.append(f"channels:{cerr}")
            continue
        for item in (cdata or {}).get("items") or []:
            cid = item.get("id")
            if cid:
                channel_map[cid] = item

    def build_video_record(vid: str, origin_region: str, search_hint: str) -> Optional[Dict[str, Any]]:
        item = raw_video_map.get(vid)
        if not item:
            return None
        snip = item.get("snippet") or {}
        stats = item.get("statistics") or {}
        cdet = item.get("contentDetails") or {}
        dur_sec = parse_iso8601_duration(cdet.get("duration"))
        # Filtra de acordo com a busca de origem quando aplicável
        if search_hint == "long" and dur_sec > 0 and dur_sec < 180:
            return None
        if search_hint == "short" and dur_sec > 65:
            return None

        ch_id = snip.get("channelId") or ""
        ch_stats = (channel_map.get(ch_id) or {}).get("statistics") or {}
        is_short = dur_sec <= 65 or search_hint == "short"
        url = f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}"
        return {
            "video_id": vid,
            "url": url,
            "title": str(snip.get("title") or "").strip(),
            "description": str(snip.get("description") or "")[:600],
            "channel_id": ch_id,
            "channel_name": str(snip.get("channelTitle") or "").strip(),
            "published_at": str(snip.get("publishedAt") or ""),
            "duration_sec": dur_sec,
            "views": int(stats.get("viewCount") or 0),
            "likes": int(stats.get("likeCount") or 0),
            "comment_count": int(stats.get("commentCount") or 0),
            "subscribers": int(ch_stats.get("subscriberCount") or 0),
            "channel_video_count": int(ch_stats.get("videoCount") or 0),
            "channel_view_count": int(ch_stats.get("viewCount") or 0),
            "tags": list(snip.get("tags") or [])[:15],
            "is_short": is_short,
            "region": origin_region,
            "source": "youtube_api",
            "transcript": "",
        }

    br_videos: List[Dict[str, Any]] = []
    seen_br: set[str] = set()
    for vid in long_ids:
        rec = build_video_record(vid, region.upper(), "long")
        if rec and vid not in seen_br:
            br_videos.append(rec)
            seen_br.add(vid)
    for vid in short_ids:
        rec = build_video_record(vid, region.upper(), "short")
        if rec and vid not in seen_br:
            br_videos.append(rec)
            seen_br.add(vid)

    us_videos: List[Dict[str, Any]] = []
    for vid in us_ids:
        rec = build_video_record(vid, "US", "any")
        if rec:
            us_videos.append(rec)

    # commentThreads.list nos top 6 vídeos (3 longos + 3 shorts quando mode=ambos)
    long_pool = sorted([v for v in br_videos if not v["is_short"]], key=lambda x: x["views"], reverse=True)
    short_pool = sorted([v for v in br_videos if v["is_short"]], key=lambda x: x["views"], reverse=True)
    if mode == "ambos":
        comment_targets = long_pool[:3] + short_pool[:3]
    elif mode == "longos":
        comment_targets = long_pool[:6]
    else:
        comment_targets = short_pool[:6]

    comments: List[Dict[str, Any]] = []
    for v in comment_targets:
        ct_data, ct_err = api_get(
            "commentThreads",
            {
                "part": "snippet",
                "videoId": v["video_id"],
                "order": "relevance",
                "maxResults": 25,
                "textFormat": "plainText",
            },
            1,
        )
        if ct_err or not ct_data:
            continue
        for item in ct_data.get("items") or []:
            top = ((item.get("snippet") or {}).get("topLevelComment") or {}).get("snippet") or {}
            txt = str(top.get("textDisplay") or top.get("textOriginal") or "").strip()
            if not txt:
                continue
            comments.append(
                {
                    "text": txt[:320],
                    "likes": int(top.get("likeCount") or 0),
                    "video_id": v["video_id"],
                    "video_title": v["title"],
                    "video_url": v["url"],
                    "video_format": "short" if v["is_short"] else "longo",
                }
            )

    status = "ok" if br_videos else ("fallback" if errors else "ok")
    result = {
        "status": status,
        "quota_est": quota_est,
        "videos": br_videos,
        "us_videos": us_videos,
        "comments": comments,
        "note": "; ".join(errors) if errors else f"{len(br_videos)} vídeos ({region.upper()}), {len(us_videos)} US e {len(comments)} comentários.",
    }
    if br_videos:
        cache.set(cache_key, "youtube_api", result)
    if tracker:
        tracker.update_source("youtube_api", status=status, items=len(br_videos), quota_est=quota_est)
    return result


# =============================================================================
# Coletor 2: yt-dlp + youtube_transcript_api
# =============================================================================

def _fetch_transcript_for_video(video_id: str) -> str:
    """Extract a limited public transcript using the optional v1 client."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        return ""
    try:
        from youtube_transcript_api import YouTubeTranscriptApi

        with service_session() as session:
            fetched = YouTubeTranscriptApi(http_client=session).fetch(video_id, languages=["pt", "pt-BR", "en"])
        snippets = list(fetched)
        parts: List[str] = []
        for s in snippets or []:
            txt = s.get("text", "") if isinstance(s, dict) else getattr(s, "text", "")
            if txt:
                parts.append(str(txt).strip())
            if len(" ".join(parts)) >= 1800:
                break
        text = re.sub(r"\s+", " ", " ".join(parts)).strip()
        if text:
            return text[:1800]
    except Exception:
        pass
    return ""


def _enrich_single_video_ytdlp(video: Dict[str, Any]) -> Dict[str, Any]:
    vid = video["video_id"]
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
        return {"video_id": vid}
    transcript = _fetch_transcript_for_video(vid)
    updated: Dict[str, Any] = {"video_id": vid, "transcript": transcript}

    try:
        info = ytdlp_metadata(f"https://www.youtube.com/watch?v={vid}")
        if isinstance(info, dict):
            dur = int(info.get("duration") or 0)
            if dur > 0:
                updated["duration_sec"] = dur
            if info.get("view_count") and not video.get("views"):
                updated["views"] = int(info["view_count"])
            if info.get("channel_follower_count") and not video.get("subscribers"):
                updated["subscribers"] = int(info["channel_follower_count"])
            if info.get("upload_date") and not video.get("published_at"):
                dt = parse_iso_datetime(str(info["upload_date"]))
                if dt:
                    updated["published_at"] = dt.isoformat().replace("+00:00", "Z")
            webpage_url = str(info.get("webpage_url") or "")
            if "/shorts/" in webpage_url:
                updated["is_short"] = True
                updated["url"] = webpage_url
    except Exception:
        pass

    return updated


def collect_ytdlp_discovery(
    query: str,
    cache: GapCache,
    force_refresh: bool,
    limit: int = 10,
) -> List[Dict[str, Any]]:
    cache_key = f"ytdlp_disc:v1:{normalize_text(query)}:{limit}"
    cached = cache.get(cache_key, force_refresh=force_refresh)
    if cached is not None:
        return cached

    discovered: List[Dict[str, Any]] = []
    try:
        info = ytdlp_metadata(f"ytsearch{limit}:{query}", flat=True)
        for entry in (info or {}).get("entries") or []:
            if not isinstance(entry, dict):
                continue
            vid = str(entry.get("id") or "").strip()
            if not vid:
                continue
            dur = int(entry.get("duration") or 0)
            url = str(entry.get("url") or f"https://www.youtube.com/watch?v={vid}")
            if not url.startswith("http"):
                url = f"https://www.youtube.com/watch?v={vid}"
            is_short = "/shorts/" in url or (0 < dur <= 65)
            discovered.append(
                {
                    "video_id": vid,
                    "url": f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}",
                    "title": str(entry.get("title") or "").strip(),
                    "description": str(entry.get("description") or "")[:400],
                    "channel_id": str(entry.get("channel_id") or ""),
                    "channel_name": str(entry.get("channel") or entry.get("uploader") or "").strip(),
                    "published_at": "",
                    "duration_sec": dur,
                    "views": int(entry.get("view_count") or 0),
                    "likes": 0,
                    "comment_count": 0,
                    "subscribers": int(entry.get("channel_follower_count") or 0),
                    "channel_video_count": 0,
                    "channel_view_count": 0,
                    "tags": [],
                    "is_short": is_short,
                    "region": "BR",
                    "source": "yt_dlp",
                    "transcript": "",
                }
            )
    except Exception:
        return []

    if discovered:
        cache.set(cache_key, "yt_dlp", discovered)
    return discovered


def enrich_videos_with_ytdlp(
    videos: List[Dict[str, Any]],
    cache: GapCache,
    force_refresh: bool,
    tracker: Optional[StatusTracker] = None,
    max_enrich: int = 6,
) -> Dict[str, Any]:
    if tracker:
        tracker.update_source("yt_dlp", status="running", items=0)

    targets = sorted(videos, key=lambda v: v.get("views", 0), reverse=True)[:max_enrich]
    enriched_count = 0
    transcripts_count = 0

    def run_one(v: Dict[str, Any]) -> Tuple[str, Dict[str, Any]]:
        ck = f"ytdlp_enrich:v1:{v['video_id']}"
        c = cache.get(ck, force_refresh=force_refresh)
        if c is not None:
            return v["video_id"], c
        res = _enrich_single_video_ytdlp(v)
        cache.set(ck, "yt_dlp", res)
        return v["video_id"], res

    by_id = {v["video_id"]: v for v in videos}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futs = [pool.submit(run_one, v) for v in targets]
        for fut in concurrent.futures.as_completed(futs):
            try:
                vid, patch = fut.result()
            except Exception:
                continue
            target = by_id.get(vid)
            if not target:
                continue
            enriched_count += 1
            if patch.get("transcript"):
                target["transcript"] = patch["transcript"]
                transcripts_count += 1
            for field in ("duration_sec", "views", "subscribers", "published_at", "is_short", "url"):
                if patch.get(field) and (field in ("duration_sec", "is_short", "url") or not target.get(field)):
                    target[field] = patch[field]

    status = "ok" if enriched_count > 0 or len(videos) > 0 else "fallback"
    if tracker:
        tracker.update_source("yt_dlp", status=status, items=enriched_count)
    return {
        "status": status,
        "items": enriched_count,
        "transcripts_extracted": transcripts_count,
        "note": f"{enriched_count} vídeos verificados; {transcripts_count} transcrições extraídas.",
    }


# =============================================================================
# Coletor 3: YouTube Autocomplete
# =============================================================================

def collect_autocomplete(
    query: str,
    region: str,
    cache: GapCache,
    force_refresh: bool,
    tracker: Optional[StatusTracker] = None,
) -> Dict[str, Any]:
    if tracker:
        tracker.update_source("autocomplete", status="running", items=0)

    cache_key = f"autocomplete:v1:{normalize_text(query)}:{region.upper()}"
    cached = cache.get(cache_key, force_refresh=force_refresh)
    if cached is not None:
        if tracker:
            tracker.update_source("autocomplete", status=cached.get("status", "ok"), items=len(cached.get("suggestions", [])))
        return cached

    hl = "pt" if region.upper() == "BR" else "en"
    gl = region.upper()
    seed_queries = [
        query,
        f"por que {query}",
        f"como {query}",
        f"{query} shorts",
        f"{query} explicação",
    ] + [f"{query} {ch}" for ch in AUTOCOMPLETE_LETTERS]

    def fetch_seed(q: str) -> List[str]:
        url = (
            "https://suggestqueries.google.com/complete/search"
            f"?client=firefox&ds=yt&hl={hl}&gl={gl}&q={quote_plus(q)}"
        )
        try:
            r = http_get(url, headers=HEADERS, timeout=6)
            if r.status_code != 200:
                return []
            payload = r.json()
            if isinstance(payload, list) and len(payload) >= 2 and isinstance(payload[1], list):
                return [str(s).strip() for s in payload[1] if str(s).strip()]
        except Exception:
            return []
        return []

    seen_norm: set[str] = set()
    suggestions: List[str] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(fetch_seed, q) for q in seed_queries]
        for fut in concurrent.futures.as_completed(futs):
            for s in fut.result():
                n = normalize_text(s)
                if n and n not in seen_norm:
                    seen_norm.add(n)
                    suggestions.append(s)

    status = "ok" if suggestions else "fallback"
    result = {
        "status": status,
        "suggestions": suggestions,
        "note": f"{len(suggestions)} sugestões únicas coletadas do YouTube Autocomplete.",
    }
    if suggestions:
        cache.set(cache_key, "autocomplete", result)
    if tracker:
        tracker.update_source("autocomplete", status=status, items=len(suggestions))
    return result


# =============================================================================
# Coletor 4: Google Trends (gprop=youtube)
# =============================================================================

def _parse_trends_json(raw_text: str) -> Optional[Dict[str, Any]]:
    cleaned = re.sub(r"^\)\]\}'[,]?\s*", "", raw_text or "").strip()
    if not cleaned:
        return None
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        return None


class _TrendsHttpError(RuntimeError):
    def __init__(self, status_code: int, message: str = "") -> None:
        super().__init__(message or f"HTTP {status_code}")
        self.status_code = status_code


def _fetch_trends_for_geo(session: Any, query: str, geo: str, timeout: int = 8) -> Dict[str, Any]:
    explore_req = {
        "comparisonItem": [{"keyword": query, "geo": geo, "time": "today 12-m"}],
        "category": 0,
        "property": "youtube",
    }
    r = session.get(
        "https://trends.google.com/trends/api/explore",
        params={"hl": "pt-BR" if geo == "BR" else "en-US", "tz": "180", "req": json.dumps(explore_req)},
        headers=HEADERS,
        timeout=timeout,
    )
    if r.status_code != 200:
        raise _TrendsHttpError(r.status_code, f"explore HTTP {r.status_code}")
    data = _parse_trends_json(r.text)
    if not data or not data.get("widgets"):
        raise RuntimeError("Resposta sem widgets")

    timeline_values: List[int] = []
    rising_queries: List[str] = []
    top_queries: List[str] = []
    widget_http_errors: List[int] = []

    for w in data.get("widgets") or []:
        wid = str(w.get("id") or "")
        token = w.get("token")
        req_obj = w.get("request")
        if not token or not req_obj:
            continue
        if wid == "TIMESERIES":
            rm = session.get(
                "https://trends.google.com/trends/api/widgetdata/multiline",
                params={"hl": "pt-BR" if geo == "BR" else "en-US", "tz": "180", "req": json.dumps(req_obj), "token": token},
                headers=HEADERS,
                timeout=timeout,
            )
            if rm.status_code == 200:
                mjson = _parse_trends_json(rm.text) or {}
                for pt in (mjson.get("default") or {}).get("timelineData") or []:
                    vals = pt.get("value") or []
                    if vals:
                        timeline_values.append(int(vals[0]))
            else:
                widget_http_errors.append(int(rm.status_code))
        elif wid == "RELATED_QUERIES":
            rr = session.get(
                "https://trends.google.com/trends/api/widgetdata/relatedsearches",
                params={"hl": "pt-BR" if geo == "BR" else "en-US", "tz": "180", "req": json.dumps(req_obj), "token": token},
                headers=HEADERS,
                timeout=timeout,
            )
            if rr.status_code == 200:
                rjson = _parse_trends_json(rr.text) or {}
                ranked_lists = (rjson.get("default") or {}).get("rankedList") or []
                if len(ranked_lists) >= 1:
                    for kw in (ranked_lists[0].get("rankedKeyword") or [])[:10]:
                        q_txt = str(kw.get("query") or "").strip()
                        if q_txt:
                            top_queries.append(q_txt)
                if len(ranked_lists) >= 2:
                    for kw in (ranked_lists[1].get("rankedKeyword") or [])[:10]:
                        q_txt = str(kw.get("query") or "").strip()
                        if q_txt:
                            rising_queries.append(q_txt)
            else:
                widget_http_errors.append(int(rr.status_code))

    http_status = 200
    if widget_http_errors:
        http_status = 429 if 429 in widget_http_errors else widget_http_errors[0]

    direction = "stable"
    avg_interest = 0.0
    if timeline_values:
        avg_interest = round(sum(timeline_values) / len(timeline_values), 1)
        if len(timeline_values) >= 8:
            recent = sum(timeline_values[-4:]) / 4.0
            earlier = sum(timeline_values[:4]) / 4.0
            if recent > earlier * 1.18 + 3:
                direction = "rising"
            elif recent < earlier * 0.82 - 3:
                direction = "declining"
    else:
        direction = "unavailable"

    return {
        "geo": geo,
        "http_status": http_status,
        "trend_direction": direction,
        "interest_avg": avg_interest,
        "rising_queries": rising_queries,
        "top_queries": top_queries,
    }


def collect_google_trends(
    query: str,
    region: str,
    compare_us: bool,
    cache: GapCache,
    force_refresh: bool,
    tracker: Optional[StatusTracker] = None,
    *,
    now_ts: Optional[float] = None,
) -> Dict[str, Any]:
    if tracker:
        tracker.update_source("google_trends", status="running", items=0)

    cache_key = f"gtrends:v2:{normalize_text(query)}:{region.upper()}:{int(compare_us)}"
    cached = cache.get(cache_key, force_refresh=force_refresh, ttl_seconds=CACHE_TTL_SECONDS, now_ts=now_ts)
    if cached is not None:
        if cached.get("status") != "ok":
            # Fallback / 429 respeita TTL curto de 15 minutos
            cached = cache.get(
                cache_key,
                force_refresh=force_refresh,
                ttl_seconds=TRENDS_FALLBACK_TTL_SECONDS,
                now_ts=now_ts,
            )
        if cached is not None:
            if tracker:
                tracker.update_source(
                    "google_trends",
                    status=cached.get("status", "fallback"),
                    items=len(cached.get("rising_queries", [])) + len(cached.get("top_queries", [])),
                )
            return cached

    session = service_session()
    try:
        session.get(f"https://trends.google.com/trends/?geo={region.upper()}", headers=HEADERS, timeout=8)
        br_data = _fetch_trends_for_geo(session, query, region.upper(), timeout=8)
        us_data: Dict[str, Any] = {
            "rising_queries": [],
            "top_queries": [],
            "trend_direction": "unavailable",
            "http_status": None,
        }
        if compare_us and region.upper() != "US":
            try:
                us_data = _fetch_trends_for_geo(session, query, "US", timeout=8)
            except _TrendsHttpError as us_exc:
                us_data["http_status"] = us_exc.status_code
            except Exception:
                pass
        items = len(br_data["rising_queries"]) + len(br_data["top_queries"]) + len(us_data["rising_queries"])
        http_status = br_data.get("http_status", 200)
        is_ok = br_data["trend_direction"] != "unavailable"
        if is_ok:
            note = f"Google Trends YouTube ({region.upper()}): direção {br_data['trend_direction']}."
        elif http_status == 429:
            note = "Google Trends direto bloqueado (HTTP 429, cache 15m)"
        elif http_status and http_status != 200:
            note = f"Google Trends direto bloqueado (HTTP {http_status}, cache 15m)"
        else:
            note = "Google Trends direto sem série temporal disponível (cache 15m)"

        result = {
            "status": "ok" if is_ok else "fallback",
            "trend_direction": br_data["trend_direction"],
            "trend_source": "google_trends" if is_ok else "unavailable",
            "trends_http_status": http_status,
            "interest_avg": br_data["interest_avg"],
            "rising_queries": br_data["rising_queries"],
            "top_queries": br_data["top_queries"],
            "us_rising_queries": us_data["rising_queries"],
            "us_top_queries": us_data["top_queries"],
            "us_trend_direction": us_data["trend_direction"],
            "note": note,
        }
        cache.set(cache_key, "google_trends", result, now_ts=now_ts)
    except _TrendsHttpError as exc:
        http_code = exc.status_code
        note = (
            "Google Trends direto bloqueado (HTTP 429, cache 15m)"
            if http_code == 429
            else f"Google Trends direto bloqueado (HTTP {http_code}, cache 15m)"
        )
        result = {
            "status": "fallback",
            "trend_direction": "unavailable",
            "trend_source": "unavailable",
            "trends_http_status": http_code,
            "interest_avg": 0.0,
            "rising_queries": [],
            "top_queries": [],
            "us_rising_queries": [],
            "us_top_queries": [],
            "us_trend_direction": "unavailable",
            "note": note,
        }
        cache.set(cache_key, "google_trends", result, now_ts=now_ts)
    except Exception as exc:
        result = {
            "status": "fallback",
            "trend_direction": "unavailable",
            "trend_source": "unavailable",
            "trends_http_status": None,
            "interest_avg": 0.0,
            "rising_queries": [],
            "top_queries": [],
            "us_rising_queries": [],
            "us_top_queries": [],
            "us_trend_direction": "unavailable",
            "note": f"Google Trends direto indisponível ({str(exc)[:100]}, cache 15m)",
        }
        cache.set(cache_key, "google_trends", result, now_ts=now_ts)

    finally:
        session.close()

    items = len(result["rising_queries"]) + len(result["top_queries"]) + len(result["us_rising_queries"])
    if tracker:
        tracker.update_source("google_trends", status=result["status"], items=items)
    return result


# =============================================================================
# Tendência Temporal YouTube (30d vs 12m) & Feed RSS Oficial Google Trends
# =============================================================================

def fetch_youtube_recent_30d_videos(
    query: str,
    region: str,
    api_key: str,
    cache: GapCache,
    force_refresh: bool,
    now_utc: Optional[datetime] = None,
) -> Tuple[List[Dict[str, Any]], int]:
    """Busca enxuta dos últimos 30 dias via YouTube Data API v3 (cache 12h)."""
    if not api_key:
        return [], 0

    cache_key = f"yt_recent30d:v1:{normalize_text(query)}:{region.upper()}"
    cached = cache.get(cache_key, force_refresh=force_refresh, ttl_seconds=CACHE_TTL_SECONDS)
    if cached is not None:
        return list(cached), 0

    ref_now = now_utc or datetime.now(timezone.utc)
    published_after = (ref_now - timedelta(days=30)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    base_url = "https://www.googleapis.com/youtube/v3"
    quota_est = 0
    rel_lang = "pt" if region.upper() == "BR" else "en"

    try:
        r = http_get(
            f"{base_url}/search",
            params={
                "part": "snippet",
                "type": "video",
                "q": query,
                "regionCode": region.upper(),
                "relevanceLanguage": rel_lang,
                "publishedAfter": published_after,
                "maxResults": 10,
                "order": "viewCount",
            },
            headers={"X-Goog-Api-Key": api_key},
            timeout=10,
        )
        quota_est += 100
        if r.status_code != 200:
            return [], quota_est
        ids = [
            (item.get("id") or {}).get("videoId")
            for item in (r.json().get("items") or [])
            if (item.get("id") or {}).get("videoId")
        ]
        if not ids:
            cache.set(cache_key, "youtube_api", [])
            return [], quota_est

        rv = http_get(
            f"{base_url}/videos",
            params={
                "part": "snippet,contentDetails,statistics",
                "id": ",".join(ids[:10]),
            },
            headers={"X-Goog-Api-Key": api_key},
            timeout=10,
        )
        quota_est += 1
        if rv.status_code != 200:
            return [], quota_est

        recent_videos: List[Dict[str, Any]] = []
        for item in (rv.json().get("items") or []):
            vid = item.get("id")
            if not vid:
                continue
            snip = item.get("snippet") or {}
            stats = item.get("statistics") or {}
            cdet = item.get("contentDetails") or {}
            dur_sec = parse_iso8601_duration(cdet.get("duration"))
            is_short = 0 < dur_sec <= 65
            recent_videos.append(
                {
                    "video_id": vid,
                    "url": f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}",
                    "title": str(snip.get("title") or "").strip(),
                    "channel_id": str(snip.get("channelId") or ""),
                    "channel_name": str(snip.get("channelTitle") or "").strip(),
                    "published_at": str(snip.get("publishedAt") or ""),
                    "duration_sec": dur_sec,
                    "views": int(stats.get("viewCount") or 0),
                    "likes": int(stats.get("likeCount") or 0),
                    "comment_count": int(stats.get("commentCount") or 0),
                    "subscribers": 0,
                    "is_short": is_short,
                    "region": region.upper(),
                    "source": "youtube_api_recent_30d",
                }
            )
        cache.set(cache_key, "youtube_api", recent_videos)
        return recent_videos, quota_est
    except Exception:
        return [], quota_est


def compute_youtube_temporal_trend(
    videos: Sequence[Dict[str, Any]],
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Calcula direção de tendência real comparando velocidade recente (30d/90d) vs histórico (>90d)."""
    ref_now = now_utc or datetime.now(timezone.utc)
    dedup: Dict[str, Dict[str, Any]] = {}
    for v in videos:
        vid = str(v.get("video_id") or "")
        if not vid:
            continue
        if vid not in dedup or int(v.get("views") or 0) > int(dedup[vid].get("views") or 0):
            dedup[vid] = v

    enriched = [compute_video_metrics(v, ref_now) for v in dedup.values() if parse_iso_datetime(v.get("published_at"))]
    recent_30d = [v for v in enriched if v["age_days"] <= 30]
    recent_90d = [v for v in enriched if v["age_days"] <= 90]
    older = [v for v in enriched if v["age_days"] > 90]

    recent_30d_count = len(recent_30d)
    recent_90d_count = len(recent_90d)
    older_count = len(older)

    recent_vpd_pool = recent_30d if recent_30d_count >= 3 else recent_90d
    recent_median_vpd = round(statistics.median([v["views_per_day"] for v in recent_vpd_pool]), 2) if recent_vpd_pool else 0.0
    older_median_vpd = round(statistics.median([v["views_per_day"] for v in older]), 2) if older else 0.0
    velocity_ratio = round(recent_median_vpd / max(older_median_vpd, 0.5), 2)

    if recent_30d_count >= 3 and (velocity_ratio >= 1.25 or older_count == 0):
        direction = "rising"
    elif (recent_90d_count == 0 and older_count >= 3) or (velocity_ratio <= 0.65 and recent_30d_count <= 1):
        direction = "declining"
    elif len(enriched) >= 3:
        direction = "stable"
    else:
        direction = "unavailable"

    return {
        "trend_direction": direction,
        "temporal_metrics": {
            "recent_30d_count": recent_30d_count,
            "recent_90d_count": recent_90d_count,
            "older_count": older_count,
            "recent_median_vpd": recent_median_vpd,
            "older_median_vpd": older_median_vpd,
            "velocity_ratio": velocity_ratio,
        },
    }


def parse_google_trends_rss_xml(xml_text: str, limit: int = 10) -> List[Dict[str, Any]]:
    """Faz parsing do XML oficial do Google Trends RSS (namespace ht)."""
    if not xml_text or not xml_text.strip():
        return []
    ns = {"ht": "https://trends.google.com/trending/rss"}
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return []

    items: List[Dict[str, Any]] = []
    for elem in root.findall(".//item"):
        title = (elem.findtext("title") or "").strip()
        if not title:
            continue
        approx_traffic = (elem.findtext("ht:approx_traffic", default="", namespaces=ns) or "").strip()
        pub_date = (elem.findtext("pubDate") or "").strip()
        news_title = ""
        news_el = elem.find("ht:news_item", namespaces=ns)
        if news_el is not None:
            news_title = (news_el.findtext("ht:news_item_title", default="", namespaces=ns) or "").strip()
        items.append(
            {
                "title": title,
                "approx_traffic": approx_traffic,
                "pub_date": pub_date,
                "news_title": news_title,
            }
        )
        if len(items) >= limit:
            break
    return items


def collect_google_trends_rss(
    query: str,
    region: str,
    compare_us: bool,
    cache: GapCache,
    force_refresh: bool,
    enabled: bool = True,
    *,
    now_ts: Optional[float] = None,
) -> Dict[str, Any]:
    """Coleta Feed RSS oficial do Google Trends (BR e US) com cache de 1h."""
    if not enabled:
        return {
            "rss_enabled": False,
            "rss_matches": [],
            "rss_trending_br": [],
            "rss_trending_us": [],
            "note": "Feed RSS oficial do Google Trends desativado (--no-use-trends-rss).",
        }

    def fetch_geo_rss(geo: str) -> List[Dict[str, Any]]:
        ck = f"gtrends_rss:v1:{geo.upper()}"
        cached = cache.get(ck, force_refresh=force_refresh, ttl_seconds=TRENDS_RSS_TTL_SECONDS, now_ts=now_ts)
        if cached is not None:
            return list(cached)
        try:
            r = http_get(
                f"https://trends.google.com/trending/rss?geo={geo.upper()}",
                headers=HEADERS,
                timeout=8,
            )
            if r.status_code != 200:
                return []
            parsed = parse_google_trends_rss_xml(r.text, limit=10)
            if parsed:
                cache.set(ck, "google_trends_rss", parsed, now_ts=now_ts)
            return parsed
        except Exception:
            return []

    geo_primary = region.upper()
    primary_items = fetch_geo_rss(geo_primary)
    us_items = fetch_geo_rss("US") if (compare_us and geo_primary != "US") else ([] if geo_primary != "US" else primary_items)
    br_items = primary_items if geo_primary == "BR" else []

    query_tokens = set(tokenize_meaningful(query, min_len=3))
    rss_matches: List[Dict[str, Any]] = []
    seen_match_titles: set[str] = set()

    def scan_matches(items: Sequence[Dict[str, Any]], geo_label: str) -> None:
        if not query_tokens:
            return
        for it in items:
            item_tokens = set(tokenize_meaningful(f"{it.get('title', '')} {it.get('news_title', '')}", min_len=3))
            if query_tokens & item_tokens:
                norm_t = normalize_text(it["title"])
                if norm_t and norm_t not in seen_match_titles:
                    seen_match_titles.add(norm_t)
                    match_entry = dict(it)
                    match_entry["region"] = geo_label
                    rss_matches.append(match_entry)

    scan_matches(primary_items, geo_primary)
    if compare_us and geo_primary != "US":
        scan_matches(us_items, "US")

    return {
        "rss_enabled": True,
        "rss_matches": rss_matches,
        "rss_trending_br": br_items if geo_primary == "BR" else primary_items,
        "rss_trending_us": us_items,
        "note": f"RSS oficial Google Trends: {len(primary_items)} itens ({geo_primary}), {len(us_items)} itens (US), {len(rss_matches)} matches.",
    }


def merge_trends_and_temporal_signals(
    trends_res: Dict[str, Any],
    temporal_res: Dict[str, Any],
    rss_res: Dict[str, Any],
) -> Dict[str, Any]:
    """Combina Google Trends direto, proxy temporal do YouTube e Feed RSS oficial."""
    direct_dir = str(trends_res.get("trend_direction") or "unavailable")
    temporal_dir = str(temporal_res.get("trend_direction") or "unavailable")
    temporal_metrics = dict(temporal_res.get("temporal_metrics") or {
        "recent_30d_count": 0,
        "recent_90d_count": 0,
        "older_count": 0,
        "recent_median_vpd": 0.0,
        "older_median_vpd": 0.0,
        "velocity_ratio": 0.0,
    })
    http_status = trends_res.get("trends_http_status")

    rising_queries = list(trends_res.get("rising_queries") or [])
    for m in rss_res.get("rss_matches") or []:
        t = str(m.get("title") or "").strip()
        if t and t not in rising_queries:
            rising_queries.append(t)

    if direct_dir != "unavailable":
        effective_dir = direct_dir
        trend_source = "google_trends"
        effective_status = "ok"
        note = str(trends_res.get("note") or f"Google Trends direto: {direct_dir}.")
    elif temporal_dir != "unavailable":
        effective_dir = temporal_dir
        trend_source = "youtube_temporal_proxy"
        effective_status = "ok"
        base_note = str(trends_res.get("note") or "Google Trends direto indisponível")
        note = (
            f"{base_note}; tendência real calculada via YouTube 30d vs 12m "
            f"({temporal_dir}, velocity_ratio={temporal_metrics.get('velocity_ratio', 0)}x)."
        )
    else:
        effective_dir = "unavailable"
        trend_source = "unavailable"
        effective_status = "fallback"
        note = str(trends_res.get("note") or "Google Trends direto indisponível e dados temporais insuficientes.")

    merged = dict(trends_res)
    merged.update(
        {
            "status": effective_status,
            "trend_direction": effective_dir,
            "trend_source": trend_source,
            "trends_http_status": http_status,
            "temporal_metrics": temporal_metrics,
            "rising_queries": rising_queries,
            "rss_enabled": bool(rss_res.get("rss_enabled", False)),
            "rss_matches": list(rss_res.get("rss_matches") or []),
            "rss_trending_br": list(rss_res.get("rss_trending_br") or []),
            "rss_trending_us": list(rss_res.get("rss_trending_us") or []),
            "note": note,
        }
    )
    return merged


# =============================================================================
# Motor Determinístico de Análise e Scoring de Gap Content
# =============================================================================

def separate_video_pools(videos: Sequence[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Separa estritamente pool de Longos (>= 120s e não /shorts/) e Shorts (<= 65s ou /shorts/)."""
    longos: List[Dict[str, Any]] = []
    shorts: List[Dict[str, Any]] = []
    for v in videos:
        dur = int(v.get("duration_sec") or 0)
        url = str(v.get("url") or "")
        is_short_url = "/shorts/" in url.lower() or bool(v.get("is_short"))
        if is_short_url or (0 < dur <= 65):
            copy_v = dict(v)
            copy_v["is_short"] = True
            copy_v["format"] = "short"
            shorts.append(copy_v)
        elif dur >= 120 and not is_short_url:
            copy_v = dict(v)
            copy_v["is_short"] = False
            copy_v["format"] = "longo"
            longos.append(copy_v)
    return longos, shorts


def compute_video_metrics(video: Dict[str, Any], now_utc: Optional[datetime] = None) -> Dict[str, Any]:
    """Calcula age_days, age_months, views_per_day, outlier_ratio e engagement_ratio."""
    ref_now = now_utc or datetime.now(timezone.utc)
    pub_dt = parse_iso_datetime(video.get("published_at"))
    if pub_dt:
        age_days = max(1, (ref_now - pub_dt).days)
    else:
        age_days = 180
    age_months = round(age_days / 30.4375, 1)
    views = max(0, int(video.get("views") or 0))
    likes = max(0, int(video.get("likes") or 0))
    comments = max(0, int(video.get("comment_count") or 0))
    subs = max(0, int(video.get("subscribers") or 0))

    views_per_day = round(views / age_days, 2)
    outlier_ratio = round(views / max(subs, 1000), 3)
    engagement_ratio = round((likes + comments * 3) / max(views, 1), 5)

    out = dict(video)
    out.update(
        {
            "age_days": age_days,
            "age_months": age_months,
            "views_per_day": views_per_day,
            "outlier_ratio": outlier_ratio,
            "engagement_ratio": engagement_ratio,
        }
    )
    return out


def mine_comments(comments: Sequence[Dict[str, Any]]) -> Dict[str, List[Dict[str, Any]]]:
    """Classifica comentários reais em 4 buckets: pergunta, pedido_formato, objecao, dor."""
    buckets: Dict[str, List[Dict[str, Any]]] = {
        "pergunta": [],
        "pedido_formato": [],
        "objecao": [],
        "dor": [],
    }
    patterns = {
        "pedido_formato": re.compile(
            r"\b(faz um v[ií]deo|faz v[ií]deo|v[ií]deo longo|parte\s*2|explica melhor|aprofunda|fala sobre|"
            r"quero um v[ií]deo|faz sobre|faz um short|resumo|make a video|part\s*2|deep dive|long video)\b",
            re.I,
        ),
        "objecao": re.compile(
            r"\b(discordo|faltou|n[aã]o falou|esqueceu|superficial|simplista|errado|n[aã]o concordo|"
            r"por[eé]m|mas acho que|na verdade n[aã]o|disagree|missed|superficial)\b",
            re.I,
        ),
        "dor": re.compile(
            r"\b(sofro|me sinto|ansiedade|cansad[oa]|exaust[oa]|n[aã]o consigo|dificuldade|todo dia|"
            r"acontece comigo|preciso de ajuda|vazio|burnout|depress|solid[aã]o|medo de|ang[uú]stia|"
            r"struggling|anxious|exhausted|burned out)\b",
            re.I,
        ),
        "pergunta": re.compile(
            r"(\?|\b(por que|como fazer|como lidar|qual [eé]|o que fazer|ser[aá] que|algu[eé]m sabe|"
            r"why does|how to|what if)\b)",
            re.I,
        ),
    }

    sorted_comments = sorted(comments, key=lambda c: int(c.get("likes") or 0), reverse=True)
    for c in sorted_comments:
        txt = str(c.get("text") or "").strip()
        if len(txt) < 8:
            continue
        matched = False
        for bucket in ("pedido_formato", "objecao", "dor", "pergunta"):
            if patterns[bucket].search(txt):
                buckets[bucket].append(
                    {
                        "text": txt,
                        "likes": int(c.get("likes") or 0),
                        "bucket": bucket,
                        "video_title": str(c.get("video_title") or ""),
                        "video_url": str(c.get("video_url") or ""),
                    }
                )
                matched = True
                break
        if not matched and "?" in txt:
            buckets["pergunta"].append(
                {
                    "text": txt,
                    "likes": int(c.get("likes") or 0),
                    "bucket": "pergunta",
                    "video_title": str(c.get("video_title") or ""),
                    "video_url": str(c.get("video_url") or ""),
                }
            )
    return buckets


def compute_saturated_topics(videos: Sequence[Dict[str, Any]], query: str) -> List[Dict[str, Any]]:
    """Identifica n-grams/temas presentes em >= 50% dos títulos/transcrições."""
    total = len(videos)
    if total < 2:
        return []
    query_tokens = set(tokenize_meaningful(query, min_len=3))
    doc_freq: Counter[str] = Counter()

    for v in videos:
        combined = f"{v.get('title', '')} {v.get('transcript', '')[:500]}"
        toks = tokenize_meaningful(combined, min_len=4)
        terms_in_doc: set[str] = set()
        for t in toks:
            if t not in query_tokens:
                terms_in_doc.add(t)
        for i in range(len(toks) - 1):
            bg = f"{toks[i]} {toks[i + 1]}"
            if not (toks[i] in query_tokens and toks[i + 1] in query_tokens):
                terms_in_doc.add(bg)
        for term in terms_in_doc:
            doc_freq[term] += 1

    saturated: List[Dict[str, Any]] = []
    for term, count in doc_freq.most_common(30):
        pct = round((count / total) * 100.0, 1)
        if pct >= 50.0:
            saturated.append({"topic": term, "coverage_pct": pct, "count": count})
    # Prefere bigramas quando cobrem os mesmos tokens de unigramas
    bigram_words = {w for item in saturated if " " in item["topic"] for w in item["topic"].split()}
    filtered = [item for item in saturated if (" " in item["topic"]) or (item["topic"] not in bigram_words)]
    return filtered[:8]


def find_uncovered_autocomplete(
    suggestions: Sequence[str],
    videos: Sequence[Dict[str, Any]],
    query: str,
) -> List[str]:
    """Identifica sub-queries do autocomplete sem vídeo dedicado recente (<= 18 meses)."""
    recent_titles_tokens = [
        set(tokenize_meaningful(v.get("title", ""), min_len=3))
        for v in videos
        if float(v.get("age_months", 0)) <= 18.0
    ]
    q_norm = normalize_text(query)
    uncovered: List[str] = []
    for s in suggestions:
        s_norm = normalize_text(s)
        if not s_norm or s_norm == q_norm:
            continue
        s_tokens = set(tokenize_meaningful(s, min_len=3))
        if len(s_tokens) < 2:
            continue
        covered = False
        for t_tokens in recent_titles_tokens:
            if not t_tokens:
                continue
            overlap = len(s_tokens & t_tokens) / max(1, len(s_tokens))
            if overlap >= 0.75:
                covered = True
                break
        if not covered:
            uncovered.append(s)
    return uncovered


def calculate_gap_score_longo(
    d_longo: float,
    w_longo: float,
    s_semantico: float,
    x_short_to_long: float,
    bonus_geo: float = 0.0,
) -> float:
    raw = (
        0.30 * clamp(d_longo)
        + 0.25 * clamp(w_longo)
        + 0.25 * clamp(s_semantico)
        + 0.20 * clamp(x_short_to_long)
        + clamp(bonus_geo, 0.0, 15.0)
    )
    return round(clamp(raw, 0.0, 100.0), 1)


def calculate_gap_score_short(
    d_short: float,
    w_short: float,
    s_semantico: float,
    x_long_to_short: float,
    bonus_geo: float = 0.0,
) -> float:
    raw = (
        0.35 * clamp(d_short)
        + 0.20 * clamp(w_short)
        + 0.25 * clamp(s_semantico)
        + 0.20 * clamp(x_long_to_short)
        + clamp(bonus_geo, 0.0, 15.0)
    )
    return round(clamp(raw, 0.0, 100.0), 1)


def _summarize_pool(pool: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    if not pool:
        return {
            "video_count": 0,
            "median_views": 0,
            "median_views_per_day": 0.0,
            "avg_age_months": 0.0,
            "old_videos_pct": 0.0,
            "avg_outlier_ratio": 0.0,
            "top_outlier": None,
        }
    views_list = [v["views"] for v in pool]
    vpd_list = [v["views_per_day"] for v in pool]
    ages = [v["age_months"] for v in pool]
    outliers = [v["outlier_ratio"] for v in pool]
    old_cnt = sum(1 for a in ages if a >= 12.0)
    best = max(pool, key=lambda v: (v["outlier_ratio"], v["views_per_day"]))
    return {
        "video_count": len(pool),
        "median_views": int(round(statistics.median(views_list))),
        "median_views_per_day": round(statistics.median(vpd_list), 1),
        "avg_age_months": round(sum(ages) / len(ages), 1),
        "old_videos_pct": round((old_cnt / len(pool)) * 100.0, 1),
        "avg_outlier_ratio": round(sum(outliers) / len(outliers), 2),
        "top_outlier": {
            "title": best["title"],
            "channel": best["channel_name"],
            "views": best["views"],
            "subscribers": best["subscribers"],
            "outlier_ratio": best["outlier_ratio"],
            "views_per_day": best["views_per_day"],
            "duration_sec": best["duration_sec"],
            "format": best.get("format", "short" if best.get("is_short") else "longo"),
            "url": best["url"],
        },
    }


def _compute_demand_score(
    pool_summary: Dict[str, Any],
    autocomplete_count: int,
    trend_direction: str,
    fallback_cross_vpd: float = 0.0,
) -> float:
    vpd = pool_summary["median_views_per_day"] or (fallback_cross_vpd * 0.5)
    vpd_score = clamp(math.log10(max(vpd, 1.0) + 1.0) * 18.0, 0.0, 52.0)
    outlier_score = clamp(pool_summary["avg_outlier_ratio"] * 9.0, 0.0, 22.0)
    auto_score = clamp(autocomplete_count * 0.65, 0.0, 16.0)
    trend_bonus = {"rising": 12.0, "stable": 6.0, "declining": 2.0}.get(trend_direction, 0.0)
    return round(clamp(vpd_score + outlier_score + auto_score + trend_bonus), 1)


def _compute_weakness_score(
    pool: Sequence[Dict[str, Any]],
    pool_summary: Dict[str, Any],
    comment_buckets: Dict[str, List[Dict[str, Any]]],
) -> float:
    if not pool:
        return 88.0
    scarcity = clamp((10 - min(len(pool), 10)) * 5.5, 0.0, 38.0)
    age_weakness = clamp(pool_summary["old_videos_pct"] * 0.35 + min(pool_summary["avg_age_months"], 36.0) * 0.5, 0.0, 32.0)
    small_ch_cnt = sum(1 for v in pool if v["subscribers"] < 50_000 or v["outlier_ratio"] >= 2.0)
    small_ch_score = clamp((small_ch_cnt / len(pool)) * 22.0, 0.0, 22.0)
    unmet_comments = len(comment_buckets["pergunta"]) + len(comment_buckets["pedido_formato"]) + len(comment_buckets["objecao"])
    comment_score = clamp(unmet_comments * 1.6, 0.0, 14.0)
    return round(clamp(scarcity + age_weakness + small_ch_score + comment_score), 1)


def _compute_semantic_score(
    uncovered_autocomplete: Sequence[str],
    total_autocomplete: int,
    comment_buckets: Dict[str, List[Dict[str, Any]]],
    saturated_topics: Sequence[Dict[str, Any]],
) -> float:
    uncovered_ratio = (len(uncovered_autocomplete) / max(1, total_autocomplete)) if total_autocomplete else 0.0
    auto_gap = clamp(uncovered_ratio * 42.0 + min(len(uncovered_autocomplete), 12) * 1.5, 0.0, 48.0)
    comment_signal = clamp(
        len(comment_buckets["pergunta"]) * 3.0
        + len(comment_buckets["dor"]) * 3.5
        + len(comment_buckets["objecao"]) * 4.0
        + len(comment_buckets["pedido_formato"]) * 4.5,
        0.0,
        34.0,
    )
    sat_contrast = clamp(len(saturated_topics) * 4.5, 0.0, 18.0)
    return round(clamp(auto_gap + comment_signal + sat_contrast), 1)


def _compute_cross_format_scores(
    longos_summary: Dict[str, Any],
    shorts_summary: Dict[str, Any],
    comment_buckets: Dict[str, List[Dict[str, Any]]],
) -> Tuple[float, float]:
    l_vpd = longos_summary["median_views_per_day"]
    s_vpd = shorts_summary["median_views_per_day"]
    l_cnt = longos_summary["video_count"]
    s_cnt = shorts_summary["video_count"]

    pedidos_longo = sum(
        1 for c in comment_buckets["pedido_formato"]
        if re.search(r"longo|aprofunda|parte\s*2|explica melhor|deep dive", c["text"], re.I)
    )
    pedidos_short = sum(
        1 for c in comment_buckets["pedido_formato"]
        if re.search(r"short|resumo|r[aá]pido", c["text"], re.I)
    )

    # Short -> Longo: Shorts têm demanda forte e Longos estão escassos/fracos/antigos
    if s_cnt > 0:
        ratio_s_to_l = (s_vpd + 50.0) / max(l_vpd + 50.0, 50.0)
        x_s2l = (
            clamp(math.log2(max(ratio_s_to_l, 0.5) + 0.5) * 24.0, 0.0, 42.0)
            + clamp((6 - min(l_cnt, 6)) * 6.5, 0.0, 32.0)
            + clamp(longos_summary["old_videos_pct"] * 0.2, 0.0, 16.0)
            + clamp(pedidos_longo * 8.0, 0.0, 16.0)
        )
    else:
        x_s2l = 12.0 + clamp(pedidos_longo * 6.0, 0.0, 18.0)

    # Longo -> Short: Longos têm demanda forte e Shorts estão escassos/fracos
    if l_cnt > 0:
        ratio_l_to_s = (l_vpd + 50.0) / max(s_vpd + 50.0, 50.0)
        x_l2s = (
            clamp(math.log2(max(ratio_l_to_s, 0.5) + 0.5) * 24.0, 0.0, 42.0)
            + clamp((6 - min(s_cnt, 6)) * 6.5, 0.0, 32.0)
            + clamp(shorts_summary["old_videos_pct"] * 0.2, 0.0, 16.0)
            + clamp(pedidos_short * 8.0, 0.0, 16.0)
        )
    else:
        x_l2s = 12.0 + clamp(pedidos_short * 6.0, 0.0, 18.0)

    return round(clamp(x_s2l), 1), round(clamp(x_l2s), 1)


def _format_competitor_item(v: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "title": v["title"],
        "channel": v["channel_name"],
        "views": v["views"],
        "subscribers": v["subscribers"],
        "age_months": v["age_months"],
        "duration_sec": v["duration_sec"],
        "url": v["url"],
    }


def _format_outlier_item(v: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "title": v["title"],
        "channel": v["channel_name"],
        "views": v["views"],
        "subscribers": v["subscribers"],
        "outlier_ratio": v["outlier_ratio"],
        "views_per_day": v["views_per_day"],
        "duration_sec": v["duration_sec"],
        "format": v.get("format", "short" if v.get("is_short") else "longo"),
        "url": v["url"],
    }


def build_gap_analysis(
    query: str,
    mode: str,
    region: str,
    compare_us: bool,
    br_videos_raw: Sequence[Dict[str, Any]],
    us_videos_raw: Sequence[Dict[str, Any]],
    comments_raw: Sequence[Dict[str, Any]],
    autocomplete_data: Dict[str, Any],
    trends_data: Dict[str, Any],
    sources_summary: Dict[str, Any],
    now_utc: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Constrói o objeto completo de rodada para `gaps.json` de forma 100% determinística."""
    ref_now = now_utc or datetime.now(timezone.utc)
    br_enriched = [compute_video_metrics(v, ref_now) for v in br_videos_raw]
    us_enriched = [compute_video_metrics(v, ref_now) for v in us_videos_raw]

    longos, shorts = separate_video_pools(br_enriched)
    all_br = longos + shorts

    longos_summary = _summarize_pool(longos)
    shorts_summary = _summarize_pool(shorts)

    comment_buckets = mine_comments(comments_raw)
    saturated_topics = compute_saturated_topics(all_br, query)
    suggestions = list(autocomplete_data.get("suggestions") or [])
    uncovered_auto = find_uncovered_autocomplete(suggestions, all_br, query)

    trend_dir = str(trends_data.get("trend_direction") or "unavailable")
    d_longo = _compute_demand_score(longos_summary, len(suggestions), trend_dir, shorts_summary["median_views_per_day"])
    d_short = _compute_demand_score(shorts_summary, len(suggestions), trend_dir, longos_summary["median_views_per_day"])
    w_longo = _compute_weakness_score(longos, longos_summary, comment_buckets)
    w_short = _compute_weakness_score(shorts, shorts_summary, comment_buckets)
    s_semantico = _compute_semantic_score(uncovered_auto, len(suggestions), comment_buckets, saturated_topics)
    x_s2l, x_l2s = _compute_cross_format_scores(longos_summary, shorts_summary, comment_buckets)

    # Bônus Geo US -> BR
    us_outliers = sorted(us_enriched, key=lambda v: (v["outlier_ratio"], v["views_per_day"]), reverse=True)
    us_rising = list(trends_data.get("us_rising_queries") or [])
    bonus_geo = 0.0
    if compare_us and (us_outliers or us_rising):
        us_vpd = statistics.median([v["views_per_day"] for v in us_outliers[:5]]) if us_outliers else 0.0
        br_vpd = max(longos_summary["median_views_per_day"], shorts_summary["median_views_per_day"], 1.0)
        if us_vpd > br_vpd * 1.25 or us_rising:
            bonus_geo = round(clamp(4.0 + min(len(us_rising) * 1.5, 4.0) + (4.0 if us_vpd > br_vpd * 2 else 1.5), 0.0, 12.0), 1)

    if x_s2l >= x_l2s + 6:
        cross_dir = "short_to_long"
        cross_score = x_s2l
        cross_summary = (
            f"Shorts sobre '{query}' registram mediana de {format_compact_ptbr(shorts_summary['median_views'])} views "
            f"({shorts_summary['median_views_per_day']}/dia), enquanto Longos têm {longos_summary['video_count']} vídeos "
            f"com média de idade de {longos_summary['avg_age_months']} meses — forte oportunidade Short → Vídeo Longo."
        )
    elif x_l2s >= x_s2l + 6:
        cross_dir = "long_to_short"
        cross_score = x_l2s
        cross_summary = (
            f"Vídeos Longos sobre '{query}' somam mediana de {format_compact_ptbr(longos_summary['median_views'])} views "
            f"({longos_summary['median_views_per_day']}/dia), mas a oferta em Shorts ({shorts_summary['video_count']} vídeos) "
            f"é subexplorada — oportunidade direta Vídeo Longo → Short."
        )
    else:
        cross_dir = "balanced"
        cross_score = round((x_s2l + x_l2s) / 2.0, 1)
        cross_summary = (
            f"Demanda equilibrada entre Longos ({longos_summary['video_count']} vídeos) e Shorts "
            f"({shorts_summary['video_count']} vídeos); a vantagem está em sub-ângulos pouco cobertos."
        )

    saturated_avoid_labels = [
        f"Evitar repetir '{item['topic']}' sem ângulo novo (já presente em {item['coverage_pct']}% dos concorrentes)."
        for item in saturated_topics[:4]
    ]
    if not saturated_avoid_labels:
        saturated_avoid_labels = [
            f"Evitar abordagens genéricas de introdução rasa sobre '{query}' sem mecanismo prático."
        ]

    all_mined_comments = (
        comment_buckets["pedido_formato"][:3]
        + comment_buckets["pergunta"][:3]
        + comment_buckets["dor"][:2]
        + comment_buckets["objecao"][:2]
    )
    trends_queries = list(dict.fromkeys(
        list(trends_data.get("rising_queries") or []) + list(trends_data.get("top_queries") or [])
    ))[:6]

    weak_long = sorted(longos, key=lambda v: (v["age_months"], -v["subscribers"]), reverse=True)[:4]
    weak_short = sorted(shorts, key=lambda v: (v["age_months"], -v["subscribers"]), reverse=True)[:4]
    top_long_outliers = sorted(longos, key=lambda v: (v["outlier_ratio"], v["views_per_day"]), reverse=True)[:4]
    top_short_outliers = sorted(shorts, key=lambda v: (v["outlier_ratio"], v["views_per_day"]), reverse=True)[:4]

    candidates: List[Dict[str, Any]] = []

    def add_candidate(
        gap_type: str,
        fmt: str,
        title: str,
        subscores: Dict[str, float],
        why: str,
        auto_ev: List[str],
        trend_ev: List[str],
        comm_ev: List[Dict[str, Any]],
        weak_ev: List[Dict[str, Any]],
        outlier_ev: List[Dict[str, Any]],
        long_angle: str,
        short_angle: str,
        hook_idea: str,
    ) -> None:
        if fmt == "short":
            score = calculate_gap_score_short(
                subscores["demanda"],
                subscores["fraqueza_oferta"],
                subscores["lacuna_semantica"],
                subscores["gap_cruzado"],
                subscores["bonus_geo"],
            )
        else:
            score = calculate_gap_score_longo(
                subscores["demanda"],
                subscores["fraqueza_oferta"],
                subscores["lacuna_semantica"],
                subscores["gap_cruzado"],
                subscores["bonus_geo"],
            )
        gid = f"gap-{gap_type}-{len(candidates) + 1}"
        candidates.append(
            {
                "id": gid,
                "rank": 0,
                "title": title,
                "format": fmt,
                "gap_type": gap_type,
                "gap_type_label": GAP_TYPE_LABELS.get(gap_type, gap_type),
                "gap_score": score,
                "subscores": subscores,
                "why_it_is_a_gap": why,
                "saturated_angles_to_avoid": saturated_avoid_labels[:3],
                "evidence": {
                    "autocomplete_queries": auto_ev[:6],
                    "trends_queries": trend_ev[:6],
                    "audience_comments": comm_ev[:5],
                    "weak_or_old_competitors": [_format_competitor_item(v) for v in weak_ev[:4]],
                    "demand_outliers": [_format_outlier_item(v) for v in outlier_ev[:4]],
                },
                "execution": {
                    "long_angle": long_angle,
                    "short_angle": short_angle,
                    "hook_idea": hook_idea,
                },
            }
        )

    # 1) Demanda vs. Oferta Fraca (formato principal conforme modo)
    primary_fmt = "short" if mode == "shorts" else "longo"
    primary_d = d_short if primary_fmt == "short" else d_longo
    primary_w = w_short if primary_fmt == "short" else w_longo
    primary_x = x_l2s if primary_fmt == "short" else x_s2l
    primary_summary = shorts_summary if primary_fmt == "short" else longos_summary
    add_candidate(
        gap_type="demanda_vs_oferta",
        fmt=primary_fmt,
        title=f"{query.capitalize()}: a causa invisível que quase nenhum vídeo explica",
        subscores={
            "demanda": primary_d,
            "fraqueza_oferta": primary_w,
            "lacuna_semantica": s_semantico,
            "gap_cruzado": primary_x,
            "bonus_geo": round(bonus_geo * 0.5, 1),
        },
        why=(
            f"Há demanda comprovada ({len(suggestions)} buscas no Autocomplete e mediana de "
            f"{format_compact_ptbr(primary_summary['median_views'])} views / {primary_summary['median_views_per_day']} views/dia), "
            f"enquanto {primary_summary['old_videos_pct']}% dos concorrentes têm mais de 12 meses e "
            f"{len(uncovered_auto)} sub-buscas ainda não possuem vídeo dedicado recente."
        ),
        auto_ev=uncovered_auto[:5] or suggestions[:5],
        trend_ev=trends_queries,
        comm_ev=all_mined_comments,
        weak_ev=weak_short if primary_fmt == "short" else weak_long,
        outlier_ev=top_short_outliers if primary_fmt == "short" else top_long_outliers,
        long_angle=f"Ensaio narrativo de 10–14 min dissecando o mecanismo psicológico oculto por trás de '{query}', com cena cotidiana e virada prática.",
        short_angle=f"Short de 25–30s com diagnóstico direto em 2ª pessoa sobre o custo invisível de '{query}' e pergunta final sem CTA.",
        hook_idea=f"Você acha que '{query}' é falta de força de vontade — mas seu cérebro está usando isso como proteção.",
    )

    # 2) Sub-ângulo Inexplorado (baseado no Autocomplete sem cobertura + comentários)
    top_sub_query = uncovered_auto[0] if uncovered_auto else (suggestions[0] if suggestions else f"por que {query}")
    top_comment_txt = (
        comment_buckets["pergunta"][0]["text"]
        if comment_buckets["pergunta"]
        else (comment_buckets["dor"][0]["text"] if comment_buckets["dor"] else "")
    )
    sub_fmt = "short" if mode == "shorts" else "longo"
    add_candidate(
        gap_type="sub_angulo",
        fmt=sub_fmt,
        title=f"Sub-ângulo sem cobertura: \"{top_sub_query}\"",
        subscores={
            "demanda": round(clamp((primary_d + 6.0)), 1),
            "fraqueza_oferta": round(clamp(primary_w + 5.0), 1),
            "lacuna_semantica": round(clamp(s_semantico + 10.0), 1),
            "gap_cruzado": round(clamp(primary_x * 0.8), 1),
            "bonus_geo": 0.0,
        },
        why=(
            f"A busca '{top_sub_query}' aparece no Autocomplete do YouTube sem vídeo recente dedicado entre os "
            f"{len(all_br)} vídeos analisados"
            + (f", reforçada por dor/pergunta real nos comentários (\"{top_comment_txt[:90]}...\")." if top_comment_txt else ".")
        ),
        auto_ev=uncovered_auto[:6] or suggestions[:6],
        trend_ev=trends_queries,
        comm_ev=comment_buckets["pergunta"][:3] + comment_buckets["dor"][:2],
        weak_ev=weak_long if sub_fmt == "longo" else weak_short,
        outlier_ev=top_long_outliers if sub_fmt == "longo" else top_short_outliers,
        long_angle=f"Responder diretamente à busca '{top_sub_query}' estruturando o vídeo em 3 camadas: sintoma cotidiano, mecanismo mental e saída real.",
        short_angle=f"Abrir com a pergunta exata '{top_sub_query}' nos primeiros 3s e entregar a resposta contraintuitiva em 25s.",
        hook_idea=f"Se você já pesquisou '{top_sub_query}', o problema não está onde todos apontam.",
    )

    # 3) Cross-format Short -> Longo (quando mode inclui longos ou ambos)
    if mode in ("ambos", "longos"):
        add_candidate(
            gap_type="cross_format_short_to_long",
            fmt="longo",
            title=f"Aprofundar em Vídeo Longo o que já viraliza em Shorts sobre {query}",
            subscores={
                "demanda": round(clamp(max(d_longo, d_short * 0.92)), 1),
                "fraqueza_oferta": w_longo,
                "lacuna_semantica": s_semantico,
                "gap_cruzado": x_s2l,
                "bonus_geo": 0.0,
            },
            why=(
                f"Pool de Shorts tem {shorts_summary['video_count']} vídeos com mediana de "
                f"{format_compact_ptbr(shorts_summary['median_views'])} views ({shorts_summary['median_views_per_day']}/dia) "
                f"e outlier médio de {shorts_summary['avg_outlier_ratio']}x, enquanto Longos somam "
                f"{longos_summary['video_count']} vídeos (idade média {longos_summary['avg_age_months']} meses). "
                f"Foram minerados {len(comment_buckets['pedido_formato'])} pedidos explícitos de aprofundamento."
            ),
            auto_ev=uncovered_auto[:4] or suggestions[:4],
            trend_ev=trends_queries,
            comm_ev=comment_buckets["pedido_formato"][:4] + comment_buckets["pergunta"][:2],
            weak_ev=weak_long,
            outlier_ev=top_short_outliers or top_long_outliers,
            long_angle=f"Pegar o gancho validado nos Shorts outliers de '{query}' e expandir em vídeo longo (10–15 min) com história, evidência psicológica e teste prático.",
            short_angle=f"Publicar Short-ponte de 25s recortado da virada principal do vídeo longo para puxar tráfego.",
            hook_idea=f"Você viu isso em 30 segundos no feed, mas ninguém te mostrou o que acontece depois da primeira semana.",
        )

    # 4) Cross-format Longo -> Short (quando mode inclui shorts ou ambos)
    if mode in ("ambos", "shorts"):
        add_candidate(
            gap_type="cross_format_long_to_short",
            fmt="short",
            title=f"Condensar em Short de alto impacto a tese dos vídeos longos sobre {query}",
            subscores={
                "demanda": round(clamp(max(d_short, d_longo * 0.92)), 1),
                "fraqueza_oferta": w_short,
                "lacuna_semantica": s_semantico,
                "gap_cruzado": x_l2s,
                "bonus_geo": 0.0,
            },
            why=(
                f"Vídeos Longos atingem mediana de {format_compact_ptbr(longos_summary['median_views'])} views "
                f"({longos_summary['median_views_per_day']}/dia), mas a cobertura em Shorts "
                f"({shorts_summary['video_count']} vídeos, mediana {format_compact_ptbr(shorts_summary['median_views'])}) "
                f"deixa espaço para sínteses diretas de 25s."
            ),
            auto_ev=[s for s in suggestions if "short" in s.lower()][:4] or uncovered_auto[:4],
            trend_ev=trends_queries,
            comm_ev=comment_buckets["dor"][:3] + comment_buckets["pergunta"][:2],
            weak_ev=weak_short,
            outlier_ev=top_long_outliers or top_short_outliers,
            long_angle=f"Usar os comentários do Short vencedor para validar o próximo episódio longo sobre '{query}'.",
            short_angle=f"Extrair o paradoxo central dos vídeos longos de '{query}' em 80–95 palavras faladas com espelho imediato em 2ª pessoa.",
            hook_idea=f"Em 25 segundos você vai entender por que '{query}' prende gente inteligente todos os dias.",
        )

    # 5) Geo US -> BR (quando compare_us ativo e há evidência US)
    if compare_us and (us_outliers or us_rising):
        top_us_title = us_outliers[0]["title"] if us_outliers else (us_rising[0] if us_rising else query)
        add_candidate(
            gap_type="geo_us_to_br",
            fmt="longo" if mode != "shorts" else "short",
            title=f"Adaptar tendência dos EUA para o Brasil: {top_us_title[:68]}",
            subscores={
                "demanda": round(clamp(max(d_longo, d_short)), 1),
                "fraqueza_oferta": round(clamp(max(w_longo, w_short)), 1),
                "lacuna_semantica": s_semantico,
                "gap_cruzado": round(clamp(max(x_s2l, x_l2s) * 0.7), 1),
                "bonus_geo": max(bonus_geo, 6.0),
            },
            why=(
                f"No mercado US foram identificados {len(us_outliers)} vídeos relevantes "
                + (f"(destaque com {format_compact_ptbr(us_outliers[0]['views'])} views e {us_outliers[0]['outlier_ratio']}x de outlier) " if us_outliers else "")
                + f"e {len(us_rising)} buscas em alta no Trends US ainda pouco adaptadas para o público BR."
            ),
            auto_ev=uncovered_auto[:4],
            trend_ev=us_rising[:5] or trends_queries,
            comm_ev=all_mined_comments[:4],
            weak_ev=weak_long if mode != "shorts" else weak_short,
            outlier_ev=us_outliers[:4],
            long_angle=f"Localizar a estrutura narrativa validada nos EUA para a realidade brasileira, substituindo referências gringas por cenas cotidianas locais.",
            short_angle=f"Testar o gancho US traduzido em Short de 25s antes de produzir o roteiro longo completo.",
            hook_idea=f"Esse padrão sobre '{query}' explodiu lá fora porque dá nome a algo que você faz todo dia sem perceber.",
        )

    # 6) Atualização de vídeos antigos (se houver concorrentes com >= 12 meses ou para garantir diversidade)
    old_competitors = sorted([v for v in all_br if v["age_months"] >= 12.0], key=lambda v: v["views"], reverse=True)
    if old_competitors or len(candidates) < 4:
        oldest = old_competitors[0] if old_competitors else (all_br[0] if all_br else None)
        upd_fmt = "short" if mode == "shorts" else "longo"
        add_candidate(
            gap_type="atualizacao",
            fmt=upd_fmt,
            title=f"Versão atualizada de {query}: o que mudou nos vídeos antigos",
            subscores={
                "demanda": primary_d,
                "fraqueza_oferta": round(clamp(primary_w + 8.0), 1),
                "lacuna_semantica": round(clamp(s_semantico + 4.0), 1),
                "gap_cruzado": round(clamp(primary_x * 0.6), 1),
                "bonus_geo": 0.0,
            },
            why=(
                f"{primary_summary['old_videos_pct']}% dos vídeos analisados têm mais de 12 meses "
                + (
                    f"(ex: \"{oldest['title'][:60]}\" com {format_compact_ptbr(oldest['views'])} views há {oldest['age_months']} meses). "
                    if oldest
                    else ". "
                )
                + "Há demanda contínua para uma abordagem contemporânea, mais direta e sem os clichês da zona saturada."
            ),
            auto_ev=suggestions[:4],
            trend_ev=trends_queries,
            comm_ev=comment_buckets["objecao"][:3] + comment_buckets["pergunta"][:2],
            weak_ev=old_competitors[:4] or weak_long[:4],
            outlier_ev=top_long_outliers[:3] or top_short_outliers[:3],
            long_angle=f"Reconstruir o tema '{query}' com ritmo moderno, exemplos atuais (celular/trabalho/rotina) e respondendo às objeções dos comentários antigos.",
            short_angle=f"Short provocativo desmontando o conselho ultrapassado que domina os vídeos antigos sobre '{query}'.",
            hook_idea=f"Quase tudo que te ensinaram sobre '{query}' há 3 anos está piorando o problema hoje.",
        )

    # Ordena por gap_score decrescente e mantém de 3 a 6 candidatos
    candidates.sort(key=lambda g: g["gap_score"], reverse=True)
    candidates = candidates[:6]
    for idx, g in enumerate(candidates, start=1):
        g["rank"] = idx

    winner_id = candidates[0]["id"] if candidates else None
    run_hash = hashlib.sha1(f"{query}:{mode}:{region}:{ref_now.isoformat()}".encode("utf-8")).hexdigest()[:6]
    run_id = f"gap-{ref_now.strftime('%Y%m%d-%H%M%S')}-{run_hash}"

    sources_summary_out = dict(sources_summary)
    if "autocomplete" in sources_summary_out:
        sources_summary_out["autocomplete"] = dict(sources_summary_out["autocomplete"])
        sources_summary_out["autocomplete"]["uncovered_count"] = len(uncovered_auto)

    return {
        "id": run_id,
        "created_at": ref_now.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "query": query,
        "mode": mode,
        "region": region.upper(),
        "compare_us": bool(compare_us),
        "ai_enhanced": False,
        "sources_summary": sources_summary_out,
        "market_overview": {
            "longos": longos_summary,
            "shorts": shorts_summary,
            "cross_format_opportunity": {
                "direction": cross_dir,
                "score": cross_score,
                "summary": cross_summary,
            },
        },
        "winner_gap_id": winner_id,
        "gaps": candidates,
        "saturated_topics": saturated_topics,
        "methodology_note": (
            "Gap_Longo = 0.30*Demanda + 0.25*Fraqueza_Oferta + 0.25*Lacuna_Semantica + 0.20*Gap_Cruzado(Short->Longo) + bonus_geo; "
            "Gap_Short = 0.35*Demanda + 0.20*Fraqueza_Oferta + 0.25*Lacuna_Semantica + 0.20*Gap_Cruzado(Longo->Short) + bonus_geo. "
            "Pools separados estritamente: Longos (>=120s e não /shorts/) vs Shorts (<=65s ou /shorts/)."
        ),
    }


# =============================================================================
# Persistência de histórico gaps.json
# =============================================================================

def load_gaps_history(gaps_path: Optional[Path] = None) -> List[Dict[str, Any]]:
    gaps_path = workspace_path("_ideas/gaps.json", gaps_path)
    if not gaps_path.exists():
        return []
    try:
        data = json.loads(gaps_path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_gaps_history(runs: List[Dict[str, Any]], gaps_path: Optional[Path] = None) -> None:
    atomic_json(workspace_path("_ideas/gaps.json", gaps_path), runs[:MAX_HISTORY_RUNS])


# =============================================================================
# Orquestração CLI
# =============================================================================

def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Analisador híbrido de Gap Content (YouTube Longos + Shorts).")
    parser.add_argument("--query", required=True, help="Tema/nicho alvo da pesquisa de Gap Content.")
    parser.add_argument("--mode", choices=["ambos", "longos", "shorts"], default="ambos")
    parser.add_argument("--region", default="BR")
    parser.add_argument("--compare-us", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--max-videos", type=int, default=15)
    parser.add_argument("--force-refresh", action="store_true", default=False)
    parser.add_argument("--use-ai", action=argparse.BooleanOptionalAction, default=False)
    parser.add_argument("--use-trends-rss", action=argparse.BooleanOptionalAction, default=True)
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    try:
        workspace_path("_ideas")
    except (OSError, ValueError) as exc:
        print(f"ERRO: {exc}", file=sys.stderr)
        return 2
    utf8_cli()
    query = args.query.strip()
    if not query:
        print("ERRO: --query não pode ser vazio.", file=sys.stderr)
        return 1

    api_key = youtube_api_key()
    secrets = [api_key] if api_key else []
    cache = GapCache()
    tracker = StatusTracker(query=query, mode=args.mode)

    try:
        tracker.update(phase="Coletando 4 fontes em paralelo (API, yt-dlp, Autocomplete, Trends + RSS)...", progress=15)

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            fut_api = pool.submit(
                collect_youtube_api,
                query,
                args.mode,
                args.region,
                args.compare_us,
                args.max_videos,
                api_key,
                cache,
                args.force_refresh,
                tracker,
            )
            fut_recent_30d = pool.submit(
                fetch_youtube_recent_30d_videos,
                query,
                args.region,
                api_key,
                cache,
                args.force_refresh,
            )
            fut_auto = pool.submit(
                collect_autocomplete,
                query,
                args.region,
                cache,
                args.force_refresh,
                tracker,
            )
            fut_trends = pool.submit(
                collect_google_trends,
                query,
                args.region,
                args.compare_us,
                cache,
                args.force_refresh,
                tracker,
            )
            fut_rss = pool.submit(
                collect_google_trends_rss,
                query,
                args.region,
                args.compare_us,
                cache,
                args.force_refresh,
                args.use_trends_rss,
            )
            fut_ytdlp_disc = pool.submit(
                collect_ytdlp_discovery,
                query,
                cache,
                args.force_refresh,
                10,
            )

            api_res = fut_api.result()
            recent_30d_videos, recent_30d_quota = fut_recent_30d.result()
            auto_res = fut_auto.result()
            trends_raw = fut_trends.result()
            rss_res = fut_rss.result()
            ytdlp_disc = fut_ytdlp_disc.result()

        tracker.update(phase="Consolidando vídeos, tendência temporal 30d vs 12m e transcrições...", progress=58)

        # Mescla vídeos da API com descoberta complementar do yt-dlp se API retornou pouco ou falhou
        br_videos: List[Dict[str, Any]] = list(api_res.get("videos") or [])
        seen_ids = {v["video_id"] for v in br_videos}
        if len(br_videos) < 6 or api_res.get("status") != "ok":
            for dv in ytdlp_disc:
                if dv["video_id"] not in seen_ids:
                    br_videos.append(dv)
                    seen_ids.add(dv["video_id"])

        ytdlp_summary = enrich_videos_with_ytdlp(
            br_videos,
            cache=cache,
            force_refresh=args.force_refresh,
            tracker=tracker,
            max_enrich=6,
        )

        # Tendência temporal real YouTube (janela 30d + pool amplo) combinada com Trends direto + RSS
        temporal_res = compute_youtube_temporal_trend(br_videos + recent_30d_videos)
        trends_res = merge_trends_and_temporal_signals(trends_raw, temporal_res, rss_res)
        trends_items = (
            len(trends_res.get("rising_queries") or [])
            + len(trends_res.get("top_queries") or [])
            + len(trends_res.get("rss_trending_br") or [])
            + len(trends_res.get("rss_trending_us") or [])
        )
        tracker.update_source("google_trends", status=trends_res["status"], items=trends_items)

        total_api_quota = int(api_res.get("quota_est") or 0) + int(recent_30d_quota or 0)
        tracker.update_source(
            "youtube_api",
            status=api_res.get("status", "fallback"),
            items=len(api_res.get("videos") or []),
            quota_est=total_api_quota,
        )

        tracker.update(phase="Calculando subscores determinísticos e ranqueando Gap Content...", progress=82)

        sources_summary = {
            "youtube_api": {
                "status": api_res.get("status", "fallback"),
                "items": len(api_res.get("videos") or []),
                "quota_est": total_api_quota,
                "note": sanitize_secrets(str(api_res.get("note") or ""), secrets),
            },
            "yt_dlp": ytdlp_summary,
            "autocomplete": {
                "status": auto_res.get("status", "fallback"),
                "items": len(auto_res.get("suggestions") or []),
                "note": str(auto_res.get("note") or ""),
            },
            "google_trends": {
                "status": trends_res.get("status", "fallback"),
                "items": trends_items,
                "trend_direction": str(trends_res.get("trend_direction") or "unavailable"),
                "trend_source": str(trends_res.get("trend_source") or "unavailable"),
                "trends_http_status": trends_res.get("trends_http_status"),
                "temporal_metrics": trends_res.get("temporal_metrics") or {},
                "rss_enabled": bool(trends_res.get("rss_enabled", False)),
                "rss_matches": list(trends_res.get("rss_matches") or []),
                "rss_trending_br": list(trends_res.get("rss_trending_br") or []),
                "rss_trending_us": list(trends_res.get("rss_trending_us") or []),
                "note": str(trends_res.get("note") or ""),
            },
        }

        run_entry = build_gap_analysis(
            query=query,
            mode=args.mode,
            region=args.region,
            compare_us=args.compare_us,
            br_videos_raw=br_videos,
            us_videos_raw=api_res.get("us_videos") or [],
            comments_raw=api_res.get("comments") or [],
            autocomplete_data=auto_res,
            trends_data=trends_res,
            sources_summary=sources_summary,
        )

        run_entry["ai_status"] = "disabled" if args.use_ai else "not_requested"
        if args.use_ai:
            print("AVISO: síntese de IA indisponível neste worker; resultados determinísticos mantidos.", file=sys.stderr)

        history = load_gaps_history()
        history.insert(0, run_entry)
        save_gaps_history(history)

        tracker.update(
            state="done",
            phase="Análise de Gap Content concluída",
            progress=100,
            last_run_id=run_entry["id"],
            ai_status=run_entry["ai_status"],
            last_error=None,
        )
        winner = next((g for g in run_entry["gaps"] if g["id"] == run_entry["winner_gap_id"]), None)
        winner_info = f"{winner['title']} ({winner['gap_score']}/100)" if winner else "nenhum"
        print(f"OK: {run_entry['id']} | {len(run_entry['gaps'])} gaps | Vencedor: {winner_info}")
        return 0
    except Exception as exc:
        safe_err = sanitize_secrets(str(exc), secrets)
        tracker.update(
            state="error",
            phase="Erro na análise de Gap Content",
            last_error=safe_err,
        )
        print(f"ERRO: {safe_err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
