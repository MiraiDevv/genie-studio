"""Outliers & Gap Content Finder (BR + US) para o Genie Studio.

Dado um nicho (ex.: "filosofia", "psicologia", "estoicismo", "finanças"):
1. Traduz automaticamente o nicho PT -> EN (dicionário curado + fallback público) e
   busca vídeos em paralelo no YouTube BR e no YouTube US (API v3 com fallback zero-quota).
2. Calcula o multiplicador REAL de outlier de cada vídeo (`views / mediana recente do canal`,
   obtida em paralelo do próprio canal, com fallback rotulado `views / inscritos`).
3. Para os maiores outliers descobertos nos EUA (e nos top outliers BR), pesquisa
   AUTOMATICAMENTE o tema traduzido no YouTube BR para verificar se existe Gap Content real
   (cobertura direta no BR, vídeos recentes nos últimos 90d/365d, teto de views BR vs US).
4. Opcionalmente, envia o dossiê assinado (HMAC) ao provedor e modelo escolhidos pelo
   usuário no Hermes para gerar um plano de ação com títulos PT-BR, ganchos 0-30s e ângulos.
"""
from __future__ import annotations

import concurrent.futures
import hmac
import hashlib
import json
import math
import os
import re
import secrets
import statistics
import threading
import time
import unicodedata
from contextvars import copy_context
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Any, Callable, Literal
from urllib.parse import quote_plus

import requests
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, StringConstraints

from . import keyword_companion as kc
from . import research_provider

Effort = Literal['none', 'low', 'medium', 'high', 'xhigh', 'max']
FormatMode = Literal['all', 'longos', 'shorts']
Brief = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1800)]

_SIGN_KEY = secrets.token_bytes(32)
_SCAN_JOBS_LOCK = threading.Lock()
_SCAN_JOBS: dict[str, dict[str, Any]] = {}
_CURATE_JOBS_LOCK = threading.Lock()
_CURATE_JOBS: dict[str, dict[str, Any]] = {}

_CHANNEL_CACHE_LOCK = threading.Lock()
_CHANNEL_CACHE: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
_CHANNEL_CACHE_TTL = 1800.0  # 30 minutos

_TRANSLATE_CACHE_LOCK = threading.Lock()
_TRANSLATE_CACHE: dict[tuple[str, str, str], str] = {}

_UA = kc._UA
_YT_API_BASE = kc._YT_API_BASE
_CONSENT_COOKIE = {'CONSENT': 'YES+cb.20210328-17-p0.en+FX+667'}

NICHE_PRESETS: list[dict[str, str]] = [
    {'label': 'Filosofia', 'query_pt': 'filosofia', 'query_en': 'philosophy'},
    {'label': 'Psicologia', 'query_pt': 'psicologia', 'query_en': 'psychology'},
    {'label': 'Estoicismo', 'query_pt': 'estoicismo', 'query_en': 'stoicism'},
    {'label': 'Neurociência', 'query_pt': 'neurociência', 'query_en': 'neuroscience'},
    {'label': 'História', 'query_pt': 'história', 'query_en': 'history documentary'},
    {'label': 'Finanças', 'query_pt': 'finanças pessoais', 'query_en': 'personal finance'},
    {'label': 'IA & Tech', 'query_pt': 'inteligência artificial', 'query_en': 'artificial intelligence'},
    {'label': 'Produtividade', 'query_pt': 'produtividade', 'query_en': 'productivity'},
    {'label': 'Geopolítica', 'query_pt': 'geopolítica', 'query_en': 'geopolitics'},
    {'label': 'Cinema', 'query_pt': 'análise de filmes', 'query_en': 'film analysis'},
]

NICHE_PT_TO_EN: dict[str, str] = {
    'filosofia': 'philosophy',
    'filosofia moderna': 'modern philosophy',
    'filosofia antiga': 'ancient philosophy',
    'filosofia estoica': 'stoic philosophy',
    'estoicismo': 'stoicism',
    'psicologia': 'psychology',
    'psicologia sombria': 'dark psychology',
    'psicologia comportamental': 'behavioral psychology',
    'comportamento humano': 'human behavior psychology',
    'neurociencia': 'neuroscience',
    'saude mental': 'mental health',
    'ansiedade': 'anxiety psychology',
    'historia': 'history',
    'historia antiga': 'ancient history',
    'mitologia': 'mythology',
    'geopolitica': 'geopolitics',
    'economia': 'economics',
    'financas': 'personal finance',
    'financas pessoais': 'personal finance',
    'investimentos': 'investing',
    'dinheiro': 'money psychology',
    'produtividade': 'productivity',
    'habitos': 'habits self improvement',
    'desenvolvimento pessoal': 'self improvement',
    'inteligencia artificial': 'artificial intelligence',
    'ia': 'artificial intelligence',
    'tecnologia': 'technology',
    'programacao': 'programming',
    'ciencia': 'science',
    'fisica': 'physics',
    'astronomia': 'astronomy space',
    'biologia': 'biology',
    'sociologia': 'sociology',
    'politica': 'politics',
    'religiao': 'religion',
    'biblia': 'bible history',
    'literatura': 'literature',
    'livros': 'books philosophy',
    'cinema': 'film analysis',
    'analise de filmes': 'film analysis',
    'anime': 'anime video essay',
    'games': 'video game essay',
    'jogos': 'video game analysis',
    'misterio': 'unsolved mysteries',
    'crime real': 'true crime',
    'negocios': 'business',
    'empreendedorismo': 'entrepreneurship',
    'marketing': 'marketing strategy',
    'design': 'design thinking',
    'arquitetura': 'architecture',
    'musica': 'music theory analysis',
    'fitness': 'fitness science',
    'nutricao': 'nutrition science',
}

_PROBE_STOPWORDS = frozenset(kc._STOPWORDS | {
    'como', 'porque', 'por', 'voce', 'voces', 'seu', 'sua', 'seus', 'suas', 'isso', 'este', 'esta',
    'esse', 'essa', 'mais', 'menos', 'muito', 'tudo', 'nada', 'aqui', 'agora', 'hoje', 'sempre',
    'nunca', 'sobre', 'entre', 'contra', 'fazer', 'pode', 'vai', 'sao', 'esta', 'estao', 'tem',
    'nao', 'sim', 'mas', 'video', 'youtube', 'shorts', 'short', 'parte', 'completo', 'explicado',
    'why', 'how', 'what', 'when', 'where', 'who', 'this', 'that', 'your', 'you', 'will', 'can',
    'not', 'but', 'about', 'into', 'just', 'more', 'than', 'they', 'them', 'their', 'our', 'all',
    'new', 'best', 'full', 'video', 'essay', 'explained', 'actually', 'really', 'never', 'always',
    'make', 'makes', 'making', 'thing', 'things', 'people', 'life', 'world', 'way', 'most',
})


# ── Helpers de normalização e tradução PT <-> EN ─────────────────────────────

def _norm(text: str) -> str:
    return kc._norm(text)


def _meaningful_tokens(text: str, min_len: int = 3) -> list[str]:
    cleaned = re.sub(r'[^a-z0-9\s]', ' ', _norm(text))
    out: list[str] = []
    seen: set[str] = set()
    for tok in cleaned.split():
        if len(tok) < min_len or tok in _PROBE_STOPWORDS or tok.isdigit():
            continue
        if tok not in seen:
            seen.add(tok)
            out.append(tok)
    return out


def _google_translate_public(text: str, src: str, dst: str) -> str:
    clean = str(text or '').strip()
    if not clean:
        return ''
    cache_key = (src, dst, clean.casefold())
    with _TRANSLATE_CACHE_LOCK:
        cached = _TRANSLATE_CACHE.get(cache_key)
        if cached is not None:
            return cached
    try:
        r = requests.get(
            'https://translate.googleapis.com/translate_a/single',
            params={'client': 'gtx', 'sl': src, 'tl': dst, 'dt': 't', 'q': clean[:400]},
            headers={'User-Agent': _UA},
            timeout=4.5,
        )
        if r.status_code == 200:
            payload = r.json()
            if isinstance(payload, list) and payload and isinstance(payload[0], list):
                translated = ''.join(
                    str(seg[0]) for seg in payload[0]
                    if isinstance(seg, list) and seg and seg[0]
                ).strip()
                if translated:
                    with _TRANSLATE_CACHE_LOCK:
                        _TRANSLATE_CACHE[cache_key] = translated
                    return translated
    except Exception:
        pass
    return ''


def translate_niche_to_en(query_pt: str, explicit_en: str = '') -> tuple[str, str]:
    """Traduz o nicho digitado em PT para um termo natural de busca no YouTube US."""
    manual = str(explicit_en or '').strip()
    if manual:
        return manual, 'manual'
    clean = str(query_pt or '').strip()
    if not clean:
        return '', 'empty'
    key = _norm(clean)
    if key in NICHE_PT_TO_EN:
        return NICHE_PT_TO_EN[key], 'dictionary'
    # Tenta tradução automática pública
    tr = _google_translate_public(clean, 'pt', 'en')
    if tr and _norm(tr) != key:
        return tr, 'auto_translate'
    # Tenta substituir palavras-chave conhecidas dentro de frases compostas
    for pt_term, en_term in sorted(NICHE_PT_TO_EN.items(), key=lambda kv: -len(kv[0])):
        if pt_term in key:
            replaced = re.sub(re.escape(pt_term), en_term, key).strip()
            if replaced and replaced != key:
                return replaced, 'dictionary_partial'
    return clean, 'passthrough'


def translate_text_to_pt(text_en: str) -> str:
    clean = str(text_en or '').strip()
    if not clean:
        return ''
    tr = _google_translate_public(clean, 'en', 'pt')
    return tr or clean


