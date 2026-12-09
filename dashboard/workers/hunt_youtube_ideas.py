"""Caçador automático de Vídeos Longos, Shorts e Canais em Alta (Outliers reais do YouTube).

Busca vídeos recentes no YouTube no nicho escolhido, analisa cada canal descoberto em paralelo
(avatar, inscritos, idade do canal, total de vídeos e views), calcula o multiplicador real
de outlier de cada vídeo (`views / mediana do canal`) e salva snapshots em `_ideas/hunts.json`.

Uso:
    python hunt_youtube_ideas.py --mode longos --query "fotografia analógica" --max-channels 6
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import re
import statistics
import sys
import unicodedata
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote_plus

from _worker_runtime import atomic_json, http_get, utf8_cli, workspace_path


HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/132.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
}

PT_MONTHS = {
    "jan": 1, "fev": 2, "mar": 3, "abr": 4, "mai": 5, "jun": 6,
    "jul": 7, "ago": 8, "set": 9, "out": 10, "nov": 11, "dez": 12,
    "feb": 2, "apr": 4, "may": 5, "aug": 8, "sep": 9, "oct": 10, "dec": 12,
}


def write_status(data: Dict[str, Any]) -> None:
    try:
        atomic_json(workspace_path("_ideas/hunt_status.json"), data)
    except OSError:
        pass


def walk_dicts(obj: Any):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from walk_dicts(v)
    elif isinstance(obj, list):
        for item in obj:
            yield from walk_dicts(item)


def extract_initial_data(html: str) -> Optional[Dict[str, Any]]:
    m = re.search(r"var ytInitialData\s*=\s*(\{.*?\});\s*</script>", html)
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return None


def parse_count(text: Optional[str]) -> int:
    if not text:
        return 0
    s = str(text).replace("\xa0", " ").strip().lower()
    if not s or "sem visualiza" in s or "no views" in s:
        return 0
    mult = 1.0
    if re.search(r"\bbi\b", s) or re.search(r"\d\s*b\b", s):
        mult = 1_000_000_000.0
    elif re.search(r"\bmi\b", s) or re.search(r"\d\s*m\b", s):
        mult = 1_000_000.0
    elif re.search(r"\bmil\b", s) or re.search(r"\d\s*k\b", s):
        mult = 1_000.0
    m = re.search(r"\d[\d.,]*", s)
    if not m:
        return 0
    raw = m.group(0)
    if "," in raw and "." in raw:
        raw = raw.replace(".", "").replace(",", ".")
    elif "," in raw:
        raw = raw.replace(",", ".")
    elif "." in raw:
        parts = raw.split(".")
        if mult == 1.0 and len(parts[-1]) == 3 and len(parts) >= 2:
            raw = "".join(parts)
    try:
        return int(round(float(raw) * mult))
    except ValueError:
        return 0


def format_compact_ptbr(n: int) -> str:
    if n >= 1_000_000_000:
        return f"{n / 1_000_000_000:.1f} bi".replace(".", ",").replace(",0 ", " ")
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f} mi".replace(".", ",").replace(",0 ", " ")
    if n >= 1_000:
        val = n / 1_000.0
        if val >= 100:
            return f"{int(round(val))} mil"
        return f"{val:.1f} mil".replace(".", ",").replace(",0 ", " ")
    return str(n)


def format_multiplier(x: float) -> str:
    if x >= 100:
        return f"{int(round(x))}x"
    if abs(x - round(x)) < 0.05:
        return f"{int(round(x))}x"
    return f"{x:.1f}x".replace(".", ",")


def joined_text_to_age(joined: str) -> str:
    if not joined:
        return ""
    s = unicodedata.normalize("NFD", joined.lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    m = re.search(r"(\d{1,2})\s+de\s+([a-z]{3})[a-z.]*\s+de\s+(\d{4})", s)
    if not m:
        m = re.search(r"([a-z]{3})[a-z.]*\s+(\d{1,2}),?\s+(\d{4})", s)
        if m:
            mon_s, day_s, yr_s = m.group(1), m.group(2), m.group(3)
        else:
            m_yr = re.search(r"(20\d{2}|19\d{2})", s)
            if not m_yr:
                return ""
            yr = int(m_yr.group(1))
            diff_y = max(0, datetime.now().year - yr)
            return f"criado há {diff_y} ano{'s' if diff_y != 1 else ''}" if diff_y > 0 else "criado este ano"
    else:
        day_s, mon_s, yr_s = m.group(1), m.group(2), m.group(3)

    mon = PT_MONTHS.get(mon_s[:3], 1)
    try:
        dt = datetime(int(yr_s), mon, min(28, int(day_s)))
    except ValueError:
        return ""
    days = max(1, (datetime.now() - dt).days)
    if days < 30:
        return f"criado há {days} dia{'s' if days != 1 else ''}"
    months = days // 30
    if months < 12:
        return f"criado há {months} {'mês' if months == 1 else 'meses'}"
    years = days // 365
    return f"criado há {years} ano{'s' if years != 1 else ''}"


def duration_to_seconds(dur: str) -> int:
    if not dur:
        return 0
    parts = [p.strip() for p in dur.strip().split(":")]
    if not all(p.isdigit() for p in parts):
        return 0
    if len(parts) == 2:
        return int(parts[0]) * 60 + int(parts[1])
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
    return 0


def _resolve_short_channel(video_id: str) -> Optional[Tuple[str, str]]:
    """Resolve (author_name, channel_path) de um Short usando o endpoint público oEmbed do YouTube."""
    try:
        r = http_get(
            f"https://www.youtube.com/oembed?url=https://www.youtube.com/shorts/{video_id}&format=json",
            headers=HEADERS,
            timeout=8,
        )
        if r.status_code != 200:
            return None
        payload = r.json()
        author_name = str(payload.get("author_name") or "").strip()
        author_url = str(payload.get("author_url") or "").strip()
        if not author_url:
            return None
        m = re.search(r"youtube\.com(/[^?#]+)", author_url)
        if not m:
            return None
        ch_path = m.group(1).rstrip("/")
        return (author_name or ch_path.lstrip("/@"), ch_path)
    except Exception:
        return None


def _extract_short_seed(sh: Dict[str, Any]) -> Optional[Tuple[str, int, str]]:
    vid = ((((sh.get("onTap") or {}).get("innertubeCommand") or {}).get("reelWatchEndpoint") or {}).get("videoId")) or ""
    if not vid:
        m_id = re.search(r"([A-Za-z0-9_-]{11})$", str(sh.get("entityId") or ""))
        vid = m_id.group(1) if m_id else ""
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
        return None
    acc = str(sh.get("accessibilityText") or "").replace("\xa0", " ")
    ov_meta = sh.get("overlayMetadata") or {}
    title = ((ov_meta.get("primaryText") or {}).get("content")) or acc.split(",")[0].strip()
    views_raw = ((ov_meta.get("secondaryText") or {}).get("content")) or acc
    return (vid, parse_count(views_raw), title)


def _norm_tokens(text: str) -> set[str]:
    s = unicodedata.normalize("NFD", text.lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return {w for w in re.findall(r"[a-z0-9]{4,}", s) if w not in {"shorts", "short", "video", "essay", "viral", "foryou"}}


def search_youtube_channels(queries: List[str], mode: str, max_channels: int) -> List[Dict[str, str]]:
    """Busca vídeos recentes no YouTube e extrai canais únicos promissores (longos ou Shorts)."""
    sp = "EgIIBA%3D%3D"  # Último mês
    found: Dict[str, Dict[str, str]] = {}
    short_seeds: Dict[str, Tuple[int, str]] = {}
    query_tokens = _norm_tokens(" ".join(queries))

    def scan_search_url(url: str) -> None:
        try:
            r = http_get(url, headers=HEADERS, timeout=15)
            data = extract_initial_data(r.text)
            if not data:
                return
        except Exception:
            return

        for o in walk_dicts(data):
            if "videoRenderer" in o:
                v = o["videoRenderer"]
                dur = (v.get("lengthText") or {}).get("simpleText") or ""
                dur_s = duration_to_seconds(dur)
                is_reel = "reelWatchEndpoint" in (v.get("navigationEndpoint") or {})
                if mode == "longos" and (is_reel or (dur_s > 0 and dur_s < 150)):
                    continue
                if mode == "shorts" and not is_reel and (dur_s == 0 or dur_s > 95):
                    continue
                runs = (v.get("ownerText") or {}).get("runs") or []
                if not runs:
                    continue
                ch_name = runs[0].get("text") or ""
                ch_path = ((runs[0].get("navigationEndpoint") or {}).get("browseEndpoint") or {}).get("canonicalBaseUrl") or ""
                if not ch_path:
                    continue
                views = parse_count((v.get("viewCountText") or {}).get("simpleText"))
                prev = found.get(ch_path)
                if not prev or views > prev.get("seed_views", 0):
                    found[ch_path] = {
                        "name": ch_name.strip(),
                        "path": ch_path.strip(),
                        "seed_views": views,
                    }
            elif mode == "shorts" and "shortsLockupViewModel" in o:
                seed = _extract_short_seed(o["shortsLockupViewModel"])
                if seed:
                    vid, views, title = seed
                    if vid not in short_seeds or views > short_seeds[vid][0]:
                        short_seeds[vid] = (views, title)

    for q in queries:
        if mode == "shorts":
            # Termos de vídeo longo como "video essay" reduzem drasticamente os Shorts retornados
            q_clean = re.sub(r"\bvideo\s*essay\b", "", q, flags=re.I).strip()
            q_clean = re.sub(r"\s{2,}", " ", q_clean) or q
            q_full = q_clean if "#shorts" in q_clean.lower() else f"{q_clean} #shorts"
            scan_search_url(f"https://www.youtube.com/results?search_query={quote_plus(q_full)}&sp={sp}")
            # Complementa com busca sem filtro de data caso a janela de 30 dias traga poucos Shorts
            if len(short_seeds) < max_channels * 4:
                scan_search_url(f"https://www.youtube.com/results?search_query={quote_plus(q_full)}")
        else:
            scan_search_url(f"https://www.youtube.com/results?search_query={quote_plus(q)}&sp={sp}")

    if mode == "shorts" and short_seeds:
        # Prioriza Shorts relevantes ao nicho pesquisado (evita ruído de shelves recomendadas)
        def seed_rank(item: Tuple[str, Tuple[int, str]]) -> Tuple[int, int]:
            _, (views, title) = item
            title_toks = _norm_tokens(title)
            overlap = len(title_toks & query_tokens) if query_tokens else 1
            return (1 if overlap > 0 else 0, views)

        ranked_shorts = sorted(short_seeds.items(), key=seed_rank, reverse=True)
        probe_limit = max(24, max_channels * 5)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            fut_map = {
                pool.submit(_resolve_short_channel, vid): (vid, views)
                for vid, (views, _) in ranked_shorts[:probe_limit]
            }
            for fut in concurrent.futures.as_completed(fut_map):
                _, views = fut_map[fut]
                try:
                    resolved = fut.result()
                except Exception:
                    resolved = None
                if not resolved:
                    continue
                ch_name, ch_path = resolved
                prev = found.get(ch_path)
                if not prev or views > prev.get("seed_views", 0):
                    found[ch_path] = {
                        "name": ch_name,
                        "path": ch_path,
                        "seed_views": views,
                    }

    # Prioriza canais com boas views nos vídeos encontrados na busca
    ranked = sorted(found.values(), key=lambda x: x.get("seed_views", 0), reverse=True)
    return ranked[: max_channels * 2]


def fetch_channel_bundle(ch_info: Dict[str, str], mode: str) -> Optional[Dict[str, Any]]:
    """Coleta /about + /videos (ou /shorts) de um canal e calcula multiplicadores reais."""
    ch_path = ch_info["path"]
    if not ch_path.startswith("/"):
        ch_path = "/" + ch_path.lstrip("/")
    if not ch_path.startswith("/@") and not ch_path.startswith("/channel/") and not ch_path.startswith(("/c/", "/user/")):
        ch_path = "/@" + ch_path.lstrip("/")

    if not re.fullmatch(r"/(?:@|channel/|c/|user/)[\w.%-]+", ch_path) or ".." in ch_path:
        return None
    base = f"https://www.youtube.com{ch_path}"
    tab_suffix = "/shorts" if mode == "shorts" else "/videos"

    try:
        r_tab = http_get(base + tab_suffix, headers=HEADERS, timeout=15)
        d_tab = extract_initial_data(r_tab.text)
    except Exception:
        d_tab = None

    try:
        r_about = http_get(base + "/about", headers=HEADERS, timeout=15)
        d_about = extract_initial_data(r_about.text)
    except Exception:
        d_about = None

    if not d_tab:
        return None

    # 1) Metadados do canal (avatar, nome, inscritos, idade, vídeos, views totais)
    name = ch_info.get("name") or ch_path.lstrip("/@")
    avatar = ""
    subs_text = ""
    subs_num = 0
    total_views_text = ""
    total_views_num = 0
    video_count_text = ""
    created_ago = ""

    for src in (d_tab, d_about):
        if not src:
            continue
        for o in walk_dicts(src):
            if "pageHeaderViewModel" in o:
                ph = o["pageHeaderViewModel"]
                t = ((ph.get("title") or {}).get("dynamicTextViewModel") or {}).get("text", {}).get("content")
                if t:
                    name = t.strip()
                imgs = (((ph.get("image") or {}).get("decoratedAvatarViewModel") or {}).get("avatar") or {}).get("avatarViewModel", {}).get("image", {}).get("sources") or []
                if imgs and not avatar:
                    avatar = imgs[-1].get("url") or imgs[0].get("url") or ""
            if "aboutChannelViewModel" in o:
                ab = o["aboutChannelViewModel"]
                if ab.get("subscriberCountText"):
                    subs_text = str(ab["subscriberCountText"]).replace("\xa0", " ").strip()
                    subs_num = parse_count(subs_text)
                if ab.get("viewCountText"):
                    total_views_text = str(ab["viewCountText"]).replace("\xa0", " ").strip()
                    total_views_num = parse_count(total_views_text)
                if ab.get("videoCountText"):
                    video_count_text = str(ab["videoCountText"]).replace("\xa0", " ").strip()
                joined = (ab.get("joinedDateText") or {}).get("content") or ""
                if joined and not created_ago:
                    created_ago = joined_text_to_age(joined)

    # 2) Lista de vídeos (longos via lockupViewModel / videoRenderer; shorts via shortsLockupViewModel)
    raw_videos: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()

    for o in walk_dicts(d_tab):
        if mode == "longos" and "lockupViewModel" in o:
            lm = o["lockupViewModel"]
            vid = str(lm.get("contentId") or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or vid in seen_ids:
                continue
            meta = (lm.get("metadata") or {}).get("lockupMetadataViewModel") or {}
            title = (meta.get("title") or {}).get("content") or ""
            if not title.strip():
                continue

            # Views e publicado há
            views_str = ""
            pub_str = ""
            rows = (((meta.get("metadata") or {}).get("contentMetadataViewModel") or {}).get("metadataRows")) or []
            for row in rows:
                for part in row.get("metadataParts") or []:
                    txt = ((part.get("text") or {}).get("content") or "").replace("\xa0", " ").strip()
                    acc = (part.get("accessibilityLabel") or "").replace("\xa0", " ").strip()
                    if any(w in acc.lower() for w in ("visualiza", "view")) or (not views_str and re.search(r"^\d[\d.,]*(\s*(mil|mi|k|m))?$", txt, re.I)):
                        views_str = acc or txt
                    elif any(w in (txt + " " + acc).lower() for w in ("há ", "ago", "dia", "semana", "mês", "mes", "ano", "hora", "min")):
                        pub_str = txt or acc

            # Duração & Thumbnail
            dur_str = ""
            thumb = f"https://i.ytimg.com/vi/{vid}/hq720.jpg"
            cimg = (lm.get("contentImage") or {}).get("thumbnailViewModel") or {}
            t_sources = (cimg.get("image") or {}).get("sources") or []
            if t_sources:
                thumb = t_sources[-1].get("url") or thumb
            for ov in cimg.get("overlays") or []:
                for b in (ov.get("thumbnailBottomOverlayViewModel") or {}).get("badges") or []:
                    bt = (b.get("thumbnailBadgeViewModel") or {}).get("text")
                    if bt and re.match(r"^\d{1,2}:\d{2}(?::\d{2})?$", bt.strip()):
                        dur_str = bt.strip()

            views_num = parse_count(views_str)
            seen_ids.add(vid)
            raw_videos.append(
                {
                    "video_id": vid,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "title": title.strip(),
                    "thumbnail": thumb,
                    "duration": dur_str,
                    "views": views_num,
                    "views_text": f"{format_compact_ptbr(views_num)} views",
                    "published_ago": pub_str or "recente",
                    "is_short": False,
                    "channel_name": name,
                    "channel_handle": ch_path,
                    "channel_avatar": avatar,
                }
            )

        elif mode == "longos" and "videoRenderer" in o:
            v = o["videoRenderer"]
            vid = str(v.get("videoId") or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or vid in seen_ids:
                continue
            title = "".join(x.get("text", "") for x in (v.get("title", {}).get("runs") or [])).strip()
            if not title:
                continue
            views_num = parse_count((v.get("viewCountText") or {}).get("simpleText"))
            dur_str = (v.get("lengthText") or {}).get("simpleText") or ""
            pub_str = (v.get("publishedTimeText") or {}).get("simpleText") or "recente"
            thumbs = (v.get("thumbnail") or {}).get("thumbnails") or []
            thumb = thumbs[-1].get("url") if thumbs else f"https://i.ytimg.com/vi/{vid}/hq720.jpg"
            seen_ids.add(vid)
            raw_videos.append(
                {
                    "video_id": vid,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "title": title,
                    "thumbnail": thumb,
                    "duration": dur_str,
                    "views": views_num,
                    "views_text": f"{format_compact_ptbr(views_num)} views",
                    "published_ago": pub_str,
                    "is_short": False,
                    "channel_name": name,
                    "channel_handle": ch_path,
                    "channel_avatar": avatar,
                }
            )

        elif mode == "shorts" and "shortsLockupViewModel" in o:
            sh = o["shortsLockupViewModel"]
            vid = ((((sh.get("onTap") or {}).get("innertubeCommand") or {}).get("reelWatchEndpoint") or {}).get("videoId")) or ""
            if not vid:
                m_id = re.search(r"([A-Za-z0-9_-]{11})$", str(sh.get("entityId") or ""))
                vid = m_id.group(1) if m_id else ""
            if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or vid in seen_ids:
                continue
            acc = str(sh.get("accessibilityText") or "").replace("\xa0", " ")
            ov_meta = (sh.get("overlayMetadata") or {})
            title = ((ov_meta.get("primaryText") or {}).get("content")) or acc.split(",")[0].strip()
            views_raw = ((ov_meta.get("secondaryText") or {}).get("content")) or acc
            views_num = parse_count(views_raw)
            tv_sources = ((((sh.get("thumbnailViewModel") or {}).get("thumbnailViewModel") or {}).get("image") or {}).get("sources")) or []
            thumbs = ((((sh.get("onTap") or {}).get("innertubeCommand") or {}).get("reelWatchEndpoint") or {}).get("thumbnail") or {}).get("thumbnails") or []
            if tv_sources and tv_sources[0].get("url"):
                thumb = tv_sources[0]["url"]
            elif thumbs and thumbs[-1].get("url"):
                thumb = thumbs[-1]["url"]
            else:
                thumb = f"https://i.ytimg.com/vi/{vid}/oardefault.jpg"
            seen_ids.add(vid)
            raw_videos.append(
                {
                    "video_id": vid,
                    "url": f"https://www.youtube.com/shorts/{vid}",
                    "title": title.strip() or f"Short {vid}",
                    "thumbnail": thumb,
                    "duration": "Short",
                    "views": views_num,
                    "views_text": f"{format_compact_ptbr(views_num)} views",
                    "published_ago": "Short recente",
                    "is_short": True,
                    "channel_name": name,
                    "channel_handle": ch_path,
                    "channel_avatar": avatar,
                }
            )

    if not raw_videos:
        return None

    # 3) Cálculo real da mediana do canal e multiplicadores de outlier
    nonzero_views = [v["views"] for v in raw_videos if v["views"] > 0]
    median_views = statistics.median(nonzero_views) if nonzero_views else 1.0
    baseline = max(median_views, 100.0)

    for v in raw_videos:
        mult = round(v["views"] / baseline, 1) if baseline > 0 else 0.0
        v["multiplier"] = mult
        v["multiplier_text"] = format_multiplier(mult)

    # Ordena vídeos do canal pelo maior multiplicador.
    raw_videos.sort(key=lambda x: (x["multiplier"], x["views"]), reverse=True)

    # Score do canal em alta: razão entre média dos top 3 vídeos e inscritos (ou mediana)
    top3_avg = sum(v["views"] for v in raw_videos[:3]) / max(1, min(3, len(raw_videos)))
    if subs_num >= 200:
        ch_score = round(top3_avg / subs_num, 1)
    else:
        ch_score = raw_videos[0]["multiplier"]
    ch_score = max(0.1, min(ch_score, 999.0))

    meta_parts = []
    if created_ago:
        meta_parts.append(created_ago)
    if subs_text:
        meta_parts.append(subs_text)
    elif subs_num:
        meta_parts.append(f"{format_compact_ptbr(subs_num)} inscritos")
    if video_count_text:
        meta_parts.append(video_count_text)
    else:
        meta_parts.append(f"{len(raw_videos)} vídeos")
    if total_views_num:
        meta_parts.append(f"{format_compact_ptbr(total_views_num)} views")

    return {
        "id": ch_path.lstrip("/"),
        "name": name,
        "handle": ch_path,
        "url": base,
        "avatar": avatar,
        "created_ago": created_ago,
        "subscribers": subs_num,
        "subscribers_text": subs_text or f"{format_compact_ptbr(subs_num)} inscritos",
        "total_views": total_views_num,
        "total_views_text": f"{format_compact_ptbr(total_views_num)} views" if total_views_num else "",
        "video_count_text": video_count_text or f"{len(raw_videos)} vídeos",
        "meta_line": " · ".join(meta_parts),
        "median_views": int(round(median_views)),
        "multiplier": ch_score,
        "multiplier_text": format_multiplier(ch_score),
        "videos": raw_videos[:14],
    }


def load_hunts() -> List[Dict[str, Any]]:
    path = workspace_path("_ideas/hunts.json")
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_hunts(hunts: List[Dict[str, Any]]) -> None:
    atomic_json(workspace_path("_ideas/hunts.json"), hunts[:20])


def main() -> int:
    parser = argparse.ArgumentParser(description="Caça vídeos e canais em alta no YouTube.")
    parser.add_argument("--mode", choices=["longos", "shorts"], default="longos")
    parser.add_argument("--query", default="")
    parser.add_argument("--channels", default="", help="Lista opcional de @canais separados por vírgula.")
    parser.add_argument("--max-channels", type=int, default=6)
    args = parser.parse_args()
    try:
        workspace_path("_ideas")
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    if not args.query.strip() and not args.channels.strip():
        parser.error("Informe --query ou --channels.")
    if not 1 <= args.max_channels <= 25:
        parser.error("--max-channels deve estar entre 1 e 25.")
    utf8_cli()

    started = datetime.now(timezone.utc).isoformat()
    write_status({
        "state": "running",
        "mode": args.mode,
        "phase": "Buscando vídeos e canais em alta no YouTube...",
        "started_at": started,
        "finished_at": None,
        "channels_found": 0,
        "videos_found": 0,
        "last_error": None,
    })

    try:
        candidates: List[Dict[str, str]] = []
        if args.channels.strip():
            for raw_ch in args.channels.split(","):
                c = raw_ch.strip()
                if not c:
                    continue
                path = c if c.startswith("/") else f"/{c}"
                candidates.append({"name": c.lstrip("/@"), "path": path, "seed_views": 999999})

        queries = [q.strip() for q in args.query.split(",") if q.strip()]
        if queries and len(candidates) < args.max_channels:
            discovered = search_youtube_channels(queries, args.mode, args.max_channels)
            seen = {c["path"].lower() for c in candidates}
            for d in discovered:
                if d["path"].lower() not in seen:
                    candidates.append(d)
                    seen.add(d["path"].lower())

        write_status({
            "state": "running",
            "mode": args.mode,
            "phase": f"Analisando {min(len(candidates), args.max_channels + 3)} canais e calculando outliers...",
            "started_at": started,
            "finished_at": None,
            "channels_found": len(candidates),
            "videos_found": 0,
            "last_error": None,
        })

        channels: List[Dict[str, Any]] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(fetch_channel_bundle, ch, args.mode) for ch in candidates[: args.max_channels + 4]]
            for fut in concurrent.futures.as_completed(futs):
                try:
                    res = fut.result()
                    if res and res.get("videos"):
                        channels.append(res)
                except Exception:
                    continue

        channels.sort(key=lambda c: (c["multiplier"], c["videos"][0]["multiplier"] if c["videos"] else 0), reverse=True)
        channels = channels[: args.max_channels]

        all_videos = [v for c in channels for v in c["videos"]]
        all_videos.sort(key=lambda v: (v["multiplier"], v["views"]), reverse=True)

        if not channels or not all_videos:
            write_status({
                "state": "error",
                "mode": args.mode,
                "phase": "Nenhum canal encontrado",
                "started_at": started,
                "finished_at": datetime.now(timezone.utc).isoformat(),
                "channels_found": 0,
                "videos_found": 0,
                "last_error": "Nenhum canal com vídeos encontrado para essa busca. Tente termos mais amplos.",
            })
            print("AVISO: 0 canais encontrados; snapshot vazio não salvo.", file=sys.stderr)
            return 1

        now_local = datetime.now()
        mode_lbl = "Longos em alta" if args.mode == "longos" else "Shorts em alta"
        hunt_entry = {
            "id": f"hunt-{args.mode}-{now_local.strftime('%Y%m%d-%H%M%S')}",
            "mode": args.mode,
            "label": f"{mode_lbl} {now_local.strftime('%d/%m %H:%M')} ({len(channels)} {'canal' if len(channels) == 1 else 'canais'})",
            "query": args.query,
            "created_at": now_local.isoformat(),
            "channels": channels,
            "videos_count": len(all_videos),
        }

        hunts = [h for h in load_hunts() if (h.get("channels") or [])]
        hunts.insert(0, hunt_entry)
        save_hunts(hunts)

        write_status({
            "state": "done",
            "mode": args.mode,
            "phase": "Caçada concluída",
            "started_at": started,
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "channels_found": len(channels),
            "videos_found": len(all_videos),
            "last_hunt_id": hunt_entry["id"],
            "last_error": None,
        })
        print(f"OK: {hunt_entry['label']} | {len(all_videos)} vídeos analisados.")
        return 0
    except Exception as exc:
        write_status({
            "state": "error",
            "mode": args.mode,
            "phase": "Erro na caçada",
            "started_at": started,
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "last_error": str(exc),
        })
        print(f"ERRO: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
