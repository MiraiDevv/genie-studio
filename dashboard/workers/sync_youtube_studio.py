"""Sincronizador automático de vídeos longos do YouTube Studio -> videos.jsonl.

Varre todos os vídeos LONGOS do YouTube Studio (aba Conteúdo -> Vídeos, ignorando Shorts),
pula automaticamente vídeos que já existem em videos.jsonl (por video_id, URL, slug ou título normalizado),
baixa as thumbnails localmente em `_analytics/thumbnails/` e coleta todos os dados de:
- Título, Descrição, Tags, Data de publicação, URL, Duração, Thumbnail local
- Insights: Visualizações, Tempo de exibição (h), Inscritos ganhos, Impressões, CTR %, Espectadores únicos
- Origens de tráfego (via youtubei/v1/yta_web/join — dados exatos sem arredondamento):
  - Impressões + % por origem
  - CTR % por origem
  - Views + % por origem
  - Duração média por origem
  - Watch time (h) + % por origem
- Retenção e Engajamento: Duração média, % Retenção média, Likes, Dislikes, % Gostei vs Não gostei
- Demografia principal (ou indicação de dados insuficientes)

Uso:
    python sync_youtube_studio.py [--limit N] [--update-existing] [--headless] [--all-visibility]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import unicodedata
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

from _worker_runtime import atomic_bytes, atomic_json, thumbnail_bytes, utf8_cli, workspace_path


def analytics_path(name: str) -> Path:
    return workspace_path(f"_analytics/{name}" if name else "_analytics")


def require_browser_opt_in() -> None:
    if os.environ.get("GENIE_STUDIO_ENABLE_SYNC") != "1":
        raise RuntimeError("Browser sync is disabled. Set GENIE_STUDIO_ENABLE_SYNC=1 to opt in.")


# Mapeamento oficial dos códigos/nomes de origem de tráfego do YouTube Studio -> chaves do SCHEMA.md
TRAFFIC_SOURCE_MAP: Dict[str, str] = {
    # Códigos internos (enumValues do yta_web/join)
    "BROWSE": "navegacao",
    "SUBSCRIBER": "navegacao",
    "YT_RELATED": "videos_sugeridos",
    "RELATED_VIDEO": "videos_sugeridos",
    "SUGGESTED": "videos_sugeridos",
    "YT_CHANNEL": "paginas_do_canal",
    "CHANNEL": "paginas_do_canal",
    "YT_SEARCH": "pesquisa_do_youtube",
    "SEARCH": "pesquisa_do_youtube",
    "PLAYLIST": "playlists",
    "YT_PLAYLIST_PAGE": "playlists",
    "SHORTS": "shorts_relacionados",
    "SHORTS_CONTENT_LINKS": "shorts_relacionados",
    "NOTIFICATION": "notificacoes",
    "UNKNOWN_MOBILE_OR_DIRECT": "direta_ou_desconhecida",
    "NO_LINK_OTHER": "direta_ou_desconhecida",
    "NO_LINK_EMBEDDED": "direta_ou_desconhecida",
    "EXT_URL": "externa",
    "EXTERNAL": "externa",
    "YT_OTHER_PAGE": "outros",
    "END_SCREEN": "outros",
    "ANNOTATION": "outros",
    "ADVERTISING": "anuncios",
    "HASHTAGS": "outros",
    "SOUND_PAGE": "outros",
    # Rótulos PT-BR do YouTube Studio
    "recursos de navegacao": "navegacao",
    "videos sugeridos": "videos_sugeridos",
    "paginas do canal": "paginas_do_canal",
    "pesquisa do youtube": "pesquisa_do_youtube",
    "playlists": "playlists",
    "paginas de playlists": "playlists",
    "shorts relacionados": "shorts_relacionados",
    "feed dos shorts": "shorts_relacionados",
    "notificacoes": "notificacoes",
    "origem direta ou desconhecida": "direta_ou_desconhecida",
    "direta ou desconhecida": "direta_ou_desconhecida",
    "externa": "externa",
    "origem externa": "externa",
    "outros recursos do youtube": "outros",
    "telas finais": "outros",
    "publicidade do youtube": "anuncios",
    # Rótulos EN do YouTube Studio
    "browse features": "navegacao",
    "suggested videos": "videos_sugeridos",
    "channel pages": "paginas_do_canal",
    "youtube search": "pesquisa_do_youtube",
    "related shorts": "shorts_relacionados",
    "notifications": "notificacoes",
    "direct or unknown": "direta_ou_desconhecida",
    "external": "externa",
    "other youtube features": "outros",
}


class StatusTracker:
    def __init__(self) -> None:
        self.data: Dict[str, Any] = {
            "state": "running",
            "phase": "Inicializando",
            "started_at": datetime.now(timezone.utc).isoformat(),
            "finished_at": None,
            "waiting_login": False,
            "current": 0,
            "total": 0,
            "added": 0,
            "updated": 0,
            "skipped": 0,
            "errors": 0,
            "current_video": "",
            "last_error": None,
            "logs": [],
        }
        self._flush()

    def log(self, msg: str, *, phase: Optional[str] = None, waiting_login: Optional[bool] = None) -> None:
        ts = datetime.now().strftime("%H:%M:%S")
        line = f"[{ts}] {msg}"
        print(line, flush=True)
        self.data["logs"].append(line)
        if len(self.data["logs"]) > 120:
            self.data["logs"] = self.data["logs"][-120:]
        if phase is not None:
            self.data["phase"] = phase
        if waiting_login is not None:
            self.data["waiting_login"] = waiting_login
        self._flush()

    def update(self, **kwargs: Any) -> None:
        self.data.update(kwargs)
        self._flush()

    def finish(self, state: str = "done", error: Optional[str] = None) -> None:
        self.data["state"] = state
        self.data["waiting_login"] = False
        self.data["finished_at"] = datetime.now(timezone.utc).isoformat()
        if error:
            self.data["last_error"] = error
        self._flush()

    def _flush(self) -> None:
        try:
            atomic_json(analytics_path("sync_status.json"), self.data)
        except OSError:
            pass


# ── Helpers de normalização, deduplicação e parsing ──────────────────────────

def strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFD", text or "")
    return "".join(ch for ch in nfkd if unicodedata.category(ch) != "Mn")


def normalize_title(title: str) -> str:
    clean = strip_accents(str(title or "")).lower()
    return re.sub(r"[^a-z0-9]+", " ", clean).strip()


def make_slug(text: str, fallback: str = "video") -> str:
    clean = strip_accents(str(text or "")).lower()
    slug = re.sub(r"[^a-z0-9]+", "-", clean).strip("-")
    return (slug[:64].rstrip("-")) or fallback


def extract_video_id(url_or_id: str) -> Optional[str]:
    s = str(url_or_id or "").strip()
    if not s:
        return None
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    try:
        parsed = urlparse(s)
        qs = parse_qs(parsed.query)
        if "v" in qs and re.fullmatch(r"[A-Za-z0-9_-]{11}", qs["v"][0]):
            return qs["v"][0]
        m = re.search(r"/(?:shorts|embed|video|v)/([A-Za-z0-9_-]{11})", parsed.path)
        if m:
            return m.group(1)
        if parsed.netloc.endswith("youtu.be"):
            cand = parsed.path.strip("/").split("/")[0]
            if re.fullmatch(r"[A-Za-z0-9_-]{11}", cand):
                return cand
    except Exception:
        pass
    return None


def map_traffic_source(raw_key: str) -> str:
    if not raw_key:
        return "outros"
    upper = str(raw_key).strip().upper()
    if upper in TRAFFIC_SOURCE_MAP:
        return TRAFFIC_SOURCE_MAP[upper]
    norm = re.sub(r"\s+", " ", strip_accents(str(raw_key)).lower()).strip()
    if norm in TRAFFIC_SOURCE_MAP:
        return TRAFFIC_SOURCE_MAP[norm]
    for k, v in TRAFFIC_SOURCE_MAP.items():
        if k.islower() and k in norm:
            return v
    return make_slug(norm, "outros").replace("-", "_")


def format_seconds_mmss(seconds: Optional[float]) -> Optional[str]:
    if seconds is None:
        return None
    try:
        total = max(0, int(round(float(seconds))))
    except (TypeError, ValueError):
        return None
    hrs, rem = divmod(total, 3600)
    mins, secs = divmod(rem, 60)
    if hrs > 0:
        return f"{hrs}:{mins:02d}:{secs:02d}"
    return f"{mins:02d}:{secs:02d}"


def mmss_to_seconds(mmss: Optional[str]) -> Optional[int]:
    if not mmss or not isinstance(mmss, str):
        return None
    parts = [p.strip() for p in mmss.strip().split(":")]
    if not all(p.isdigit() for p in parts):
        return None
    if len(parts) == 2:
        return int(parts[0]) * 60 + int(parts[1])
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
    return None


def parse_ptbr_number(text: str) -> Optional[float]:
    if text is None:
        return None
    s = str(text).replace("\xa0", " ").strip().lower()
    if not s or s in ("—", "-", "--", "n/a"):
        return None
    mult = 1.0
    if re.search(r"\bmil\b", s) or re.search(r"\d\s*k\b", s):
        mult = 1_000.0
    elif re.search(r"\bmi\b", s) or re.search(r"\d\s*m\b", s):
        mult = 1_000_000.0
    m = re.search(r"[-+]?\d[\d.,]*", s)
    if not m:
        return None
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
        return float(raw) * mult
    except ValueError:
        return None


def compute_features(v: Dict[str, Any]) -> Dict[str, Any]:
    titulo = str(v.get("titulo") or "")
    descricao = str(v.get("descricao") or "")
    thumb = v.get("thumbnail") or {}
    elementos = thumb.get("elementos") or []
    texto_img = str(thumb.get("texto_na_imagem") or "")
    cta = re.search(r"inscrev|se inscrev|coment|inscreva|subscribe|segue|segue o canal", descricao, re.I)
    return {
        "titulo_len": len(titulo),
        "titulo_palavras": len(titulo.split()),
        "titulo_tem_numero": bool(re.search(r"\d", titulo)),
        "titulo_tem_pergunta": "?" in titulo,
        "titulo_tem_voce": bool(re.search(r"\bvoc[eê]\b", titulo, re.I)),
        "titulo_tem_dois_pontos": ":" in titulo,
        "titulo_tem_aspas": any(c in titulo for c in ('"', "“", "”", "‘", "’")),
        "descricao_len": len(descricao),
        "descricao_tem_link": bool(re.search(r"https?://", descricao, re.I)),
        "descricao_tem_cta": bool(cta),
        "thumb_num_elementos": len(elementos),
        "thumb_tem_rosto": "rosto" in [str(e).lower() for e in elementos],
        "thumb_tem_texto": bool(texto_img.strip()),
        "thumb_texto_len": len(texto_img),
    }


def load_existing_db() -> Tuple[Dict[str, Dict[str, Any]], set[str], set[str]]:
    records: Dict[str, Dict[str, Any]] = {}
    known_video_ids: set[str] = set()
    known_titles: set[str] = set()
    db_path = analytics_path("videos.jsonl")
    if not db_path.exists():
        return records, known_video_ids, known_titles
    for line in db_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(rec, dict):
            continue
        rid = str(rec.get("id") or "").strip()
        if not rid:
            continue
        records[rid] = rec
        vid = extract_video_id(rec.get("youtube_video_id") or "") or extract_video_id(rec.get("url") or "")
        if vid:
            known_video_ids.add(vid)
        norm_t = normalize_title(rec.get("titulo") or "")
        if norm_t:
            known_titles.add(norm_t)
    return records, known_video_ids, known_titles


def save_db(records: Dict[str, Dict[str, Any]]) -> None:
    payload = "".join(json.dumps(rec, ensure_ascii=False, sort_keys=True) + "\n" for rec in records.values())
    atomic_bytes(analytics_path("videos.jsonl"), payload.encode("utf-8"))


def load_baseline() -> Optional[Dict[str, Any]]:
    baseline_path = analytics_path("baseline_canal.json")
    if not baseline_path.exists():
        return None
    try:
        return json.loads(baseline_path.read_text(encoding="utf-8"))
    except Exception:
        return None


def download_thumbnail(video_id: str, slug: str) -> Dict[str, str]:
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise ValueError("ID de vídeo inválido.")
    # Use public CDN URLs only. Never send Studio session material or persist signed URLs.
    base = f"https://i.ytimg.com/vi/{video_id}"
    for size in ("maxresdefault", "sddefault", "hqdefault"):
        url = f"{base}/{size}.jpg"
        try:
            content = thumbnail_bytes(url)
        except Exception:
            continue
        if len(content) > 4000 and content.startswith(b"\xff\xd8"):
            filename = f"{make_slug(slug)[:48]}_{video_id}.jpg"
            atomic_bytes(analytics_path(f"thumbnails/{filename}"), content)
            return {"arquivo": f"thumbnails/{filename}", "url": url}
    return {"arquivo": "", "url": f"{base}/hqdefault.jpg"}


def studio_response_path(resp) -> str:
    url = urlparse(resp.url)
    if url.scheme == "https" and url.netloc == "studio.youtube.com" and resp.status == 200:
        return url.path
    return ""


# ── Extração de payloads JSON interceptados do YouTube Studio ────────────────

def safe_parse_yt_json(resp) -> Optional[Dict[str, Any]]:
    try:
        raw = resp.text()
        if not raw:
            return None
        if raw.startswith(")]}'"):
            raw = raw.split("\n", 1)[1]
        data = json.loads(raw)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def walk_dicts(obj: Any):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from walk_dicts(v)
    elif isinstance(obj, list):
        for item in obj:
            yield from walk_dicts(item)


def parse_creator_video_meta(payloads: List[Dict[str, Any]], video_id: str) -> Dict[str, Any]:
    meta: Dict[str, Any] = {
        "titulo": "",
        "descricao": "",
        "tags": [],
        "data_publicacao": None,
        "duracao_seg": None,
        "visibilidade": None,
        "likes_creator": None,
        "dislikes_creator": None,
    }
    for body in payloads:
        for d in walk_dicts(body):
            if d.get("videoId") == video_id:
                if isinstance(d.get("title"), str) and d["title"].strip():
                    meta["titulo"] = d["title"].strip()
                if isinstance(d.get("description"), str) and len(d["description"]) >= len(meta["descricao"]):
                    meta["descricao"] = d["description"]
                tags_obj = d.get("tags")
                if isinstance(tags_obj, dict) and isinstance(tags_obj.get("tags"), list):
                    meta["tags"] = [str(t).strip() for t in tags_obj["tags"] if str(t).strip()]
                elif isinstance(tags_obj, list) and tags_obj:
                    meta["tags"] = [str(t).strip() for t in tags_obj if str(t).strip()]

                for ts_key in ("timePublishedSeconds", "timeCreatedSeconds"):
                    ts_val = d.get(ts_key)
                    if ts_val and not meta["data_publicacao"]:
                        try:
                            dt = datetime.fromtimestamp(int(ts_val), tz=timezone.utc)
                            meta["data_publicacao"] = dt.strftime("%Y-%m-%d")
                        except Exception:
                            pass

                if d.get("lengthSeconds") and not meta["duracao_seg"]:
                    try:
                        meta["duracao_seg"] = int(d["lengthSeconds"])
                    except Exception:
                        pass

                if isinstance(d.get("privacy"), str) and not meta["visibilidade"]:
                    meta["visibilidade"] = d["privacy"]

                # Métricas públicas presentes em get_creator_videos (likesCount / dislikesCount)
                metrics_obj = d.get("metrics") or d.get("publicMetrics")
                if isinstance(metrics_obj, dict):
                    if metrics_obj.get("likesCount") is not None and meta["likes_creator"] is None:
                        try:
                            meta["likes_creator"] = int(metrics_obj["likesCount"])
                        except Exception:
                            pass
                    if metrics_obj.get("dislikesCount") is not None and meta["dislikes_creator"] is None:
                        try:
                            meta["dislikes_creator"] = int(metrics_obj["dislikesCount"])
                        except Exception:
                            pass

    return meta


def parse_yta_join_payloads(payloads: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Extrai totais exatos + tabelas por origem de tráfego do endpoint `youtubei/v1/yta_web/join`."""
    totals: Dict[str, float] = {}
    traffic_abs: Dict[str, Dict[str, float]] = {}
    traffic_pct: Dict[str, Dict[str, float]] = {}

    for body in payloads:
        results = body.get("results")
        if not isinstance(results, list):
            continue
        for res in results:
            rkey = str(res.get("key") or "")
            rt = (res.get("value") or {}).get("resultTable")
            if not isinstance(rt, dict):
                continue
            dim_cols = rt.get("dimensionColumns") or []
            met_cols = rt.get("metricColumns") or []

            # Identifica se é tabela de resumo por TRAFFIC_SOURCE_TYPE (sem dimensão DAY!)
            dim_types = [str((dc.get("dimension") or {}).get("type") or "").upper() for dc in dim_cols]
            is_traffic_summary = ("TRAFFIC_SOURCE_TYPE" in dim_types) and ("DAY" not in dim_types)
            is_totals_only = (len(dim_cols) == 0) or ("TOTALS_SUMS" in rkey)

            dim_values: List[str] = []
            if is_traffic_summary:
                for dc in dim_cols:
                    if str((dc.get("dimension") or {}).get("type") or "").upper() == "TRAFFIC_SOURCE_TYPE":
                        dim_values = (
                            (dc.get("enumValues") or {}).get("values")
                            or (dc.get("strings") or {}).get("values")
                            or []
                        )
                        break

            for mc in met_cols:
                m_meta = mc.get("metric") or {}
                mtype = str(m_meta.get("type") or "").upper()
                as_pct = bool(m_meta.get("asPercentagesOfTotal"))
                if not mtype:
                    continue

                # Extrai bloco de dados (counts / milliseconds / percentages / doubles)
                data_block = (
                    mc.get("counts")
                    or mc.get("milliseconds")
                    or mc.get("percentages")
                    or mc.get("doubles")
                    or {}
                )
                unit = (
                    "milliseconds"
                    if "milliseconds" in mc
                    else ("percentages" if "percentages" in mc else "counts")
                )
                vals = data_block.get("values") if isinstance(data_block, dict) else []
                tot = data_block.get("total") if isinstance(data_block, dict) else None

                # Totais absolutos (ignora asPercentagesOfTotal=True para não sobrescrever valor absoluto)
                if not as_pct:
                    if tot is not None:
                        totals[f"{mtype}__{unit}"] = float(tot)
                        totals[mtype] = float(tot)
                    elif is_totals_only and vals:
                        totals[f"{mtype}__{unit}"] = float(vals[0])
                        totals[mtype] = float(vals[0])

                # Linhas por origem de tráfego
                if is_traffic_summary and dim_values and isinstance(vals, list):
                    undef = set(mc.get("undefinedValueIndices") or [])
                    for idx, raw_dim in enumerate(dim_values):
                        if idx >= len(vals) or idx in undef:
                            continue
                        val = vals[idx]
                        if val is None:
                            continue
                        try:
                            num = float(val)
                        except (TypeError, ValueError):
                            continue
                        src_key = map_traffic_source(raw_dim)
                        if as_pct:
                            traffic_pct.setdefault(src_key, {})[mtype] = round(num, 2)
                        else:
                            row = traffic_abs.setdefault(src_key, {})
                            row[mtype] = num
                            row[f"{mtype}__unit"] = unit

    return {
        "totals": totals,
        "traffic_abs": traffic_abs,
        "traffic_pct": traffic_pct,
    }