def _build_br_probe_query(title_pt: str, title_en: str, niche_pt: str) -> tuple[str, list[str]]:
    """Constrói uma busca enxuta em PT-BR para testar se o assunto específico já tem cobertura no BR."""
    # Remove ruídos comuns entre colchetes/parênteses como [4K], (Full Documentary), etc.
    cleaned_pt = re.sub(r'\[[^\]]*\]|\([^)]*\)', ' ', str(title_pt or ''))
    cleaned_pt = re.sub(r'[|—–:/\\]+', ' ', cleaned_pt)
    tokens_pt = _meaningful_tokens(cleaned_pt, min_len=3)
    niche_tokens = _meaningful_tokens(niche_pt, min_len=3)

    # Seleciona até 5 tokens mais informativos (priorizando nomes/substantivos mais longos)
    selected: list[str] = []
    for tok in tokens_pt:
        if len(selected) >= 5:
            break
        selected.append(tok)

    # Garante ancoragem ao nicho se o título for muito curto ou puramente metafórico
    if niche_tokens and len(selected) <= 3:
        for nt in niche_tokens:
            if nt not in selected:
                selected.append(nt)
                break

    if not selected:
        fallback_tokens = _meaningful_tokens(title_en, min_len=3)[:4]
        selected = fallback_tokens or niche_tokens or [str(niche_pt or title_en or '').strip()]

    probe = ' '.join(selected[:5]).strip()
    return probe, selected[:6]


def _format_duration_label(sec: int) -> str:
    s = max(0, int(sec or 0))
    if s <= 0:
        return ''
    h = s // 3600
    m = (s % 3600) // 60
    rem = s % 60
    if h > 0:
        return f'{h}:{m:02d}:{rem:02d}'
    return f'{m}:{rem:02d}'


# ── Coleta de Vídeos (API v3 + Fallback Público) e Mediana Real do Canal ─────

def _sp_for_timeframe(timeframe_days: int, format_mode: str) -> str:
    # Códigos públicos padrão do YouTube para filtro de data em busca:
    # EgIIBA== -> Último mês | EgIIBQ== -> Este ano
    if format_mode == 'shorts':
        return ''
    if 0 < timeframe_days <= 35:
        return 'EgIIBA%3D%3D'
    if 35 < timeframe_days <= 370:
        return 'EgIIBQ%3D%3D'
    return ''


def _fetch_search_api(
    query: str,
    api_key: str,
    *,
    region: str,
    lang: str,
    format_mode: str,
    timeframe_days: int,
    max_results: int = 18,
    order: str = 'relevance',
) -> tuple[list[dict[str, Any]], str | None]:
    session = requests.Session()
    session.headers.update({'User-Agent': _UA})
    params: dict[str, Any] = {
        'part': 'snippet',
        'q': query,
        'type': 'video',
        'order': order,
        'maxResults': min(max(max_results, 5), 25),
        'key': api_key,
    }
    if region and region != 'GLOBAL':
        params['regionCode'] = region
    if lang:
        params['relevanceLanguage'] = lang
    if format_mode == 'shorts':
        params['videoDuration'] = 'short'
    elif format_mode == 'longos':
        params['videoDuration'] = 'medium'
    if timeframe_days and timeframe_days > 0:
        after_dt = datetime.now(timezone.utc) - timedelta(days=timeframe_days)
        params['publishedAfter'] = after_dt.strftime('%Y-%m-%dT%H:%M:%SZ')

    try:
        r = session.get(f'{_YT_API_BASE}/search', params=params, timeout=10)
        if r.status_code != 200:
            err = r.json().get('error', {}).get('message', f'HTTP {r.status_code}') if r.content else f'HTTP {r.status_code}'
            return [], f'YouTube API search ({region}): {err}'
        items = r.json().get('items') or []
    except Exception as exc:
        return [], f'YouTube API erro ({region}): {exc}'

    video_ids = [it.get('id', {}).get('videoId') for it in items if it.get('id', {}).get('videoId')]
    if not video_ids:
        return [], None

    try:
        vr = session.get(
            f'{_YT_API_BASE}/videos',
            params={'part': 'snippet,statistics,contentDetails', 'id': ','.join(video_ids), 'key': api_key},
            timeout=10,
        )
        v_items = vr.json().get('items') or [] if vr.status_code == 200 else []
    except Exception:
        v_items = []

    channel_ids = list(dict.fromkeys(
        v.get('snippet', {}).get('channelId') for v in v_items if v.get('snippet', {}).get('channelId')
    ))
    channel_map: dict[str, dict[str, Any]] = {}
    if channel_ids:
        try:
            cr = session.get(
                f'{_YT_API_BASE}/channels',
                params={'part': 'statistics,snippet', 'id': ','.join(channel_ids[:50]), 'key': api_key},
                timeout=10,
            )
            if cr.status_code == 200:
                for ch in cr.json().get('items') or []:
                    st = ch.get('statistics') or {}
                    channel_map[ch['id']] = {
                        'subscribers': int(st.get('subscriberCount') or 0) if not st.get('hiddenSubscriberCount') else 0,
                        'video_count': int(st.get('videoCount') or 0),
                    }
        except Exception:
            pass

    now = datetime.now(timezone.utc)
    v_by_id = {v['id']: v for v in v_items if v.get('id')}
    out: list[dict[str, Any]] = []
    for vid in video_ids:
        v = v_by_id.get(vid)
        if not v:
            continue
        snip = v.get('snippet') or {}
        stats = v.get('statistics') or {}
        cd = v.get('contentDetails') or {}
        dur_sec = kc._parse_iso_duration_seconds(cd.get('duration', ''))
        if format_mode == 'longos' and 0 < dur_sec <= 65:
            continue
        if format_mode == 'shorts' and dur_sec > 75:
            continue
        pub_raw = snip.get('publishedAt') or ''
        age_days: float | None = None
        if pub_raw:
            try:
                dt = datetime.fromisoformat(pub_raw.replace('Z', '+00:00'))
                age_days = max(0.04, (now - dt).total_seconds() / 86400.0)
            except ValueError:
                age_days = None
        views = int(stats.get('viewCount') or 0)
        likes = int(stats.get('likeCount') or 0)
        comments = int(stats.get('commentCount') or 0)
        ch_id = snip.get('channelId') or ''
        subs = int((channel_map.get(ch_id) or {}).get('subscribers') or 0)
        age_hours = max(1.0, (age_days or 30.0) * 24.0)
        thumbs = snip.get('thumbnails') or {}
        thumb_url = (thumbs.get('high') or thumbs.get('medium') or thumbs.get('default') or {}).get(
            'url', f'https://i.ytimg.com/vi/{vid}/mqdefault.jpg'
        )
        out.append({
            'video_id': vid,
            'url': f'https://www.youtube.com/watch?v={vid}',
            'title': str(snip.get('title') or '').strip(),
            'channel': str(snip.get('channelTitle') or '').strip(),
            'channel_id': ch_id,
            'subscribers': subs,
            'views': views,
            'likes': likes,
            'comments': comments,
            'vph': round(views / age_hours, 2),
            'duration_sec': dur_sec,
            'duration_label': _format_duration_label(dur_sec),
            'is_short': 0 < dur_sec <= 65,
            'published_at': pub_raw,
            'age_days': round(age_days, 2) if age_days is not None else None,
            'age_label': kc._format_age_label(age_days),
            'thumbnail': thumb_url,
            'region': region,
            'source': 'youtube_api_v3',
        })
    return out[:max_results], None


def _fetch_search_public(
    query: str,
    *,
    region: str,
    lang: str,
    format_mode: str,
    timeframe_days: int,
    max_results: int = 18,
) -> tuple[list[dict[str, Any]], str | None]:
    hl = {'pt': 'pt-BR', 'en': 'en-US', 'es': 'es-ES'}.get(lang, 'pt-BR')
    gl = region if region and region != 'GLOBAL' else 'BR'
    search_q = f'{query} #shorts' if format_mode == 'shorts' and '#shorts' not in query.lower() else query
    sp = _sp_for_timeframe(timeframe_days, format_mode)
    url = f'https://www.youtube.com/results?search_query={quote_plus(search_q)}&hl={hl}&gl={gl}'
    if sp:
        url += f'&sp={sp}'
    try:
        r = requests.get(
            url,
            headers={'User-Agent': _UA, 'Accept-Language': f'{hl},{lang};q=0.9,en;q=0.7'},
            cookies=_CONSENT_COOKIE,
            timeout=10,
        )
        if r.status_code != 200:
            return [], f'Busca pública YouTube ({region}) retornou HTTP {r.status_code}'
        data = kc._extract_yt_initial_data(r.text)
        if not data:
            return [], f'ytInitialData indisponível na busca pública ({region}).'
    except Exception as exc:
        return [], f'Busca pública ({region}) falhou: {exc}'

    renderers: list[dict[str, Any]] = []
    kc._walk_video_renderers(data, renderers, max_results * 2)
    videos: list[dict[str, Any]] = []
    seen: set[str] = set()
    for vr in renderers:
        vid = str(vr.get('videoId') or '').strip()
        if not vid or vid in seen:
            continue
        seen.add(vid)
        title_runs = (vr.get('title') or {}).get('runs') or []
        title = ''.join(x.get('text', '') for x in title_runs).strip() or str((vr.get('title') or {}).get('simpleText') or '').strip()
        if not title:
            continue
        views_txt = str((vr.get('viewCountText') or {}).get('simpleText') or '')
        if not views_txt:
            views_txt = ''.join(x.get('text', '') for x in ((vr.get('viewCountText') or {}).get('runs') or []))
        views = kc._parse_human_number(views_txt)
        pub_txt = str((vr.get('publishedTimeText') or {}).get('simpleText') or '')
        age_days = kc._parse_relative_age_days(pub_txt)
        dur_txt = str((vr.get('lengthText') or {}).get('simpleText') or '')
        dur_sec = kc._parse_clock_duration_seconds(dur_txt)
        if format_mode == 'longos' and 0 < dur_sec <= 65:
            continue
        if format_mode == 'shorts' and dur_sec > 75:
            continue
        owner_runs = (
            (vr.get('ownerText') or {}).get('runs')
            or (vr.get('longBylineText') or {}).get('runs')
            or (vr.get('shortBylineText') or {}).get('runs')
            or []
        )
        channel = owner_runs[0].get('text', '').strip() if owner_runs else ''
        channel_id = ''
        for run in owner_runs:
            bid = run.get('navigationEndpoint', {}).get('browseEndpoint', {}).get('browseId', '')
            if bid and bid.startswith('UC'):
                channel_id = bid
                break
        if not channel_id:
            ch_ep = (
                vr.get('channelThumbnailSupportedRenderers', {})
                .get('channelThumbnailWithLinkRenderer', {})
                .get('navigationEndpoint', {})
                .get('browseEndpoint', {})
            )
            bid = ch_ep.get('browseId', '')
            if bid and bid.startswith('UC'):
                channel_id = bid
        thumbs = (vr.get('thumbnail') or {}).get('thumbnails') or []
        thumb_url = thumbs[-1].get('url', '') if thumbs else f'https://i.ytimg.com/vi/{vid}/mqdefault.jpg'
        age_hours = max(1.0, (age_days or 30.0) * 24.0)
        videos.append({
            'video_id': vid,
            'url': f'https://www.youtube.com/watch?v={vid}',
            'title': title,
            'channel': channel,
            'channel_id': channel_id,
            'subscribers': 0,
            'views': views,
            'likes': 0,
            'comments': 0,
            'vph': round(views / age_hours, 2),
            'duration_sec': dur_sec,
            'duration_label': _format_duration_label(dur_sec) or dur_txt,
            'is_short': 0 < dur_sec <= 65,
            'published_at': '',
            'age_days': round(age_days, 2) if age_days is not None else None,
            'age_label': kc._format_age_label(age_days),
            'thumbnail': thumb_url,
            'region': region,
            'source': 'youtube_public_serp',
        })
        if len(videos) >= max_results:
            break
    return videos, None