def parse_browse_payloads(payloads: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Extrai métricas de cards (`browse`) como Likes, Dislikes, % Gostei e Teste A/B."""
    out: Dict[str, Any] = {
        "likes": None,
        "deslikes": None,
        "pct_gostei": None,
        "ab_variants": [],
    }
    for body in payloads:
        raw = json.dumps(body, ensure_ascii=False)

        # Marcações Gostei / Não gostei (simpleMetricViewModel logo após headline)
        if out["likes"] is None:
            m_like = re.search(
                r'"content":\s*"(?:Marcações\s+Gostei|Likes)"[^\}]{0,180}\}\]\}\},\s*\{"simpleMetricViewModel":\s*\{"value":\s*\{"content":\s*"([^"]+)"',
                raw,
                re.I,
            )
            if m_like:
                val = parse_ptbr_number(m_like.group(1))
                if val is not None:
                    out["likes"] = int(round(val))

        if out["deslikes"] is None:
            m_dis = re.search(
                r'"content":\s*"(?:Marcações\s+Não\s+gostei|Dislikes)"[^\}]{0,180}\}\]\}\},\s*\{"simpleMetricViewModel":\s*\{"value":\s*\{"content":\s*"([^"]+)"',
                raw,
                re.I,
            )
            if m_dis:
                val = parse_ptbr_number(m_dis.group(1))
                if val is not None:
                    out["deslikes"] = int(round(val))

        # Variantes de Teste A/B de miniatura
        for d in walk_dicts(body):
            if "watchTimeShare" in d and isinstance(d.get("watchTimeShare"), (int, float)):
                share = float(d["watchTimeShare"])
                out["ab_variants"].append(
                    {
                        "porcentagem_tempo_de_exibicao": round(share * (100 if share <= 1 else 1), 1),
                        "vencedora": bool(d.get("isWinner") or d.get("winner")),
                        "url": (d.get("thumbnail") or {}).get("url") if isinstance(d.get("thumbnail"), dict) else "",
                    }
                )
    return out


def extract_dom_metrics(dom_by_tab: Dict[str, str]) -> Dict[str, Any]:
    """Extrai métricas limpas do texto renderizado por aba (PT-BR e EN), sem colisões."""
    out: Dict[str, Any] = {}
    overview = dom_by_tab.get("overview") or ""
    reach = dom_by_tab.get("reach") or ""
    engagement = dom_by_tab.get("engagement") or ""
    audience = dom_by_tab.get("audience") or ""
    all_text = "\n".join([overview, reach, engagement, audience])

    # 1) Inscritos (+1, -1, 0) na aba overview
    m_sub = re.search(r"(?:^|\n)Inscritos\s*\n\s*([+-]?\d[\d.,]*)", overview, re.I)
    if not m_sub:
        m_sub = re.search(r"(?:^|\n)Subscribers\s*\n\s*([+-]?\d[\d.,]*)", overview, re.I)
    if m_sub:
        val = parse_ptbr_number(m_sub.group(1))
        if val is not None:
            out["inscritos_ganhos"] = int(round(val))

    # 2) Duração média da visualização + % Retenção média (ex: "Duração média da visualização\nDesde a publicação\n1:51 (14%)")
    m_dur = re.search(
        r"(?:^|\n)(?:Dura[çc][ãa]o m[ée]dia da visualiza[çc][ãa]o|Average view duration)\s*\n(?:(?:Desde a publica[çc][ãa]o|Lifetime)\s*\n)?\s*(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*\(([\d.,]+)%\))?",
        overview + "\n" + engagement,
        re.I,
    )
    if m_dur:
        out["duracao_media"] = m_dur.group(1)
        if m_dur.group(2):
            pct = parse_ptbr_number(m_dur.group(2))
            if pct is not None:
                out["retencao_media"] = round(pct, 1)

    # 3) Marcações "Gostei" vs. "Não gostei" (ex: "Marcações \"Gostei\" vs. \"Não gostei\"\nDesde a publicação\n100,0%")
    m_like_pct = re.search(
        r"(?:Marca[çc][õo]es\s+[\"“]?Gostei[\"”]?\s*(?:\(vs\.|vs\.)\s*[\"“]?N[ãa]o gostei[\"”]?\)?|Likes\s*\(?vs\.\s*dislikes\)?)\s*\n(?:(?:Desde a publica[çc][ãa]o|Lifetime)\s*\n)?\s*([\d.,]+)\s*%",
        all_text,
        re.I,
    )
    if m_like_pct:
        val = parse_ptbr_number(m_like_pct.group(1))
        if val is not None:
            out["pct_gostei"] = round(val, 1)

    # 4) Contagem direta de Gostei / Não gostei (se aparecer no texto da aba Engajamento)
    m_likes_cnt = re.search(r"(?:^|\n)Marca[çc][õo]es\s+Gostei\s*\n\s*([\d.,]+(?:\s*mil)?)", engagement, re.I)
    if m_likes_cnt:
        v = parse_ptbr_number(m_likes_cnt.group(1))
        if v is not None:
            out["likes"] = int(round(v))
    m_dislikes_cnt = re.search(r"(?:^|\n)Marca[çc][õo]es\s+N[ãa]o\s+gostei\s*\n\s*([\d.,]+(?:\s*mil)?)", engagement, re.I)
    if m_dislikes_cnt:
        v = parse_ptbr_number(m_dislikes_cnt.group(1))
        if v is not None:
            out["deslikes"] = int(round(v))

    # 5) Espectadores únicos (aba Alcance ou Público)
    m_uniq = re.search(
        r"(?:^|\n)(?:Espectadores\s+[úu]nicos|Unique viewers)\s*\n\s*([\d.,]+(?:\s*mil|\s*mi)?)",
        reach + "\n" + audience,
        re.I,
    )
    if m_uniq:
        v = parse_ptbr_number(m_uniq.group(1))
        if v is not None:
            out["espectadores_unicos"] = int(round(v))

    # 6) Impressões e CTR (APENAS fallback caso yta_web/join falhe — ancorado no início da linha para NUNCA casar "Visualizações intencionais de impressões")
    m_imp = re.search(
        r"(?:^|\n)(?:Impress[õo]es de miniatura|Impress[õo]es|Impressions)\s*\n(?:(?:Desde a publica[çc][ãa]o|Lifetime)\s*\n)?\s*([\d.,]+(?:\s*mil|\s*mi)?)",
        overview + "\n" + reach,
        re.I,
    )
    if m_imp:
        v = parse_ptbr_number(m_imp.group(1))
        if v is not None:
            out["impressoes_dom"] = int(round(v))

    m_ctr = re.search(
        r"(?:^|\n)(?:Taxa de cliques na miniatura|Taxa de cliques|Impressions click-through rate)\s*\n(?:(?:Desde a publica[çc][ãa]o|Lifetime)\s*\n)?\s*([\d.,]+)\s*%",
        overview + "\n" + reach,
        re.I,
    )
    if m_ctr:
        v = parse_ptbr_number(m_ctr.group(1))
        if v is not None:
            out["ctr_dom"] = round(v, 2)

    # 7) Views e Watch Time fallback
    m_views = re.search(r"(?:^|\n)(?:Visualiza[çc][õo]es|Views)\s*\n\s*([\d.,]+(?:\s*mil|\s*mi)?)", overview, re.I)
    if m_views:
        v = parse_ptbr_number(m_views.group(1))
        if v is not None:
            out["views_dom"] = int(round(v))

    m_wt = re.search(r"(?:^|\n)(?:Tempo de exibi[çc][ãa]o\s*\(horas\)|Watch time\s*\(hours\))\s*\n\s*([\d.,]+)", overview, re.I)
    if m_wt:
        v = parse_ptbr_number(m_wt.group(1))
        if v is not None:
            out["watch_time_dom"] = round(v, 2)

    # 8) Demografia principal
    m_demo = re.search(
        r"(?:Principais informa[çc][õo]es demogr[áa]ficas|Top demographics)\s*\n[^\n]*\n\s*([^\n]+)",
        overview + "\n" + audience,
        re.I,
    )
    if m_demo:
        line = m_demo.group(1).strip()
        if line in ("—", "-", "Não há dados suficientes", "Dados demográficos insuficientes") or "insuficient" in line.lower():
            out["publico_principal"] = "Dados demográficos insuficientes neste período"
        else:
            out["publico_principal"] = line
    elif re.search(r"Dados demogr[áa]ficos insuficientes|Not enough demographic data", all_text, re.I):
        out["publico_principal"] = "Dados demográficos insuficientes neste período"

    return out


def assemble_video_record(
    video_id: str,
    list_row: Dict[str, Any],
    creator_meta: Dict[str, Any],
    join_data: Dict[str, Any],
    browse_data: Dict[str, Any],
    dom_data: Dict[str, Any],
    baseline: Optional[Dict[str, Any]],
    tracker: StatusTracker,
) -> Dict[str, Any]:
    titulo = (creator_meta.get("titulo") or list_row.get("title") or video_id).strip()
    slug = make_slug(titulo, video_id)
    visibility = str(creator_meta.get("visibilidade") or list_row.get("visibility") or "UNKNOWN").upper()
    thumb_info = download_thumbnail(video_id, slug) if visibility == "PUBLIC" else {}

    totals = join_data.get("totals") or {}
    t_abs = join_data.get("traffic_abs") or {}
    t_pct = join_data.get("traffic_pct") or {}

    # 1) Visualizações
    views_raw = totals.get("EXTERNAL_VIEWS")
    if views_raw is None:
        views_raw = dom_data.get("views_dom")
    views_int = int(round(views_raw)) if views_raw is not None else 0

    # 2) Watch time (horas) — EXTERNAL_WATCH_TIME vem em milissegundos no yta_web/join!
    wt_ms = totals.get("EXTERNAL_WATCH_TIME__milliseconds")
    if wt_ms is not None:
        watch_hours = round(wt_ms / 3_600_000.0, 2)
    elif totals.get("EXTERNAL_WATCH_TIME") is not None:
        raw_wt = totals["EXTERNAL_WATCH_TIME"]
        watch_hours = round(raw_wt / 3_600_000.0, 2) if raw_wt > 50_000 else round(raw_wt, 2)
    else:
        watch_hours = dom_data.get("watch_time_dom")

    # 3) Duração média da visualização + % Retenção média
    avg_ms = totals.get("AVERAGE_WATCH_TIME__milliseconds")
    if avg_ms is None and totals.get("AVERAGE_WATCH_TIME") is not None:
        raw_avg = totals["AVERAGE_WATCH_TIME"]
        avg_ms = raw_avg if raw_avg > 1000 else raw_avg * 1000.0
    avg_seconds = (avg_ms / 1000.0) if avg_ms is not None else mmss_to_seconds(dom_data.get("duracao_media"))
    duracao_media = format_seconds_mmss(avg_seconds) if avg_seconds is not None else dom_data.get("duracao_media")

    length_seg = creator_meta.get("duracao_seg") or mmss_to_seconds(list_row.get("duration"))
    retencao_media: Optional[float] = None
    if avg_seconds is not None and length_seg and length_seg > 0:
        retencao_media = round((avg_seconds / float(length_seg)) * 100.0, 1)
    elif dom_data.get("retencao_media") is not None:
        retencao_media = dom_data["retencao_media"]

    # 4) Impressões da miniatura & CTR (%) — EXATOS do yta_web/join!
    imp_raw = totals.get("VIDEO_THUMBNAIL_IMPRESSIONS")
    if imp_raw is None:
        imp_raw = dom_data.get("impressoes_dom")
    imp_int = int(round(imp_raw)) if imp_raw is not None else 0

    ctr_raw = totals.get("VIDEO_THUMBNAIL_IMPRESSIONS_VTR")
    if ctr_raw is not None:
        ctr_pct = round(ctr_raw * 100.0, 2) if (0 < ctr_raw < 0.5) else round(ctr_raw, 2)
    else:
        ctr_pct = dom_data.get("ctr_dom")

    # 5) Inscritos ganhos, Espectadores únicos, Likes, Dislikes, % Gostei vs Não gostei
    subs_int = dom_data.get("inscritos_ganhos")
    if subs_int is None:
        subs_int = 0

    uniques_int = dom_data.get("espectadores_unicos")

    likes_int = browse_data.get("likes")
    if likes_int is None:
        likes_int = creator_meta.get("likes_creator")
    if likes_int is None:
        likes_int = dom_data.get("likes")

    dislikes_int = browse_data.get("deslikes")
    if dislikes_int is None:
        dislikes_int = creator_meta.get("dislikes_creator")
    if dislikes_int is None:
        dislikes_int = dom_data.get("deslikes")

    pct_gostei = dom_data.get("pct_gostei")
    if pct_gostei is None and likes_int is not None and dislikes_int is not None and (likes_int + dislikes_int) > 0:
        pct_gostei = round((likes_int / (likes_int + dislikes_int)) * 100.0, 1)
    # Se temos likes e pct_gostei == 100% mas dislikes não foi exibido no card, infere 0
    if dislikes_int is None and likes_int is not None and pct_gostei is not None and pct_gostei >= 99.9:
        dislikes_int = 0

    # 6) Dicionários completos por origem de tráfego (absolutos + porcentagens!)
    impressoes_por_origem: Dict[str, int] = {}
    impressoes_pct_por_origem: Dict[str, float] = {}
    ctr_por_origem: Dict[str, float] = {}
    views_por_origem: Dict[str, int] = {}
    views_pct_por_origem: Dict[str, float] = {}
    duracao_media_por_origem: Dict[str, str] = {}
    watch_time_horas_por_origem: Dict[str, float] = {}
    watch_time_pct_por_origem: Dict[str, float] = {}

    for src_key, row in t_abs.items():
        if "VIDEO_THUMBNAIL_IMPRESSIONS" in row:
            impressoes_por_origem[src_key] = int(round(row["VIDEO_THUMBNAIL_IMPRESSIONS"]))
        if "VIDEO_THUMBNAIL_IMPRESSIONS_VTR" in row:
            vtr = row["VIDEO_THUMBNAIL_IMPRESSIONS_VTR"]
            ctr_por_origem[src_key] = round(vtr * 100.0, 2) if (0 < vtr < 0.5) else round(vtr, 2)
        if "EXTERNAL_VIEWS" in row:
            views_por_origem[src_key] = int(round(row["EXTERNAL_VIEWS"]))
        if "AVERAGE_WATCH_TIME" in row:
            ms_v = row["AVERAGE_WATCH_TIME"]
            sec_v = ms_v / 1000.0 if row.get("AVERAGE_WATCH_TIME__unit") == "milliseconds" else ms_v
            s_fmt = format_seconds_mmss(sec_v)
            if s_fmt:
                duracao_media_por_origem[src_key] = s_fmt
        if "EXTERNAL_WATCH_TIME" in row:
            wt_v = row["EXTERNAL_WATCH_TIME"]
            hrs_v = wt_v / 3_600_000.0 if row.get("EXTERNAL_WATCH_TIME__unit") == "milliseconds" else wt_v
            watch_time_horas_por_origem[src_key] = round(hrs_v, 3)

    for src_key, prow in t_pct.items():
        if "VIDEO_THUMBNAIL_IMPRESSIONS" in prow:
            impressoes_pct_por_origem[src_key] = prow["VIDEO_THUMBNAIL_IMPRESSIONS"]
        if "EXTERNAL_VIEWS" in prow:
            views_pct_por_origem[src_key] = prow["EXTERNAL_VIEWS"]
        if "EXTERNAL_WATCH_TIME" in prow:
            watch_time_pct_por_origem[src_key] = prow["EXTERNAL_WATCH_TIME"]

    if ctr_pct is not None:
        ctr_por_origem["total"] = ctr_pct
    if views_int:
        views_por_origem["total"] = views_int
    if duracao_media:
        duracao_media_por_origem["total"] = duracao_media
    if watch_hours is not None:
        watch_time_horas_por_origem["total"] = watch_hours

    publico_principal = dom_data.get("publico_principal") or "Dados demográficos insuficientes neste período"

    metricas: Dict[str, Any] = {
        "views": views_int,
        "watch_time_horas": watch_hours,
        "inscritos_ganhos": subs_int,
        "impressoes": imp_int,
        "ctr": ctr_pct,
        "duracao_media": duracao_media,
        "retencao_media": retencao_media,
        "likes": likes_int,
        "deslikes": dislikes_int,
        "pct_gostei": pct_gostei,
        "espectadores_unicos": uniques_int,
        "publico_principal": publico_principal,
    }
    metricas = {k: v for k, v in metricas.items() if v is not None}

    record: Dict[str, Any] = {
        "id": slug,
        "youtube_video_id": video_id,
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "titulo": titulo,
        "descricao": creator_meta.get("descricao") or "",
        "tags": creator_meta.get("tags") or [],
        "data_publicacao": creator_meta.get("data_publicacao") or list_row.get("date") or date.today().isoformat(),
        "formato": "longo",
        "duracao": format_seconds_mmss(length_seg) or list_row.get("duration") or "",
        "visibilidade": visibility,
        "thumbnail": {
            "arquivo": thumb_info.get("arquivo") or "",
            "url": thumb_info.get("url") or "",
            "descricao": "",
            "elementos": [],
            "texto_na_imagem": "",
        },
        "metricas": metricas,
        "impressoes_por_origem": impressoes_por_origem,
        "impressoes_pct_por_origem": impressoes_pct_por_origem,
        "ctr_por_origem": ctr_por_origem,
        "views_por_origem": views_por_origem,
        "views_pct_por_origem": views_pct_por_origem,
        "duracao_media_por_origem": duracao_media_por_origem,
        "watch_time_horas_por_origem": watch_time_horas_por_origem,
        "watch_time_pct_por_origem": watch_time_pct_por_origem,
        "registrado_em": date.today().isoformat(),
        "atualizado_em": date.today().isoformat(),
        "fonte_coleta": "sync_youtube_studio.py (YouTube Studio automático v2)",
    }

    if browse_data.get("ab_variants"):
        record["thumbnail_ab_test"] = {
            "metrica_de_decisao": "porcentagem_de_tempo_de_exibicao",
            "variantes": [{"numero": i + 1, **vr} for i, vr in enumerate(browse_data["ab_variants"])],
        }

    # Comparação automática com baseline_canal.json
    if baseline and isinstance(baseline.get("longo"), dict):
        bl = baseline["longo"]
        bl_ctr = bl.get("ctr")
        bl_views = bl.get("media_por_video")
        bl_range = bl.get("faixa_tipica_views") or [0, 0]
        record["baseline_canal"] = {
            "arquivo": "baseline_canal.json",
            "formato": "longo",
            "ctr_medio": bl_ctr,
            "views_medias": bl_views,
            "faixa_tipica_views": bl_range,
            "periodo": f"{baseline.get('periodo', {}).get('inicio', '')} a {baseline.get('periodo', {}).get('fim', '')}".strip(),
        }
        comp: Dict[str, Any] = {}
        if ctr_pct is not None and bl_ctr:
            comp["ctr_delta_pontos_percentuais"] = round(ctr_pct - bl_ctr, 2)
            comp["ctr_relativo"] = round(ctr_pct / bl_ctr, 2)
        if bl_views:
            comp["views_sobre_media_format"] = round(views_int / bl_views, 2)
            if len(bl_range) == 2:
                comp["views_dentro_da_faixa_tipica"] = bl_range[0] <= views_int <= bl_range[1]
        record["comparacao_baseline"] = comp
        if ctr_pct is not None and bl_ctr:
            record["classificacao"] = "acima" if ctr_pct >= bl_ctr else "abaixo"
        elif bl_views:
            record["classificacao"] = "acima" if views_int >= bl_views else "abaixo"

    record["features"] = compute_features(record)
    tracker.log("Métricas coletadas.")
    return record


# ── Navegação no YouTube Studio via Playwright ───────────────────────────────

def collect_long_videos_list(page, channel_id: str, tracker: StatusTracker, only_public: bool) -> List[Dict[str, Any]]:
    """Percorre todas as páginas da aba Conteúdo -> Vídeos (longos, excluindo Shorts)."""
    videos: Dict[str, Dict[str, Any]] = {}
    url = f"https://studio.youtube.com/channel/{channel_id}/videos/upload"
    tracker.log("Abrindo lista de vídeos longos (Conteúdo → Vídeos)...", phase="Listando vídeos longos")

    intercepted_lists: List[Dict[str, Any]] = []

    def on_response(resp):
        if studio_response_path(resp) == "/youtubei/v1/creator/list_creator_videos":
            body = safe_parse_yt_json(resp)
            if body:
                intercepted_lists.append(body)

    page.on("response", on_response)
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=60_000)
        page.wait_for_timeout(4200)

        for page_idx in range(1, 25):
            for payload in intercepted_lists:
                for d in walk_dicts(payload):
                    vid = d.get("videoId")
                    if not isinstance(vid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
                        continue
                    title = d.get("title")
                    if not isinstance(title, str) or not title.strip():
                        continue
                    is_short = bool(d.get("isShort") or d.get("shortsEligibility") == "SHORTS")
                    length_s = None
                    try:
                        length_s = int(d.get("lengthSeconds")) if d.get("lengthSeconds") else None
                    except Exception:
                        pass
                    if is_short or (length_s is not None and length_s <= 60):
                        continue
                    privacy = str(d.get("privacy") or "UNKNOWN").upper()
                    if privacy == "UNKNOWN" or (only_public and privacy != "PUBLIC"):
                        continue
                    videos[vid] = {
                        "video_id": vid,
                        "title": title.strip(),
                        "visibility": privacy,
                        "duration": format_seconds_mmss(length_s) or "",
                    }
            intercepted_lists.clear()

            tracker.log(f"Página {page_idx}: {len(videos)} vídeo(s) longo(s) encontrado(s) até agora.")

            has_next = page.evaluate(
                """() => {
                  function findNext(root) {
                    if (!root) return null;
                    const btn = root.querySelector?.('#navigate-after');
                    if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') return btn;
                    if (root.shadowRoot) { const r = findNext(root.shadowRoot); if (r) return r; }
                    for (const el of root.children || []) { const r = findNext(el); if (r) return r; }
                    return null;
                  }
                  const btn = findNext(document.body);
                  if (!btn) return false;
                  btn.click();
                  return true;
                }"""
            )
            if not has_next:
                break
            page.wait_for_timeout(3000)
    finally:
        page.remove_listener("response", on_response)

    return list(videos.values())


def scrape_single_video(
    page,
    video_row: Dict[str, Any],
    baseline: Optional[Dict[str, Any]],
    tracker: StatusTracker,
) -> Dict[str, Any]:
    vid = video_row["video_id"]
    creator_payloads: List[Dict[str, Any]] = []
    join_payloads: List[Dict[str, Any]] = []
    browse_payloads: List[Dict[str, Any]] = []

    def on_response(resp):
        path = studio_response_path(resp)
        if path.startswith("/youtubei/v1/creator/"):
            body = safe_parse_yt_json(resp)
            if body:
                creator_payloads.append(body)
        elif path == "/youtubei/v1/yta_web/join":
            body = safe_parse_yt_json(resp)
            if body:
                join_payloads.append(body)
        elif path == "/youtubei/v1/browse":
            body = safe_parse_yt_json(resp)
            if body:
                browse_payloads.append(body)

    page.on("response", on_response)
    dom_by_tab: Dict[str, str] = {}
    try:
        # 1) Detalhes (título, descrição completa, tags, data, duração exata, thumbnail)
        page.goto(f"https://studio.youtube.com/video/{vid}/edit", wait_until="domcontentloaded", timeout=45_000)
        page.wait_for_timeout(2800)

        # 2) Visão Geral (Inscritos, Duração média + %, % Gostei vs Não gostei, Demografia)
        page.goto(
            f"https://studio.youtube.com/video/{vid}/analytics/tab-overview/period-lifetime",
            wait_until="domcontentloaded",
            timeout=45_000,
        )
        page.wait_for_timeout(3200)
        dom_by_tab["overview"] = page.inner_text("body")[:8000]

        # 3) Alcance (Espectadores únicos)
        page.goto(
            f"https://studio.youtube.com/video/{vid}/analytics/tab-reach_viewers/period-lifetime",
            wait_until="domcontentloaded",
            timeout=45_000,
        )
        page.wait_for_timeout(2600)
        dom_by_tab["reach"] = page.inner_text("body")[:6000]

        # 4) Engajamento (Likes e Dislikes em simpleMetricViewModel + % Gostei)
        page.goto(
            f"https://studio.youtube.com/video/{vid}/analytics/tab-interest_viewers/period-lifetime",
            wait_until="domcontentloaded",
            timeout=45_000,
        )
        page.wait_for_timeout(2600)
        dom_by_tab["engagement"] = page.inner_text("body")[:6000]

        # 5) Modo Avançado: yta_web/join com TODAS as 5 métricas exatas + porcentagens por origem
        explore_url = (
            f"https://studio.youtube.com/video/{vid}/analytics/tab-reach_viewers/period-lifetime/explore"
            f"?entity_type=VIDEO&entity_id={vid}&time_period=lifetime&explore_type=TABLE_AND_CHART"
            f"&metric=VIEWS&granularity=DAY"
            f"&t_metrics=VIEWS&t_metrics=WATCH_TIME&t_metrics=AVERAGE_WATCH_TIME"
            f"&t_metrics=VIDEO_THUMBNAIL_IMPRESSIONS&t_metrics=VIDEO_THUMBNAIL_IMPRESSIONS_VTR"
            f"&dimension=TRAFFIC_SOURCE_TYPE&o_column=VIEWS&o_direction=ANALYTICS_ORDER_DIRECTION_DESC"
        )
        page.goto(explore_url, wait_until="domcontentloaded", timeout=45_000)
        page.wait_for_timeout(3800)
    finally:
        page.remove_listener("response", on_response)

    creator_meta = parse_creator_video_meta(creator_payloads, vid)
    join_data = parse_yta_join_payloads(join_payloads)
    browse_data = parse_browse_payloads(browse_payloads)
    dom_data = extract_dom_metrics(dom_by_tab)

    return assemble_video_record(
        video_id=vid,
        list_row=video_row,
        creator_meta=creator_meta,
        join_data=join_data,
        browse_data=browse_data,
        dom_data=dom_data,
        baseline=baseline,
        tracker=tracker,
    )


def launch_browser_context(pw, headless: bool):
    require_browser_opt_in()
    profile_dir = analytics_path(".yt_studio_profile")
    analytics_path(".yt_studio_profile/Default")  # Reject a linked existing browser profile.
    profile_dir.mkdir(parents=True, exist_ok=True)
    return pw.chromium.launch_persistent_context(
        user_data_dir=str(profile_dir), headless=headless, locale="pt-BR",
        viewport={"width": 1360, "height": 900}, accept_downloads=False,
    )


def wait_for_studio_channel(page, tracker: StatusTracker, timeout_sec: int = 300) -> str:
    page.goto("https://studio.youtube.com", wait_until="domcontentloaded", timeout=60_000)
    deadline = time.time() + timeout_sec
    notified_login = False

    while time.time() < deadline:
        cur_url = urlparse(page.url or "")
        m = re.match(r"/channel/(UC[A-Za-z0-9_-]{22})(?:/|$)", cur_url.path)
        if cur_url.scheme == "https" and cur_url.netloc == "studio.youtube.com" and m:
            tracker.update(waiting_login=False)
            return m.group(1)
        if cur_url.netloc == "accounts.google.com" and not notified_login:
            notified_login = True
            tracker.log(
                "Faça login na sua conta Google/YouTube na janela do Chromium que abriu. O script continua automaticamente assim que o YouTube Studio carregar.",
                phase="Aguardando login no YouTube Studio",
                waiting_login=True,
            )
        page.wait_for_timeout(1500)

    raise TimeoutError("Tempo esgotado aguardando o YouTube Studio abrir (verifique o login no Chromium).")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sincroniza vídeos longos do YouTube Studio para videos.jsonl.")
    parser.add_argument("--limit", type=int, default=0, help="Limita a N vídeos (0 = todos).")
    parser.add_argument("--update-existing", action="store_true", help="Atualiza métricas de vídeos já registrados.")
    parser.add_argument("--headless", action="store_true", help="Executa Chromium em modo headless após o primeiro login manual.")
    parser.add_argument("--all-visibility", action="store_true", help="Inclui vídeos privados/rascunhos além de públicos.")
    args = parser.parse_args()

    try:
        analytics_path("")
        require_browser_opt_in()
    except (RuntimeError, ValueError, OSError) as exc:
        parser.error(str(exc))
    utf8_cli()
    try:
        has_profile = analytics_path(".yt_studio_profile/Default").is_dir()
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    if args.headless and not has_profile:
        parser.error("First run must be visible to sign in to the dedicated profile.")
    tracker = StatusTracker()
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        tracker.log(f"Playwright não encontrado: {exc}", phase="Erro")
        tracker.finish("error", str(exc))
        return 1

    try:
        records, known_vids, known_titles = load_existing_db()
        baseline = load_baseline()
        tracker.log(f"Base atual carregada: {len(records)} vídeo(s).", phase="Conectando ao YouTube Studio")
        with sync_playwright() as pw:
            ctx = launch_browser_context(pw, headless=args.headless)
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                channel_id = wait_for_studio_channel(page, tracker)
                tracker.log("YouTube Studio autenticado.", phase="Varrendo vídeos longos")

                long_videos = collect_long_videos_list(
                    page, channel_id, tracker, only_public=not args.all_visibility
                )

                to_process: List[Dict[str, Any]] = []
                skipped = 0
                for item in long_videos:
                    vid = item["video_id"]
                    norm_t = normalize_title(item.get("title") or "")
                    already_exists = (vid in known_vids) or (norm_t in known_titles)
                    if already_exists and not args.update_existing:
                        skipped += 1
                        continue
                    to_process.append(item)

                if args.limit and args.limit > 0:
                    to_process = to_process[: args.limit]

                tracker.update(total=len(to_process), skipped=skipped)
                tracker.log(
                    f"Encontrados {len(long_videos)} longos no canal | {skipped} já existentes (pulados) | {len(to_process)} para coletar.",
                    phase="Coletando métricas e thumbnails",
                )

                added = 0
                updated = 0
                errors = 0
                for idx, row in enumerate(to_process, start=1):
                    tracker.update(current=idx)
                    tracker.log(f"[{idx}/{len(to_process)}] Extraindo métricas...")
                    try:
                        rec = scrape_single_video(page, row, baseline, tracker)
                        if not args.all_visibility and rec["visibilidade"] != "PUBLIC":
                            continue
                        matched_key = None
                        norm_new = normalize_title(rec["titulo"])
                        for k, old in records.items():
                            old_vid = extract_video_id(old.get("youtube_video_id") or "") or extract_video_id(old.get("url") or "")
                            if old_vid == rec["youtube_video_id"] or normalize_title(old.get("titulo") or "") == norm_new:
                                matched_key = k
                                break
                        if matched_key:
                            old_rec = records[matched_key]
                            merged = {**old_rec, **rec, "id": matched_key}
                            if not rec["thumbnail"].get("descricao") and old_rec.get("thumbnail", {}).get("descricao"):
                                merged["thumbnail"] = {
                                    **old_rec["thumbnail"],
                                    **{k: v for k, v in rec["thumbnail"].items() if v},
                                }
                            merged["features"] = compute_features(merged)
                            records[matched_key] = merged
                            updated += 1
                        else:
                            records[rec["id"]] = rec
                            added += 1
                        known_vids.add(rec["youtube_video_id"])
                        known_titles.add(norm_new)
                        save_db(records)
                        tracker.update(added=added, updated=updated)
                    except Exception as exc:
                        errors += 1
                        tracker.update(errors=errors)
                        tracker.log(f"Erro ao coletar vídeo ({type(exc).__name__}).")

                tracker.log(
                    f"Sincronização concluída! +{added} novo(s), {updated} atualizado(s), {skipped} pulado(s), {errors} erro(s). Total na base: {len(records)}.",
                    phase="Concluído",
                )
                tracker.finish("done")
                return 0
            finally:
                ctx.close()
    except Exception as exc:
        message = f"Falha na sincronização ({type(exc).__name__}). Verifique Chromium e o login no perfil dedicado."
        tracker.log(message, phase="Erro")
        tracker.finish("error", message)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