def _search_youtube(
    query: str,
    *,
    api_key: str,
    region: str,
    lang: str,
    format_mode: str,
    timeframe_days: int = 0,
    max_results: int = 18,
    order: str = 'relevance',
) -> tuple[list[dict[str, Any]], str | None]:
    if api_key:
        vids, err = _fetch_search_api(
            query, api_key, region=region, lang=lang, format_mode=format_mode,
            timeframe_days=timeframe_days, max_results=max_results, order=order,
        )
        if vids:
            return vids, None
        # Fallback público zero-quota se API falhar/estourar cota
        pub_vids, pub_err = _fetch_search_public(
            query, region=region, lang=lang, format_mode=format_mode,
            timeframe_days=timeframe_days, max_results=max_results,
        )
        if pub_vids:
            return pub_vids, err
        return [], err or pub_err
    return _fetch_search_public(
        query, region=region, lang=lang, format_mode=format_mode,
        timeframe_days=timeframe_days, max_results=max_results,
    )


def _walk_dicts(node: Any):
    if isinstance(node, dict):
        yield node
        for val in node.values():
            yield from _walk_dicts(val)
    elif isinstance(node, list):
        for item in node:
            yield from _walk_dicts(item)


def _fetch_channel_baseline(channel_id: str, format_mode: str = 'longos') -> dict[str, Any]:
    """Coleta vídeos recentes e inscritos do canal (zero-quota) para calcular a mediana real."""
    if not channel_id or not channel_id.startswith('UC'):
        return {'subscribers': 0, 'recent_views': [], 'sample_count': 0}

    tab = 'shorts' if format_mode == 'shorts' else 'videos'
    cache_key = (channel_id, tab)
    now_ts = time.time()
    with _CHANNEL_CACHE_LOCK:
        cached = _CHANNEL_CACHE.get(cache_key)
        if cached and (now_ts - cached[0]) < _CHANNEL_CACHE_TTL:
            return dict(cached[1])

    url = f'https://www.youtube.com/channel/{channel_id}/{tab}'
    subs = 0
    recent_views: list[tuple[str, int]] = []
    seen_vids: set[str] = set()
    try:
        r = requests.get(
            url,
            headers={'User-Agent': _UA, 'Accept-Language': 'en-US,en;q=0.9,pt-BR;q=0.8'},
            cookies=_CONSENT_COOKIE,
            timeout=8,
        )
        if r.status_code == 200:
            # 1) Inscritos no HTML
            m_sub = re.search(r'"subscriberCountText":\s*\{[^}]*"simpleText":\s*"([^"]+)"', r.text)
            if m_sub:
                subs = kc._extract_subs_from_text(m_sub.group(1)) or kc._parse_human_number(m_sub.group(1))
            if subs <= 0:
                for cand in re.findall(r'"content":\s*"([^"]*(?:inscrit|subscrib)[^"]*)"', r.text, re.IGNORECASE):
                    val = kc._extract_subs_from_text(cand)
                    if val > 0:
                        subs = val
                        break

            # 2) Views recentes dos vídeos do canal
            data = kc._extract_yt_initial_data(r.text)
            if data:
                for obj in _walk_dicts(data):
                    if len(recent_views) >= 24:
                        break
                    if 'videoRenderer' in obj and isinstance(obj['videoRenderer'], dict):
                        vr = obj['videoRenderer']
                        vid = str(vr.get('videoId') or '').strip()
                        if vid and vid not in seen_vids:
                            vt = str((vr.get('viewCountText') or {}).get('simpleText') or '')
                            if not vt:
                                vt = ''.join(x.get('text', '') for x in ((vr.get('viewCountText') or {}).get('runs') or []))
                            v_num = kc._parse_human_number(vt)
                            if v_num > 0:
                                seen_vids.add(vid)
                                recent_views.append((vid, v_num))
                    elif 'gridVideoRenderer' in obj and isinstance(obj['gridVideoRenderer'], dict):
                        gr = obj['gridVideoRenderer']
                        vid = str(gr.get('videoId') or '').strip()
                        if vid and vid not in seen_vids:
                            vt = str((gr.get('viewCountText') or {}).get('simpleText') or '')
                            v_num = kc._parse_human_number(vt)
                            if v_num > 0:
                                seen_vids.add(vid)
                                recent_views.append((vid, v_num))
                    elif 'lockupViewModel' in obj and isinstance(obj['lockupViewModel'], dict):
                        lm = obj['lockupViewModel']
                        vid = str(lm.get('contentId') or '').strip()
                        if vid and len(vid) == 11 and vid not in seen_vids:
                            rows = (
                                ((lm.get('metadata') or {}).get('lockupMetadataViewModel') or {})
                                .get('metadata', {})
                                .get('contentMetadataViewModel', {})
                                .get('metadataRows') or []
                            )
                            for row in rows:
                                for part in row.get('metadataParts') or []:
                                    txt = str(((part.get('text') or {}).get('content') or ''))
                                    acc = str(part.get('accessibilityLabel') or '')
                                    icon = str((part.get('leadingIcon') or {}).get('name') or '')
                                    if (
                                        any(w in (txt + ' ' + acc).lower() for w in ('view', 'visualiza'))
                                        or icon == 'PLAY_ARROW_OUTLINED'
                                    ):
                                        v_num = kc._parse_human_number(txt) or kc._parse_human_number(acc)
                                        if v_num > 0:
                                            seen_vids.add(vid)
                                            recent_views.append((vid, v_num))
                                            break
                    elif 'shortsLockupViewModel' in obj and isinstance(obj['shortsLockupViewModel'], dict):
                        sl = obj['shortsLockupViewModel']
                        vid = str(((sl.get('onTap') or {}).get('innertubeCommand') or {}).get('reelWatchEndpoint', {}).get('videoId') or '').strip()
                        acc = str(sl.get('accessibilityText') or '')
                        ov_txt = str(((sl.get('overlayMetadata') or {}).get('secondaryText') or {}).get('content') or '')
                        if vid and vid not in seen_vids:
                            v_num = kc._parse_human_number(ov_txt or acc)
                            if v_num > 0:
                                seen_vids.add(vid)
                                recent_views.append((vid, v_num))
    except Exception:
        pass

    result = {
        'subscribers': subs,
        'recent_views': recent_views,
        'sample_count': len(recent_views),
    }
    with _CHANNEL_CACHE_LOCK:
        if len(_CHANNEL_CACHE) > 300:
            oldest = sorted(_CHANNEL_CACHE.items(), key=lambda kv: kv[1][0])[:60]
            for k, _ in oldest:
                _CHANNEL_CACHE.pop(k, None)
        _CHANNEL_CACHE[cache_key] = (now_ts, result)
    return result


def _discover_region_candidates(
    query: str,
    *,
    api_key: str,
    region: str,
    lang: str,
    format_mode: str,
    timeframe_days: int,
    max_videos: int = 24,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Executa busca multi-ângulo no nicho para capturar vídeos outliers reais."""
    warnings: list[str] = []
    if format_mode == 'shorts':
        sub_queries = [f'{query} #shorts', query]
    elif lang == 'en':
        sub_queries = [query, f'{query} video essay' if format_mode == 'longos' else f'{query} why']
    else:
        sub_queries = [query, f'{query} por que' if format_mode != 'shorts' else f'{query} #shorts']

    all_videos: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futs = [
            pool.submit(
                _search_youtube,
                sq,
                api_key=api_key,
                region=region,
                lang=lang,
                format_mode=format_mode,
                timeframe_days=timeframe_days,
                max_results=16,
            )
            for sq in sub_queries
        ]
        for fut in concurrent.futures.as_completed(futs):
            vids, err = fut.result()
            if err:
                warnings.append(err)
            for v in vids:
                vid = v.get('video_id')
                if not vid or vid in seen_ids:
                    continue
                seen_ids.add(vid)
                all_videos.append(v)

    # Filtro de janela temporal no cliente (com fallback gracioso se sobrarem poucos vídeos)
    if timeframe_days and timeframe_days > 0:
        in_window = [
            v for v in all_videos
            if v.get('age_days') is None or float(v['age_days']) <= float(timeframe_days) * 1.15
        ]
        if len(in_window) >= 4:
            all_videos = in_window
        elif all_videos:
            warnings.append(
                f'Poucos vídeos em {region} nos últimos {timeframe_days}d; mantendo amostra ampliada para preservar outliers.'
            )

    # Prioriza vídeos com views > 0 e ordena preliminarmente por VPH + views para escolher os melhores canais
    all_videos = [v for v in all_videos if int(v.get('views') or 0) > 0]
    all_videos.sort(key=lambda v: (float(v.get('vph') or 0), int(v.get('views') or 0)), reverse=True)
    return all_videos[:max_videos], warnings


def _enrich_with_outlier_metrics(
    videos: list[dict[str, Any]],
    *,
    format_mode: str,
    max_channels_to_probe: int = 16,
) -> list[dict[str, Any]]:
    """Enriquece vídeos com mediana real do canal, multiplicador de outlier e outlier_score (0-100)."""
    if not videos:
        return []

    unique_channels: list[str] = []
    for v in videos:
        cid = str(v.get('channel_id') or '').strip()
        if cid and cid.startswith('UC') and cid not in unique_channels:
            unique_channels.append(cid)
            if len(unique_channels) >= max_channels_to_probe:
                break

    baselines: dict[str, dict[str, Any]] = {}
    if unique_channels:
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            fut_map = {
                pool.submit(_fetch_channel_baseline, cid, format_mode): cid
                for cid in unique_channels
            }
            for fut in concurrent.futures.as_completed(fut_map):
                cid = fut_map[fut]
                try:
                    baselines[cid] = fut.result()
                except Exception:
                    baselines[cid] = {'subscribers': 0, 'recent_views': [], 'sample_count': 0}

    all_views = [int(v.get('views') or 0) for v in videos if int(v.get('views') or 0) > 0]
    niche_median = int(round(statistics.median(all_views))) if all_views else 10_000

    enriched: list[dict[str, Any]] = []
    for v in videos:
        item = dict(v)
        cid = str(item.get('channel_id') or '').strip()
        base = baselines.get(cid) or {}
        if int(item.get('subscribers') or 0) <= 0 and int(base.get('subscribers') or 0) > 0:
            item['subscribers'] = int(base['subscribers'])

        views = int(item.get('views') or 0)
        subs = int(item.get('subscribers') or 0)
        vph = float(item.get('vph') or 0.0)
        age_days = item.get('age_days')

        recent_pairs: list[tuple[str, int]] = base.get('recent_views') or []
        other_views = [vw for vid_id, vw in recent_pairs if vid_id != item.get('video_id') and vw > 0]
        if len(other_views) < 3:
            other_views = [vw for _, vw in recent_pairs if vw > 0]

        if len(other_views) >= 3:
            ch_median = max(1, int(round(statistics.median(other_views))))
            mult = round(views / ch_median, 2)
            mult_source = 'channel_median'
            mult_source_label = f'Medido ({len(other_views)} vídeos)'
        elif subs > 0:
            ch_median = 0
            mult = round(views / max(subs, 1000), 2)
            mult_source = 'views_per_sub'
            mult_source_label = 'Estimado (Views/Inscritos)'
        else:
            ch_median = 0
            mult = round(views / max(niche_median, 1000), 2)
            mult_source = 'niche_median'
            mult_source_label = 'Estimado (vs Mediana do Nicho)'

        vps = round(views / max(subs, 1000), 2) if subs > 0 else 0.0

        # Outlier Score (0–100):
        # 45% multiplicador (escala log, 1x->0, 3x->~48%, 10x->~83%, 25x+->100%)
        mult_norm = kc._clamp((math.log10(max(mult, 0.5)) / math.log10(20.0)) * 100.0, 0.0, 100.0) if mult > 1.0 else 0.0
        # 25% views/inscritos (breakout de canal menor)
        vps_norm = kc._clamp((math.log10(max(vps, 0.5) + 0.5) / math.log10(15.5)) * 100.0, 0.0, 100.0) if vps > 0 else mult_norm * 0.6
        # 20% velocidade (VPH)
        vph_norm = kc._clamp((math.log10(max(vph, 1.0)) / math.log10(1500.0)) * 100.0, 0.0, 100.0)
        # 10% recência
        if age_days is None:
            rec_norm = 50.0
        elif age_days <= 30:
            rec_norm = 100.0
        elif age_days <= 90:
            rec_norm = 82.0
        elif age_days <= 180:
            rec_norm = 65.0
        elif age_days <= 365:
            rec_norm = 48.0
        else:
            rec_norm = 28.0

        outlier_score = int(round(kc._clamp(
            0.45 * mult_norm + 0.25 * vps_norm + 0.20 * vph_norm + 0.10 * rec_norm,
            0.0, 100.0,
        )))

        item.update({
            'channel_median_views': ch_median,
            'channel_sample_size': len(other_views),
            'outlier_multiplier': mult,
            'multiplier_source': mult_source,
            'multiplier_source_label': mult_source_label,
            'views_per_sub': vps,
            'outlier_score': outlier_score,
            'is_strong_outlier': mult >= 2.5 or (vps >= 4.0 and views >= 25_000),
        })
        enriched.append(item)

    enriched.sort(
        key=lambda x: (
            1 if x['multiplier_source'] == 'channel_median' and x['outlier_multiplier'] >= 2.0 else 0,
            x['outlier_score'],
            x['outlier_multiplier'],
            x['views'],
        ),
        reverse=True,
    )
    return enriched


# ── Motor de Verificação REAL de Content Gap no YouTube BR ───────────────────

def _score_br_match(probe_tokens: list[str], br_title: str) -> tuple[bool, float]:
    if not probe_tokens:
        return False, 0.0
    title_norm = _norm(br_title)
    title_tokens = set(_meaningful_tokens(br_title, min_len=3))
    hits = 0
    for tok in probe_tokens:
        if tok in title_tokens or (len(tok) >= 5 and tok in title_norm):
            hits += 1
    ratio = hits / max(len(probe_tokens), 1)
    needed = 1 if len(probe_tokens) == 1 else max(2, math.ceil(len(probe_tokens) * 0.45))
    return hits >= needed, round(ratio, 2)


def _classify_gap_verdict(gap_score: int, origin: str, gap_type: str) -> tuple[str, str, str]:
    if gap_score >= 75:
        if origin == 'US':
            return 'GAP_OCEANO_AZUL', 'Gap Oceano Azul (US → BR)', 'ALTO'
        return 'GAP_OCEANO_AZUL', 'Gap Forte no BR', 'ALTO'
    if gap_score >= 55:
        if origin == 'US':
            return 'GAP_ANGULO', 'Gap de Ângulo / Atualização (US → BR)', 'BOM'
        if gap_type == 'br_outdated_refresh':
            return 'GAP_ANGULO', 'Atualização de Clássico BR', 'BOM'
        if gap_type == 'br_cross_format':
            return 'GAP_ANGULO', 'Gap Cross-Format (BR)', 'BOM'
        return 'GAP_ANGULO', 'Sub-ângulo Breakout (BR)', 'BOM'
    if gap_score >= 35:
        return 'MERCADO_AQUECENDO', 'Mercado Aquecendo no BR', 'MEDIO'
    return 'SATURADO_BR', 'Já Coberto / Saturado no BR', 'BAIXO'


def _verify_br_gap_for_us_outlier(
    video: dict[str, Any],
    *,
    niche_pt: str,
    api_key: str,
    format_mode: str,
) -> dict[str, Any]:
    """Traduz o tema de um outlier US para PT-BR e verifica cobertura REAL no YouTube BR."""
    title_en = str(video.get('title') or '')
    title_pt = translate_text_to_pt(title_en)
    probe_query, probe_tokens = _build_br_probe_query(title_pt, title_en, niche_pt)

    br_results, err = _search_youtube(
        probe_query,
        api_key=api_key,
        region='BR',
        lang='pt',
        format_mode='all',
        timeframe_days=0,
        max_results=10,
    )

    direct_matches: list[dict[str, Any]] = []
    loose_results: list[dict[str, Any]] = []
    for bv in br_results:
        is_direct, overlap = _score_br_match(probe_tokens, bv.get('title', ''))
        row = {
            'video_id': bv.get('video_id', ''),
            'title': bv.get('title', ''),
            'channel': bv.get('channel', ''),
            'views': int(bv.get('views') or 0),
            'age_days': bv.get('age_days'),
            'age_label': bv.get('age_label', '—'),
            'duration_label': bv.get('duration_label', ''),
            'is_short': bool(bv.get('is_short')),
            'url': bv.get('url', ''),
            'is_direct_match': is_direct,
            'overlap_ratio': overlap,
        }
        if is_direct:
            direct_matches.append(row)
        else:
            loose_results.append(row)

    direct_count = len(direct_matches)
    recent_90d = sum(1 for m in direct_matches if m.get('age_days') is not None and float(m['age_days']) <= 90.0)
    recent_365d = sum(1 for m in direct_matches if m.get('age_days') is not None and float(m['age_days']) <= 365.0)
    br_views_list = [m['views'] for m in direct_matches if m['views'] > 0]
    br_top_views = max(br_views_list) if br_views_list else 0
    br_median_views = int(round(statistics.median(br_views_list))) if br_views_list else 0
    ages = [float(m['age_days']) for m in direct_matches if m.get('age_days') is not None]
    br_avg_age_days = round(sum(ages) / len(ages), 1) if ages else None

    us_views = int(video.get('views') or 0)
    mult = float(video.get('outlier_multiplier') or 1.0)
    us_to_br_ratio = round(us_views / max(br_top_views, 1000), 2) if us_views > 0 else 0.0

    # 1) Prova de demanda nos EUA (0–35 pts)
    if mult >= 10.0:
        demand_pts = 35
    elif mult >= 5.0:
        demand_pts = 30
    elif mult >= 3.0:
        demand_pts = 24
    elif mult >= 2.0:
        demand_pts = 18
    else:
        demand_pts = 11
    if us_views >= 250_000 and demand_pts < 35:
        demand_pts = min(35, demand_pts + 3)

    # 2) Escassez no YouTube BR (0–35 pts)
    scarcity_map = {0: 35, 1: 27, 2: 19, 3: 12, 4: 7, 5: 4}
    scarcity_pts = scarcity_map.get(direct_count, 0)

    # 3) Folga temporal & teto de views no BR (0–30 pts)
    freshness_pts = 0
    if recent_90d == 0:
        freshness_pts += 12
        if recent_365d == 0:
            freshness_pts += 6
    elif recent_90d == 1:
        freshness_pts += 5

    headroom_pts = 0
    if br_top_views == 0 or us_to_br_ratio >= 8.0:
        headroom_pts = 12
    elif us_to_br_ratio >= 3.0:
        headroom_pts = 8
    elif us_to_br_ratio >= 1.5:
        headroom_pts = 4

    gap_score = int(round(kc._clamp(demand_pts + scarcity_pts + freshness_pts + headroom_pts, 0, 100)))

    if gap_score >= 75:
        gap_type = 'us_to_br_blue_ocean'
    elif gap_score >= 55:
        gap_type = 'us_to_br_angle_gap'
    elif gap_score >= 35:
        gap_type = 'us_to_br_warming'
    else:
        gap_type = 'br_saturated'

    verdict, verdict_label, tier = _classify_gap_verdict(gap_score, 'US', gap_type)

    if direct_count == 0:
        reason = (
            f'Outlier forte nos EUA ({mult:.1f}x · {us_views:,} views) e 0 vídeos diretos '
            f'encontrados no Top 10 do YouTube BR para "{probe_query}". Janela aberta para pioneirismo.'
        ).replace(',', '.')
    elif recent_90d == 0:
        reason = (
            f'Explodiu nos EUA ({mult:.1f}x), enquanto o BR tem apenas {direct_count} vídeo(s) direto(s) '
            f'e nenhum nos últimos 90 dias (teto BR: {br_top_views:,} views vs US: {us_views:,}).'
        ).replace(',', '.')
    else:
        reason = (
            f'Outlier nos EUA ({mult:.1f}x · {us_views:,} views). O BR já possui {direct_count} vídeo(s) direto(s) '
            f'({recent_90d} nos últimos 90d, teto BR: {br_top_views:,} views).'
        ).replace(',', '.')

    evidence = (direct_matches[:3] if direct_matches else loose_results[:2])
    return {
        **video,
        'origin': 'US',
        'title_pt': title_pt,
        'probe_query_pt': probe_query,
        'gap_checked': True,
        'gap_score': gap_score,
        'gap_verdict': verdict,
        'gap_verdict_label': verdict_label,
        'gap_tier': tier,
        'gap_type': gap_type,
        'gap_reason_pt': reason,
        'br_coverage': {
            'probe_query': probe_query,
            'direct_matches': direct_count,
            'total_checked': len(br_results),
            'recent_90d': recent_90d,
            'recent_365d': recent_365d,
            'br_top_views': br_top_views,
            'br_median_views': br_median_views,
            'br_avg_age_days': br_avg_age_days,
            'us_to_br_views_ratio': us_to_br_ratio,
            'evidence_videos': evidence,
            'warning': err or '',
        },
    }


def _verify_br_internal_gap(
    video: dict[str, Any],
    *,
    niche_pt: str,
    api_key: str,
) -> dict[str, Any]:
    """Verifica se um outlier do YouTube BR representa sub-ângulo aberto, atualização ou cross-format."""
    title_pt = str(video.get('title') or '')
    probe_query, probe_tokens = _build_br_probe_query(title_pt, title_pt, niche_pt)

    br_results, err = _search_youtube(
        probe_query,
        api_key=api_key,
        region='BR',
        lang='pt',
        format_mode='all',
        timeframe_days=0,
        max_results=10,
    )

    own_id = str(video.get('video_id') or '')
    other_matches: list[dict[str, Any]] = []
    other_long = 0
    other_short = 0
    for bv in br_results:
        if bv.get('video_id') == own_id:
            continue
        is_direct, overlap = _score_br_match(probe_tokens, bv.get('title', ''))
        if is_direct:
            if bv.get('is_short'):
                other_short += 1
            else:
                other_long += 1
            other_matches.append({
                'video_id': bv.get('video_id', ''),
                'title': bv.get('title', ''),
                'channel': bv.get('channel', ''),
                'views': int(bv.get('views') or 0),
                'age_days': bv.get('age_days'),
                'age_label': bv.get('age_label', '—'),
                'duration_label': bv.get('duration_label', ''),
                'is_short': bool(bv.get('is_short')),
                'url': bv.get('url', ''),
                'is_direct_match': True,
                'overlap_ratio': overlap,
            })

    other_count = len(other_matches)
    other_recent_90d = sum(1 for m in other_matches if m.get('age_days') is not None and float(m['age_days']) <= 90.0)
    other_views = [m['views'] for m in other_matches if m['views'] > 0]
    other_top_views = max(other_views) if other_views else 0
    other_median_views = int(round(statistics.median(other_views))) if other_views else 0

    mult = float(video.get('outlier_multiplier') or 1.0)
    vps = float(video.get('views_per_sub') or 0.0)
    views = int(video.get('views') or 0)
    age_days = float(video.get('age_days') or 30.0)
    is_short = bool(video.get('is_short'))

    # Pontuação de Gap Interno no BR (0–100)
    demand_pts = 32 if mult >= 8 else 27 if mult >= 4 else 21 if mult >= 2.5 else 14
    if vps >= 5.0:
        demand_pts = min(35, demand_pts + 4)

    scarcity_pts = {0: 32, 1: 24, 2: 17, 3: 10, 4: 5}.get(other_count, 0)

    angle_bonus = 0
    gap_type = 'br_subangle_breakout'
    if is_short and other_long == 0 and views >= 50_000:
        gap_type = 'br_cross_format'
        angle_bonus = 22
    elif not is_short and other_short == 0 and views >= 80_000 and other_count <= 2:
        gap_type = 'br_cross_format'
        angle_bonus = 18
    elif age_days >= 180 and other_recent_90d == 0:
        gap_type = 'br_outdated_refresh'
        angle_bonus = 22
    elif other_recent_90d <= 1 and (vps >= 3.0 or mult >= 3.5):
        gap_type = 'br_subangle_breakout'
        angle_bonus = 18
    elif other_recent_90d == 0:
        angle_bonus = 10

    gap_score = int(round(kc._clamp(demand_pts + scarcity_pts + angle_bonus, 0, 100)))
    verdict, verdict_label, tier = _classify_gap_verdict(gap_score, 'BR', gap_type)

    if gap_type == 'br_cross_format':
        target_fmt = 'Vídeo Longo' if is_short else 'Short'
        reason = (
            f'Outlier BR ({mult:.1f}x · {views:,} views) com forte validação em '
            f'{"Short" if is_short else "Vídeo Longo"} e espaço aberto para {target_fmt} no mesmo tema.'
        ).replace(',', '.')
    elif gap_type == 'br_outdated_refresh':
        reason = (
            f'Clássico outlier BR ({mult:.1f}x · {video.get("age_label", "antigo")}) sem concorrentes '
            f'diretos recentes nos últimos 90 dias para "{probe_query}". Excelente oportunidade de versão 2026.'
        )
    elif other_count <= 2:
        reason = (
            f'Sub-ângulo validado no BR ({mult:.1f}x mediana) com apenas {other_count} outro(s) vídeo(s) '
            f'direto(s) no Top 10 para "{probe_query}". Demanda provada com baixa concorrência.'
        )
    else:
        reason = (
            f'Outlier BR ({mult:.1f}x · {views:,} views), porém já há {other_count} outros vídeos '
            f'diretos no BR ({other_recent_90d} nos últimos 90d). Exige diferenciação forte de ângulo.'
        ).replace(',', '.')

    return {
        **video,
        'origin': 'BR',
        'title_pt': title_pt,
        'probe_query_pt': probe_query,
        'gap_checked': True,
        'gap_score': gap_score,
        'gap_verdict': verdict,
        'gap_verdict_label': verdict_label,
        'gap_tier': tier,
        'gap_type': gap_type,
        'gap_reason_pt': reason,
        'br_coverage': {
            'probe_query': probe_query,
            'direct_matches': other_count,
            'total_checked': len(br_results),
            'recent_90d': other_recent_90d,
            'recent_365d': sum(1 for m in other_matches if m.get('age_days') is not None and float(m['age_days']) <= 365.0),
            'br_top_views': other_top_views,
            'br_median_views': other_median_views,
            'br_avg_age_days': None,
            'us_to_br_views_ratio': None,
            'evidence_videos': other_matches[:3],
            'warning': err or '',
        },
    }


def _default_unverified_gap_fields(video: dict[str, Any], origin: str) -> dict[str, Any]:
    mult = float(video.get('outlier_multiplier') or 1.0)
    est_score = int(round(kc._clamp(min(mult * 10, 55), 10, 55)))
    return {
        **video,
        'origin': origin,
        'title_pt': str(video.get('title') or ''),
        'probe_query_pt': '',
        'gap_checked': False,
        'gap_score': est_score,
        'gap_verdict': 'NAO_VERIFICADO',
        'gap_verdict_label': 'Outlier (não verificado no BR)',
        'gap_tier': 'MEDIO',
        'gap_type': 'unverified',
        'gap_reason_pt': 'Outlier ranqueado pela performance no canal; clique em Analisar Gap Profundo para investigar.',
        'br_coverage': None,
    }


# ── Orquestrador Principal do Scan ───────────────────────────────────────────

def run_outlier_gap_scan(
    query: str,
    *,
    query_en: str = '',
    include_us: bool = True,
    format_mode: FormatMode = 'longos',
    timeframe_days: int = 180,
    min_multiplier: float = 2.0,
    max_gap_checks: int = 8,
    progress_cb: Callable[[str, int, str], None] | None = None,
) -> dict[str, Any]:
    clean_q = str(query or '').strip()
    if not clean_q:
        raise ValueError('Digite o nicho ou tema para buscar outliers (ex.: filosofia).')

    def _emit(phase: str, pct: int, detail: str = '') -> None:
        if progress_cb:
            try:
                progress_cb(phase, pct, detail)
            except Exception:
                pass

    api_key = kc._load_youtube_api_key()
    warnings: list[str] = []

    _emit('Preparando busca bilíngue (BR + US)…', 8, f'Nicho: {clean_q}')
    resolved_en, translation_source = translate_niche_to_en(clean_q, query_en) if include_us else ('', 'disabled')

    # Fase 1: Descoberta paralela no YouTube BR e YouTube US
    _emit(
        'Buscando vídeos em alta no YouTube BR e US…' if include_us else 'Buscando vídeos no YouTube BR…',
        20,
        f'BR: "{clean_q}"' + (f' · US: "{resolved_en}"' if include_us else ''),
    )
    br_raw: list[dict[str, Any]] = []
    us_raw: list[dict[str, Any]] = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        f_br = pool.submit(
            _discover_region_candidates,
            clean_q,
            api_key=api_key,
            region='BR',
            lang='pt',
            format_mode=format_mode,
            timeframe_days=timeframe_days,
            max_videos=22,
        )
        f_us = (
            pool.submit(
                _discover_region_candidates,
                resolved_en,
                api_key=api_key,
                region='US',
                lang='en',
                format_mode=format_mode,
                timeframe_days=timeframe_days,
                max_videos=22,
            )
            if include_us and resolved_en
            else None
        )
        br_raw, w_br = f_br.result()
        warnings.extend(w_br)
        if f_us is not None:
            us_raw, w_us = f_us.result()
            warnings.extend(w_us)

    # Fase 2: Cálculo de mediana real dos canais em paralelo
    _emit(
        'Calculando mediana real dos canais e multiplicadores de outlier…',
        45,
        f'{len(br_raw)} vídeos BR · {len(us_raw)} vídeos US coletados',
    )
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        fb_en = pool.submit(_enrich_with_outlier_metrics, br_raw, format_mode=format_mode, max_channels_to_probe=14)
        fu_en = pool.submit(_enrich_with_outlier_metrics, us_raw, format_mode=format_mode, max_channels_to_probe=14) if us_raw else None
        br_enriched = fb_en.result()
        us_enriched = fu_en.result() if fu_en is not None else []

    # Filtra pelo multiplicador mínimo (com fallback suave se poucos passarem o corte rígido)
    def _apply_min_mult(rows: list[dict[str, Any]], label: str) -> list[dict[str, Any]]:
        if not rows:
            return []
        passing = [r for r in rows if float(r.get('outlier_multiplier') or 0) >= float(min_multiplier)]
        if len(passing) >= 4:
            return passing
        if rows:
            warnings.append(
                f'Em {label}, apenas {len(passing)} vídeo(s) superaram {min_multiplier:.1f}x; exibindo também os maiores multiplicadores da amostra.'
            )
        return rows[:14]

    br_candidates = _apply_min_mult(br_enriched, 'BR')
    us_candidates = _apply_min_mult(us_enriched, 'US') if include_us else []

    # Atribui ref_ids estáveis (US1..USn, BR1..BRn) para rastreabilidade na curadoria IA
    for idx, item in enumerate(us_candidates, start=1):
        item['ref_id'] = f'US{idx}'
    for idx, item in enumerate(br_candidates, start=1):
        item['ref_id'] = f'BR{idx}'

    # Fase 3: Verificação REAL de Gap Content no YouTube BR (em paralelo!)
    us_check_limit = min(max(3, max_gap_checks), len(us_candidates))
    br_check_limit = min(6, len(br_candidates))
    _emit(
        'Verificando cobertura real no YouTube BR para detectar Content Gaps…',
        72,
        f'Checando {us_check_limit} outliers US no BR + {br_check_limit} sub-ângulos BR',
    )

    us_final: list[dict[str, Any]] = []
    br_final: list[dict[str, Any]] = []

    us_checked_map: dict[str, dict[str, Any]] = {}
    br_checked_map: dict[str, dict[str, Any]] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        us_futs = {
            pool.submit(
                _verify_br_gap_for_us_outlier,
                v,
                niche_pt=clean_q,
                api_key=api_key,
                format_mode=format_mode,
            ): v['video_id']
            for v in us_candidates[:us_check_limit]
        }
        br_futs = {
            pool.submit(
                _verify_br_internal_gap,
                v,
                niche_pt=clean_q,
                api_key=api_key,
            ): v['video_id']
            for v in br_candidates[:br_check_limit]
        }
        for fut in concurrent.futures.as_completed(us_futs):
            vid = us_futs[fut]
            try:
                us_checked_map[vid] = fut.result()
            except Exception:
                pass
        for fut in concurrent.futures.as_completed(br_futs):
            vid = br_futs[fut]
            try:
                br_checked_map[vid] = fut.result()
            except Exception:
                pass

    for v in us_candidates:
        us_final.append(us_checked_map.get(v['video_id']) or _default_unverified_gap_fields(v, 'US'))
    for v in br_candidates:
        br_final.append(br_checked_map.get(v['video_id']) or _default_unverified_gap_fields(v, 'BR'))

    # Ranking unificado de Melhores Gaps (apenas os verificados, ordenados por gap_score e outlier_multiplier)
    verified_all = [x for x in (us_final + br_final) if x.get('gap_checked')]
    verified_all.sort(
        key=lambda x: (
            int(x.get('gap_score') or 0),
            1 if x.get('origin') == 'US' else 0,
            float(x.get('outlier_multiplier') or 0),
            int(x.get('views') or 0),
        ),
        reverse=True,
    )

    # Ordena listas individuais: US por gap_score depois outlier_multiplier; BR por outlier_multiplier depois gap_score
    us_final.sort(
        key=lambda x: (
            1 if x.get('gap_checked') else 0,
            int(x.get('gap_score') or 0),
            float(x.get('outlier_multiplier') or 0),
        ),
        reverse=True,
    )
    br_final.sort(
        key=lambda x: (
            float(x.get('outlier_multiplier') or 0),
            int(x.get('gap_score') or 0),
            int(x.get('views') or 0),
        ),
        reverse=True,
    )

    all_mults = [float(x.get('outlier_multiplier') or 0) for x in (us_final + br_final) if float(x.get('outlier_multiplier') or 0) > 0]
    max_mult = round(max(all_mults), 2) if all_mults else 0.0
    avg_mult = round(sum(all_mults) / len(all_mults), 2) if all_mults else 0.0
    blue_ocean_us_br = sum(1 for x in us_final if x.get('gap_verdict') == 'GAP_OCEANO_AZUL')
    high_potential_gaps = sum(1 for x in verified_all if int(x.get('gap_score') or 0) >= 60)
    best_gap = verified_all[0] if verified_all else (us_final[0] if us_final else (br_final[0] if br_final else None))

    _emit('Finalizando dossiê de Outliers & Gaps…', 96, f'{len(verified_all)} gaps verificados no BR')

    scan_id = f'og-{int(time.time())}-{secrets.token_hex(4)}'
    analyzed_at = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

    # Deduplica warnings preservando ordem
    dedup_warnings = list(dict.fromkeys(w for w in warnings if w))[:6]

    snapshot = {
        'scan_id': scan_id,
        'analyzed_at': analyzed_at,
        'query_pt': clean_q,
        'query_en': resolved_en,
        'translation_source': translation_source,
        'include_us': bool(include_us),
        'format_mode': format_mode,
        'timeframe_days': int(timeframe_days),
        'min_multiplier': float(min_multiplier),
        'data_sources': {
            'youtube_api_configured': bool(api_key),
            'br_source': br_final[0]['source'] if br_final else ('youtube_api_v3' if api_key else 'youtube_public_serp'),
            'us_source': us_final[0]['source'] if us_final else ('disabled' if not include_us else 'youtube_public_serp'),
            'channel_median_measured': sum(1 for x in (br_final + us_final) if x.get('multiplier_source') == 'channel_median'),
        },
        'warnings': dedup_warnings,
        'summary': {
            'total_br_outliers': len(br_final),
            'total_us_outliers': len(us_final),
            'total_verified_gaps': len(verified_all),
            'blue_ocean_us_to_br': blue_ocean_us_br,
            'high_potential_gaps': high_potential_gaps,
            'max_multiplier': max_mult,
            'avg_multiplier': avg_mult,
            'best_gap': best_gap,
        },
        'top_gaps': verified_all,
        'us_outliers': us_final,
        'br_outliers': br_final,
    }
    return snapshot


# ── Assinatura HMAC e Curadoria Profunda com IA (Provedor Pinado do Hermes) ──

def _canonical_snapshot_bytes(snapshot: dict[str, Any]) -> bytes:
    core = {
        'scan_id': snapshot.get('scan_id'),
        'query_pt': snapshot.get('query_pt'),
        'query_en': snapshot.get('query_en'),
        'format_mode': snapshot.get('format_mode'),
        'top_gaps': [
            {
                'ref_id': v.get('ref_id'),
                'video_id': v.get('video_id'),
                'origin': v.get('origin'),
                'views': v.get('views'),
                'outlier_multiplier': v.get('outlier_multiplier'),
                'gap_score': v.get('gap_score'),
            }
            for v in (snapshot.get('top_gaps') or [])[:16]
        ],
    }
    return json.dumps(core, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def sign_snapshot(snapshot: dict[str, Any]) -> str:
    return hmac.new(_SIGN_KEY, _canonical_snapshot_bytes(snapshot), hashlib.sha256).hexdigest()


def _compact_dossier_for_llm(snapshot: dict[str, Any], channel_context: str, count: int) -> dict[str, Any]:
    gaps_compact = []
    for item in (snapshot.get('top_gaps') or [])[:12]:
        cov = item.get('br_coverage') or {}
        gaps_compact.append({
            'ref_id': item.get('ref_id'),
            'origin': item.get('origin'),
            'title_original': item.get('title'),
            'title_pt': item.get('title_pt'),
            'channel': item.get('channel'),
            'views': item.get('views'),
            'subscribers': item.get('subscribers'),
            'channel_median_views': item.get('channel_median_views'),
            'outlier_multiplier': item.get('outlier_multiplier'),
            'multiplier_source': item.get('multiplier_source_label'),
            'vph': item.get('vph'),
            'age_label': item.get('age_label'),
            'is_short': item.get('is_short'),
            'gap_score': item.get('gap_score'),
            'gap_verdict': item.get('gap_verdict_label'),
            'gap_reason': item.get('gap_reason_pt'),
            'br_probe_query': cov.get('probe_query'),
            'br_direct_matches': cov.get('direct_matches'),
            'br_recent_90d': cov.get('recent_90d'),
            'br_top_views': cov.get('br_top_views'),
            'br_evidence_titles': [e.get('title') for e in (cov.get('evidence_videos') or [])[:3]],
        })
    return {
        'niche_pt': snapshot.get('query_pt'),
        'niche_en': snapshot.get('query_en'),
        'format_mode': snapshot.get('format_mode'),
        'channel_context': channel_context or 'Canal brasileiro de YouTube',
        'requested_opportunities': count,
        'verified_outliers_and_gaps': gaps_compact,
    }


_CURATE_SYSTEM_PROMPT = (
    'Você é um estrategista editorial de YouTube especialista em arbitragem de conteúdo US -> BR '
    'e detecção de Content Gaps a partir de vídeos outliers reais. '
    'Analise EXCLUSIVAMENTE os dados fornecidos no dossiê JSON (outliers BR e US + cobertura real verificada no YouTube BR). '
    'Nunca invente métricas ou vídeos que não estejam no dossiê; cite sempre o ref_id real (ex.: US1, US3, BR2). '
    'Responda SEMPRE em Português do Brasil com um ÚNICO objeto JSON válido, sem texto fora do JSON.'
)

_CURATE_TASK_TEMPLATE = """Analise os outliers e a cobertura real no YouTube BR e devolva um objeto JSON EXATAMENTE com esta estrutura:
{{
  "executive_summary": "Síntese direta (2-3 frases) do melhor padrão de outlier encontrado e onde está a maior janela aberta no BR.",
  "us_vs_br_insight": "O que o YouTube americano já descobriu neste nicho que o YouTube BR ainda não explorou (ou vice-versa).",
  "opportunities": [
    {{
      "rank": 1,
      "score": 94,
      "source_ref_id": "US1",
      "origin": "US_TO_BR",
      "topic_pt": "Tema central adaptado de forma natural para o Brasil",
      "suggested_title_pt": "Título PT-BR de alto CTR (40-55 caracteres, sem tradução robótica)",
      "format_recommendation": "Vídeo Longo",
      "why_outlier_worked": "Qual gatilho psicológico / tensão humana fez o vídeo original estourar acima da mediana do canal.",
      "why_gap_in_br": "Prova objetiva baseada nos dados do dossiê (quantos vídeos diretos no BR, recência, teto de views).",
      "differentiation_angle": "Como adaptar para o público brasileiro superando os vídeos existentes.",
      "hook_idea_30s": "Ideia concreta para os primeiros 30 segundos que valida o título imediatamente."
    }}
  ]
}}
Gere exatamente {count} oportunidades ranqueadas da maior nota (100) para a menor (0).
"""


class OutlierScanRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=180)
    query_en: str = Field(default='', max_length=180)
    include_us: bool = True
    format_mode: FormatMode = 'longos'
    timeframe_days: int = Field(default=180, ge=0, le=3650)
    min_multiplier: float = Field(default=2.0, ge=1.0, le=50.0)
    max_gap_checks: int = Field(default=8, ge=3, le=12)


class CurateGapsRequest(BaseModel):
    provider: str = Field(..., min_length=1, max_length=160)
    model: str = Field(..., min_length=1, max_length=300)
    reasoning_effort: Effort | None = None
    snapshot: dict[str, Any]
    snapshot_signature: str = Field(..., min_length=32, max_length=128)
    channel_context: str = Field(default='', max_length=800)
    count: int = Field(default=5, ge=3, le=8)


class CuratedOpportunity(BaseModel):
    rank: int = Field(..., ge=1, le=12)
    score: int = Field(..., ge=0, le=100)
    source_ref_id: str = Field(..., min_length=1, max_length=32)
    origin: str = Field(..., min_length=1, max_length=40)
    topic_pt: str = Field(..., min_length=2, max_length=240)
    suggested_title_pt: str = Field(..., min_length=4, max_length=180)
    format_recommendation: str = Field(..., min_length=2, max_length=60)
    why_outlier_worked: str = Field(..., min_length=4, max_length=1200)
    why_gap_in_br: str = Field(..., min_length=4, max_length=1200)
    differentiation_angle: str = Field(..., min_length=4, max_length=1200)
    hook_idea_30s: str = Field(..., min_length=4, max_length=1200)


class CurationResult(BaseModel):
    executive_summary: Brief
    us_vs_br_insight: Brief
    opportunities: list[CuratedOpportunity] = Field(..., min_length=1, max_length=10)


def _invoke_curation_model(
    provider: str,
    model: str,
    reasoning_effort: Effort | None,
    dossier: dict[str, Any],
    count: int,
    timeout: int = 220,
) -> tuple[str, bool]:
    applied_effort: Effort | None = reasoning_effort if provider == 'openai-codex' and reasoning_effort else None
    client = research_provider.open_model(provider, model, applied_effort)
    try:
        task = _CURATE_TASK_TEMPLATE.format(count=count)
        raw = client.ask(_CURATE_SYSTEM_PROMPT, task, dossier, timeout=timeout)
        return raw, applied_effort is not None
    finally:
        client.close()


def _parse_curation_json(raw: str) -> CurationResult:
    cleaned = str(raw or '').strip()
    fenced = re.search(r'```(?:json)?\s*(\{.*\})\s*```', cleaned, re.DOTALL | re.IGNORECASE)
    if fenced:
        cleaned = fenced.group(1)
    else:
        start = cleaned.find('{')
        end = cleaned.rfind('}')
        if start != -1 and end > start:
            cleaned = cleaned[start:end + 1]
    obj = json.loads(cleaned)
    if not isinstance(obj, dict):
        raise ValueError('Resposta da IA não é um objeto JSON.')
    raw_ops = obj.get('opportunities') or obj.get('gaps') or obj.get('ranking') or []
    if not isinstance(raw_ops, list) or not raw_ops:
        raise ValueError('A resposta da IA não retornou a lista opportunities.')

    normalized_ops: list[dict[str, Any]] = []
    for idx, entry in enumerate(raw_ops[:10], start=1):
        if not isinstance(entry, dict):
            continue
        title = kc._norm_str(entry.get('suggested_title_pt') or entry.get('title') or entry.get('titulo'), 175)
        topic = kc._norm_str(entry.get('topic_pt') or entry.get('topic') or title, 235)
        if len(title) < 4:
            continue
        score = kc._to_score_int(entry.get('score') or entry.get('nota'), 75)
        raw_orig = _norm(str(entry.get('origin') or ''))
        origin = 'US_TO_BR' if ('us' in raw_orig or str(entry.get('source_ref_id') or '').upper().startswith('US')) else 'BR_BREAKOUT'
        normalized_ops.append({
            'rank': idx,
            'score': score,
            'source_ref_id': kc._norm_str(entry.get('source_ref_id') or entry.get('ref_id'), 30, 'US1'),
            'origin': origin,
            'topic_pt': topic,
            'suggested_title_pt': title,
            'format_recommendation': kc._norm_str(entry.get('format_recommendation') or entry.get('format'), 55, 'Vídeo Longo'),
            'why_outlier_worked': kc._norm_str(entry.get('why_outlier_worked') or entry.get('trigger'), 1150, 'Alto multiplicador acima da mediana do canal.'),
            'why_gap_in_br': kc._norm_str(entry.get('why_gap_in_br') or entry.get('gap_proof'), 1150, 'Baixa cobertura direta verificada no YouTube BR.'),
            'differentiation_angle': kc._norm_str(entry.get('differentiation_angle') or entry.get('angle'), 1150, 'Adaptar com narrativa concreta voltada ao público brasileiro.'),
            'hook_idea_30s': kc._norm_str(entry.get('hook_idea_30s') or entry.get('hook'), 1150, 'Abrir direto na contradição central prometida pelo título.'),
        })

    if not normalized_ops:
        raise ValueError('Nenhuma oportunidade válida retornada pela IA.')

    normalized_ops.sort(key=lambda x: (-x['score'], x['rank']))
    for idx, item in enumerate(normalized_ops, start=1):
        item['rank'] = idx

    payload = {
        'executive_summary': kc._norm_str(obj.get('executive_summary'), 1750, normalized_ops[0]['why_gap_in_br']),
        'us_vs_br_insight': kc._norm_str(obj.get('us_vs_br_insight'), 1750, 'Oportunidades identificadas cruzando outliers US com a cobertura atual do YouTube BR.'),
        'opportunities': normalized_ops,
    }
    return CurationResult.model_validate(payload)


# ── Persistência de Histórico Local ──────────────────────────────────────────

def _history_path(get_storage_dir: Callable[[], Path]) -> Path:
    root = get_storage_dir()
    root.mkdir(parents=True, exist_ok=True)
    return root / 'outlier_gap_history.json'


def _load_history(path: Path) -> list[dict[str, Any]]:
    try:
        if path.is_file():
            data = json.loads(path.read_text(encoding='utf-8'))
            if isinstance(data, list):
                return data
    except (OSError, ValueError):
        pass
    return []


def _save_history_entry(path: Path, entry: dict[str, Any], max_items: int = 25) -> None:
    items = [x for x in _load_history(path) if x.get('scan_id') != entry.get('scan_id')]
    items.insert(0, entry)
    try:
        tmp = path.with_suffix('.tmp')
        tmp.write_text(json.dumps(items[:max_items], ensure_ascii=False, indent=2), encoding='utf-8')
        tmp.replace(path)
    except OSError:
        pass


# ── FastAPI Router ───────────────────────────────────────────────────────────

def make_router(get_storage_dir: Callable[[], Path]) -> APIRouter:
    router = APIRouter(prefix='/outlier-gap')

    @router.get('/options')
    def options():
        codex_reasoning: dict[str, list[str]] = {}
        try:
            inventory = research_provider.catalog()
        except Exception:
            inventory = {'providers': [], 'default_provider': '', 'default_model': ''}
        try:
            from agent.reasoning_effort import codex_supported_efforts
            codex_models = next((p['models'] for p in inventory.get('providers', []) if p['id'] == 'openai-codex'), [])
            codex_reasoning = {m: list(codex_supported_efforts(m)) for m in codex_models}
        except Exception:
            pass
        return {
            'outlier_gap': True,
            'youtube_api_configured': bool(kc._load_youtube_api_key()),
            'presets': NICHE_PRESETS,
            'thinking_levels': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
            'codex_reasoning': codex_reasoning,
            **inventory,
        }

    def _record_scan_history(snapshot: dict[str, Any]) -> None:
        summary = snapshot.get('summary') or {}
        best = summary.get('best_gap') or {}
        _save_history_entry(_history_path(get_storage_dir), {
            'scan_id': snapshot['scan_id'],
            'analyzed_at': snapshot['analyzed_at'],
            'query_pt': snapshot['query_pt'],
            'query_en': snapshot['query_en'],
            'include_us': snapshot['include_us'],
            'format_mode': snapshot['format_mode'],
            'timeframe_days': snapshot['timeframe_days'],
            'min_multiplier': snapshot['min_multiplier'],
            'total_br_outliers': summary.get('total_br_outliers', 0),
            'total_us_outliers': summary.get('total_us_outliers', 0),
            'blue_ocean_us_to_br': summary.get('blue_ocean_us_to_br', 0),
            'high_potential_gaps': summary.get('high_potential_gaps', 0),
            'best_gap_title': best.get('title_pt') or best.get('title') or '',
            'best_gap_score': best.get('gap_score', 0),
            'snapshot': snapshot,
            'curation': None,
        })

    @router.post('/scan')
    def scan_sync(req: OutlierScanRequest):
        try:
            snapshot = run_outlier_gap_scan(
                req.query,
                query_en=req.query_en,
                include_us=req.include_us,
                format_mode=req.format_mode,
                timeframe_days=req.timeframe_days,
                min_multiplier=req.min_multiplier,
                max_gap_checks=req.max_gap_checks,
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        except Exception as exc:
            raise HTTPException(502, f'Falha ao buscar outliers e gaps: {exc}') from None
        sig = sign_snapshot(snapshot)
        _record_scan_history(snapshot)
        return {**snapshot, 'snapshot_signature': sig}

    @router.post('/scan/jobs')
    def start_scan_job(req: OutlierScanRequest):
        clean_q = req.query.strip()
        if not clean_q:
            raise HTTPException(422, 'Digite um nicho para iniciar a busca de outliers.')
        job_id = f'ogscan-{int(time.time())}-{secrets.token_hex(4)}'
        now_ts = time.time()
        with _SCAN_JOBS_LOCK:
            if len(_SCAN_JOBS) >= 30:
                oldest = sorted(_SCAN_JOBS.items(), key=lambda kv: kv[1].get('started_ts', 0))[:10]
                for k, _ in oldest:
                    _SCAN_JOBS.pop(k, None)
            _SCAN_JOBS[job_id] = {
                'job_id': job_id,
                'status': 'running',
                'phase': 'Iniciando busca de outliers (BR + US)…',
                'detail': clean_q,
                'progress_pct': 5,
                'started_ts': now_ts,
                'finished_ts': None,
                'result': None,
                'error': '',
            }

        def _on_progress(phase: str, pct: int, detail: str = '') -> None:
            with _SCAN_JOBS_LOCK:
                if job_id in _SCAN_JOBS:
                    _SCAN_JOBS[job_id].update({
                        'phase': phase,
                        'progress_pct': max(0, min(100, int(pct))),
                        'detail': detail,
                    })

        def _worker() -> None:
            try:
                snapshot = run_outlier_gap_scan(
                    req.query,
                    query_en=req.query_en,
                    include_us=req.include_us,
                    format_mode=req.format_mode,
                    timeframe_days=req.timeframe_days,
                    min_multiplier=req.min_multiplier,
                    max_gap_checks=req.max_gap_checks,
                    progress_cb=_on_progress,
                )
                sig = sign_snapshot(snapshot)
                _record_scan_history(snapshot)
                with _SCAN_JOBS_LOCK:
                    if job_id in _SCAN_JOBS:
                        _SCAN_JOBS[job_id].update({
                            'status': 'done',
                            'phase': 'Concluído',
                            'progress_pct': 100,
                            'result': {**snapshot, 'snapshot_signature': sig},
                            'finished_ts': time.time(),
                        })
            except Exception as exc:
                with _SCAN_JOBS_LOCK:
                    if job_id in _SCAN_JOBS:
                        _SCAN_JOBS[job_id].update({
                            'status': 'error',
                            'phase': 'Erro',
                            'error': str(exc)[:300],
                            'finished_ts': time.time(),
                        })

        ctx = copy_context()
        t = threading.Thread(target=ctx.run, args=(_worker,), name=f'og-scan-{job_id}', daemon=True)
        t.start()
        return {'job_id': job_id, 'status': 'running', 'phase': 'Iniciando busca de outliers (BR + US)…', 'progress_pct': 5}

    @router.get('/scan/jobs/{job_id}')
    def get_scan_job(job_id: str):
        with _SCAN_JOBS_LOCK:
            job = _SCAN_JOBS.get(job_id)
            if not job:
                raise HTTPException(404, 'Tarefa de busca de outliers não encontrada.')
            elapsed = round((job.get('finished_ts') or time.time()) - job.get('started_ts', time.time()), 1)
            return {
                'job_id': job['job_id'],
                'status': job['status'],
                'phase': job['phase'],
                'detail': job['detail'],
                'progress_pct': job['progress_pct'],
                'elapsed_sec': max(0.0, elapsed),
                'result': job['result'],
                'error': job['error'],
            }

    def _execute_curation(req: CurateGapsRequest) -> dict[str, Any]:
        dossier = _compact_dossier_for_llm(req.snapshot, req.channel_context, req.count)
        raw, reasoning_applied = _invoke_curation_model(
            req.provider, req.model, req.reasoning_effort, dossier, req.count, timeout=220
        )
        parsed = _parse_curation_json(raw)
        out_cur = parsed.model_dump()
        for item in out_cur['opportunities']:
            item['char_count'] = len(item['suggested_title_pt'])

        hist_file = _history_path(get_storage_dir)
        hist = _load_history(hist_file)
        scan_id = req.snapshot.get('scan_id')
        for entry in hist:
            if entry.get('scan_id') == scan_id:
                entry['curation'] = {
                    'provider': req.provider,
                    'model': req.model,
                    'reasoning_effort': req.reasoning_effort,
                    'reasoning_applied': reasoning_applied,
                    'result': out_cur,
                }
                break
        try:
            hist_file.write_text(json.dumps(hist[:25], ensure_ascii=False, indent=2), encoding='utf-8')
        except OSError:
            pass

        return {
            'curation': out_cur,
            'provider': req.provider,
            'model': req.model,
            'reasoning_effort': req.reasoning_effort,
            'reasoning_applied': reasoning_applied,
        }

    @router.post('/curate/jobs')
    def start_curate_job(req: CurateGapsRequest):
        expected_sig = sign_snapshot(req.snapshot)
        if not hmac.compare_digest(expected_sig, req.snapshot_signature):
            raise HTTPException(409, 'Os dados do scan expiraram ou mudaram. Execute a busca de outliers novamente.')
        job_id = f'ogcur-{int(time.time())}-{secrets.token_hex(4)}'
        now_ts = time.time()
        with _CURATE_JOBS_LOCK:
            if len(_CURATE_JOBS) >= 30:
                oldest = sorted(_CURATE_JOBS.items(), key=lambda kv: kv[1].get('started_ts', 0))[:10]
                for k, _ in oldest:
                    _CURATE_JOBS.pop(k, None)
            _CURATE_JOBS[job_id] = {
                'job_id': job_id,
                'status': 'running',
                'started_ts': now_ts,
                'finished_ts': None,
                'provider': req.provider,
                'model': req.model,
                'reasoning_effort': req.reasoning_effort,
                'reasoning_applied': False,
                'curation': None,
                'error': '',
            }

        def _worker() -> None:
            try:
                res = _execute_curation(req)
                with _CURATE_JOBS_LOCK:
                    if job_id in _CURATE_JOBS:
                        _CURATE_JOBS[job_id].update({
                            'status': 'done',
                            'curation': res['curation'],
                            'reasoning_applied': res['reasoning_applied'],
                            'finished_ts': time.time(),
                        })
            except research_provider.RouteError as exc:
                with _CURATE_JOBS_LOCK:
                    if job_id in _CURATE_JOBS:
                        _CURATE_JOBS[job_id].update({'status': 'error', 'error': str(exc), 'finished_ts': time.time()})
            except Exception as exc:
                if getattr(exc, 'status_code', None) == 429:
                    err_msg = 'O provedor atingiu o limite de cota/taxa. Tente outro modelo ou aguarde.'
                elif isinstance(exc, ValueError):
                    err_msg = f'O modelo não retornou JSON válido ({str(exc)[:160]}). Tente novamente.'
                else:
                    err_msg = f'Falha na curadoria IA: {str(exc)[:240]}'
                with _CURATE_JOBS_LOCK:
                    if job_id in _CURATE_JOBS:
                        _CURATE_JOBS[job_id].update({'status': 'error', 'error': err_msg, 'finished_ts': time.time()})

        ctx = copy_context()
        t = threading.Thread(target=ctx.run, args=(_worker,), name=f'og-cur-{job_id}', daemon=True)
        t.start()
        return {
            'job_id': job_id,
            'status': 'running',
            'provider': req.provider,
            'model': req.model,
            'reasoning_effort': req.reasoning_effort,
        }

    @router.get('/curate/jobs/{job_id}')
    def get_curate_job(job_id: str):
        with _CURATE_JOBS_LOCK:
            job = _CURATE_JOBS.get(job_id)
            if not job:
                raise HTTPException(404, 'Tarefa de curadoria não encontrada.')
            elapsed = round((job.get('finished_ts') or time.time()) - job.get('started_ts', time.time()), 1)
            return {
                'job_id': job['job_id'],
                'status': job['status'],
                'elapsed_sec': max(0.0, elapsed),
                'provider': job['provider'],
                'model': job['model'],
                'reasoning_effort': job['reasoning_effort'],
                'reasoning_applied': job['reasoning_applied'],
                'curation': job['curation'],
                'error': job['error'],
            }

    @router.get('/history')
    def list_history():
        hist = _load_history(_history_path(get_storage_dir))
        items = []
        for entry in hist:
            snap = entry.get('snapshot') or {}
            items.append({
                **entry,
                'snapshot_signature': sign_snapshot(snap) if snap else '',
            })
        return {'items': items}

    @router.delete('/history/{scan_id}')
    def delete_history(scan_id: str):
        hist_file = _history_path(get_storage_dir)
        hist = [x for x in _load_history(hist_file) if x.get('scan_id') != scan_id]
        try:
            hist_file.write_text(json.dumps(hist, ensure_ascii=False, indent=2), encoding='utf-8')
        except OSError:
            pass
        return {'ok': True, 'deleted': scan_id}

    return router
