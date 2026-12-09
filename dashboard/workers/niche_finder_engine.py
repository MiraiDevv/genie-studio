"""Motor de descoberta de nichos, análise de canais, Swipe File e SEO.

O host deve configurar um diretório privado de estado por instância do módulo
antes de usar operações persistentes ou remotas. A chave opcional vem apenas
do leitor fornecido pelo host; a importação não acessa arquivos de estado ou rede.

Rede sob demanda: YouTube Data API v3, páginas e feeds públicos do YouTube,
autocomplete do Google, Google Trends e transcrições opcionais do YouTube.
Dependências externas: requests e, opcionalmente, youtube-transcript-api 1.2.x.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import json
import math
import re
import sqlite3
import statistics
import threading
import time
import unicodedata
import uuid
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
from urllib.parse import parse_qs, quote, quote_plus, urlparse

import requests

_DB_LOCK = threading.RLock()
_WORKSPACE: Optional[Path] = None
_KEY_READER: Optional[Callable[[], Optional[str]]] = None

CACHE_TTL_SEARCH = 4 * 3600
CACHE_TTL_CHANNEL = 2 * 3600
CACHE_TTL_TRANSCRIPT = 24 * 3600
CACHE_TTL_TRENDS = 3600
MAX_STORED_SCANS = 30
MAX_STORED_SEO_PACKS = 30
USD_TO_BRL_DEFAULT = 5.65

HEADERS = {"User-Agent": "Mozilla/5.0", "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7"}

PT_MONTHS = {
    "jan": 1, "fev": 2, "mar": 3, "abr": 4, "mai": 5, "jun": 6,
    "jul": 7, "ago": 8, "set": 9, "out": 10, "nov": 11, "dez": 12,
    "feb": 2, "apr": 4, "may": 5, "aug": 8, "sep": 9, "oct": 10, "dec": 12,
}

STOPWORDS = {
    # Português
    "a", "o", "as", "os", "um", "uma", "uns", "umas", "de", "do", "da", "dos", "das",
    "em", "no", "na", "nos", "nas", "por", "para", "pra", "com", "sem", "sob", "sobre",
    "entre", "ate", "desde", "que", "quem", "qual", "quais", "como", "quando", "onde",
    "porque", "se", "mas", "mais", "menos", "muito", "muita", "muitos", "muitas",
    "pouco", "pouca", "todo", "toda", "todos", "todas", "tudo", "nada", "algo", "alguem",
    "voce", "voces", "eu", "ele", "ela", "eles", "elas", "nos", "meu", "minha", "meus",
    "minhas", "seu", "sua", "seus", "suas", "esse", "essa", "esses", "essas", "este",
    "esta", "estes", "estas", "isso", "isto", "aquilo", "aqui", "ali", "la", "nao", "sim",
    "ja", "ainda", "sempre", "nunca", "tambem", "so", "apenas", "ser", "estar", "ter",
    "haver", "fazer", "ir", "vir", "ver", "dar", "saber", "poder", "querer", "dizer",
    "falar", "foi", "era", "sao", "estao", "tem", "tinha", "vai", "vao", "pode",
    "video", "videos", "shorts", "short", "youtube", "canal", "parte", "episodio", "ep",
    "completo", "oficial", "novo", "nova", "melhor", "melhores", "hoje", "agora",
    # Inglês
    "the", "and", "for", "that", "this", "with", "from", "your", "you", "are", "was",
    "were", "have", "has", "had", "not", "but", "what", "why", "how", "when", "where",
    "who", "will", "can", "about", "into", "out", "just", "more", "than", "then", "they",
    "them", "their", "our", "its", "all", "one", "two", "new", "best", "full", "video",
    "official", "channel", "episode", "part",
}

DEFAULT_SWIPE_COLLECTIONS: List[Tuple[str, str, str, str]] = [
    ("outliers", "Outliers", "#22c55e", "flame"),
    ("thumbnails", "Thumbnails", "#38bdf8", "image"),
    ("faceless", "Canais Faceless", "#a855f7", "ghost"),
    ("hooks", "Hooks & Ângulos", "#f59e0b", "zap"),
    ("nichos", "Nichos Ouro", "#f43f5e", "compass"),
]

NICHE_PRESETS: List[Dict[str, Any]] = [
    {
        "id": "filosofia_psicologia",
        "label": "Filosofia & Psicologia",
        "category": "filosofia_psicologia",
        "query": "filosofia psicologia sombria comportamento humano",
        "us_query": "dark psychology philosophy video essay",
        "format_mode": "all",
        "rpm_hint_usd": 6.8,
        "description": "Ensaios faceless de psicologia comportamental, estoicismo e dilemas modernos.",
    },
    {
        "id": "ia_tech",
        "label": "IA & Automação",
        "category": "ia_tech",
        "query": "inteligencia artificial agentes automacao ferramentas",
        "us_query": "ai agents automation tools explained",
        "format_mode": "all",
        "rpm_hint_usd": 11.5,
        "description": "Tutoriais, análises de ferramentas de IA, workflows e tendências de alto RPM.",
    },
    {
        "id": "financas",
        "label": "Finanças & Economia",
        "category": "financas",
        "query": "financas pessoais economia comportamental investimentos",
        "us_query": "personal finance behavioral economics documentary",
        "format_mode": "longos",
        "rpm_hint_usd": 14.0,
        "description": "Mini-documentários financeiros, patrimônio, erros econômicos e macroeconomia.",
    },
    {
        "id": "saude_neurociencia",
        "label": "Neurociência & Hábitos",
        "category": "saude_neurociencia",
        "query": "neurociencia dopamina habitos sono foco",
        "us_query": "neuroscience dopamine habits brain science",
        "format_mode": "all",
        "rpm_hint_usd": 8.0,
        "description": "Ciência do cérebro, dopamina, neuroplasticidade e performance mental.",
    },
    {
        "id": "historia",
        "label": "História Oculta",
        "category": "historia",
        "query": "historia oculta civilizacoes antigas documentario",
        "us_query": "untold history ancient civilizations documentary",
        "format_mode": "longos",
        "rpm_hint_usd": 6.2,
        "description": "Narrativas históricas imersivas, guerras, impérios e personagens esquecidos.",
    },
    {
        "id": "true_crime",
        "label": "True Crime & Mistérios",
        "category": "true_crime",
        "query": "true crime casos reais misterios documentario",
        "us_query": "true crime unsolved mysteries documentary",
        "format_mode": "longos",
        "rpm_hint_usd": 5.8,
        "description": "Investigações narradas, casos reais e documentários de suspense.",
    },
    {
        "id": "geopolitica",
        "label": "Geopolítica & Poder",
        "category": "geopolitica",
        "query": "geopolitica economia global mapas estrategia",
        "us_query": "geopolitics global economy maps explained",
        "format_mode": "longos",
        "rpm_hint_usd": 7.5,
        "description": "Análises com mapas animados sobre poder global, crises e estratégia.",
    },
    {
        "id": "engenharia_ciencia",
        "label": "Engenharia & Ciência",
        "category": "engenharia_ciencia",
        "query": "engenharia extrema ciencia fisica espaco 3d",
        "us_query": "extreme engineering science 3d animation explained",
        "format_mode": "longos",
        "rpm_hint_usd": 8.5,
        "description": "Explicações 3D de máquinas, megaconstruções, física e exploração espacial.",
    },
    {
        "id": "negocios",
        "label": "Negócios & SaaS",
        "category": "negocios",
        "query": "estudo de caso empresas negocios saas startups",
        "us_query": "business case study startups saas breakdown",
        "format_mode": "longos",
        "rpm_hint_usd": 12.5,
        "description": "Ascensão e queda de empresas, modelos de negócio e micro-SaaS.",
    },
    {
        "id": "produtividade",
        "label": "Produtividade & Foco",
        "category": "produtividade",
        "query": "produtividade foco profundo sistemas rotina",
        "us_query": "deep work productivity systems minimalism",
        "format_mode": "all",
        "rpm_hint_usd": 7.8,
        "description": "Sistemas de estudo, foco profundo, minimalismo digital e gestão de tempo.",
    },
    {
        "id": "gaming_essays",
        "label": "Gaming Essays & Lore",
        "category": "gaming_essays",
        "query": "analise jogos video essay lore game design",
        "us_query": "video game essay lore game design retrospective",
        "format_mode": "longos",
        "rpm_hint_usd": 4.0,
        "description": "Ensaios profundos sobre design de jogos, lore oculta e retrospectivas.",
    },
    {
        "id": "curiosidades",
        "label": "Curiosidades & Fatos",
        "category": "curiosidades",
        "query": "curiosidades fatos bizarros ciencia explicada",
        "us_query": "weird facts science explained mysteries shorts",
        "format_mode": "shorts",
        "rpm_hint_usd": 4.5,
        "description": "Fatos surpreendentes, fenômenos raros e explicações rápidas de alto alcance.",
    },
]

RPM_CATEGORY_MATRIX: Dict[str, Dict[str, Any]] = {
    "financas": {
        "label": "Finanças",
        "rpm_us": (8.0, 14.0, 24.0),
        "keywords": ["financa", "invest", "dinheiro", "bolsa", "cripto", "economia", "patrimonio", "renda", "finance", "money", "stock", "wealth", "crypto", "tax"],
    },
    "negocios": {
        "label": "Negócios",
        "rpm_us": (7.0, 12.5, 22.0),
        "keywords": ["negocio", "empresa", "startup", "saas", "empreend", "marketing", "vendas", "business", "company", "case study", "ecommerce", "marca"],
    },
    "ia_tech": {
        "label": "IA / Tech",
        "rpm_us": (6.5, 11.5, 19.0),
        "keywords": ["inteligencia artificial", "chatgpt", "claude", "gemini", "automacao", "programacao", "software", "tech", "tecnologia", "ai ", "llm", "codigo", "python", "agentes"],
    },
    "engenharia_ciencia": {
        "label": "Engenharia / Ciência",
        "rpm_us": (4.8, 8.5, 14.5),
        "keywords": ["engenharia", "ciencia", "fisica", "espaco", "nasa", "universo", "foguete", "motor", "engineering", "science", "physics", "space", "quantum", "mecanica"],
    },
    "saude_neurociencia": {
        "label": "Saúde / Neurociência",
        "rpm_us": (4.5, 8.0, 14.0),
        "keywords": ["neurociencia", "cerebro", "dopamina", "saude", "sono", "ansiedade", "hormonio", "neuroscience", "brain", "health", "sleep", "longevity", "biologia"],
    },
    "produtividade": {
        "label": "Produtividade",
        "rpm_us": (4.5, 7.8, 13.0),
        "keywords": ["produtividade", "foco", "habito", "rotina", "estudo", "minimalismo", "disciplina", "productivity", "deep work", "habits", "focus", "notion"],
    },
    "geopolitica": {
        "label": "Geopolítica",
        "rpm_us": (4.2, 7.5, 12.5),
        "keywords": ["geopolitica", "guerra", "pais", "mapa", "fronteira", "china", "eua", "petroleo", "geopolitics", "border", "empire", "military", "estrategia"],
    },
    "filosofia_psicologia": {
        "label": "Filosofia / Psicologia",
        "rpm_us": (3.8, 6.8, 11.5),
        "keywords": ["filosofia", "psicologia", "estoicismo", "nietzsche", "jung", "mente", "comportamento", "manipulation", "philosophy", "psychology", "stoic", "ego", "sombra", "existencial"],
    },
    "educacao": {
        "label": "Educação",
        "rpm_us": (3.8, 6.5, 11.0),
        "keywords": ["aula", "curso", "aprender", "explicado", "matematica", "idioma", "ingles", "education", "explained", "tutorial", "guia", "resumo"],
    },
    "historia": {
        "label": "História",
        "rpm_us": (3.5, 6.2, 10.5),
        "keywords": ["historia", "antigo", "roma", "medieval", "imperio", "civilizacao", "seculo", "history", "ancient", "medieval", "war", "documentario"],
    },
    "true_crime": {
        "label": "True Crime",
        "rpm_us": (3.2, 5.8, 9.8),
        "keywords": ["true crime", "crime", "caso real", "misterio", "desaparecimento", "investigacao", "serial", "unsolved", "murder", "detective"],
    },
    "curiosidades": {
        "label": "Curiosidades",
        "rpm_us": (2.5, 4.5, 7.5),
        "keywords": ["curiosidade", "fatos", "bizarro", "sabia", "top 10", "lista", "incrivel", "facts", "weird", "amazing", "crazy"],
    },
    "gaming_essays": {
        "label": "Gaming Essays",
        "rpm_us": (2.2, 4.0, 7.0),
        "keywords": ["jogo", "game", "gaming", "lore", "gameplay", "minecraft", "elden", "zelda", "retrospective", "speedrun", "console"],
    },
    "entretenimento": {
        "label": "Entretenimento",
        "rpm_us": (1.8, 3.2, 5.8),
        "keywords": ["filme", "serie", "anime", "musica", "celebridade", "fofoca", "react", "humor", "comedia", "movie", "entertainment", "meme"],
    },
    "geral": {
        "label": "Geral",
        "rpm_us": (2.5, 4.5, 8.0),
        "keywords": [],
    },
}

REGION_RPM_MULTIPLIERS: Dict[str, float] = {
    "US": 1.00,
    "AU": 0.95,
    "GB": 0.92,
    "CA": 0.90,
    "GLOBAL": 0.85,
    "DE": 0.82,
    "PT": 0.45,
    "ES": 0.42,
    "BR": 0.28,
    "MX": 0.24,
}


# =============================================================================
# Utilidades seguras (chaves, texto, tempo, parsing)
# =============================================================================

def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_now_iso() -> str:
    return utc_now().replace(microsecond=0).isoformat().replace("+00:00", "Z")


def configure_workspace(path: Path) -> None:
    """Bind this module instance to a trusted, private Genie state directory.

    Call before serving requests. Configuring the same directory is idempotent;
    use a separate module instance for a different profile or workspace. The
    directory and SQLite files are created lazily by the first database action.
    """
    if not path.is_absolute():
        raise ValueError("O diretório de estado deve ser um caminho absoluto.")
    root = path.resolve()
    with _DB_LOCK:
        global _WORKSPACE
        if _WORKSPACE is not None and _WORKSPACE != root:
            raise RuntimeError("Esta instância já está vinculada a outro diretório de estado.")
        _WORKSPACE = root


def _require_workspace() -> Path:
    if _WORKSPACE is None:
        raise RuntimeError("Configure o diretório de estado do Niche Finder antes de usar o motor.")
    return _WORKSPACE


def _workspace_file(name: str) -> Path:
    path = _require_workspace() / name
    if path.resolve() != path:
        raise RuntimeError("O estado do Niche Finder não pode usar caminhos redirecionados.")
    return path


def configure_key_reader(reader: Optional[Callable[[], Optional[str]]]) -> None:
    """Register the host's zero-argument profile key reader; None disables it."""
    if reader is not None and not callable(reader):
        raise TypeError("O leitor da chave do YouTube deve ser uma função.")
    global _KEY_READER
    _KEY_READER = reader


def load_youtube_api_key() -> str:
    """Resolve the key on demand; never read environment or credential files."""
    reader = _KEY_READER
    if reader is None:
        return ""
    try:
        value = reader()
    except Exception:
        raise RuntimeError("Não foi possível ler a chave do YouTube do perfil Genie.") from None
    if value is None:
        return ""
    if not isinstance(value, str):
        raise TypeError("O leitor da chave do YouTube deve retornar texto ou None.")
    return value.strip()


def sanitize_secrets(text: str, secrets: Sequence[str] = ()) -> str:
    """Remove qualquer ocorrência de chaves secretas antes de logar ou serializar."""
    out = str(text or "")
    for secret in secrets:
        if secret:
            out = out.replace(secret, "[REDACTED]")
    out = re.sub(r"([?&]key=)[^&\s\"']+", r"\1[REDACTED]", out, flags=re.I)
    out = re.sub(r"\bAIza[0-9A-Za-z\-_]{20,}\b", "[REDACTED]", out)
    return out


def normalize_text(text: str) -> str:
    s = unicodedata.normalize("NFD", str(text or "").lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def tokenize_meaningful(text: str, min_len: int = 3) -> List[str]:
    norm = normalize_text(text)
    return [w for w in norm.split() if len(w) >= min_len and w not in STOPWORDS and not w.isdigit()]


def slugify(text: str, fallback: str = "item") -> str:
    norm = normalize_text(text)
    slug = re.sub(r"\s+", "-", norm).strip("-")
    slug = re.sub(r"[^a-z0-9-]", "", slug)[:64]
    return slug or fallback


def clamp(val: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, float(val)))


def parse_count(text: Optional[str]) -> int:
    if text is None:
        return 0
    if isinstance(text, (int, float)):
        return max(0, int(round(text)))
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
        return max(0, int(round(float(raw) * mult)))
    except ValueError:
        return 0


def parse_iso8601_duration(duration_str: Optional[str]) -> int:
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


def duration_to_seconds(dur: Optional[str]) -> int:
    if not dur:
        return 0
    s = str(dur).strip()
    if s.upper().startswith("PT") or s.upper().startswith("P"):
        return parse_iso8601_duration(s)
    parts = [p.strip() for p in s.split(":")]
    if not all(p.isdigit() for p in parts):
        return 0
    if len(parts) == 2:
        return int(parts[0]) * 60 + int(parts[1])
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
    return 0


def format_duration_text(sec: int) -> str:
    sec = max(0, int(sec or 0))
    if sec == 0:
        return ""
    if sec < 60:
        return f"0:{sec:02d}"
    mins, s = divmod(sec, 60)
    if mins < 60:
        return f"{mins}:{s:02d}"
    hrs, m = divmod(mins, 60)
    return f"{hrs}:{m:02d}:{s:02d}"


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
    if re.fullmatch(r"\d{8}", s):
        try:
            return datetime.strptime(s, "%Y%m%d").replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


def parse_relative_age_hours(text: Optional[str], default_hours: float = 168.0) -> float:
    """Estima idade em horas a partir de strings como 'há 3 dias', '2 weeks ago', '5 hours ago'."""
    if not text:
        return default_hours
    s = normalize_text(text)
    m = re.search(r"(\d+)\s*(min|minuto|minutos|minute|minutes|hora|horas|hour|hours|dia|dias|day|days|semana|semanas|week|weeks|mes|meses|month|months|ano|anos|year|years)", s)
    if not m:
        return default_hours
    val = int(m.group(1))
    unit = m.group(2)
    if unit.startswith("min"):
        return max(1.0, val / 60.0)
    if unit.startswith(("hora", "hour")):
        return max(1.0, float(val))
    if unit.startswith(("dia", "day")):
        return float(val * 24)
    if unit.startswith(("semana", "week")):
        return float(val * 24 * 7)
    if unit.startswith(("mes", "month")):
        return float(val * 24 * 30)
    if unit.startswith(("ano", "year")):
        return float(val * 24 * 365)
    return default_hours


def joined_text_to_age_days(joined: Optional[str]) -> Tuple[int, str]:
    if not joined:
        return 0, ""
    s = unicodedata.normalize("NFD", str(joined).lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    m = re.search(r"(\d{1,2})\s+de\s+([a-z]{3})[a-z.]*\s+de\s+(\d{4})", s)
    if m:
        day_s, mon_s, yr_s = m.group(1), m.group(2), m.group(3)
    else:
        m = re.search(r"([a-z]{3})[a-z.]*\s+(\d{1,2}),?\s+(\d{4})", s)
        if m:
            mon_s, day_s, yr_s = m.group(1), m.group(2), m.group(3)
        else:
            m_yr = re.search(r"(20\d{2}|19\d{2})", s)
            if not m_yr:
                return 0, ""
            yr = int(m_yr.group(1))
            diff_y = max(0, utc_now().year - yr)
            days = max(30, diff_y * 365)
            label = f"criado há {diff_y} ano{'s' if diff_y != 1 else ''}" if diff_y > 0 else "criado este ano"
            return days, label

    mon = PT_MONTHS.get(mon_s[:3], 1)
    try:
        dt = datetime(int(yr_s), mon, min(28, int(day_s)), tzinfo=timezone.utc)
    except ValueError:
        return 0, ""
    days = max(1, (utc_now() - dt).days)
    if days < 30:
        label = f"criado há {days} dia{'s' if days != 1 else ''}"
    elif days < 365:
        months = days // 30
        label = f"criado há {months} {'mês' if months == 1 else 'meses'}"
    else:
        years = days // 365
        label = f"criado há {years} ano{'s' if years != 1 else ''}"
    return days, label


def walk_dicts(obj: Any):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from walk_dicts(v)
    elif isinstance(obj, list):
        for item in obj:
            yield from walk_dicts(item)


def extract_initial_data(html: str) -> Optional[Dict[str, Any]]:
    if not html:
        return None
    m = re.search(r"var ytInitialData\s*=\s*(\{.*?\});\s*</script>", html, flags=re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return None


def normalize_channel_ref(channel_ref: str) -> Tuple[str, str]:
    """Normaliza entrada de canal em (kind, clean_value).

    kind in ('channel_id', 'video_id', 'handle', 'path', 'query').
    """
    raw = str(channel_ref or "").strip()
    if not raw:
        raise ValueError("Referência de canal vazia.")
    if re.fullmatch(r"UC[A-Za-z0-9_-]{20,}", raw):
        return "channel_id", raw

    if raw.startswith("http://") or raw.startswith("https://"):
        parsed = urlparse(raw)
        host = parsed.netloc.lower()
        if host not in {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}:
            raise ValueError("A URL deve apontar para o YouTube.")
        path = (parsed.path or "").strip("/")
        parts = [p for p in path.split("/") if p]
        qs = parse_qs(parsed.query or "")

        # Links de vídeo (watch?v=..., youtu.be/..., shorts/...)
        if host == "youtu.be" and parts and re.fullmatch(r"[A-Za-z0-9_-]{11}", parts[0]):
            return "video_id", parts[0]
        if parts and parts[0] == "watch":
            v_list = qs.get("v") or []
            if v_list and re.fullmatch(r"[A-Za-z0-9_-]{11}", v_list[0]):
                return "video_id", v_list[0]
        if len(parts) >= 2 and parts[0] in ("shorts", "embed", "live") and re.fullmatch(r"[A-Za-z0-9_-]{11}", parts[1]):
            return "video_id", parts[1]

        if not parts:
            raise ValueError("URL de canal inválida.")
        if parts[0] == "channel" and len(parts) >= 2 and re.fullmatch(r"UC[A-Za-z0-9_-]{20,}", parts[1]):
            return "channel_id", parts[1]
        if parts[0].startswith("@") and " " not in parts[0]:
            return "handle", parts[0]
        if parts[0] in ("c", "user") and len(parts) >= 2:
            return "path", f"/{parts[0]}/{parts[1]}"
        return "query", " ".join(parts).lstrip("@").strip()

    if raw.startswith("/channel/"):
        cid = raw.split("/channel/", 1)[1].split("/", 1)[0]
        if re.fullmatch(r"UC[A-Za-z0-9_-]{20,}", cid):
            return "channel_id", cid
        raise ValueError("ID de canal do YouTube inválido.")
    if raw.startswith("/shorts/"):
        vid = raw.split("/shorts/", 1)[1].split("/", 1)[0].split("?", 1)[0]
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            return "video_id", vid
    if raw.startswith("/@"):
        cand = raw.lstrip("/").split("/", 1)[0]
        if " " not in cand and len(cand) > 1:
            return "handle", cand
    if raw.startswith("@"):
        cand = raw.split("/", 1)[0].strip()
        if " " not in cand and len(cand) > 1:
            return "handle", cand
        return "query", raw.lstrip("@").strip()
    if raw.startswith("/c/") or raw.startswith("/user/"):
        parts = [p for p in raw.strip("/").split("/") if p]
        if len(parts) >= 2:
            return "path", f"/{parts[0]}/{parts[1]}"
    if raw.startswith("/"):
        return "path", raw.rstrip("/")

    # Nome de canal ou termo livre.
    return "query", raw


# =============================================================================
# Persistência SQLite (WAL + busy_timeout=5000 + fechamento explícito)
# =============================================================================

def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS kv_cache (
            cache_key TEXT PRIMARY KEY,
            payload_json TEXT,
            expires_at REAL,
            created_at TEXT
        );

        CREATE TABLE IF NOT EXISTS niche_scans (
            id TEXT PRIMARY KEY,
            created_at TEXT,
            query TEXT,
            category TEXT,
            format_mode TEXT,
            region TEXT,
            compare_us INTEGER,
            payload_json TEXT
        );

        CREATE TABLE IF NOT EXISTS tracked_channels (
            channel_id TEXT PRIMARY KEY,
            handle TEXT,
            name TEXT,
            avatar_url TEXT,
            channel_url TEXT,
            niche_label TEXT,
            tags_json TEXT,
            alert_outlier_min REAL DEFAULT 3.0,
            created_at TEXT,
            last_checked_at TEXT
        );

        CREATE TABLE IF NOT EXISTS channel_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            channel_id TEXT,
            captured_at TEXT,
            subscribers INTEGER,
            total_views INTEGER,
            video_count INTEGER,
            est_48h_views INTEGER,
            views_48h_source TEXT,
            vph REAL,
            avg_views REAL,
            median_views REAL,
            breakout_count INTEGER,
            recent_videos_json TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_channel_snapshots_cid_time
            ON channel_snapshots (channel_id, captured_at DESC);

        CREATE TABLE IF NOT EXISTS tracker_alerts (
            id TEXT PRIMARY KEY,
            channel_id TEXT,
            channel_name TEXT,
            alert_type TEXT,
            severity TEXT,
            title TEXT,
            detail TEXT,
            video_id TEXT,
            video_url TEXT,
            metric_value REAL,
            is_read INTEGER DEFAULT 0,
            created_at TEXT
        );

        CREATE TABLE IF NOT EXISTS swipe_collections (
            id TEXT PRIMARY KEY,
            name TEXT UNIQUE,
            color TEXT,
            icon TEXT,
            is_default INTEGER DEFAULT 0,
            created_at TEXT
        );

        CREATE TABLE IF NOT EXISTS swipe_items (
            id TEXT PRIMARY KEY,
            item_type TEXT,
            collection_id TEXT,
            title TEXT,
            url TEXT,
            thumb_url TEXT,
            channel_name TEXT,
            channel_id TEXT,
            metrics_json TEXT,
            tags_json TEXT,
            notes TEXT,
            blueprint_json TEXT,
            pinned INTEGER DEFAULT 0,
            created_at TEXT,
            updated_at TEXT
        );

        CREATE TABLE IF NOT EXISTS seo_packs (
            id TEXT PRIMARY KEY,
            created_at TEXT,
            topic TEXT,
            format_mode TEXT,
            region TEXT,
            scan_id TEXT,
            gap_run_id TEXT,
            channel_ref TEXT,
            overall_score INTEGER,
            payload_json TEXT
        );
        """
    )
    now_iso = utc_now_iso()
    for cid, name, color, icon in DEFAULT_SWIPE_COLLECTIONS:
        conn.execute(
            """
            INSERT OR IGNORE INTO swipe_collections (id, name, color, icon, is_default, created_at)
            VALUES (?, ?, ?, ?, 1, ?)
            """,
            (cid, name, color, icon, now_iso),
        )
    conn.commit()


def _open_db() -> sqlite3.Connection:
    db_path = _workspace_file("niche_finder.sqlite")
    for suffix in ("-wal", "-shm", "-journal"):
        _workspace_file(db_path.name + suffix)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA busy_timeout=5000;")
        _ensure_schema(conn)
    except Exception:
        conn.close()
        raise
    return conn


def _cache_get(cache_key: str, *, force_refresh: bool = False) -> Optional[Any]:
    _require_workspace()
    if force_refresh:
        return None
    now_ts = time.time()
    with _DB_LOCK:
        conn = _open_db()
        try:
            row = conn.execute(
                "SELECT payload_json, expires_at FROM kv_cache WHERE cache_key = ?",
                (cache_key,),
            ).fetchone()
        finally:
            conn.close()
    if not row:
        return None
    if float(row["expires_at"] or 0.0) < now_ts:
        return None
    try:
        return json.loads(row["payload_json"])
    except (TypeError, json.JSONDecodeError):
        return None


def _cache_set(cache_key: str, payload: Any, ttl_seconds: int) -> None:
    now_ts = time.time()
    expires_at = now_ts + max(60, int(ttl_seconds))
    data_str = json.dumps(payload, ensure_ascii=False)
    with _DB_LOCK:
        conn = _open_db()
        try:
            conn.execute(
                """
                INSERT OR REPLACE INTO kv_cache (cache_key, payload_json, expires_at, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (cache_key, data_str, expires_at, utc_now_iso()),
            )
            conn.commit()
        finally:
            conn.close()


# =============================================================================
# Métricas (Outlier, 48h Views, RPM, Faceless, Monetização, Saturação)
# =============================================================================

def compute_robust_median(views_list: Sequence[int]) -> float:
    """Mediana aparada removendo o maior valor se len >= 6 (evita distorção por 1 viral)."""
    vals = sorted(int(v) for v in views_list if v is not None and int(v) > 0)
    if not vals:
        return 0.0
    if len(vals) >= 6:
        vals = vals[:-1]
    return float(statistics.median(vals))


def compute_video_metrics(
    video: Dict[str, Any],
    *,
    channel_median_views: float,
    channel_subscribers: int,
    now_dt: Optional[datetime] = None,
) -> Dict[str, Any]:
    now = now_dt or utc_now()
    views = max(0, int(video.get("views") or 0))
    baseline = max(float(channel_median_views or 0.0), 100.0)
    outlier_ratio = round(views / baseline, 2) if views > 0 else 0.0
    views_to_subs = round(views / max(int(channel_subscribers or 0), 100), 2) if views > 0 else 0.0

    pub_dt = parse_iso_datetime(video.get("published_at"))
    if pub_dt is not None:
        age_hours = max(1.0, (now - pub_dt).total_seconds() / 3600.0)
    else:
        age_hours = max(1.0, parse_relative_age_hours(video.get("published_ago"), default_hours=168.0))

    vph = round(views / age_hours, 2) if views > 0 else 0.0
    dur_sec = int(video.get("duration_sec") or 0)
    if dur_sec == 0 and video.get("duration_text"):
        dur_sec = duration_to_seconds(video.get("duration_text"))

    is_short = bool(video.get("is_short")) or (0 < dur_sec <= 65) or ("/shorts/" in str(video.get("url") or ""))
    vid = str(video.get("video_id") or "")
    url = video.get("url") or (
        f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}"
    )
    thumb = video.get("thumb_url") or video.get("thumbnail") or (
        f"https://i.ytimg.com/vi/{vid}/hq720.jpg" if vid else ""
    )

    out = dict(video)
    out.update(
        {
            "video_id": vid,
            "url": url,
            "thumb_url": thumb,
            "views": views,
            "duration_sec": dur_sec,
            "duration_text": video.get("duration_text") or ("Short" if is_short else format_duration_text(dur_sec)),
            "is_short": is_short,
            "age_hours": round(age_hours, 2),
            "outlier_ratio": outlier_ratio,
            "views_to_subs": views_to_subs,
            "vph": vph,
        }
    )
    return out


def compute_48h_views(
    total_views: int,
    subscribers: int,
    recent_videos: Sequence[Dict[str, Any]],
    *,
    prev_snapshot: Optional[Dict[str, Any]] = None,
    now_dt: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Calcula views em 48h: 'measured' via delta entre snapshots (0.5h–96h) ou 'estimated'."""
    now = now_dt or utc_now()
    total_views = max(0, int(total_views or 0))
    subscribers = max(0, int(subscribers or 0))

    if prev_snapshot:
        prev_dt = parse_iso_datetime(prev_snapshot.get("captured_at"))
        if prev_dt is not None:
            elapsed_hours = (now - prev_dt).total_seconds() / 3600.0
            prev_views = max(0, int(prev_snapshot.get("total_views") or 0))
            if 0.5 <= elapsed_hours <= 96.0 and prev_views > 0 and total_views > 0 and total_views >= prev_views:
                prev_subs = max(0, int(prev_snapshot.get("subscribers") or 0))
                delta_views = total_views - prev_views
                est_48h = int(round(delta_views * (48.0 / elapsed_hours)))
                delta_subs_48h = int(round((subscribers - prev_subs) * (48.0 / elapsed_hours)))
                return {
                    "est_48h_views": est_48h,
                    "views_48h_source": "measured",
                    "delta_subs_48h": delta_subs_48h,
                    "elapsed_hours": round(elapsed_hours, 2),
                }

    # Modo estimado: soma de vph * 48 amortecida para vídeos <= 30 dias + cauda de catálogo limitada
    recent_48h = 0.0
    for v in recent_videos or []:
        age_h = float(v.get("age_hours") or 0.0)
        if age_h <= 0.0:
            pub_dt = parse_iso_datetime(v.get("published_at"))
            age_h = max(1.0, (now - pub_dt).total_seconds() / 3600.0) if pub_dt else parse_relative_age_hours(v.get("published_ago"), 168.0)
        if age_h > 720.0:  # > 30 dias
            continue
        vph = float(v.get("vph") or 0.0)
        if vph <= 0.0:
            views = max(0, int(v.get("views") or 0))
            vph = views / max(age_h, 1.0)
        if age_h <= 72.0:
            damping = 0.72
        elif age_h <= 336.0:
            damping = 0.52
        else:
            damping = 0.34
        recent_48h += vph * 48.0 * damping

    tail_cap = max(recent_48h * 0.45, 4000.0) if recent_48h > 0 else 8000.0
    catalog_tail = min(total_views * 0.0018, tail_cap) if total_views > 0 else 0.0
    est_48h = int(round(recent_48h + catalog_tail))
    return {
        "est_48h_views": max(0, est_48h),
        "views_48h_source": "estimated",
        "delta_subs_48h": 0,
        "elapsed_hours": 0.0,
    }


def detect_rpm_category(category_or_text: str) -> str:
    raw = str(category_or_text or "").strip().lower()
    if raw in RPM_CATEGORY_MATRIX:
        return raw
    norm = normalize_text(raw)
    if not norm:
        return "geral"
    best_cat = "geral"
    best_hits = 0
    for cat_key, meta in RPM_CATEGORY_MATRIX.items():
        if cat_key == "geral":
            continue
        hits = sum(1 for kw in meta["keywords"] if kw in norm)
        if hits > best_hits:
            best_hits = hits
            best_cat = cat_key
    return best_cat


def estimate_rpm_and_revenue(
    category_or_text: str = "",
    region: str = "BR",
    avg_duration_sec: float = 600.0,
    is_shorts_dominant: bool = False,
    est_48h_views: int = 0,
    usd_to_brl: float = USD_TO_BRL_DEFAULT,
) -> Dict[str, Any]:
    """Estima RPM (USD/BRL) e receita mensal por categoria, região e formato/duração."""
    cat_key = detect_rpm_category(category_or_text)
    cat_meta = RPM_CATEGORY_MATRIX[cat_key]
    reg = str(region or "BR").upper()
    region_mult = REGION_RPM_MULTIPLIERS.get(reg, 0.55)
    dur = max(0.0, float(avg_duration_sec or 0.0))

    shorts_mode = bool(is_shorts_dominant) or (0 < dur <= 65)
    if shorts_mode:
        # Pool dedicado de Shorts (RPM muito menor que longos, mas com leve variação por região/nicho)
        cat_boost = clamp(cat_meta["rpm_us"][1] / 6.5, 0.75, 1.45)
        reg_shorts = max(0.25, region_mult)
        rpm_low_usd = round(0.04 * reg_shorts * cat_boost, 3)
        rpm_mid_usd = round(0.09 * reg_shorts * cat_boost, 3)
        rpm_high_usd = round(0.18 * reg_shorts * cat_boost, 3)
        dur_mult = 1.0
        fmt_label = "shorts"
    else:
        if dur == 0:
            dur_mult = 1.0
        elif dur < 480:
            dur_mult = 0.88
        elif dur < 960:
            dur_mult = 1.22
        else:
            dur_mult = 1.45
        base_low, base_mid, base_high = cat_meta["rpm_us"]
        rpm_low_usd = round(base_low * region_mult * dur_mult, 2)
        rpm_mid_usd = round(base_mid * region_mult * dur_mult, 2)
        rpm_high_usd = round(base_high * region_mult * dur_mult, 2)
        fmt_label = "longos"

    rpm_low_brl = round(rpm_low_usd * usd_to_brl, 2)
    rpm_mid_brl = round(rpm_mid_usd * usd_to_brl, 2)
    rpm_high_brl = round(rpm_high_usd * usd_to_brl, 2)

    monthly_views = max(0, int(est_48h_views or 0)) * 15.0
    monthly_rev_low_usd = round((monthly_views / 1000.0) * rpm_low_usd, 2)
    monthly_rev_high_usd = round((monthly_views / 1000.0) * rpm_high_usd, 2)
    monthly_rev_low_brl = round(monthly_rev_low_usd * usd_to_brl, 2)
    monthly_rev_high_brl = round(monthly_rev_high_usd * usd_to_brl, 2)

    return {
        "rpm_low_usd": rpm_low_usd,
        "rpm_mid_usd": rpm_mid_usd,
        "rpm_high_usd": rpm_high_usd,
        "rpm_low_brl": rpm_low_brl,
        "rpm_mid_brl": rpm_mid_brl,
        "rpm_high_brl": rpm_high_brl,
        "monthly_rev_low_usd": monthly_rev_low_usd,
        "monthly_rev_high_usd": monthly_rev_high_usd,
        "monthly_rev_low_brl": monthly_rev_low_brl,
        "monthly_rev_high_brl": monthly_rev_high_brl,
        "category_detected": cat_meta["label"],
        "category_key": cat_key,
        "factors": {
            "region": reg,
            "region_mult": region_mult,
            "duration_mult": dur_mult,
            "format": fmt_label,
            "usd_to_brl": usd_to_brl,
        },
    }


def check_monetization_health(
    channel: Dict[str, Any],
    videos: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Avalia risco de desmonetização / conteúdo reutilizado (YPP)."""
    vids = list(videos or channel.get("videos") or [])
    name = str(channel.get("name") or "")
    desc = str(channel.get("description") or "")
    subs = int(channel.get("subscribers") or 0)
    titles = [str(v.get("title") or "") for v in vids]
    blob = normalize_text(f"{name} {desc} " + " ".join(titles[:15]))

    reasons: List[str] = []
    risk_points = 0

    reused_terms = [
        "cortes", "clips", "compilacao", "compilation", "reupload", "melhores momentos",
        "tiktok compilation", "full movie", "filme completo", "lyrics", "letra oficial",
        "best moments", "stream highlights",
    ]
    matched_reused = [t for t in reused_terms if t in blob]
    if matched_reused:
        risk_points += 45
        reasons.append(f"Possível conteúdo reutilizado/cortes ({', '.join(matched_reused[:3])}).")

    # Títulos altamente repetitivos (spam/template)
    if len(titles) >= 5:
        norm_titles = [normalize_text(t) for t in titles if t]
        unique_ratio = len(set(norm_titles)) / max(1, len(norm_titles))
        if unique_ratio < 0.65:
            risk_points += 35
            reasons.append("Alta repetição de títulos entre vídeos recentes.")

    # Vídeos muito curtos / apenas shorts
    if vids:
        shorts_ratio = sum(1 for v in vids if v.get("is_short")) / len(vids)
        if shorts_ratio >= 0.9:
            risk_points += 15
            reasons.append("Canal quase 100% Shorts (RPM reduzido e maior escrutínio de originalidade).")

    if 0 < subs < 1000:
        risk_points += 15
        reasons.append("Abaixo do patamar mínimo de 1.000 inscritos para YPP.")

    if risk_points >= 45:
        status = "high_risk"
    elif risk_points >= 20:
        status = "review_needed"
    else:
        status = "likely_monetized"
        if not reasons:
            reasons.append("Sinais editoriais consistentes e baixo indício de conteúdo reutilizado.")

    return {
        "status": status,
        "score": int(clamp(100 - risk_points, 0, 100)),
        "reasons": reasons,
    }


def score_faceless_suitability(
    channel: Dict[str, Any],
    videos: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Calcula probabilidade/adequação Faceless (0–100) e formato editorial dominante."""
    vids = list(videos or channel.get("videos") or [])
    name = str(channel.get("name") or "")
    desc = str(channel.get("description") or "")
    titles = [str(v.get("title") or "") for v in vids]
    blob = normalize_text(f"{name} {desc} " + " ".join(titles[:15]))

    score = 52.0
    signals: List[str] = []

    positive_map = {
        "essay": (12, "Formato Video Essay"),
        "documentario": (14, "Narrativa documental"),
        "documentary": (14, "Narrativa documental"),
        "historia": (8, "Storytelling histórico"),
        "history": (8, "Storytelling histórico"),
        "psicologia": (10, "Tema analítico de psicologia"),
        "psychology": (10, "Tema analítico de psicologia"),
        "filosofia": (10, "Tema analítico de filosofia"),
        "philosophy": (10, "Tema analítico de filosofia"),
        "animacao": (14, "Visual animado / motion"),
        "animation": (14, "Visual animado / motion"),
        "3d": (10, "Visualização 3D"),
        "explained": (10, "Formato explicativo"),
        "explicado": (10, "Formato explicativo"),
        "curiosidades": (9, "Formato curiosidades/listas"),
        "fatos": (8, "Formato fatos/listas"),
        "misterio": (9, "Storytelling de mistério"),
        "geopolitica": (10, "Mapas e análises narradas"),
        "stoic": (10, "Narrativa estoica faceless"),
        "estoic": (10, "Narrativa estoica faceless"),
        "resumo": (8, "Resumo narrado"),
        "top 10": (10, "Formato lista/ranking"),
        "lore": (9, "Análise de lore"),
    }
    negative_map = {
        "vlog": (-24, "Sinal de Vlog pessoal"),
        "minha rotina": (-22, "Conteúdo de rotina pessoal"),
        "my day": (-20, "Conteúdo de rotina pessoal"),
        "grwm": (-25, "Conteúdo face-forward (GRWM)"),
        "unboxing": (-16, "Review físico/unboxing"),
        "reagindo": (-18, "Formato react em câmera"),
        "react": (-15, "Formato react"),
        "podcast": (-18, "Formato podcast/entrevista"),
        "entrevista": (-18, "Formato entrevista"),
        "ao vivo": (-12, "Lives frequentes"),
        "eu testei": (-16, "Experimento em primeira pessoa"),
    }

    pos_hits = 0
    for kw, (pts, label) in positive_map.items():
        if kw in blob:
            score += pts
            pos_hits += 1
            if label not in signals and len(signals) < 5:
                signals.append(label)

    neg_hits = 0
    for kw, (pts, label) in negative_map.items():
        if kw in blob:
            score += pts
            neg_hits += 1
            if label not in signals and len(signals) < 6:
                signals.append(label)

    # Nome de marca/conceito vs nome próprio simples
    name_tokens = normalize_text(name).split()
    brand_words = {"lab", "studio", "tv", "hub", "mind", "mente", "historia", "fatos", "canal", "mundo", "diario", "arquivo", "chronicle", "academy", "insights", "parede"}
    if any(w in brand_words for w in name_tokens):
        score += 7
        signals.append("Nome de marca/editorial")

    faceless_score = int(round(clamp(score, 0.0, 100.0)))
    is_faceless = faceless_score >= 58

    # Determina formato dominante
    shorts_ratio = (sum(1 for v in vids if v.get("is_short")) / len(vids)) if vids else 0.0
    if not is_faceless:
        format_type = "Personalidade / Face-Forward"
    elif shorts_ratio >= 0.7:
        format_type = "Shorts Narrados"
    elif "animacao" in blob or "animation" in blob or "3d" in blob:
        format_type = "Animação / Motion 3D"
    elif "documentario" in blob or "documentary" in blob or "historia" in blob or "true crime" in blob:
        format_type = "Documentário / Storytelling"
    elif "top 10" in blob or "curiosidades" in blob or "fatos" in blob:
        format_type = "Lista / Curiosidades"
    elif pos_hits > 0:
        format_type = "Video Essay / Narrado"
    else:
        format_type = "Híbrido / Semi-Faceless"

    if not signals:
        signals.append("Perfil neutro sem sinais fortes de câmera")

    return {
        "faceless_score": faceless_score,
        "is_faceless": is_faceless,
        "format_type": format_type,
        "signals": signals[:5],
    }


def compute_saturation_score(
    channels: Sequence[Dict[str, Any]],
    videos: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Calcula saturação (0–100) via HHI de views, mediana de inscritos, densidade e Jaccard lexical."""
    ch_list = list(channels or [])
    vid_list = list(videos or [])

    # 1) HHI de views entre canais
    ch_views = [max(0, int(c.get("avg_views") or c.get("est_48h_views") or 0)) for c in ch_list]
    total_v = sum(ch_views)
    if total_v > 0 and len(ch_views) > 1:
        shares = [v / total_v for v in ch_views]
        hhi = sum(s * s for s in shares)  # 1/N .. 1.0
        hhi_score = clamp(hhi * 100.0, 0.0, 100.0)
    else:
        hhi_score = 45.0

    # 2) Mediana de inscritos (log10)
    subs_list = [max(0, int(c.get("subscribers") or 0)) for c in ch_list if int(c.get("subscribers") or 0) > 0]
    if subs_list:
        med_subs = statistics.median(subs_list)
        # 1k -> ~30, 10k -> ~50, 100k -> ~70, 1M -> ~90
        subs_score = clamp((math.log10(max(med_subs, 100.0)) - 1.5) * 20.0, 10.0, 95.0)
    else:
        subs_score = 40.0

    # 3) Densidade de uploads recentes (uploads/mês médios)
    uploads_pm = [float(c.get("uploads_per_month") or 0.0) for c in ch_list]
    avg_upm = statistics.mean(uploads_pm) if uploads_pm else 4.0
    density_score = clamp(avg_upm * 4.5, 10.0, 95.0)

    # 4) Homogeneidade lexical (Jaccard médio entre títulos)
    token_sets = [set(tokenize_meaningful(str(v.get("title") or ""))) for v in vid_list[:25]]
    token_sets = [ts for ts in token_sets if ts]
    jaccards: List[float] = []
    for i in range(len(token_sets)):
        for j in range(i + 1, min(len(token_sets), i + 10)):
            inter = len(token_sets[i] & token_sets[j])
            union = len(token_sets[i] | token_sets[j])
            if union > 0:
                jaccards.append(inter / union)
    avg_jaccard = statistics.mean(jaccards) if jaccards else 0.15
    lexical_score = clamp(avg_jaccard * 160.0, 5.0, 95.0)

    sat = round(clamp(0.30 * hhi_score + 0.30 * subs_score + 0.20 * density_score + 0.20 * lexical_score, 5.0, 98.0), 1)
    return {
        "saturation_score": sat,
        "hhi_score": round(hhi_score, 1),
        "incumbent_subs_score": round(subs_score, 1),
        "upload_density_score": round(density_score, 1),
        "lexical_homogeneity_score": round(lexical_score, 1),
    }


def compute_opportunity_score(
    *,
    breakout_power: float,
    new_channel_viability: float,
    demand_velocity: float,
    rpm_score: float,
    faceless_score: float,
    saturation_score: float,
) -> Dict[str, Any]:
    """Score de Oportunidade 0–100 + Barreira de Entrada (Baixa / Média / Alta)."""
    raw = (
        0.25 * clamp(breakout_power)
        + 0.25 * clamp(new_channel_viability)
        + 0.20 * clamp(demand_velocity)
        + 0.15 * clamp(rpm_score)
        + 0.15 * clamp(faceless_score)
    )
    penalty = max(0.0, (float(saturation_score) - 42.0) * 0.35)
    opp = round(clamp(raw - penalty, 0.0, 100.0), 1)

    if saturation_score < 42.0 and new_channel_viability >= 55.0:
        barrier = "Baixa"
    elif saturation_score >= 68.0 or new_channel_viability < 32.0:
        barrier = "Alta"
    else:
        barrier = "Média"

    return {
        "opportunity_score": opp,
        "entry_barrier": barrier,
    }


# =============================================================================
# Clustering Semântico (Pure Python TF-IDF + Bigrams)
# =============================================================================

def _extract_terms_with_bigrams(text: str) -> List[str]:
    toks = tokenize_meaningful(text, min_len=3)
    terms = list(toks)
    for i in range(len(toks) - 1):
        terms.append(f"{toks[i]} {toks[i + 1]}")
    return terms


def _cosine_sim(v1: Dict[str, float], v2: Dict[str, float]) -> float:
    if not v1 or not v2:
        return 0.0
    common = set(v1.keys()) & set(v2.keys())
    if not common:
        return 0.0
    dot = sum(v1[k] * v2[k] for k in common)
    n1 = math.sqrt(sum(x * x for x in v1.values()))
    n2 = math.sqrt(sum(x * x for x in v2.values()))
    if n1 == 0.0 or n2 == 0.0:
        return 0.0
    return dot / (n1 * n2)


def cluster_micro_niches(
    channels: Sequence[Dict[str, Any]],
    videos: Sequence[Dict[str, Any]],
    *,
    region: str = "BR",
    compare_us: bool = False,
    us_videos: Optional[Sequence[Dict[str, Any]]] = None,
    query: str = "",
    category: str = "",
) -> List[Dict[str, Any]]:
    """Agrupa vídeos/canais em 3–8 micro-nichos acionáveis via TF-IDF + Bigrams."""
    vids = list(videos or [])
    ch_map = {str(c.get("channel_id") or ""): c for c in channels or [] if c.get("channel_id")}
    if not vids:
        return []

    # Constrói TF-IDF por vídeo
    docs_terms = [_extract_terms_with_bigrams(f"{v.get('title', '')} {' '.join(v.get('tags') or [])}") for v in vids]
    df: Counter[str] = Counter()
    for terms in docs_terms:
        for t in set(terms):
            df[t] += 1

    n_docs = len(vids)
    vectors: List[Dict[str, float]] = []
    for terms in docs_terms:
        tf = Counter(terms)
        vec: Dict[str, float] = {}
        for t, cnt in tf.items():
            idf = math.log((n_docs + 1.0) / (df[t] + 1.0)) + 1.0
            weight = (1.0 + math.log(cnt)) * idf
            if " " in t:
                weight *= 1.25  # valoriza bigrams específicos
            vec[t] = weight
        vectors.append(vec)

    # Clustering guloso com limiar adaptativo visando 3–8 clusters
    target_min = 3 if n_docs >= 3 else 1
    target_max = 8
    clusters: List[List[int]] = []
    centroids: List[Dict[str, float]] = []
    threshold = 0.14 if n_docs >= 6 else 0.28

    order = sorted(range(n_docs), key=lambda idx: (vids[idx].get("outlier_ratio", 0.0), vids[idx].get("views", 0)), reverse=True)
    for idx in order:
        vec = vectors[idx]
        best_c = -1
        best_sim = 0.0
        for ci, cent in enumerate(centroids):
            sim = _cosine_sim(vec, cent)
            if sim > best_sim:
                best_sim = sim
                best_c = ci
        if best_c >= 0 and (best_sim >= threshold or len(clusters) >= target_max):
            clusters[best_c].append(idx)
            cent = centroids[best_c]
            for k, val in vec.items():
                cent[k] = cent.get(k, 0.0) + val
        else:
            clusters.append([idx])
            centroids.append(dict(vec))

    # Se ficarem menos que target_min e houver documentos suficientes, divide o maior cluster
    while len(clusters) < target_min and any(len(c) >= 2 for c in clusters):
        largest_i = max(range(len(clusters)), key=lambda i: len(clusters[i]))
        big = clusters[largest_i]
        mid = len(big) // 2
        clusters[largest_i] = big[:mid]
        clusters.append(big[mid:])
        c_new: Dict[str, float] = {}
        for idx in big[mid:]:
            for k, val in vectors[idx].items():
                c_new[k] = c_new.get(k, 0.0) + val
        centroids.append(c_new)

    us_vids = list(us_videos or [])
    us_avg_views_global = int(round(statistics.mean([v.get("views", 0) for v in us_vids]))) if us_vids else 0
    us_rpm_ref = estimate_rpm_and_revenue(category or query, region="US", avg_duration_sec=660)["rpm_mid_usd"]

    micro_niches: List[Dict[str, Any]] = []
    used_slugs: set[str] = set()

    for ci, doc_indices in enumerate(clusters[:target_max]):
        c_vids = [vids[i] for i in doc_indices]
        c_ch_ids = list({str(v.get("channel_id") or "") for v in c_vids if v.get("channel_id")})
        c_channels = [ch_map[cid] for cid in c_ch_ids if cid in ch_map]

        # Top keywords por TF-IDF agregado no cluster
        agg_scores: Counter[str] = Counter()
        for i in doc_indices:
            for k, val in vectors[i].items():
                agg_scores[k] += val
        top_terms = [t for t, _ in agg_scores.most_common(12)]
        bigrams = [t for t in top_terms if " " in t]
        unigrams = [t for t in top_terms if " " not in t]
        if bigrams:
            cluster_name = bigrams[0].title()
            if len(bigrams) > 1 and bigrams[1].split()[0] not in bigrams[0]:
                cluster_name = f"{bigrams[0].title()} & {bigrams[1].split()[-1].title()}"
        elif unigrams:
            cluster_name = " & ".join(w.title() for w in unigrams[:2])
        else:
            cluster_name = (query or category or f"Micro-Nicho {ci + 1}").title()

        base_slug = slugify(cluster_name, fallback=f"micro-nicho-{ci + 1}")
        nid = base_slug
        suffix = 2
        while nid in used_slugs:
            nid = f"{base_slug}-{suffix}"
            suffix += 1
        used_slugs.add(nid)

        avg_outlier = round(statistics.mean([float(v.get("outlier_ratio") or 1.0) for v in c_vids]), 2)
        avg_v2s = round(statistics.mean([float(v.get("views_to_subs") or 0.0) for v in c_vids]), 2)
        avg_vph = round(statistics.mean([float(v.get("vph") or 0.0) for v in c_vids]), 1)
        avg_dur = statistics.mean([int(v.get("duration_sec") or 600) for v in c_vids])
        shorts_dom = (sum(1 for v in c_vids if v.get("is_short")) / len(c_vids)) >= 0.65

        est_48h_total = sum(int(ch.get("est_48h_views") or 0) for ch in c_channels)
        if est_48h_total == 0:
            est_48h_total = int(round(sum(float(v.get("vph") or 0.0) * 48.0 * 0.55 for v in c_vids)))

        rpm_info = estimate_rpm_and_revenue(
            f"{category} {cluster_name} {query}",
            region=region,
            avg_duration_sec=avg_dur,
            is_shorts_dominant=shorts_dom,
            est_48h_views=est_48h_total,
        )

        faceless_scores = [int(ch.get("faceless_score") or 60) for ch in c_channels]
        avg_faceless = round(statistics.mean(faceless_scores), 1) if faceless_scores else 65.0

        new_ch_count = sum(
            1 for ch in c_channels
            if (int(ch.get("age_days") or 9999) <= 365) or (0 < int(ch.get("subscribers") or 0) <= 25_000)
        )
        new_ch_pct = round((new_ch_count / len(c_channels)) * 100.0, 1) if c_channels else 50.0

        sat_info = compute_saturation_score(c_channels, c_vids)
        breakout_power = clamp((avg_outlier / 5.0) * 100.0, 15.0, 100.0)
        new_viability = clamp(new_ch_pct * 0.6 + min(avg_v2s * 20.0, 40.0), 15.0, 100.0)
        demand_velocity = clamp(math.log10(max(avg_vph * 10.0, 10.0)) * 24.0, 15.0, 100.0)
        rpm_score = clamp((rpm_info["rpm_mid_usd"] / max(0.2, 8.0 * REGION_RPM_MULTIPLIERS.get(region.upper(), 0.55))) * 80.0, 15.0, 100.0)

        opp_info = compute_opportunity_score(
            breakout_power=breakout_power,
            new_channel_viability=new_viability,
            demand_velocity=demand_velocity,
            rpm_score=rpm_score,
            faceless_score=avg_faceless,
            saturation_score=sat_info["saturation_score"],
        )

        top_vid = max(c_vids, key=lambda x: (float(x.get("outlier_ratio") or 0.0), int(x.get("views") or 0)))
        sample_channels = [
            {
                "channel_id": ch.get("channel_id", ""),
                "name": ch.get("name", ""),
                "handle": ch.get("handle", ""),
                "avatar_url": ch.get("avatar_url", ""),
                "subscribers": int(ch.get("subscribers") or 0),
                "views_to_subs": float(ch.get("views_to_subs") or 0.0),
                "faceless_score": int(ch.get("faceless_score") or 0),
            }
            for ch in sorted(c_channels, key=lambda c: float(c.get("opportunity_score") or 0.0), reverse=True)[:3]
        ]

        us_arbitrage = None
        if compare_us and region.upper() != "US":
            br_avg = int(round(statistics.mean([int(v.get("views") or 0) for v in c_vids]))) if c_vids else 0
            # Verifica sobreposição de termos com vídeos US
            c_kw = set(unigrams[:6])
            matched_us = [
                uv for uv in us_vids
                if c_kw & set(tokenize_meaningful(str(uv.get("title") or "")))
            ]
            us_avg = int(round(statistics.mean([int(v.get("views") or 0) for v in matched_us]))) if matched_us else us_avg_views_global
            if us_avg > 0:
                ratio = us_avg / max(br_avg, 1000)
                gap_score = round(clamp(math.log10(max(ratio, 0.5) * 10.0) * 45.0, 10.0, 99.0), 1)
            else:
                gap_score = round(clamp(opp_info["opportunity_score"] * 0.85, 20.0, 90.0), 1)
            arb_label = (
                "Alta Arbitragem US→BR" if gap_score >= 70
                else ("Arbitragem Moderada" if gap_score >= 45 else "Mercado Equilibrado")
            )
            us_arbitrage = {
                "gap_score": gap_score,
                "us_avg_views": us_avg,
                "br_avg_views": br_avg,
                "us_rpm_usd": us_rpm_ref,
                "br_rpm_usd": rpm_info["rpm_mid_usd"],
                "arbitrage_label": arb_label,
            }

        why_parts = []
        if avg_outlier >= 2.5:
            why_parts.append(f"outliers médios de {avg_outlier:.1f}x")
        if new_ch_pct >= 40:
            why_parts.append(f"{int(round(new_ch_pct))}% canais novos/pequenos performando")
        if avg_faceless >= 62:
            why_parts.append(f"alta aderência faceless ({int(round(avg_faceless))}/100)")
        if us_arbitrage and us_arbitrage["gap_score"] >= 65:
            why_parts.append("forte demanda nos EUA ainda pouco explorada no BR")
        why_now = (
            "Combina " + ", ".join(why_parts) + "."
            if why_parts
            else f"Demanda ativa com barreira de entrada {opp_info['entry_barrier'].lower()} e RPM estimado de US$ {rpm_info['rpm_mid_usd']:.2f}."
        )

        micro_niches.append(
            {
                "id": nid,
                "name": cluster_name,
                "keywords": (bigrams[:2] + unigrams[:4])[:5],
                "opportunity_score": opp_info["opportunity_score"],
                "saturation_score": sat_info["saturation_score"],
                "entry_barrier": opp_info["entry_barrier"],
                "rpm_mid_usd": rpm_info["rpm_mid_usd"],
                "rpm_mid_brl": rpm_info["rpm_mid_brl"],
                "avg_faceless_score": avg_faceless,
                "avg_views_to_subs": avg_v2s,
                "avg_outlier_ratio": avg_outlier,
                "est_48h_views_total": est_48h_total,
                "new_channels_pct": new_ch_pct,
                "channels_count": len(c_channels) or len(c_ch_ids),
                "videos_count": len(c_vids),
                "sample_channels": sample_channels,
                "top_outlier_video": {
                    "video_id": top_vid.get("video_id", ""),
                    "title": top_vid.get("title", ""),
                    "url": top_vid.get("url", ""),
                    "thumb_url": top_vid.get("thumb_url", ""),
                    "views": int(top_vid.get("views") or 0),
                    "outlier_ratio": float(top_vid.get("outlier_ratio") or 0.0),
                    "vph": float(top_vid.get("vph") or 0.0),
                    "channel_name": top_vid.get("channel_name", ""),
                },
                "us_to_br_arbitrage": us_arbitrage,
                "why_now": why_now,
            }
        )

    micro_niches.sort(key=lambda m: (m["opportunity_score"], m["avg_outlier_ratio"]), reverse=True)
    return micro_niches


# =============================================================================
# Filtros Avançados (21+ filtros)
# =============================================================================

def apply_channel_filters(
    channels: Sequence[Dict[str, Any]],
    filters: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Aplica 21+ filtros determinísticos e ordenação sobre lista de canais."""
    flt = dict(filters or {})
    out: List[Dict[str, Any]] = []

    def _num(key: str) -> Optional[float]:
        val = flt.get(key)
        if val is None or val == "":
            return None
        try:
            return float(val)
        except (TypeError, ValueError):
            return None

    format_mode = str(flt.get("format_mode") or "all").lower()
    min_subs = _num("min_subs")
    max_subs = _num("max_subs")
    min_age_days = _num("min_age_days")
    max_age_days = _num("max_age_days")
    min_videos = _num("min_videos")
    max_videos = _num("max_videos")
    min_avg_views = _num("min_avg_views")
    max_avg_views = _num("max_avg_views")
    min_views_to_subs = _num("min_views_to_subs")
    min_outlier_ratio = _num("min_outlier_ratio")
    min_48h_views = _num("min_48h_views")
    min_vph = _num("min_vph")
    min_rpm_usd = _num("min_rpm_usd")
    faceless_only = bool(flt.get("faceless_only"))
    min_faceless_score = _num("min_faceless_score")
    max_saturation = _num("max_saturation")
    min_opportunity_score = _num("min_opportunity_score")
    min_duration_sec = _num("min_duration_sec")
    min_uploads_per_month = _num("min_uploads_per_month")
    monetization_safe_only = bool(flt.get("monetization_safe_only"))

    for ch in channels or []:
        if format_mode in ("longos", "shorts", "hybrid"):
            ch_fmt = str(ch.get("format_mode") or "all").lower()
            if format_mode == "longos" and ch_fmt == "shorts":
                continue
            if format_mode == "shorts" and ch_fmt == "longos":
                continue
            if format_mode == "hybrid" and ch_fmt != "hybrid":
                continue

        subs = float(ch.get("subscribers") or 0)
        age_days = float(ch.get("age_days") or 0)
        vid_cnt = float(ch.get("video_count") or 0)
        avg_views = float(ch.get("avg_views") or 0)
        v2s = float(ch.get("views_to_subs") or 0)
        max_out = float(ch.get("max_outlier_ratio") or 0)
        v48 = float(ch.get("est_48h_views") or 0)
        vph = float(ch.get("avg_vph") or ch.get("vph") or 0)
        rpm_usd = float(ch.get("rpm_mid_usd") or (ch.get("rpm") or {}).get("rpm_mid_usd") or 0)
        fl_score = float(ch.get("faceless_score") or (ch.get("faceless") or {}).get("faceless_score") or 0)
        is_fl = bool(ch.get("is_faceless") if "is_faceless" in ch else fl_score >= 58)
        sat = float(ch.get("saturation_score") or 0)
        opp = float(ch.get("opportunity_score") or 0)
        dur = float(ch.get("avg_duration_sec") or 0)
        upm = float(ch.get("uploads_per_month") or 0)
        mon_status = str(ch.get("monetization_status") or (ch.get("monetization") or {}).get("status") or "likely_monetized")

        if min_subs is not None and subs < min_subs:
            continue
        if max_subs is not None and subs > max_subs:
            continue
        if min_age_days is not None and age_days < min_age_days:
            continue
        if max_age_days is not None and age_days > max_age_days:
            continue
        if min_videos is not None and vid_cnt < min_videos:
            continue
        if max_videos is not None and vid_cnt > max_videos:
            continue
        if min_avg_views is not None and avg_views < min_avg_views:
            continue
        if max_avg_views is not None and avg_views > max_avg_views:
            continue
        if min_views_to_subs is not None and v2s < min_views_to_subs:
            continue
        if min_outlier_ratio is not None and max_out < min_outlier_ratio:
            continue
        if min_48h_views is not None and v48 < min_48h_views:
            continue
        if min_vph is not None and vph < min_vph:
            continue
        if min_rpm_usd is not None and rpm_usd < min_rpm_usd:
            continue
        if faceless_only and not is_fl:
            continue
        if min_faceless_score is not None and fl_score < min_faceless_score:
            continue
        if max_saturation is not None and sat > max_saturation:
            continue
        if min_opportunity_score is not None and opp < min_opportunity_score:
            continue
        if min_duration_sec is not None and dur < min_duration_sec:
            continue
        if min_uploads_per_month is not None and upm < min_uploads_per_month:
            continue
        if monetization_safe_only and mon_status != "likely_monetized":
            continue

        out.append(ch)

    sort_by = str(flt.get("sort_by") or "opportunity_score")
    sort_key_map = {
        "opportunity_score": lambda c: float(c.get("opportunity_score") or 0),
        "est_48h_views": lambda c: float(c.get("est_48h_views") or 0),
        "views_to_subs": lambda c: float(c.get("views_to_subs") or 0),
        "max_outlier_ratio": lambda c: float(c.get("max_outlier_ratio") or 0),
        "vph": lambda c: float(c.get("avg_vph") or c.get("vph") or 0),
        "rpm_mid_usd": lambda c: float(c.get("rpm_mid_usd") or (c.get("rpm") or {}).get("rpm_mid_usd") or 0),
        "faceless_score": lambda c: float(c.get("faceless_score") or 0),
        "subscribers": lambda c: float(c.get("subscribers") or 0),
        "avg_views": lambda c: float(c.get("avg_views") or 0),
    }
    if sort_by == "subscribers_asc":
        out.sort(key=lambda c: float(c.get("subscribers") or 0))
    elif sort_by == "age_days_asc":
        out.sort(key=lambda c: float(c.get("age_days") or 999999))
    else:
        key_fn = sort_key_map.get(sort_by, sort_key_map["opportunity_score"])
        out.sort(key=key_fn, reverse=True)

    return out


# =============================================================================
# Ingestão Híbrida (API v3 + Fallback Público + Autocomplete + Trends + RSS)
# =============================================================================

_YT_DATA_ORIGIN = "https://www.googleapis.com"
_YT_DATA_PATHS = {
    f"/youtube/v3/{endpoint}" for endpoint in ("search", "channels", "videos", "playlistItems", "commentThreads")
}


class _OutboundSession(requests.Session):
    """Constrain HTTP to the configured providers without ambient auth or redirects."""

    def __init__(self, *, transcripts: bool = False) -> None:
        super().__init__()
        self.trust_env = False  # No inherited proxies, .netrc credentials, or CA bundle paths.
        self._transcripts = transcripts

    def request(self, method: str, url: str, **kwargs: Any) -> requests.Response:
        _require_workspace()
        target = urlparse(url)
        host, path = target.netloc, target.path
        if self._transcripts:
            allowed = host == "www.youtube.com" and (
                (method == "GET" and path in {"/watch", "/api/timedtext"})
                or (method == "POST" and path == "/youtubei/v1/player")
            )
        else:
            allowed = method == "GET" and (
                (host == "www.googleapis.com" and path in _YT_DATA_PATHS)
                or (host == "www.youtube.com" and (
                    path in {"/results", "/feeds/videos.xml", "/oembed"}
                    or path.endswith(("/videos", "/about", "/shorts"))
                ))
                or (host == "suggestqueries.google.com" and path == "/complete/search")
                or (host == "trends.google.com" and path == "/trending/rss")
            )
        if target.scheme != "https" or not allowed:
            raise ValueError("Destino HTTP fora do escopo do Niche Finder.")
        kwargs["allow_redirects"] = False
        kwargs.setdefault("timeout", 12)
        return super().request(method, url, **kwargs)


def _http_get(url: str, **kwargs: Any) -> requests.Response:
    with _OutboundSession() as session:
        return session.get(url, **kwargs)


def _yt_api_get(endpoint: str, params: Dict[str, Any], api_key: str) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    if not api_key:
        return None, "Chave da API do YouTube ausente."
    try:
        resp = _http_get(
            f"{_YT_DATA_ORIGIN}/youtube/v3/{endpoint}",
            params=params,
            headers={"x-goog-api-key": api_key},
            timeout=12,
        )
        if resp.status_code == 200:
            return resp.json(), None
        return None, f"HTTP {resp.status_code}"
    except (requests.RequestException, ValueError):
        return None, "Falha na requisição à API do YouTube."


def _fetch_autocomplete(query: str, region: str = "BR", force_refresh: bool = False) -> List[str]:
    q = str(query or "").strip()
    if not q:
        return []
    reg = str(region or "BR").upper()
    ck = f"autocomplete:v1:{normalize_text(q)}:{reg}"
    cached = _cache_get(ck, force_refresh=force_refresh)
    if cached is not None:
        return list(cached)
    hl = "pt" if reg in ("BR", "PT") else ("es" if reg in ("ES", "MX") else "en")
    try:
        r = _http_get(
            "https://suggestqueries.google.com/complete/search",
            params={"client": "firefox", "ds": "yt", "hl": hl, "gl": reg, "q": q},
            headers=HEADERS,
            timeout=8,
        )
        if r.status_code == 200:
            data = r.json()
            if isinstance(data, list) and len(data) >= 2 and isinstance(data[1], list):
                items = [str(s).strip() for s in data[1] if str(s).strip()][:12]
                _cache_set(ck, items, CACHE_TTL_TRENDS)
                return items
    except Exception:
        pass
    return []


def _fetch_google_trends_rss(region: str = "BR", force_refresh: bool = False) -> List[str]:
    geo = str(region or "BR").upper()
    if geo == "GLOBAL":
        geo = "US"
    ck = f"trends_rss:v1:{geo}"
    cached = _cache_get(ck, force_refresh=force_refresh)
    if cached is not None:
        return list(cached)
    try:
        r = _http_get(
            "https://trends.google.com/trending/rss",
            params={"geo": geo},
            headers=HEADERS,
            timeout=8,
        )
        if r.status_code == 200 and r.text:
            root = ET.fromstring(r.text)
            titles = []
            for item in root.findall(".//item"):
                t = item.findtext("title")
                if t and t.strip():
                    titles.append(t.strip())
            titles = titles[:15]
            _cache_set(ck, titles, CACHE_TTL_TRENDS)
            return titles
    except Exception:
        pass
    return []


def _fetch_atom_feed(channel_id: str) -> List[Dict[str, Any]]:
    if not re.fullmatch(r"UC[A-Za-z0-9_-]{20,}", str(channel_id or "")):
        return []
    try:
        r = _http_get(
            f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}",
            headers=HEADERS,
            timeout=10,
        )
        if r.status_code != 200 or not r.text:
            return []
        root = ET.fromstring(r.text)
        ns = {
            "atom": "http://www.w3.org/2005/Atom",
            "yt": "http://www.youtube.com/xml/schemas/2015",
            "media": "http://search.yahoo.com/mrss/",
        }
        videos: List[Dict[str, Any]] = []
        for entry in root.findall("atom:entry", ns):
            vid = entry.findtext("yt:videoId", default="", namespaces=ns).strip()
            if not vid:
                continue
            title = entry.findtext("atom:title", default="", namespaces=ns).strip()
            pub = entry.findtext("atom:published", default="", namespaces=ns).strip()
            stats = entry.find("media:group/media:community/media:statistics", ns)
            views = int(stats.attrib.get("views", "0")) if stats is not None else 0
            thumb_el = entry.find("media:group/media:thumbnail", ns)
            thumb = thumb_el.attrib.get("url", "") if thumb_el is not None else f"https://i.ytimg.com/vi/{vid}/hq720.jpg"
            videos.append(
                {
                    "video_id": vid,
                    "title": title,
                    "published_at": pub,
                    "views": views,
                    "thumb_url": thumb,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "channel_id": channel_id,
                    "source": "atom_rss",
                }
            )
        return videos
    except Exception:
        return []


def _fetch_oembed(url: str) -> Optional[Dict[str, Any]]:
    try:
        r = _http_get(
            f"https://www.youtube.com/oembed?url={quote_plus(url)}&format=json",
            headers=HEADERS,
            timeout=8,
        )
        if r.status_code == 200:
            return r.json()
    except Exception:
        pass
    return None


def _public_search_youtube(query: str, format_mode: str = "all", max_results: int = 24) -> List[Dict[str, Any]]:
    """Fallback público zero-quota via ytInitialData da busca do YouTube."""
    q = str(query or "").strip()
    if not q:
        return []
    q_eff = q if (format_mode != "shorts" or "#shorts" in q.lower()) else f"{q} #shorts"
    url = f"https://www.youtube.com/results?search_query={quote_plus(q_eff)}"
    try:
        r = _http_get(url, headers=HEADERS, timeout=14)
        data = extract_initial_data(r.text) if r.status_code == 200 else None
    except Exception:
        data = None
    if not data:
        return []

    videos: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for o in walk_dicts(data):
        if "videoRenderer" in o:
            v = o["videoRenderer"]
            vid = str(v.get("videoId") or "").strip()
            if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or vid in seen:
                continue
            dur_str = (v.get("lengthText") or {}).get("simpleText") or ""
            dur_sec = duration_to_seconds(dur_str)
            is_short = ("reelWatchEndpoint" in (v.get("navigationEndpoint") or {})) or (0 < dur_sec <= 65)
            if format_mode == "longos" and is_short:
                continue
            if format_mode == "shorts" and not is_short:
                continue
            title = "".join(x.get("text", "") for x in ((v.get("title") or {}).get("runs") or [])).strip()
            if not title:
                continue
            runs = (v.get("ownerText") or {}).get("runs") or []
            ch_name = runs[0].get("text", "").strip() if runs else ""
            browse = ((runs[0].get("navigationEndpoint") or {}).get("browseEndpoint") or {}) if runs else {}
            ch_id = str(browse.get("browseId") or "").strip()
            ch_path = str(browse.get("canonicalBaseUrl") or "").strip()
            views = parse_count((v.get("viewCountText") or {}).get("simpleText"))
            pub_ago = (v.get("publishedTimeText") or {}).get("simpleText") or ""
            thumbs = (v.get("thumbnail") or {}).get("thumbnails") or []
            thumb = thumbs[-1].get("url") if thumbs else f"https://i.ytimg.com/vi/{vid}/hq720.jpg"
            seen.add(vid)
            videos.append(
                {
                    "video_id": vid,
                    "title": title,
                    "url": f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}",
                    "thumb_url": thumb,
                    "views": views,
                    "duration_sec": dur_sec,
                    "duration_text": dur_str or ("Short" if is_short else ""),
                    "published_ago": pub_ago,
                    "is_short": is_short,
                    "channel_id": ch_id or ch_path.lstrip("/"),
                    "channel_name": ch_name,
                    "channel_handle": ch_path.lstrip("/"),
                    "source": "public_search",
                }
            )
            if len(videos) >= max_results:
                break
    return videos


def _public_fetch_channel(channel_ref: str, format_mode: str = "all", max_videos: int = 20) -> Optional[Dict[str, Any]]:
    """Coleta metadados e vídeos recentes de um canal via /about, /videos, /shorts e Atom RSS."""
    kind, clean = normalize_channel_ref(channel_ref)
    if kind in ("query", "video_id"):
        return None
    if kind == "channel_id":
        base = f"https://www.youtube.com/channel/{clean}"
        handle = ""
        cid = clean
    elif kind == "handle":
        base = f"https://www.youtube.com/{quote(clean, safe='@%')}"
        handle = clean
        cid = ""
    else:
        base = f"https://www.youtube.com{quote(clean, safe='/@%')}"
        handle = clean.lstrip("/")
        cid = ""

    tab_suffix = "/shorts" if format_mode == "shorts" else "/videos"
    d_tab = None
    d_about = None
    try:
        r_tab = _http_get(base + tab_suffix, headers=HEADERS, timeout=14)
        if r_tab.status_code == 200:
            d_tab = extract_initial_data(r_tab.text)
    except Exception:
        pass
    try:
        r_about = _http_get(base + "/about", headers=HEADERS, timeout=14)
        if r_about.status_code == 200:
            d_about = extract_initial_data(r_about.text)
    except Exception:
        pass

    name = handle.lstrip("@") or cid or clean
    avatar_url = ""
    description = ""
    subscribers = 0
    total_views = 0
    video_count = 0
    age_days = 0
    created_ago = ""
    found_channel_meta = False

    for src in (d_tab, d_about):
        if not src:
            continue
        for o in walk_dicts(src):
            if "channelMetadataRenderer" in o:
                found_channel_meta = True
                cm = o["channelMetadataRenderer"]
                if cm.get("externalId") and not cid:
                    cid = str(cm["externalId"])
                if cm.get("title"):
                    name = str(cm["title"]).strip()
                if cm.get("description") and not description:
                    description = str(cm["description"])[:600]
                if cm.get("vanityChannelUrl") and not handle:
                    m_h = re.search(r"(@[A-Za-z0-9._-]+)", str(cm["vanityChannelUrl"]))
                    if m_h:
                        handle = m_h.group(1)
                av = ((cm.get("avatar") or {}).get("thumbnails") or [])
                if av and not avatar_url:
                    avatar_url = av[-1].get("url") or ""
            if "pageHeaderViewModel" in o:
                found_channel_meta = True
                ph = o["pageHeaderViewModel"]
                t = ((ph.get("title") or {}).get("dynamicTextViewModel") or {}).get("text", {}).get("content")
                if t:
                    name = t.strip()
                imgs = (((ph.get("image") or {}).get("decoratedAvatarViewModel") or {}).get("avatar") or {}).get("avatarViewModel", {}).get("image", {}).get("sources") or []
                if imgs and not avatar_url:
                    avatar_url = imgs[-1].get("url") or imgs[0].get("url") or ""
            if "aboutChannelViewModel" in o:
                found_channel_meta = True
                ab = o["aboutChannelViewModel"]
                if ab.get("subscriberCountText") and not subscribers:
                    subscribers = parse_count(ab["subscriberCountText"])
                if ab.get("viewCountText") and not total_views:
                    total_views = parse_count(ab["viewCountText"])
                if ab.get("videoCountText") and not video_count:
                    video_count = parse_count(ab["videoCountText"])
                if ab.get("description") and not description:
                    description = str(ab["description"])[:600]
                joined = (ab.get("joinedDateText") or {}).get("content") or ""
                if joined and not age_days:
                    age_days, created_ago = joined_text_to_age_days(joined)

    videos: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    if d_tab:
        for o in walk_dicts(d_tab):
            if "videoRenderer" in o:
                v = o["videoRenderer"]
                vid = str(v.get("videoId") or "").strip()
                if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or vid in seen_ids:
                    continue
                title = "".join(x.get("text", "") for x in ((v.get("title") or {}).get("runs") or [])).strip()
                if not title:
                    continue
                dur_str = (v.get("lengthText") or {}).get("simpleText") or ""
                dur_sec = duration_to_seconds(dur_str)
                views_num = parse_count((v.get("viewCountText") or {}).get("simpleText"))
                pub_str = (v.get("publishedTimeText") or {}).get("simpleText") or ""
                thumbs = (v.get("thumbnail") or {}).get("thumbnails") or []
                thumb = thumbs[-1].get("url") if thumbs else f"https://i.ytimg.com/vi/{vid}/hq720.jpg"
                seen_ids.add(vid)
                videos.append(
                    {
                        "video_id": vid,
                        "title": title,
                        "url": f"https://www.youtube.com/watch?v={vid}",
                        "thumb_url": thumb,
                        "views": views_num,
                        "duration_sec": dur_sec,
                        "duration_text": dur_str,
                        "published_ago": pub_str,
                        "is_short": 0 < dur_sec <= 65,
                        "channel_id": cid or handle or clean,
                        "channel_name": name,
                        "source": "public_channel",
                    }
                )
            elif "shortsLockupViewModel" in o:
                sh = o["shortsLockupViewModel"]
                vid = ((((sh.get("onTap") or {}).get("innertubeCommand") or {}).get("reelWatchEndpoint") or {}).get("videoId")) or ""
                if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or vid in seen_ids:
                    continue
                ov_meta = sh.get("overlayMetadata") or {}
                title = ((ov_meta.get("primaryText") or {}).get("content")) or f"Short {vid}"
                views_num = parse_count(((ov_meta.get("secondaryText") or {}).get("content")) or "")
                seen_ids.add(vid)
                videos.append(
                    {
                        "video_id": vid,
                        "title": title.strip(),
                        "url": f"https://www.youtube.com/shorts/{vid}",
                        "thumb_url": f"https://i.ytimg.com/vi/{vid}/oardefault.jpg",
                        "views": views_num,
                        "duration_sec": 45,
                        "duration_text": "Short",
                        "published_ago": "recente",
                        "is_short": True,
                        "channel_id": cid or handle or clean,
                        "channel_name": name,
                        "source": "public_channel",
                    }
                )
            if len(videos) >= max_videos:
                break

    # Complementa com Atom RSS se tivermos channel_id (traz datas exatas ISO)
    if cid and re.fullmatch(r"UC[A-Za-z0-9_-]{20,}", cid):
        rss_vids = _fetch_atom_feed(cid)
        if rss_vids:
            rss_map = {rv["video_id"]: rv for rv in rss_vids}
            for v in videos:
                rv = rss_map.get(v["video_id"])
                if rv:
                    if not v.get("published_at") and rv.get("published_at"):
                        v["published_at"] = rv["published_at"]
                    if not v.get("views") and rv.get("views"):
                        v["views"] = rv["views"]
            if not videos:
                videos = rss_vids[:max_videos]

    if (not d_tab and not d_about and not videos) or (not found_channel_meta and not videos):
        return None

    final_cid = cid or handle or clean
    return {
        "channel_id": final_cid,
        "handle": handle or (f"@{slugify(name)}" if not final_cid.startswith("@") else final_cid),
        "name": name,
        "avatar_url": avatar_url,
        "channel_url": f"https://www.youtube.com/channel/{cid}" if cid else base,
        "description": description,
        "subscribers": subscribers,
        "total_views": total_views,
        "video_count": video_count or len(videos),
        "age_days": age_days,
        "created_ago": created_ago,
        "videos": videos[:max_videos],
        "source": "public_fallback",
    }


def _api_fetch_channel(channel_ref: str, api_key: str, max_videos: int = 20) -> Optional[Dict[str, Any]]:
    """Busca canal + vídeos recentes via YouTube Data API v3."""
    if not api_key:
        return None
    kind, clean = normalize_channel_ref(channel_ref)
    params: Dict[str, Any] = {"part": "snippet,statistics,contentDetails"}
    if kind == "channel_id":
        params["id"] = clean
    elif kind == "handle":
        params["forHandle"] = clean.lstrip("@")
    elif kind == "path" and clean.startswith("/user/"):
        params["forUsername"] = clean.split("/user/", 1)[1].split("/", 1)[0]
    else:
        return None

    cdata, cerr = _yt_api_get("channels", params, api_key)
    items = (cdata or {}).get("items") or []
    if cerr or not items:
        return None

    ch = items[0]
    cid = ch.get("id") or clean
    snip = ch.get("snippet") or {}
    stats = ch.get("statistics") or {}
    uploads_pl = ((ch.get("contentDetails") or {}).get("relatedPlaylists") or {}).get("uploads") or ""

    pub_dt = parse_iso_datetime(snip.get("publishedAt"))
    age_days = max(1, (utc_now() - pub_dt).days) if pub_dt else 0
    created_ago = f"criado há {age_days // 365} anos" if age_days >= 365 else (f"criado há {max(1, age_days // 30)} meses" if age_days >= 30 else f"criado há {age_days} dias") if age_days else ""
    thumbs = snip.get("thumbnails") or {}
    avatar_url = (thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}).get("url") or ""
    handle = str(snip.get("customUrl") or "").strip()

    video_ids: List[str] = []
    if uploads_pl:
        pdata, perr = _yt_api_get(
            "playlistItems",
            {"part": "contentDetails", "playlistId": uploads_pl, "maxResults": min(50, max(5, max_videos))},
            api_key,
        )
        if not perr and pdata:
            for pi in pdata.get("items") or []:
                vid = (pi.get("contentDetails") or {}).get("videoId")
                if vid:
                    video_ids.append(vid)

    videos: List[Dict[str, Any]] = []
    if video_ids:
        vdata, verr = _yt_api_get(
            "videos",
            {"part": "snippet,contentDetails,statistics", "id": ",".join(video_ids[:50])},
            api_key,
        )
        if not verr and vdata:
            for item in vdata.get("items") or []:
                vid = item.get("id") or ""
                vsnip = item.get("snippet") or {}
                vstats = item.get("statistics") or {}
                vcd = item.get("contentDetails") or {}
                dur_sec = parse_iso8601_duration(vcd.get("duration"))
                is_short = 0 < dur_sec <= 65
                vthumbs = vsnip.get("thumbnails") or {}
                thumb = (vthumbs.get("maxres") or vthumbs.get("high") or vthumbs.get("medium") or {}).get("url") or f"https://i.ytimg.com/vi/{vid}/hq720.jpg"
                videos.append(
                    {
                        "video_id": vid,
                        "title": str(vsnip.get("title") or "").strip(),
                        "description": str(vsnip.get("description") or "")[:400],
                        "url": f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}",
                        "thumb_url": thumb,
                        "views": int(vstats.get("viewCount") or 0),
                        "likes": int(vstats.get("likeCount") or 0),
                        "comment_count": int(vstats.get("commentCount") or 0),
                        "duration_sec": dur_sec,
                        "duration_text": "Short" if is_short else format_duration_text(dur_sec),
                        "published_at": str(vsnip.get("publishedAt") or ""),
                        "tags": list(vsnip.get("tags") or [])[:12],
                        "is_short": is_short,
                        "channel_id": cid,
                        "channel_name": str(snip.get("title") or "").strip(),
                        "source": "youtube_api",
                    }
                )

    return {
        "channel_id": cid,
        "handle": handle or f"@{slugify(snip.get('title') or cid)}",
        "name": str(snip.get("title") or cid).strip(),
        "avatar_url": avatar_url,
        "channel_url": f"https://www.youtube.com/channel/{cid}",
        "description": str(snip.get("description") or "")[:600],
        "subscribers": int(stats.get("subscriberCount") or 0),
        "total_views": int(stats.get("viewCount") or 0),
        "video_count": int(stats.get("videoCount") or len(videos)),
        "age_days": age_days,
        "created_ago": created_ago,
        "videos": videos[:max_videos],
        "source": "youtube_api",
    }


def _score_channel_candidate(term: str, candidate: Dict[str, Any]) -> float:
    """Ranqueia candidatos de canal combinando aderência lexical + escala real de inscritos."""
    q_norm = re.sub(r"[^a-z0-9]", "", normalize_text(str(term or "").lstrip("@")))
    title_norm = re.sub(r"[^a-z0-9]", "", normalize_text(candidate.get("name") or ""))
    handle_norm = re.sub(r"[^a-z0-9]", "", normalize_text(str(candidate.get("handle") or "").lstrip("@")))

    score = 0.0
    if q_norm:
        if q_norm == title_norm or q_norm == handle_norm:
            score += 50.0
        elif (title_norm and title_norm.startswith(q_norm)) or (handle_norm and handle_norm.startswith(q_norm)):
            score += 35.0
        elif q_norm in title_norm or q_norm in handle_norm:
            score += 18.0

    subs = max(1, int(candidate.get("subscribers") or 0))
    score += min(45.0, math.log10(subs) * 7.5)
    return round(score, 2)


def _resolve_channel_candidates(
    term: str,
    api_key: str = "",
    limit: int = 6,
) -> List[Dict[str, Any]]:
    """Busca candidatos de canal (API v3 -> fallback público sp=EgIQAg==) e ranqueia por relevância."""
    clean_term = str(term or "").strip().lstrip("@").strip()
    if not clean_term:
        return []
    lim = max(1, min(15, int(limit or 6)))
    candidates: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()

    # 1) YouTube Data API v3 (quando key presente)
    if api_key:
        sdata, serr = _yt_api_get(
            "search",
            {"part": "snippet", "type": "channel", "q": clean_term, "maxResults": max(lim, 8)},
            api_key,
        )
        ch_ids: List[str] = []
        if not serr and sdata:
            for item in sdata.get("items") or []:
                cid = (item.get("id") or {}).get("channelId") or ""
                if cid and cid not in ch_ids:
                    ch_ids.append(cid)
        if ch_ids:
            cdata, cerr = _yt_api_get(
                "channels",
                {"part": "snippet,statistics", "id": ",".join(ch_ids[:20])},
                api_key,
            )
            if not cerr and cdata:
                for ch in cdata.get("items") or []:
                    cid = str(ch.get("id") or "").strip()
                    if not cid or cid in seen_ids:
                        continue
                    seen_ids.add(cid)
                    snip = ch.get("snippet") or {}
                    stats = ch.get("statistics") or {}
                    thumbs = snip.get("thumbnails") or {}
                    avatar = (thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}).get("url") or ""
                    handle = str(snip.get("customUrl") or "").strip()
                    if handle and not handle.startswith("@"):
                        handle = "@" + handle
                    cand = {
                        "channel_id": cid,
                        "name": str(snip.get("title") or cid).strip(),
                        "handle": handle,
                        "avatar_url": avatar,
                        "channel_url": f"https://www.youtube.com/channel/{cid}",
                        "subscribers": int(stats.get("subscriberCount") or 0),
                        "video_count": int(stats.get("videoCount") or 0),
                        "description": str(snip.get("description") or "")[:240],
                    }
                    cand["score"] = _score_channel_candidate(term, cand)
                    candidates.append(cand)

    # 2) Fallback Público Zero-Quota (sp=EgIQAg%3D%3D -> filtro Channels)
    if not candidates:
        try:
            r = _http_get(
                f"https://www.youtube.com/results?search_query={quote_plus(clean_term)}&sp=EgIQAg%3D%3D",
                headers=HEADERS,
                timeout=14,
            )
            data = extract_initial_data(r.text) if r.status_code == 200 else None
        except Exception:
            data = None
        if data:
            for o in walk_dicts(data):
                if "channelRenderer" not in o:
                    continue
                cr = o["channelRenderer"]
                cid = str(cr.get("channelId") or "").strip()
                if not cid or cid in seen_ids:
                    continue
                seen_ids.add(cid)
                title = str((cr.get("title") or {}).get("simpleText") or "").strip() or cid
                browse = ((cr.get("navigationEndpoint") or {}).get("browseEndpoint") or {})
                canon = str(browse.get("canonicalBaseUrl") or "").strip()
                handle = canon.lstrip("/") if canon.startswith("/@") else ""

                # YouTube alterna handle/inscritos entre subscriberCountText e videoCountText
                sub_txt = str((cr.get("subscriberCountText") or {}).get("simpleText") or "").strip()
                vid_txt = str((cr.get("videoCountText") or {}).get("simpleText") or "").strip()
                subs = 0
                for txt in (sub_txt, vid_txt):
                    if txt.startswith("@") and not handle:
                        handle = txt.split()[0]
                    elif any(k in txt.lower() for k in ("inscrit", "sub")) or (not txt.startswith("@") and parse_count(txt) > 0 and subs == 0):
                        subs = parse_count(txt)

                thumbs = (cr.get("thumbnail") or {}).get("thumbnails") or []
                avatar = thumbs[-1].get("url") or "" if thumbs else ""
                if avatar.startswith("//"):
                    avatar = "https:" + avatar
                desc = "".join(x.get("text", "") for x in ((cr.get("descriptionSnippet") or {}).get("runs") or [])).strip()
                cand = {
                    "channel_id": cid,
                    "name": title,
                    "handle": handle,
                    "avatar_url": avatar,
                    "channel_url": f"https://www.youtube.com/channel/{cid}",
                    "subscribers": subs,
                    "video_count": 0,
                    "description": desc[:240],
                }
                cand["score"] = _score_channel_candidate(term, cand)
                candidates.append(cand)
                if len(candidates) >= max(lim * 2, 12):
                    break

    candidates.sort(key=lambda c: (float(c.get("score") or 0.0), int(c.get("subscribers") or 0)), reverse=True)
    return candidates[:lim]


def search_channels(query: str, limit: int = 6, force_refresh: bool = False) -> Dict[str, Any]:
    """Busca inteligente de canais por nome, @handle parcial ou termo."""
    q = str(query or "").strip()
    if not q:
        raise ValueError("Informe um nome de canal ou @handle para buscar.")
    lim = max(1, min(15, int(limit or 6)))
    ck = f"ch_search:v1:{normalize_text(q)}:{lim}"
    cached = _cache_get(ck, force_refresh=force_refresh)
    if cached is not None:
        return dict(cached)

    api_key = load_youtube_api_key()
    candidates = _resolve_channel_candidates(q, api_key=api_key, limit=lim)
    payload = {
        "query": q,
        "channels": candidates,
        "total": len(candidates),
    }
    if candidates:
        _cache_set(ck, payload, CACHE_TTL_CHANNEL)
    return payload


def _resolve_video_owner(video_id: str, api_key: str = "") -> Optional[Dict[str, Any]]:
    """Resolve o canal dono de um vídeo (API v3 videos?part=snippet ou fallback oEmbed)."""
    if api_key:
        vdata, verr = _yt_api_get("videos", {"part": "snippet", "id": video_id}, api_key)
        items = (vdata or {}).get("items") or []
        if not verr and items:
            snip = items[0].get("snippet") or {}
            cid = str(snip.get("channelId") or "").strip()
            if cid:
                return {"channel_ref": cid, "channel_id": cid, "name": str(snip.get("channelTitle") or "")}
    oem = _fetch_oembed(f"https://www.youtube.com/watch?v={video_id}")
    if oem and oem.get("author_url"):
        return {
            "channel_ref": str(oem["author_url"]),
            "channel_id": "",
            "name": str(oem.get("author_name") or ""),
        }
    return None


def _fetch_channel_hybrid(
    channel_ref: str,
    *,
    format_mode: str = "all",
    max_videos: int = 20,
    force_refresh: bool = False,
    api_key: Optional[str] = None,
) -> Dict[str, Any]:
    ck = f"channel:v2:{normalize_text(channel_ref)}:{format_mode}:{max_videos}"
    cached = _cache_get(ck, force_refresh=force_refresh)
    if cached is not None:
        return dict(cached)

    kind, clean = normalize_channel_ref(channel_ref)
    if api_key is None:
        api_key = load_youtube_api_key()
    raw: Optional[Dict[str, Any]] = None
    matched_via = "direct"
    alternatives: List[Dict[str, Any]] = []

    if kind == "video_id":
        owner = _resolve_video_owner(clean, api_key=api_key)
        if owner and owner.get("channel_ref"):
            target_ref = owner["channel_ref"]
            raw = _api_fetch_channel(target_ref, api_key, max_videos=max_videos) if api_key else None
            if raw is None:
                raw = _public_fetch_channel(target_ref, format_mode=format_mode, max_videos=max_videos)
            if raw is not None:
                matched_via = "video_owner"
    elif kind in ("channel_id", "handle", "path"):
        raw = _api_fetch_channel(channel_ref, api_key, max_videos=max_videos) if api_key else None
        if raw is None:
            raw = _public_fetch_channel(channel_ref, format_mode=format_mode, max_videos=max_videos)

    # Busca candidatos quando a referência é um termo ou a resolução direta falha.
    if raw is None:
        candidates = _resolve_channel_candidates(channel_ref, api_key=api_key, limit=6)
        for idx, cand in enumerate(candidates):
            cid = cand.get("channel_id") or ""
            if not cid:
                continue
            raw = _api_fetch_channel(cid, api_key, max_videos=max_videos) if api_key else None
            if raw is None:
                raw = _public_fetch_channel(cid, format_mode=format_mode, max_videos=max_videos)
            if raw is not None:
                matched_via = "search_fallback"
                alternatives = [c for j, c in enumerate(candidates) if j != idx][:5]
                break

    if raw is None:
        raise ValueError(f"Não foi possível coletar dados do canal '{channel_ref}'.")

    raw["resolution"] = {
        "input": channel_ref,
        "matched_via": matched_via,
        "resolved_channel_id": raw.get("channel_id") or "",
        "resolved_name": raw.get("name") or "",
        "resolved_handle": raw.get("handle") or "",
        "alternatives": alternatives,
    }
    _cache_set(ck, raw, CACHE_TTL_CHANNEL)
    return raw


def _fetch_comments_for_videos(video_ids: Sequence[str], api_key: str, max_per_video: int = 20) -> List[Dict[str, Any]]:
    if not api_key or not video_ids:
        return []
    comments: List[Dict[str, Any]] = []
    for vid in list(video_ids)[:3]:
        data, err = _yt_api_get(
            "commentThreads",
            {"part": "snippet", "videoId": vid, "order": "relevance", "maxResults": max_per_video, "textFormat": "plainText"},
            api_key,
        )
        if err or not data:
            continue
        for item in data.get("items") or []:
            top = ((item.get("snippet") or {}).get("topLevelComment") or {}).get("snippet") or {}
            txt = str(top.get("textDisplay") or top.get("textOriginal") or "").strip()
            if txt:
                comments.append({"text": txt[:280], "likes": int(top.get("likeCount") or 0), "video_id": vid})
    return comments


def _enrich_channel_profile(
    raw_ch: Dict[str, Any],
    *,
    region: str = "BR",
    category_hint: str = "",
    prev_snapshot: Optional[Dict[str, Any]] = None,
    now_dt: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Calcula as métricas de um canal a partir de seus vídeos."""
    now = now_dt or utc_now()
    subs = max(0, int(raw_ch.get("subscribers") or 0))
    total_views = max(0, int(raw_ch.get("total_views") or 0))
    raw_videos = list(raw_ch.get("videos") or [])

    median_views = compute_robust_median([int(v.get("views") or 0) for v in raw_videos])
    enriched_videos = [
        compute_video_metrics(v, channel_median_views=median_views, channel_subscribers=subs, now_dt=now)
        for v in raw_videos
    ]

    views_list = [v["views"] for v in enriched_videos]
    avg_views = round(statistics.mean(views_list), 1) if views_list else 0.0
    vph_list = [v["vph"] for v in enriched_videos]
    avg_vph = round(statistics.mean(vph_list), 2) if vph_list else 0.0
    max_outlier = round(max((v["outlier_ratio"] for v in enriched_videos), default=0.0), 2)
    breakout_count = sum(1 for v in enriched_videos if v["outlier_ratio"] >= 2.5)
    views_to_subs = round(avg_views / max(subs, 100), 2) if avg_views > 0 else 0.0

    # Cadência de uploads
    dated_ages = sorted([v["age_hours"] for v in enriched_videos if v.get("age_hours")])
    if len(dated_ages) >= 2:
        span_days = max(1.0, (dated_ages[-1] - dated_ages[0]) / 24.0)
        uploads_per_month = round(min(120.0, (len(dated_ages) / span_days) * 30.0), 1)
    elif len(enriched_videos) == 1:
        uploads_per_month = 2.0
    else:
        uploads_per_month = 0.0
    uploads_per_week = round(uploads_per_month / 4.33, 2)

    # Formato dominante e duração média
    durs = [v["duration_sec"] for v in enriched_videos if v["duration_sec"] > 0]
    avg_dur = round(statistics.mean(durs), 1) if durs else 0.0
    shorts_cnt = sum(1 for v in enriched_videos if v["is_short"])
    if enriched_videos:
        shorts_share = shorts_cnt / len(enriched_videos)
        if shorts_share >= 0.75:
            fmt_mode = "shorts"
        elif shorts_share <= 0.25:
            fmt_mode = "longos"
        else:
            fmt_mode = "hybrid"
    else:
        fmt_mode = "all"

    v48 = compute_48h_views(total_views, subs, enriched_videos, prev_snapshot=prev_snapshot, now_dt=now)
    cat_blob = f"{category_hint} {raw_ch.get('name', '')} {raw_ch.get('description', '')} " + " ".join(
        v.get("title", "") for v in enriched_videos[:8]
    )
    rpm = estimate_rpm_and_revenue(
        cat_blob,
        region=region,
        avg_duration_sec=avg_dur,
        is_shorts_dominant=(fmt_mode == "shorts"),
        est_48h_views=v48["est_48h_views"],
    )
    faceless = score_faceless_suitability(raw_ch, enriched_videos)
    monetization = check_monetization_health(raw_ch, enriched_videos)

    # Opportunity & saturation individual do canal
    age_days = int(raw_ch.get("age_days") or 0)
    new_viability = 85.0 if (0 < age_days <= 365 or 0 < subs <= 25_000) else (55.0 if subs <= 150_000 else 35.0)
    breakout_power = clamp((max_outlier / 5.0) * 100.0, 15.0, 100.0)
    demand_vel = clamp(math.log10(max(v48["est_48h_views"], 100)) * 18.0, 15.0, 100.0)
    rpm_score = clamp((rpm["rpm_mid_usd"] / max(0.2, 8.0 * REGION_RPM_MULTIPLIERS.get(region.upper(), 0.55))) * 80.0, 15.0, 100.0)
    ch_sat = round(clamp(100.0 - new_viability * 0.7, 15.0, 90.0), 1)
    opp_info = compute_opportunity_score(
        breakout_power=breakout_power,
        new_channel_viability=new_viability,
        demand_velocity=demand_vel,
        rpm_score=rpm_score,
        faceless_score=faceless["faceless_score"],
        saturation_score=ch_sat,
    )

    return {
        "channel_id": raw_ch.get("channel_id") or "",
        "handle": raw_ch.get("handle") or "",
        "name": raw_ch.get("name") or "",
        "avatar_url": raw_ch.get("avatar_url") or "",
        "channel_url": raw_ch.get("channel_url") or "",
        "description": raw_ch.get("description") or "",
        "subscribers": subs,
        "total_views": total_views,
        "video_count": int(raw_ch.get("video_count") or len(enriched_videos)),
        "age_days": age_days,
        "created_ago": raw_ch.get("created_ago") or "",
        "format_mode": fmt_mode,
        "avg_views": avg_views,
        "median_views": round(median_views, 1),
        "avg_vph": avg_vph,
        "vph": avg_vph,
        "views_to_subs": views_to_subs,
        "max_outlier_ratio": max_outlier,
        "breakout_count": breakout_count,
        "uploads_per_month": uploads_per_month,
        "uploads_per_week": uploads_per_week,
        "avg_duration_sec": avg_dur,
        "est_48h_views": v48["est_48h_views"],
        "views_48h_source": v48["views_48h_source"],
        "delta_subs_48h": v48["delta_subs_48h"],
        "rpm_mid_usd": rpm["rpm_mid_usd"],
        "rpm_mid_brl": rpm["rpm_mid_brl"],
        "rpm": rpm,
        "faceless_score": faceless["faceless_score"],
        "is_faceless": faceless["is_faceless"],
        "format_type": faceless["format_type"],
        "faceless": faceless,
        "monetization_status": monetization["status"],
        "monetization": monetization,
        "saturation_score": ch_sat,
        "opportunity_score": opp_info["opportunity_score"],
        "entry_barrier": opp_info["entry_barrier"],
        "videos": enriched_videos,
        "source": raw_ch.get("source") or "hybrid",
    }


# =============================================================================
# Inteligência Editorial (Duration Sweet Spots, Title Patterns, Sentimento)
# =============================================================================

def _compute_duration_sweet_spots(videos: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    buckets = [
        ("<1m", 0, 60),
        ("1-8m", 61, 480),
        ("8-16m", 481, 960),
        ("16-25m", 961, 1500),
        ("25m+", 1501, 10_000_000),
    ]
    total = max(1, len(videos))
    result: List[Dict[str, Any]] = []
    for label, lo, hi in buckets:
        grp = [v for v in videos if lo <= int(v.get("duration_sec") or 0) <= hi]
        if label == "<1m":
            grp = [v for v in videos if v.get("is_short") or (0 < int(v.get("duration_sec") or 0) <= 60)]
        views = [int(v.get("views") or 0) for v in grp]
        outs = [float(v.get("outlier_ratio") or 0.0) for v in grp]
        result.append(
            {
                "bucket": label,
                "count": len(grp),
                "share_pct": round((len(grp) / total) * 100.0, 1),
                "avg_views": int(round(statistics.mean(views))) if views else 0,
                "median_views": int(round(statistics.median(views))) if views else 0,
                "avg_outlier_ratio": round(statistics.mean(outs), 2) if outs else 0.0,
                "is_sweet_spot": False,
            }
        )
    non_empty = [b for b in result if b["count"] > 0]
    if non_empty:
        best = max(non_empty, key=lambda b: (b["avg_views"], b["avg_outlier_ratio"]))
        best["is_sweet_spot"] = True
    return result


def _analyze_title_patterns(videos: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    patterns = [
        ("Pergunta (?)", lambda t: "?" in t),
        ("Número / Lista", lambda t: bool(re.search(r"\b\d+\b", t))),
        ("Segunda Pessoa (Você/Seu)", lambda t: bool(re.search(r"\b(voc[eê]|seu|sua|teu|you|your)\b", t, re.I))),
        ("Contraste / Negação", lambda t: bool(re.search(r"\b(n[aã]o|nunca|ningu[eé]m|pare|stop|never|why|por que)\b", t, re.I))),
        ("Curiosidade / Segredo", lambda t: bool(re.search(r"\b(segredo|verdade|ocult[oa]|misteri|secret|truth|hidden|dark)\b", t, re.I))),
        ("Ênfase em CAIXA ALTA", lambda t: bool(re.search(r"\b[A-ZÁÉÍÓÚÂÊÔÃÕ]{4,}\b", t))),
    ]
    out: List[Dict[str, Any]] = []
    for label, pred in patterns:
        matched = [v for v in videos if pred(str(v.get("title") or ""))]
        if not matched:
            continue
        out.append(
            {
                "pattern": label,
                "count": len(matched),
                "avg_views": int(round(statistics.mean([int(v.get("views") or 0) for v in matched]))),
                "avg_outlier_ratio": round(statistics.mean([float(v.get("outlier_ratio") or 0.0) for v in matched]), 2),
                "examples": [str(v.get("title") or "") for v in matched[:2]],
            }
        )
    out.sort(key=lambda x: (x["avg_outlier_ratio"], x["count"]), reverse=True)
    return out


def _analyze_comment_sentiment(comments: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    buckets = {"positivo": 0, "curioso": 0, "critico": 0, "pedido_tema": 0}
    top_requests: List[str] = []
    top_questions: List[str] = []

    req_re = re.compile(r"\b(faz um v[ií]deo|fala sobre|traz sobre|parte 2|part 2|could you make|make a video|pr[oó]ximo v[ií]deo|sugest[aã]o)\b", re.I)
    crit_re = re.compile(r"\b(errado|mentira|discordo|horr[ií]vel|chato|clickbait|fake|wrong|boring|disagree|ruim)\b", re.I)
    pos_re = re.compile(r"\b(incr[ií]vel|excelente|genial|parab[eé]ns|obrigado|melhor canal|amei|amazing|great|love|brilliant|muito bom)\b", re.I)

    for c in comments or []:
        txt = str(c.get("text") or "").strip()
        if not txt:
            continue
        if req_re.search(txt):
            buckets["pedido_tema"] += 1
            if len(top_requests) < 6:
                top_requests.append(txt[:180])
        elif "?" in txt:
            buckets["curioso"] += 1
            if len(top_questions) < 6:
                top_questions.append(txt[:180])
        elif crit_re.search(txt):
            buckets["critico"] += 1
        elif pos_re.search(txt):
            buckets["positivo"] += 1
        else:
            buckets["positivo"] += 1

    total = sum(buckets.values())
    return {
        "total_analyzed": total,
        "positivo": {"count": buckets["positivo"], "pct": round((buckets["positivo"] / total) * 100.0, 1) if total else 0.0},
        "curioso": {"count": buckets["curioso"], "pct": round((buckets["curioso"] / total) * 100.0, 1) if total else 0.0},
        "critico": {"count": buckets["critico"], "pct": round((buckets["critico"] / total) * 100.0, 1) if total else 0.0},
        "pedido_tema": {"count": buckets["pedido_tema"], "pct": round((buckets["pedido_tema"] / total) * 100.0, 1) if total else 0.0},
        "top_requests": top_requests,
        "top_questions": top_questions,
    }


# =============================================================================
# API Pública 1: Overview & Descoberta de Nichos
# =============================================================================

def get_overview() -> Dict[str, Any]:
    """Retorna visão geral do Niche Finder, presets e contadores do banco."""
    api_key = load_youtube_api_key()
    with _DB_LOCK:
        conn = _open_db()
        try:
            scans_cnt = conn.execute("SELECT COUNT(*) FROM niche_scans").fetchone()[0]
            tracked_cnt = conn.execute("SELECT COUNT(*) FROM tracked_channels").fetchone()[0]
            unread_cnt = conn.execute("SELECT COUNT(*) FROM tracker_alerts WHERE is_read = 0").fetchone()[0]
            swipe_items_cnt = conn.execute("SELECT COUNT(*) FROM swipe_items").fetchone()[0]
            swipe_cols_cnt = conn.execute("SELECT COUNT(*) FROM swipe_collections").fetchone()[0]
            rows = conn.execute(
                """
                SELECT id, created_at, query, category, format_mode, region, compare_us
                FROM niche_scans
                ORDER BY created_at DESC
                LIMIT 5
                """
            ).fetchall()
        finally:
            conn.close()

    recent_scans = [
        {
            "id": r["id"],
            "created_at": r["created_at"],
            "query": r["query"],
            "category": r["category"],
            "format_mode": r["format_mode"],
            "region": r["region"],
            "compare_us": bool(r["compare_us"]),
        }
        for r in rows
    ]
    return {
        "api_mode": "youtube_api_v3" if api_key else "public_fallback",
        "has_api_key": bool(api_key),
        "presets": list(NICHE_PRESETS),
        "counts": {
            "scans": int(scans_cnt),
            "tracked_channels": int(tracked_cnt),
            "unread_alerts": int(unread_cnt),
            "swipe_items": int(swipe_items_cnt),
            "swipe_collections": int(swipe_cols_cnt),
        },
        "recent_scans": recent_scans,
    }


def _discover_videos_hybrid(
    query: str,
    format_mode: str,
    region: str,
    max_results: int,
    api_key: str,
) -> Tuple[List[Dict[str, Any]], str]:
    """Busca vídeos candidatos via API v3 ou fallback público."""
    if api_key:
        rel_lang = "pt" if region.upper() in ("BR", "PT") else ("es" if region.upper() in ("ES", "MX") else "en")
        params: Dict[str, Any] = {
            "part": "snippet",
            "type": "video",
            "q": query if (format_mode != "shorts" or "#shorts" in query.lower()) else f"{query} #shorts",
            "regionCode": "US" if region.upper() == "GLOBAL" else region.upper(),
            "relevanceLanguage": rel_lang,
            "maxResults": min(25, max(8, max_results)),
            "order": "relevance",
        }
        if format_mode == "shorts":
            params["videoDuration"] = "short"
        elif format_mode == "longos":
            params["videoDuration"] = "medium"

        sdata, serr = _yt_api_get("search", params, api_key)
        if not serr and sdata and sdata.get("items"):
            vids_ids = [
                (it.get("id") or {}).get("videoId")
                for it in sdata.get("items") or []
                if (it.get("id") or {}).get("videoId")
            ]
            if vids_ids:
                vdata, verr = _yt_api_get(
                    "videos",
                    {"part": "snippet,contentDetails,statistics", "id": ",".join(vids_ids[:50])},
                    api_key,
                )
                if not verr and vdata:
                    out: List[Dict[str, Any]] = []
                    for item in vdata.get("items") or []:
                        vid = item.get("id") or ""
                        snip = item.get("snippet") or {}
                        stats = item.get("statistics") or {}
                        cd = item.get("contentDetails") or {}
                        dur_sec = parse_iso8601_duration(cd.get("duration"))
                        is_short = 0 < dur_sec <= 65
                        thumbs = snip.get("thumbnails") or {}
                        thumb = (thumbs.get("high") or thumbs.get("medium") or {}).get("url") or f"https://i.ytimg.com/vi/{vid}/hq720.jpg"
                        out.append(
                            {
                                "video_id": vid,
                                "title": str(snip.get("title") or "").strip(),
                                "url": f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}",
                                "thumb_url": thumb,
                                "views": int(stats.get("viewCount") or 0),
                                "likes": int(stats.get("likeCount") or 0),
                                "comment_count": int(stats.get("commentCount") or 0),
                                "duration_sec": dur_sec,
                                "duration_text": "Short" if is_short else format_duration_text(dur_sec),
                                "published_at": str(snip.get("publishedAt") or ""),
                                "tags": list(snip.get("tags") or [])[:10],
                                "is_short": is_short,
                                "channel_id": str(snip.get("channelId") or ""),
                                "channel_name": str(snip.get("channelTitle") or "").strip(),
                                "source": "youtube_api",
                            }
                        )
                    if out:
                        return out, "youtube_api_v3"

    pub_vids = _public_search_youtube(query, format_mode=format_mode, max_results=max_results)
    return pub_vids, "public_fallback"


def discover_niches(
    query: str = "",
    category: str = "",
    format_mode: str = "all",
    region: str = "BR",
    compare_us: bool = True,
    max_channels: int = 12,
    filters: Optional[Dict[str, Any]] = None,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    """Executa descoberta completa de micro-nichos, canais breakout e vídeos outliers."""
    q = str(query or "").strip()
    cat = str(category or "").strip()
    fmt = str(format_mode or "all").strip().lower()
    reg = str(region or "BR").strip().upper()

    if fmt not in ("all", "longos", "shorts", "hybrid"):
        raise ValueError(f"format_mode inválido: '{format_mode}'. Use all, longos, shorts ou hybrid.")

    preset = next((p for p in NICHE_PRESETS if p["id"] == cat or p["category"] == cat), None)
    if not q and preset:
        q = preset["query"]
    if not q and not cat:
        raise ValueError("Informe 'query' ou 'category' para iniciar a descoberta.")
    if not q:
        q = cat

    max_ch = max(2, min(25, int(max_channels or 12)))
    _require_workspace()
    api_key = load_youtube_api_key()

    # Coleta paralela: busca principal + busca US (se compare_us) + autocomplete + trends RSS
    us_query = (preset["us_query"] if preset else q)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        fut_main = pool.submit(_discover_videos_hybrid, q, fmt, reg, max_ch * 2, api_key)
        fut_us = pool.submit(_discover_videos_hybrid, us_query, fmt, "US", 12, api_key) if (compare_us and reg != "US") else None
        fut_ac = pool.submit(_fetch_autocomplete, q, reg, force_refresh)
        fut_tr = pool.submit(_fetch_google_trends_rss, reg, force_refresh)

        seed_videos, data_source = fut_main.result()
        us_videos = fut_us.result()[0] if fut_us else []
        autocomplete = fut_ac.result()
        trends = fut_tr.result()

    # Extrai canais únicos dos vídeos encontrados
    ch_refs: List[str] = []
    seen_ch: set[str] = set()
    for v in seed_videos:
        ref = str(v.get("channel_id") or v.get("channel_handle") or "").strip()
        if ref and ref not in seen_ch:
            seen_ch.add(ref)
            ch_refs.append(ref)
        if len(ch_refs) >= max_ch:
            break

    # Coleta detalhes de cada canal em paralelo
    enriched_channels: List[Dict[str, Any]] = []

    def _load_one(cref: str) -> Optional[Dict[str, Any]]:
        try:
            raw = _fetch_channel_hybrid(
                cref, format_mode=fmt, max_videos=14, force_refresh=force_refresh, api_key=api_key,
            )
            return _enrich_channel_profile(raw, region=reg, category_hint=cat or q)
        except Exception:
            return None

    if ch_refs:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, len(ch_refs))) as pool:
            futs = [pool.submit(_load_one, ref) for ref in ch_refs]
            for fut in concurrent.futures.as_completed(futs):
                res = fut.result()
                if res:
                    enriched_channels.append(res)

    # Junta todos os vídeos enriquecidos dos canais + seeds que não vieram de canal
    all_videos: List[Dict[str, Any]] = []
    seen_vids: set[str] = set()
    for ch in enriched_channels:
        for v in ch.get("videos") or []:
            vid = v.get("video_id")
            if vid and vid not in seen_vids:
                seen_vids.add(vid)
                v_copy = dict(v)
                v_copy.setdefault("channel_id", ch["channel_id"])
                v_copy.setdefault("channel_name", ch["name"])
                v_copy["channel_subscribers"] = ch["subscribers"]
                v_copy["channel_avatar"] = ch["avatar_url"]
                all_videos.append(v_copy)

    if not all_videos and seed_videos:
        med = compute_robust_median([int(v.get("views") or 0) for v in seed_videos])
        for v in seed_videos:
            all_videos.append(compute_video_metrics(v, channel_median_views=med, channel_subscribers=1000))

    # Clustering semântico -> 3-8 micro-nichos
    micro_niches = cluster_micro_niches(
        enriched_channels,
        all_videos,
        region=reg,
        compare_us=bool(compare_us),
        us_videos=us_videos,
        query=q,
        category=cat,
    )

    # Aplica 21+ filtros sobre os canais
    filtered_channels = apply_channel_filters(enriched_channels, filters)
    outlier_videos = sorted(
        all_videos,
        key=lambda v: (float(v.get("outlier_ratio") or 0.0), float(v.get("vph") or 0.0), int(v.get("views") or 0)),
        reverse=True,
    )[:36]

    sat_global = compute_saturation_score(enriched_channels, all_videos)
    scan_id = f"scan_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    created_at = utc_now_iso()

    payload: Dict[str, Any] = {
        "id": scan_id,
        "created_at": created_at,
        "query": q,
        "category": cat or detect_rpm_category(q),
        "format_mode": fmt,
        "region": reg,
        "compare_us": bool(compare_us),
        "data_source": data_source,
        "filters_applied": dict(filters or {}),
        "summary": {
            "micro_niches_count": len(micro_niches),
            "channels_count": len(filtered_channels),
            "total_channels_unfiltered": len(enriched_channels),
            "outlier_videos_count": len(outlier_videos),
            "global_saturation_score": sat_global["saturation_score"],
            "avg_opportunity_score": round(statistics.mean([m["opportunity_score"] for m in micro_niches]), 1) if micro_niches else 0.0,
        },
        "micro_niches": micro_niches,
        "channels": filtered_channels,
        "outlier_videos": outlier_videos,
        "autocomplete_suggestions": autocomplete,
        "trends_topics": trends,
    }

    # Persiste scan e mantém no máximo MAX_STORED_SCANS (30)
    with _DB_LOCK:
        conn = _open_db()
        try:
            conn.execute(
                """
                INSERT INTO niche_scans (id, created_at, query, category, format_mode, region, compare_us, payload_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id,
                    created_at,
                    q,
                    payload["category"],
                    fmt,
                    reg,
                    1 if compare_us else 0,
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
            conn.execute(
                """
                DELETE FROM niche_scans
                WHERE id NOT IN (
                    SELECT id FROM niche_scans ORDER BY created_at DESC LIMIT ?
                )
                """,
                (MAX_STORED_SCANS,),
            )
            conn.commit()
        finally:
            conn.close()

    return payload


def list_scans(limit: int = MAX_STORED_SCANS) -> Dict[str, Any]:
    lim = max(1, min(MAX_STORED_SCANS, int(limit or MAX_STORED_SCANS)))
    with _DB_LOCK:
        conn = _open_db()
        try:
            rows = conn.execute(
                """
                SELECT id, created_at, query, category, format_mode, region, compare_us, payload_json
                FROM niche_scans
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (lim,),
            ).fetchall()
        finally:
            conn.close()

    scans: List[Dict[str, Any]] = []
    for r in rows:
        summary = {}
        try:
            p = json.loads(r["payload_json"] or "{}")
            summary = p.get("summary") or {}
        except json.JSONDecodeError:
            pass
        scans.append(
            {
                "id": r["id"],
                "created_at": r["created_at"],
                "query": r["query"],
                "category": r["category"],
                "format_mode": r["format_mode"],
                "region": r["region"],
                "compare_us": bool(r["compare_us"]),
                "summary": summary,
            }
        )
    return {"scans": scans, "total": len(scans)}


def get_scan(scan_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            row = conn.execute("SELECT payload_json FROM niche_scans WHERE id = ?", (scan_id,)).fetchone()
        finally:
            conn.close()
    if not row:
        raise KeyError(f"Scan '{scan_id}' não encontrado.")
    return json.loads(row["payload_json"])


def delete_scan(scan_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            cur = conn.execute("DELETE FROM niche_scans WHERE id = ?", (scan_id,))
            conn.commit()
            deleted = cur.rowcount
        finally:
            conn.close()
    if deleted == 0:
        raise KeyError(f"Scan '{scan_id}' não encontrado.")
    return {"deleted": True, "id": scan_id}


# =============================================================================
# API Pública 2: Tracker em Tempo Real & Alertas
# =============================================================================

def _detect_tracker_alerts(
    conn: sqlite3.Connection,
    channel_row: Dict[str, Any],
    snapshot: Dict[str, Any],
    prev_snapshot: Optional[Dict[str, Any]],
    recent_videos: Sequence[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Detecta alertas idempotentes: video_breakout, vph_spike, velocity_surge."""
    cid = str(channel_row["channel_id"])
    cname = str(channel_row.get("name") or cid)
    outlier_min = float(channel_row.get("alert_outlier_min") or 3.0)
    now_iso = utc_now_iso()
    created_alerts: List[Dict[str, Any]] = []

    def _insert_alert(
        alert_id: str,
        alert_type: str,
        severity: str,
        title: str,
        detail: str,
        video_id: str = "",
        video_url: str = "",
        metric_value: float = 0.0,
    ) -> None:
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO tracker_alerts
                (id, channel_id, channel_name, alert_type, severity, title, detail, video_id, video_url, metric_value, is_read, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (alert_id, cid, cname, alert_type, severity, title, detail, video_id, video_url, float(metric_value), now_iso),
        )
        if cur.rowcount > 0:
            created_alerts.append(
                {
                    "id": alert_id,
                    "channel_id": cid,
                    "channel_name": cname,
                    "alert_type": alert_type,
                    "severity": severity,
                    "title": title,
                    "detail": detail,
                    "video_id": video_id,
                    "video_url": video_url,
                    "metric_value": float(metric_value),
                    "is_read": False,
                    "created_at": now_iso,
                }
            )

    avg_views = float(snapshot.get("avg_views") or 0.0)
    vph_threshold = max(500.0, avg_views * 0.05)

    for v in recent_videos or []:
        vid = str(v.get("video_id") or "")
        if not vid:
            continue
        ratio = float(v.get("outlier_ratio") or 0.0)
        vph = float(v.get("vph") or 0.0)
        vtitle = str(v.get("title") or "Vídeo")
        vurl = str(v.get("url") or f"https://www.youtube.com/watch?v={vid}")

        if ratio >= outlier_min:
            sev = "high" if ratio >= outlier_min * 1.8 else "medium"
            _insert_alert(
                f"breakout:{cid}:{vid}",
                "video_breakout",
                sev,
                f"Outlier {ratio:.1f}x em {cname}",
                f"'{vtitle[:80]}' atingiu {ratio:.1f}x a mediana do canal ({int(v.get('views') or 0):,} views).",
                video_id=vid,
                video_url=vurl,
                metric_value=ratio,
            )

        if vph >= vph_threshold:
            sev = "high" if vph >= vph_threshold * 2.5 else "medium"
            _insert_alert(
                f"vph:{cid}:{vid}",
                "vph_spike",
                sev,
                f"Pico de VPH ({int(round(vph))}/h) em {cname}",
                f"'{vtitle[:80]}' está acelerando a {int(round(vph))} views/hora.",
                video_id=vid,
                video_url=vurl,
                metric_value=vph,
            )

    if prev_snapshot:
        prev_48h = int(prev_snapshot.get("est_48h_views") or 0)
        cur_48h = int(snapshot.get("est_48h_views") or 0)
        if prev_48h > 0 and cur_48h >= max(2000, int(prev_48h * 1.5)):
            surge_mult = round(cur_48h / prev_48h, 2)
            day_bucket = now_iso[:10]
            _insert_alert(
                f"surge:{cid}:{day_bucket}",
                "velocity_surge",
                "high" if surge_mult >= 2.2 else "medium",
                f"Aceleração 48h ({surge_mult:.1f}x) em {cname}",
                f"Views em 48h subiram de {prev_48h:,} para {cur_48h:,} ({snapshot.get('views_48h_source', 'estimated')}).",
                metric_value=surge_mult,
            )

    return created_alerts


def _select_baseline_snapshot(
    conn: sqlite3.Connection,
    channel_id: str,
    *,
    now_dt: Optional[datetime] = None,
) -> Optional[Dict[str, Any]]:
    """Seleciona o snapshot na janela [now-96h, now-0.5h], preferindo total_views > 0 e mais próximo de 48h atrás."""
    if not channel_id:
        return None
    ref_dt = now_dt or utc_now()
    win_start = (ref_dt - timedelta(hours=96)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    win_end = (ref_dt - timedelta(minutes=30)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    target_48h = (ref_dt - timedelta(hours=48)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    row = conn.execute(
        """
        SELECT * FROM channel_snapshots
        WHERE channel_id = ?
          AND captured_at BETWEEN ? AND ?
        ORDER BY
            CASE WHEN total_views > 0 THEN 0 ELSE 1 END,
            ABS(julianday(captured_at) - julianday(?)) ASC
        LIMIT 1
        """,
        (channel_id, win_start, win_end, target_48h),
    ).fetchone()
    return dict(row) if row else None


def _prune_channel_snapshots(
    conn: sqlite3.Connection,
    channel_id: str,
    *,
    max_age_days: int = 7,
    max_rows: int = 500,
) -> None:
    """Mantém no máximo os últimos max_age_days dias e max_rows snapshots por canal."""
    cutoff_iso = (utc_now() - timedelta(days=max_age_days)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    conn.execute(
        "DELETE FROM channel_snapshots WHERE channel_id = ? AND captured_at < ?",
        (channel_id, cutoff_iso),
    )
    conn.execute(
        """
        DELETE FROM channel_snapshots
        WHERE channel_id = ?
          AND id NOT IN (
              SELECT id FROM channel_snapshots
              WHERE channel_id = ?
              ORDER BY captured_at DESC, id DESC
              LIMIT ?
          )
        """,
        (channel_id, channel_id, max_rows),
    )


def _format_tracked_channel_record(conn: sqlite3.Connection, row: sqlite3.Row) -> Dict[str, Any]:
    cid = row["channel_id"]
    snaps = conn.execute(
        """
        SELECT captured_at, subscribers, total_views, video_count, est_48h_views,
               views_48h_source, vph, avg_views, median_views, breakout_count, recent_videos_json
        FROM channel_snapshots
        WHERE channel_id = ?
        ORDER BY captured_at DESC
        LIMIT 14
        """,
        (cid,),
    ).fetchall()

    latest = dict(snaps[0]) if snaps else {}
    recent_videos = []
    if latest.get("recent_videos_json"):
        try:
            recent_videos = json.loads(latest["recent_videos_json"])
        except json.JSONDecodeError:
            recent_videos = []

    delta_subs_48h = 0
    if latest:
        cur_dt = parse_iso_datetime(latest.get("captured_at"))
        if cur_dt:
            baseline = _select_baseline_snapshot(conn, cid, now_dt=cur_dt)
            if baseline:
                prev_dt = parse_iso_datetime(baseline.get("captured_at"))
                if prev_dt:
                    elapsed_h = (cur_dt - prev_dt).total_seconds() / 3600.0
                    if 0.5 <= elapsed_h <= 96.0:
                        delta_subs_48h = int(round((int(latest["subscribers"] or 0) - int(baseline["subscribers"] or 0)) * (48.0 / elapsed_h)))

    sparkline = [
        {
            "captured_at": s["captured_at"],
            "est_48h_views": int(s["est_48h_views"] or 0),
            "subscribers": int(s["subscribers"] or 0),
            "vph": float(s["vph"] or 0.0),
        }
        for s in reversed(snaps)
    ]

    try:
        tags = json.loads(row["tags_json"] or "[]")
    except json.JSONDecodeError:
        tags = []

    return {
        "channel_id": cid,
        "handle": row["handle"] or "",
        "name": row["name"] or cid,
        "avatar_url": row["avatar_url"] or "",
        "channel_url": row["channel_url"] or "",
        "niche_label": row["niche_label"] or "",
        "tags": tags,
        "alert_outlier_min": float(row["alert_outlier_min"] or 3.0),
        "created_at": row["created_at"],
        "last_checked_at": row["last_checked_at"],
        "subscribers": int(latest.get("subscribers") or 0),
        "delta_subs_48h": delta_subs_48h,
        "total_views": int(latest.get("total_views") or 0),
        "video_count": int(latest.get("video_count") or 0),
        "est_48h_views": int(latest.get("est_48h_views") or 0),
        "views_48h_source": latest.get("views_48h_source") or "estimated",
        "vph": float(latest.get("vph") or 0.0),
        "avg_views": float(latest.get("avg_views") or 0.0),
        "median_views": float(latest.get("median_views") or 0.0),
        "breakout_count": int(latest.get("breakout_count") or 0),
        "latest_video": recent_videos[0] if recent_videos else None,
        "recent_videos": recent_videos[:6],
        "sparkline": sparkline,
        "snapshots_count": len(snaps),
    }


def list_tracked_channels() -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            ch_rows = conn.execute("SELECT * FROM tracked_channels ORDER BY created_at DESC").fetchall()
            channels = [_format_tracked_channel_record(conn, r) for r in ch_rows]
            alert_rows = conn.execute(
                "SELECT * FROM tracker_alerts ORDER BY is_read ASC, created_at DESC LIMIT 40"
            ).fetchall()
            alerts = [
                {
                    "id": a["id"],
                    "channel_id": a["channel_id"],
                    "channel_name": a["channel_name"],
                    "alert_type": a["alert_type"],
                    "severity": a["severity"],
                    "title": a["title"],
                    "detail": a["detail"],
                    "video_id": a["video_id"],
                    "video_url": a["video_url"],
                    "metric_value": float(a["metric_value"] or 0.0),
                    "is_read": bool(a["is_read"]),
                    "created_at": a["created_at"],
                }
                for a in alert_rows
            ]
        finally:
            conn.close()

    total_48h = sum(c["est_48h_views"] for c in channels)
    unread_alerts = sum(1 for a in alerts if not a["is_read"])
    active_breakouts = sum(1 for c in channels if c["breakout_count"] > 0)

    return {
        "channels": channels,
        "alerts": alerts,
        "kpis": {
            "tracked_count": len(channels),
            "total_48h_views": total_48h,
            "unread_alerts": unread_alerts,
            "active_breakout_channels": active_breakouts,
        },
    }


def add_tracked_channel(
    channel_ref: str,
    niche_label: str = "",
    tags: Optional[Sequence[str]] = None,
    alert_outlier_min: float = 3.0,
) -> Dict[str, Any]:
    raw = _fetch_channel_hybrid(channel_ref, max_videos=15, force_refresh=True)
    enriched = _enrich_channel_profile(raw, category_hint=niche_label)
    cid = enriched["channel_id"]
    now_iso = utc_now_iso()
    clean_tags = [str(t).strip() for t in (tags or []) if str(t).strip()][:10]

    with _DB_LOCK:
        conn = _open_db()
        try:
            prev_snap = _select_baseline_snapshot(conn, cid)
            if prev_snap:
                enriched = _enrich_channel_profile(raw, category_hint=niche_label, prev_snapshot=prev_snap)

            conn.execute(
                """
                INSERT INTO tracked_channels
                    (channel_id, handle, name, avatar_url, channel_url, niche_label, tags_json, alert_outlier_min, created_at, last_checked_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(channel_id) DO UPDATE SET
                    handle = excluded.handle,
                    name = excluded.name,
                    avatar_url = excluded.avatar_url,
                    channel_url = excluded.channel_url,
                    niche_label = COALESCE(NULLIF(excluded.niche_label, ''), tracked_channels.niche_label),
                    tags_json = excluded.tags_json,
                    last_checked_at = excluded.last_checked_at
                """,
                (
                    cid,
                    enriched["handle"],
                    enriched["name"],
                    enriched["avatar_url"],
                    enriched["channel_url"],
                    niche_label or enriched["rpm"]["category_detected"],
                    json.dumps(clean_tags, ensure_ascii=False),
                    float(alert_outlier_min or 3.0),
                    now_iso,
                    now_iso,
                ),
            )
            snap_payload = {
                "captured_at": now_iso,
                "subscribers": enriched["subscribers"],
                "total_views": enriched["total_views"],
                "video_count": enriched["video_count"],
                "est_48h_views": enriched["est_48h_views"],
                "views_48h_source": enriched["views_48h_source"],
                "vph": enriched["avg_vph"],
                "avg_views": enriched["avg_views"],
                "median_views": enriched["median_views"],
                "breakout_count": enriched["breakout_count"],
            }
            conn.execute(
                """
                INSERT INTO channel_snapshots
                    (channel_id, captured_at, subscribers, total_views, video_count, est_48h_views,
                     views_48h_source, vph, avg_views, median_views, breakout_count, recent_videos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid,
                    now_iso,
                    snap_payload["subscribers"],
                    snap_payload["total_views"],
                    snap_payload["video_count"],
                    snap_payload["est_48h_views"],
                    snap_payload["views_48h_source"],
                    snap_payload["vph"],
                    snap_payload["avg_views"],
                    snap_payload["median_views"],
                    snap_payload["breakout_count"],
                    json.dumps(enriched["videos"][:10], ensure_ascii=False),
                ),
            )
            _prune_channel_snapshots(conn, cid)
            ch_row = conn.execute("SELECT * FROM tracked_channels WHERE channel_id = ?", (cid,)).fetchone()
            new_alerts = _detect_tracker_alerts(conn, dict(ch_row), snap_payload, prev_snap, enriched["videos"])
            conn.commit()
            record = _format_tracked_channel_record(conn, ch_row)
        finally:
            conn.close()

    resolution = raw.get("resolution") or {
        "input": channel_ref,
        "matched_via": "direct",
        "resolved_channel_id": record["channel_id"],
        "resolved_name": record["name"],
        "resolved_handle": record["handle"],
        "alternatives": [],
    }
    record["resolution"] = resolution
    return {"channel": record, "new_alerts": new_alerts, "resolution": resolution}


def remove_tracked_channel(channel_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            cur = conn.execute("DELETE FROM tracked_channels WHERE channel_id = ?", (channel_id,))
            conn.execute("DELETE FROM channel_snapshots WHERE channel_id = ?", (channel_id,))
            conn.execute("DELETE FROM tracker_alerts WHERE channel_id = ?", (channel_id,))
            conn.commit()
            deleted = cur.rowcount
        finally:
            conn.close()
    if deleted == 0:
        raise KeyError(f"Canal rastreado '{channel_id}' não encontrado.")
    return {"deleted": True, "channel_id": channel_id}


def refresh_tracked_channel(channel_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            ch_row = conn.execute("SELECT * FROM tracked_channels WHERE channel_id = ?", (channel_id,)).fetchone()
            if not ch_row:
                raise KeyError(f"Canal rastreado '{channel_id}' não encontrado.")
            ch_dict = dict(ch_row)
            prev_snap = _select_baseline_snapshot(conn, channel_id)
        finally:
            conn.close()

    ref = ch_dict.get("channel_id") or ch_dict.get("handle") or ch_dict.get("channel_url")
    raw = _fetch_channel_hybrid(ref, max_videos=15, force_refresh=True)
    enriched = _enrich_channel_profile(raw, category_hint=ch_dict.get("niche_label") or "", prev_snapshot=prev_snap)
    now_iso = utc_now_iso()

    with _DB_LOCK:
        conn = _open_db()
        try:
            conn.execute(
                """
                UPDATE tracked_channels
                SET name = ?, handle = ?, avatar_url = ?, last_checked_at = ?
                WHERE channel_id = ?
                """,
                (enriched["name"], enriched["handle"], enriched["avatar_url"], now_iso, channel_id),
            )
            snap_payload = {
                "captured_at": now_iso,
                "subscribers": enriched["subscribers"],
                "total_views": enriched["total_views"],
                "video_count": enriched["video_count"],
                "est_48h_views": enriched["est_48h_views"],
                "views_48h_source": enriched["views_48h_source"],
                "vph": enriched["avg_vph"],
                "avg_views": enriched["avg_views"],
                "median_views": enriched["median_views"],
                "breakout_count": enriched["breakout_count"],
            }
            conn.execute(
                """
                INSERT INTO channel_snapshots
                    (channel_id, captured_at, subscribers, total_views, video_count, est_48h_views,
                     views_48h_source, vph, avg_views, median_views, breakout_count, recent_videos_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    channel_id,
                    now_iso,
                    snap_payload["subscribers"],
                    snap_payload["total_views"],
                    snap_payload["video_count"],
                    snap_payload["est_48h_views"],
                    snap_payload["views_48h_source"],
                    snap_payload["vph"],
                    snap_payload["avg_views"],
                    snap_payload["median_views"],
                    snap_payload["breakout_count"],
                    json.dumps(enriched["videos"][:10], ensure_ascii=False),
                ),
            )
            _prune_channel_snapshots(conn, channel_id)
            updated_row = conn.execute("SELECT * FROM tracked_channels WHERE channel_id = ?", (channel_id,)).fetchone()
            new_alerts = _detect_tracker_alerts(conn, dict(updated_row), snap_payload, prev_snap, enriched["videos"])
            conn.commit()
            record = _format_tracked_channel_record(conn, updated_row)
        finally:
            conn.close()

    return {"channel": record, "new_alerts": new_alerts}


def refresh_all_tracked() -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            ids = [r["channel_id"] for r in conn.execute("SELECT channel_id FROM tracked_channels").fetchall()]
        finally:
            conn.close()

    refreshed_channels: List[Dict[str, Any]] = []
    all_new_alerts: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []
    api_key = load_youtube_api_key()

    for cid in ids:
        try:
            res = refresh_tracked_channel(cid)
            refreshed_channels.append(res["channel"])
            all_new_alerts.extend(res["new_alerts"])
        except Exception as exc:
            errors.append({"channel_id": cid, "error": sanitize_secrets(str(exc), [api_key])})

    return {
        "refreshed": len(refreshed_channels),
        "channels": refreshed_channels,
        "new_alerts": all_new_alerts,
        "errors": errors,
    }


def mark_alerts_read(alert_ids: Optional[Sequence[str]] = None) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            if alert_ids is not None:
                clean_ids = [str(a) for a in alert_ids if str(a).strip()]
                if clean_ids:
                    placeholders = ",".join("?" for _ in clean_ids)
                    cur = conn.execute(
                        f"UPDATE tracker_alerts SET is_read = 1 WHERE id IN ({placeholders})",
                        clean_ids,
                    )
                    updated = cur.rowcount
                else:
                    updated = 0
            else:
                cur = conn.execute("UPDATE tracker_alerts SET is_read = 1 WHERE is_read = 0")
                updated = cur.rowcount
            remaining = conn.execute("SELECT COUNT(*) FROM tracker_alerts WHERE is_read = 0").fetchone()[0]
            conn.commit()
        finally:
            conn.close()
    return {"updated": int(updated), "unread_remaining": int(remaining)}


# =============================================================================
# API Pública 3: Analytics de Canal, Comparador & Transcrição
# =============================================================================

def analyze_channel(
    channel_ref: str,
    max_videos: int = 20,
    include_comments: bool = True,
    include_similar: bool = True,
    force_refresh: bool = False,
    region: str = "BR",
) -> Dict[str, Any]:
    """Análise profunda de um canal: KPIs, Sweet Spot de Duração, Padrões de Título, Sentimento e Similares."""
    if not str(channel_ref or "").strip():
        raise ValueError("Informe o @handle, URL ou channel_id do canal.")

    max_v = max(5, min(50, int(max_videos or 20)))
    raw = _fetch_channel_hybrid(channel_ref, max_videos=max_v, force_refresh=force_refresh)

    # Verifica se há snapshot anterior no tracker na janela [now-96h, now-0.5h] para delta 48h medido
    prev_snap = None
    with _DB_LOCK:
        conn = _open_db()
        try:
            prev_snap = _select_baseline_snapshot(conn, raw.get("channel_id") or "")
        finally:
            conn.close()

    profile = _enrich_channel_profile(raw, region=region, prev_snapshot=prev_snap)
    videos = profile["videos"]

    duration_sweet_spots = _compute_duration_sweet_spots(videos)
    title_patterns = _analyze_title_patterns(videos)

    comments: List[Dict[str, Any]] = []
    if include_comments and videos:
        api_key = load_youtube_api_key()
        top_vids = [v["video_id"] for v in sorted(videos, key=lambda x: x["views"], reverse=True)[:3] if v.get("video_id")]
        comments = _fetch_comments_for_videos(top_vids, api_key)
    comment_sentiment = _analyze_comment_sentiment(comments)

    similar_channels: List[Dict[str, Any]] = []
    if include_similar and videos:
        top_words = Counter()
        for v in videos[:10]:
            for w in tokenize_meaningful(v.get("title", "")):
                top_words[w] += 1
        sim_query = " ".join(w for w, _ in top_words.most_common(3)) or profile["name"]
        try:
            api_key = load_youtube_api_key()
            cand_vids, _ = _discover_videos_hybrid(sim_query, profile["format_mode"], region, 12, api_key)
            seen_sim = {profile["channel_id"]}
            for cv in cand_vids:
                scid = str(cv.get("channel_id") or "")
                if not scid or scid in seen_sim:
                    continue
                seen_sim.add(scid)
                similar_channels.append(
                    {
                        "channel_id": scid,
                        "name": cv.get("channel_name") or scid,
                        "handle": cv.get("channel_handle") or "",
                        "channel_url": f"https://www.youtube.com/channel/{scid}" if scid.startswith("UC") else f"https://www.youtube.com/{scid}",
                        "sample_video_title": cv.get("title") or "",
                        "sample_video_views": int(cv.get("views") or 0),
                        "similarity_reason": f"Compartilha termos-chave ({sim_query})",
                    }
                )
                if len(similar_channels) >= 6:
                    break
        except Exception:
            pass

    resolution = raw.get("resolution") or {
        "input": channel_ref,
        "matched_via": "direct",
        "resolved_channel_id": profile["channel_id"],
        "resolved_name": profile["name"],
        "resolved_handle": profile["handle"],
        "alternatives": [],
    }
    return {
        "resolution": resolution,
        "profile": {k: v for k, v in profile.items() if k != "videos"},
        "kpis": {
            "subscribers": profile["subscribers"],
            "total_views": profile["total_views"],
            "video_count": profile["video_count"],
            "avg_views": profile["avg_views"],
            "median_views": profile["median_views"],
            "est_48h_views": profile["est_48h_views"],
            "views_48h_source": profile["views_48h_source"],
            "avg_vph": profile["avg_vph"],
            "views_to_subs": profile["views_to_subs"],
            "max_outlier_ratio": profile["max_outlier_ratio"],
            "breakout_count": profile["breakout_count"],
            "uploads_per_week": profile["uploads_per_week"],
            "uploads_per_month": profile["uploads_per_month"],
            "avg_duration_sec": profile["avg_duration_sec"],
            "rpm": profile["rpm"],
            "faceless": profile["faceless"],
            "monetization": profile["monetization"],
        },
        "duration_sweet_spots": duration_sweet_spots,
        "title_patterns": title_patterns,
        "comment_sentiment": comment_sentiment,
        "videos": videos,
        "similar_channels": similar_channels,
        "analyzed_at": utc_now_iso(),
    }


def compare_channels(
    channel_refs: Sequence[str],
    force_refresh: bool = False,
    region: str = "BR",
) -> Dict[str, Any]:
    """Compara 2 a 4 canais lado a lado e aponta vencedores por dimensão."""
    refs = [str(r).strip() for r in (channel_refs or []) if str(r).strip()]
    if len(refs) < 2 or len(refs) > 4:
        raise ValueError("Informe entre 2 e 4 canais para comparação.")

    results: List[Dict[str, Any]] = []
    for ref in refs:
        res = analyze_channel(
            ref,
            max_videos=15,
            include_comments=False,
            include_similar=False,
            force_refresh=force_refresh,
            region=region,
        )
        results.append(res)

    def _winner(key_fn) -> Dict[str, Any]:
        best = max(results, key=key_fn)
        return {
            "channel_id": best["profile"]["channel_id"],
            "name": best["profile"]["name"],
            "value": key_fn(best),
        }

    winners = {
        "best_rpm": _winner(lambda r: float(r["kpis"]["rpm"]["rpm_mid_usd"])),
        "best_velocity": _winner(lambda r: int(r["kpis"]["est_48h_views"])),
        "best_outlier_rate": _winner(lambda r: float(r["kpis"]["max_outlier_ratio"])),
        "best_faceless": _winner(lambda r: int(r["kpis"]["faceless"]["faceless_score"])),
    }

    return {
        "channels": [
            {
                "profile": r["profile"],
                "kpis": r["kpis"],
                "duration_sweet_spots": r["duration_sweet_spots"],
                "top_video": r["videos"][0] if r["videos"] else None,
            }
            for r in results
        ],
        "winners": winners,
        "compared_at": utc_now_iso(),
    }


def fetch_video_transcript(
    video_id: str,
    languages: Optional[Sequence[str]] = None,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    """Busca transcrição de um vídeo via youtube_transcript_api (lazy import + fallback gracioso)."""
    vid = str(video_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
        raise ValueError(f"video_id inválido: '{video_id}'.")

    langs = list(languages or ["pt", "pt-BR", "en"])
    ck = f"transcript:v2:{vid}:{json.dumps(langs)}"
    cached = _cache_get(ck, force_refresh=force_refresh)
    if cached is not None:
        return dict(cached)

    error = "Não foi possível obter a transcrição do YouTube."
    try:
        try:
            from youtube_transcript_api import YouTubeTranscriptApi  # type: ignore
        except ImportError:
            error = "O recurso de transcrição requer youtube-transcript-api 1.2.x."
            raise

        with _OutboundSession(transcripts=True) as session:
            transcript = YouTubeTranscriptApi(http_client=session).fetch(vid, languages=langs)
            snippets = list(transcript)

        segments: List[Dict[str, Any]] = []
        parts: List[str] = []
        for s in snippets or []:
            txt = (s.get("text", "") if isinstance(s, dict) else getattr(s, "text", "")) or ""
            start = float((s.get("start", 0.0) if isinstance(s, dict) else getattr(s, "start", 0.0)) or 0.0)
            dur = float((s.get("duration", 0.0) if isinstance(s, dict) else getattr(s, "duration", 0.0)) or 0.0)
            clean_txt = str(txt).strip()
            if clean_txt:
                segments.append({"start": round(start, 2), "duration": round(dur, 2), "text": clean_txt})
                parts.append(clean_txt)

        full_text = re.sub(r"\s+", " ", " ".join(parts)).strip()
        payload = {
            "video_id": vid,
            "available": bool(full_text),
            "language": transcript.language_code,
            "text": full_text,
            "segments": segments[:400],
            "word_count": len(full_text.split()) if full_text else 0,
            "source": "youtube_transcript_api",
            "error": None if full_text else "Transcrição vazia.",
        }
        if payload["available"]:
            _cache_set(ck, payload, CACHE_TTL_TRANSCRIPT)
        return payload
    except Exception:
        return {
            "video_id": vid,
            "available": False,
            "language": "",
            "text": "",
            "segments": [],
            "word_count": 0,
            "source": "unavailable",
            "error": error,
        }


# =============================================================================
# API Pública 4: Swipe File & Coleções
# =============================================================================

def _row_to_swipe_item(row: sqlite3.Row) -> Dict[str, Any]:
    def _jload(s: Optional[str], default: Any) -> Any:
        try:
            return json.loads(s) if s else default
        except json.JSONDecodeError:
            return default

    return {
        "id": row["id"],
        "item_type": row["item_type"],
        "collection_id": row["collection_id"],
        "title": row["title"],
        "url": row["url"] or "",
        "thumb_url": row["thumb_url"] or "",
        "channel_name": row["channel_name"] or "",
        "channel_id": row["channel_id"] or "",
        "metrics": _jload(row["metrics_json"], {}),
        "tags": _jload(row["tags_json"], []),
        "notes": row["notes"] or "",
        "blueprint": _jload(row["blueprint_json"], {}),
        "pinned": bool(row["pinned"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_swipe_file(
    collection: str = "",
    item_type: str = "",
    search: str = "",
    tag: str = "",
) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            col_rows = conn.execute(
                """
                SELECT c.*, COUNT(i.id) AS item_count
                FROM swipe_collections c
                LEFT JOIN swipe_items i ON i.collection_id = c.id
                GROUP BY c.id
                ORDER BY c.is_default DESC, c.created_at ASC
                """
            ).fetchall()
            collections = [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "color": r["color"],
                    "icon": r["icon"],
                    "is_default": bool(r["is_default"]),
                    "item_count": int(r["item_count"] or 0),
                    "created_at": r["created_at"],
                }
                for r in col_rows
            ]

            clauses: List[str] = []
            params: List[Any] = []
            if collection and collection != "all":
                clauses.append("collection_id = ?")
                params.append(collection)
            if item_type and item_type != "all":
                clauses.append("item_type = ?")
                params.append(item_type)

            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            item_rows = conn.execute(
                f"SELECT * FROM swipe_items {where_sql} ORDER BY pinned DESC, updated_at DESC",
                params,
            ).fetchall()
        finally:
            conn.close()

    items = [_row_to_swipe_item(r) for r in item_rows]

    if search and search.strip():
        needle = normalize_text(search)
        items = [
            it for it in items
            if needle in normalize_text(f"{it['title']} {it['channel_name']} {it['notes']} {' '.join(it['tags'])}")
        ]

    if tag and tag.strip():
        tag_norm = normalize_text(tag)
        items = [it for it in items if any(normalize_text(t) == tag_norm for t in it["tags"])]

    return {
        "collections": collections,
        "items": items,
        "total": len(items),
    }


def save_swipe_item(
    item_type: str,
    collection_id: str = "outliers",
    title: str = "",
    url: str = "",
    thumb_url: str = "",
    channel_name: str = "",
    channel_id: str = "",
    metrics: Optional[Dict[str, Any]] = None,
    tags: Optional[Sequence[str]] = None,
    notes: str = "",
    blueprint: Optional[Dict[str, Any]] = None,
    pinned: bool = False,
) -> Dict[str, Any]:
    clean_title = str(title or "").strip()
    if not clean_title:
        raise ValueError("Título do item no Swipe File é obrigatório.")
    clean_type = str(item_type or "video").strip().lower()
    if clean_type not in ("video", "channel", "niche", "thumbnail", "hook", "note"):
        raise ValueError(f"item_type inválido: '{item_type}'.")
    col_id = str(collection_id or "outliers").strip() or "outliers"

    item_id = f"sw_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    now_iso = utc_now_iso()
    clean_tags = [str(t).strip() for t in (tags or []) if str(t).strip()][:15]

    with _DB_LOCK:
        conn = _open_db()
        try:
            exists = conn.execute("SELECT id FROM swipe_collections WHERE id = ?", (col_id,)).fetchone()
            if not exists:
                raise KeyError(f"Coleção '{col_id}' não encontrada.")
            conn.execute(
                """
                INSERT INTO swipe_items
                    (id, item_type, collection_id, title, url, thumb_url, channel_name, channel_id,
                     metrics_json, tags_json, notes, blueprint_json, pinned, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item_id,
                    clean_type,
                    col_id,
                    clean_title,
                    str(url or "").strip(),
                    str(thumb_url or "").strip(),
                    str(channel_name or "").strip(),
                    str(channel_id or "").strip(),
                    json.dumps(metrics or {}, ensure_ascii=False),
                    json.dumps(clean_tags, ensure_ascii=False),
                    str(notes or ""),
                    json.dumps(blueprint or {}, ensure_ascii=False),
                    1 if pinned else 0,
                    now_iso,
                    now_iso,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM swipe_items WHERE id = ?", (item_id,)).fetchone()
            item = _row_to_swipe_item(row)
        finally:
            conn.close()

    return item


def update_swipe_item(
    item_id: str,
    collection_id: Optional[str] = None,
    title: Optional[str] = None,
    tags: Optional[Sequence[str]] = None,
    notes: Optional[str] = None,
    pinned: Optional[bool] = None,
) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            existing = conn.execute("SELECT * FROM swipe_items WHERE id = ?", (item_id,)).fetchone()
            if not existing:
                raise KeyError(f"Item '{item_id}' não encontrado.")

            updates: List[str] = ["updated_at = ?"]
            params: List[Any] = [utc_now_iso()]

            if collection_id is not None:
                col = conn.execute("SELECT id FROM swipe_collections WHERE id = ?", (collection_id,)).fetchone()
                if not col:
                    raise KeyError(f"Coleção '{collection_id}' não encontrada.")
                updates.append("collection_id = ?")
                params.append(collection_id)
            if title is not None:
                t_clean = str(title).strip()
                if not t_clean:
                    raise ValueError("Título não pode ser vazio.")
                updates.append("title = ?")
                params.append(t_clean)
            if tags is not None:
                clean_tags = [str(t).strip() for t in tags if str(t).strip()][:15]
                updates.append("tags_json = ?")
                params.append(json.dumps(clean_tags, ensure_ascii=False))
            if notes is not None:
                updates.append("notes = ?")
                params.append(str(notes))
            if pinned is not None:
                updates.append("pinned = ?")
                params.append(1 if pinned else 0)

            params.append(item_id)
            conn.execute(f"UPDATE swipe_items SET {', '.join(updates)} WHERE id = ?", params)
            conn.commit()
            row = conn.execute("SELECT * FROM swipe_items WHERE id = ?", (item_id,)).fetchone()
            item = _row_to_swipe_item(row)
        finally:
            conn.close()
    return item


def delete_swipe_item(item_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            cur = conn.execute("DELETE FROM swipe_items WHERE id = ?", (item_id,))
            conn.commit()
            deleted = cur.rowcount
        finally:
            conn.close()
    if deleted == 0:
        raise KeyError(f"Item '{item_id}' não encontrado.")
    return {"deleted": True, "id": item_id}


def create_swipe_collection(name: str, color: str = "#22c55e", icon: str = "bookmark") -> Dict[str, Any]:
    clean_name = str(name or "").strip()
    if not clean_name:
        raise ValueError("Nome da coleção é obrigatório.")
    base_id = slugify(clean_name, fallback="colecao")
    now_iso = utc_now_iso()

    with _DB_LOCK:
        conn = _open_db()
        try:
            dup = conn.execute("SELECT id FROM swipe_collections WHERE LOWER(name) = LOWER(?)", (clean_name,)).fetchone()
            if dup:
                raise ValueError(f"Já existe uma coleção chamada '{clean_name}'.")
            cid = base_id
            idx = 2
            while conn.execute("SELECT id FROM swipe_collections WHERE id = ?", (cid,)).fetchone():
                cid = f"{base_id}-{idx}"
                idx += 1
            conn.execute(
                """
                INSERT INTO swipe_collections (id, name, color, icon, is_default, created_at)
                VALUES (?, ?, ?, ?, 0, ?)
                """,
                (cid, clean_name, str(color or "#22c55e"), str(icon or "bookmark"), now_iso),
            )
            conn.commit()
        finally:
            conn.close()

    return {
        "id": cid,
        "name": clean_name,
        "color": str(color or "#22c55e"),
        "icon": str(icon or "bookmark"),
        "is_default": False,
        "item_count": 0,
        "created_at": now_iso,
    }


def delete_swipe_collection(collection_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            row = conn.execute("SELECT id, is_default FROM swipe_collections WHERE id = ?", (collection_id,)).fetchone()
            if not row:
                raise KeyError(f"Coleção '{collection_id}' não encontrada.")
            if int(row["is_default"] or 0) == 1:
                raise ValueError("Coleções padrão não podem ser excluídas.")
            conn.execute("UPDATE swipe_items SET collection_id = 'outliers' WHERE collection_id = ?", (collection_id,))
            conn.execute("DELETE FROM swipe_collections WHERE id = ?", (collection_id,))
            conn.commit()
        finally:
            conn.close()
    return {"deleted": True, "id": collection_id}


def export_swipe_collection(collection: str = "", fmt: str = "markdown") -> Dict[str, Any]:
    fmt_clean = str(fmt or "markdown").strip().lower()
    if fmt_clean not in ("markdown", "json"):
        raise ValueError("Formato inválido. Use 'markdown' ou 'json'.")

    data = list_swipe_file(collection=collection)
    items = data["items"]

    if fmt_clean == "json":
        content = json.dumps(items, ensure_ascii=False, indent=2)
    else:
        col_title = collection if collection and collection != "all" else "Todas as Coleções"
        lines = [f"# Swipe File — {col_title}", f"_Exportado em {utc_now_iso()} ({len(items)} itens)_", ""]
        for it in items:
            pin_prefix = "📌 " if it["pinned"] else ""
            lines.append(f"## {pin_prefix}{it['title']} ({it['item_type']})")
            if it["channel_name"]:
                lines.append(f"- **Canal:** {it['channel_name']}")
            if it["url"]:
                lines.append(f"- **URL:** {it['url']}")
            if it["tags"]:
                lines.append(f"- **Tags:** {', '.join(it['tags'])}")
            if it["metrics"]:
                m_str = " · ".join(f"{k}: {v}" for k, v in it["metrics"].items())
                lines.append(f"- **Métricas:** {m_str}")
            if it["notes"]:
                lines.append(f"- **Notas:** {it['notes']}")
            lines.append("")
        content = "\n".join(lines).strip() + "\n"

    return {
        "format": fmt_clean,
        "collection": collection or "all",
        "count": len(items),
        "content": content,
    }


# =============================================================================
# API Pública 5: Motor SEO Completo (3 em 1) — Niche Finder + Gap Content
# =============================================================================

def _load_gap_runs() -> List[Dict[str, Any]]:
    """Lê o histórico opcional de Gap Content no diretório de estado configurado."""
    path = _workspace_file("gaps.json")
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return [r for r in data if isinstance(r, dict)] if isinstance(data, list) else []
    except Exception:
        return []


def list_seo_sources() -> Dict[str, Any]:
    """Lista todas as fontes disponíveis para o gerador SEO 3-em-1."""
    with _DB_LOCK:
        conn = _open_db()
        try:
            scan_rows = conn.execute(
                """
                SELECT id, created_at, query, category, format_mode, region
                FROM niche_scans
                ORDER BY created_at DESC
                LIMIT 20
                """
            ).fetchall()
            ch_rows = conn.execute(
                """
                SELECT tc.channel_id, tc.name, tc.handle, tc.niche_label,
                       COALESCE((
                           SELECT cs.subscribers FROM channel_snapshots cs
                           WHERE cs.channel_id = tc.channel_id
                           ORDER BY cs.captured_at DESC LIMIT 1
                       ), 0) AS subscribers
                FROM tracked_channels tc
                ORDER BY tc.created_at DESC
                LIMIT 30
                """
            ).fetchall()
            pack_rows = conn.execute(
                """
                SELECT id, created_at, topic, format_mode, region, overall_score
                FROM seo_packs
                ORDER BY created_at DESC
                LIMIT 15
                """
            ).fetchall()
        finally:
            conn.close()

    gap_runs_raw = _load_gap_runs()
    gap_runs = [
        {
            "id": str(r.get("id") or f"gap_{idx}"),
            "created_at": str(r.get("created_at") or r.get("timestamp") or ""),
            "query": str(r.get("query") or ""),
            "mode": str(r.get("mode") or "ambos"),
            "region": str(r.get("region") or "BR"),
            "gaps_count": len(r.get("gaps") or []),
        }
        for idx, r in enumerate(gap_runs_raw[:20])
    ]

    return {
        "niche_scans": [
            {
                "id": r["id"],
                "created_at": r["created_at"],
                "query": r["query"],
                "category": r["category"],
                "format_mode": r["format_mode"],
                "region": r["region"],
            }
            for r in scan_rows
        ],
        "gap_runs": gap_runs,
        "tracked_channels": [
            {
                "channel_id": r["channel_id"],
                "name": r["name"],
                "handle": r["handle"],
                "niche_label": r["niche_label"],
                "subscribers": int(r["subscribers"] or 0),
            }
            for r in ch_rows
        ],
        "recent_seo_packs": [
            {
                "id": r["id"],
                "created_at": r["created_at"],
                "topic": r["topic"],
                "format_mode": r["format_mode"],
                "region": r["region"],
                "overall_score": int(r["overall_score"] or 0),
            }
            for r in pack_rows
        ],
    }


def _find_best_niche_scan(scan_id: str, topic: str) -> Optional[Dict[str, Any]]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            if scan_id:
                row = conn.execute("SELECT payload_json FROM niche_scans WHERE id = ?", (scan_id,)).fetchone()
                if row:
                    return json.loads(row["payload_json"])
                return None
            rows = conn.execute(
                "SELECT id, query, category, payload_json FROM niche_scans ORDER BY created_at DESC LIMIT 20"
            ).fetchall()
        finally:
            conn.close()

    if not rows:
        return None
    if not topic:
        try:
            return json.loads(rows[0]["payload_json"])
        except Exception:
            return None

    topic_toks = set(tokenize_meaningful(topic))
    best_row = None
    best_overlap = 0
    for r in rows:
        cand_toks = set(tokenize_meaningful(f"{r['query']} {r['category']}"))
        ov = len(topic_toks & cand_toks)
        if ov > best_overlap:
            best_overlap = ov
            best_row = r
    if best_row is None:
        return None
    try:
        return json.loads(best_row["payload_json"])
    except Exception:
        return None


def _find_best_gap_run(gap_run_id: str, topic: str) -> Optional[Dict[str, Any]]:
    runs = _load_gap_runs()
    if not runs:
        return None
    if gap_run_id:
        for r in runs:
            if str(r.get("id") or "") == gap_run_id:
                return r
        return None
    if not topic:
        return runs[0]

    topic_toks = set(tokenize_meaningful(topic))
    best_run = None
    best_overlap = 0
    for r in runs:
        cand_toks = set(tokenize_meaningful(str(r.get("query") or "")))
        for g in (r.get("gaps") or [])[:6]:
            cand_toks.update(tokenize_meaningful(str(g.get("title") or g.get("topic") or "")))
        ov = len(topic_toks & cand_toks)
        if ov > best_overlap:
            best_overlap = ov
            best_run = r
    return best_run


def _trim_to_chars(text: str, max_chars: int) -> str:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(clean) <= max_chars:
        return clean
    cut = clean[: max_chars - 1].rsplit(" ", 1)[0].rstrip(" ,;:-")
    return cut if len(cut) >= 12 else clean[:max_chars].strip()


def generate_video_seo_pack(
    topic: str = "",
    format_mode: str = "longo",
    region: str = "BR",
    scan_id: str = "",
    gap_run_id: str = "",
    channel_ref: str = "",
    use_ai: bool = False,
) -> Dict[str, Any]:
    """Gera pacote SEO Completo (3 em 1): Melhor Título, Melhor Descrição e Melhores Tags (<=500 chars)."""
    fmt = str(format_mode or "longo").strip().lower()
    if fmt not in ("longo", "short"):
        raise ValueError("format_mode inválido. Use 'longo' ou 'short'.")
    reg = str(region or "BR").strip().upper()
    raw_topic = str(topic or "").strip()
    clean_scan_id = str(scan_id or "").strip()
    clean_gap_id = str(gap_run_id or "").strip()
    clean_ch_ref = str(channel_ref or "").strip()

    if not raw_topic and not clean_scan_id and not clean_gap_id:
        raise ValueError("Informe ao menos 'topic', 'scan_id' ou 'gap_run_id'.")

    sources_used: List[str] = []
    evidence_citations: List[Dict[str, str]] = []

    niche_scan = _find_best_niche_scan(clean_scan_id, raw_topic)
    gap_run = _find_best_gap_run(clean_gap_id, raw_topic)

    channel_data: Optional[Dict[str, Any]] = None
    if clean_ch_ref:
        try:
            channel_data = analyze_channel(
                clean_ch_ref,
                max_videos=12,
                include_comments=False,
                include_similar=False,
                region=reg,
            )
            sources_used.append("channel_analytics")
        except Exception:
            channel_data = None

    # Determina tema efetivo
    effective_topic = raw_topic
    if not effective_topic and niche_scan:
        mns = niche_scan.get("micro_niches") or []
        effective_topic = (mns[0].get("name") if mns else "") or str(niche_scan.get("query") or "")
    if not effective_topic and gap_run:
        gaps_list = gap_run.get("gaps") or []
        effective_topic = (gaps_list[0].get("title") if gaps_list else "") or str(gap_run.get("query") or "")
    effective_topic = effective_topic.strip() or "Vídeo de Alta Retenção"

    # Extrai evidências do Niche Finder
    niche_keywords: List[str] = []
    outlier_terms: List[str] = []
    top_outlier_title = ""
    top_outlier_ratio = 0.0
    niche_autocomplete: List[str] = []
    niche_trends: List[str] = []

    if niche_scan:
        sources_used.append("niche_finder_scan")
        for mn in (niche_scan.get("micro_niches") or [])[:4]:
            for kw in mn.get("keywords") or []:
                if kw and kw not in niche_keywords:
                    niche_keywords.append(str(kw))
        outliers = niche_scan.get("outlier_videos") or []
        if outliers:
            top_o = outliers[0]
            top_outlier_title = str(top_o.get("title") or "")
            top_outlier_ratio = float(top_o.get("outlier_ratio") or 0.0)
            evidence_citations.append(
                {
                    "source": "Niche Finder (Outliers)",
                    "signal": f"Outlier {top_outlier_ratio:.1f}x: '{top_outlier_title[:70]}'",
                    "impact": "Valida alta demanda e padrão de clique fora da curva no nicho.",
                }
            )
            for ov in outliers[:8]:
                for tok in tokenize_meaningful(str(ov.get("title") or "")):
                    if tok not in outlier_terms:
                        outlier_terms.append(tok)
        niche_autocomplete = [str(s) for s in (niche_scan.get("autocomplete_suggestions") or []) if s]
        niche_trends = [str(s) for s in (niche_scan.get("trends_topics") or []) if s]

    # Extrai evidências do Gap Content (compatível com schema real de analyze_content_gap.py e formato legado)
    gap_keywords: List[str] = []
    avoided_cliches: List[str] = []
    audience_questions: List[str] = []
    gap_autocomplete: List[str] = []
    gap_trends: List[str] = []
    top_gap_angle = ""

    def _add_cliche(val: Any) -> None:
        s_label = str(val.get("topic") or val.get("title") or val) if isinstance(val, dict) else str(val)
        s_clean = s_label.strip()[:60]
        if s_clean and s_clean not in avoided_cliches:
            avoided_cliches.append(s_clean)

    def _add_audience_question(raw_txt: str) -> None:
        txt = re.sub(r"\s+", " ", str(raw_txt or "")).strip()
        if not txt or "http://" in txt.lower() or "https://" in txt.lower():
            return
        clipped = txt[:140]
        if clipped not in audience_questions:
            audience_questions.append(clipped)

    if gap_run:
        sources_used.append("gap_content_run")
        gaps_list = gap_run.get("gaps") or []
        if gaps_list:
            g0 = gaps_list[0]
            g_title = str(g0.get("title") or g0.get("topic") or "")
            exec_block = g0.get("execution") or {}
            top_gap_angle = str(
                (exec_block.get("short_angle") if fmt == "short" else exec_block.get("long_angle"))
                or exec_block.get("hook_idea")
                or g_title
            ).strip()
            evidence_citations.append(
                {
                    "source": "Gap Content",
                    "signal": f"Lacuna prioritária: '{g_title[:70]}' (score {g0.get('score', g0.get('gap_score', 'N/A'))})",
                    "impact": "Ataca demanda sem oferta saturada, aumentando CTR orgânico.",
                }
            )
            for g in gaps_list[:6]:
                for tok in tokenize_meaningful(str(g.get("title") or g.get("keyword") or "")):
                    if tok not in gap_keywords:
                        gap_keywords.append(tok)
                for sat_ang in (g.get("saturated_angles_to_avoid") or [])[:4]:
                    _add_cliche(sat_ang)
                ev = g.get("evidence") or {}
                if isinstance(ev, dict):
                    for aq in (ev.get("autocomplete_queries") or [])[:5]:
                        aq_s = str(aq).strip()
                        if aq_s and aq_s not in gap_autocomplete:
                            gap_autocomplete.append(aq_s)
                    for tq in (ev.get("trends_queries") or [])[:5]:
                        tq_s = str(tq).strip()
                        if tq_s and tq_s not in gap_trends:
                            gap_trends.append(tq_s)
                    for ac_item in (ev.get("audience_comments") or [])[:6]:
                        if isinstance(ac_item, dict):
                            bucket = str(ac_item.get("bucket") or "").strip().lower()
                            if not bucket or bucket in ("pergunta", "dor", "pedido"):
                                _add_audience_question(str(ac_item.get("text") or ""))
                        else:
                            _add_audience_question(str(ac_item))

        for sat in (gap_run.get("saturated_topics") or [])[:5]:
            _add_cliche(sat)
        for sat in (gap_run.get("saturated_zone") or [])[:5]:
            _add_cliche(sat)

        cm = gap_run.get("comments_mining") or {}
        if isinstance(cm, dict):
            for bucket_key in ("duvidas", "pedidos", "questions", "requests"):
                for item in (cm.get(bucket_key) or [])[:3]:
                    txt = str(item.get("text") if isinstance(item, dict) else item).strip()
                    _add_audience_question(txt)

    # Evidências do Canal Referência (se informado)
    winning_pattern = ""
    if channel_data:
        pats = channel_data.get("title_patterns") or []
        if pats:
            winning_pattern = str(pats[0].get("pattern") or "")
            evidence_citations.append(
                {
                    "source": f"Analytics ({channel_data['profile']['name']})",
                    "signal": f"Padrão vencedor '{winning_pattern}' ({pats[0].get('avg_outlier_ratio', 1.0):.1f}x médio)",
                    "impact": "Alinha a estrutura do título ao gatilho que já converte nessa audiência.",
                }
            )

    # Fallback de Autocomplete + Trends RSS quando não há scan/gap
    autocomplete_terms = list(niche_autocomplete) + [q for q in gap_autocomplete if q not in niche_autocomplete]
    trends_terms = list(niche_trends) + [q for q in gap_trends if q not in niche_trends]
    if not niche_scan and not gap_run:
        ac = _fetch_autocomplete(effective_topic, region=reg)
        tr = _fetch_google_trends_rss(region=reg)
        if ac:
            autocomplete_terms.extend(ac)
            sources_used.append("youtube_autocomplete")
            evidence_citations.append(
                {
                    "source": "YouTube Autocomplete",
                    "signal": f"{len(ac)} sugestões reais de busca (ex.: '{ac[0]}')",
                    "impact": "Garante intenção real de busca no título e nas tags long-tail.",
                }
            )
        if tr:
            trends_terms.extend(tr)
            sources_used.append("google_trends_rss")

    if not avoided_cliches:
        avoided_cliches = [
            f"Tudo sobre {effective_topic}",
            f"O guia definitivo de {effective_topic}",
            "Dicas simples que todo mundo já sabe",
        ]

    if not evidence_citations:
        evidence_citations.append(
            {
                "source": "Heurística SEO YouTube (BR/US)",
                "signal": f"Front-loading da palavra-chave '{effective_topic[:40]}' + contraste emocional",
                "impact": "Maximiza leitura mobile (<60 chars) e retenção de curiosidade no feed.",
            }
        )

    # -------------------------------------------------------------------------
    # 1) BEST TITLE (longo: 42-62 chars | short: <= 55 chars)
    # -------------------------------------------------------------------------
    topic_tokens = tokenize_meaningful(effective_topic)
    primary_kw = effective_topic if len(effective_topic) <= 32 else " ".join(topic_tokens[:3]).strip() or effective_topic[:28]
    primary_kw_title = primary_kw[:1].upper() + primary_kw[1:]

    if fmt == "short":
        max_t = 55
        cand_main = _trim_to_chars(f"O Erro Oculto em {primary_kw_title} Que Ninguém Vê", max_t)
        if len(cand_main) > max_t:
            cand_main = _trim_to_chars(f"Por Que {primary_kw_title} Engana Você", max_t)
        alternatives = [
            {
                "title": _trim_to_chars(f"Por Que {primary_kw_title} Muda Tudo em 30s", max_t),
                "angle_type": "curiosidade",
                "char_count": 0,
                "why": "Abre loop imediato com promessa de recompensa rápida compatível com feed de Shorts.",
            },
            {
                "title": _trim_to_chars(f"Pare de Fazer Isso com {primary_kw_title}", max_t),
                "angle_type": "contraste",
                "char_count": 0,
                "why": "Gatilho de aversão à perda em 2ª pessoa, reduzindo swipe nos primeiros 2 segundos.",
            },
            {
                "title": _trim_to_chars(f"A Verdade Sobre {primary_kw_title} (Sem Filtro)", max_t),
                "angle_type": "autoridade_dados",
                "char_count": 0,
                "why": "Posicionamento direto e contraintuitivo que gera comentários e replays.",
            },
        ]
    else:
        max_t = 62
        cand_main = _trim_to_chars(f"Por Que {primary_kw_title} Está Mudando Tudo Sem Você Notar", max_t)
        if len(cand_main) < 42:
            cand_main = _trim_to_chars(f"Por Que {primary_kw_title} Engana Sua Mente Todos os Dias", max_t)
        alternatives = [
            {
                "title": _trim_to_chars(f"O Lado Oculto de {primary_kw_title} Que Ninguém Explica", max_t),
                "angle_type": "curiosidade",
                "char_count": 0,
                "why": "Explora lacuna de informação ('ninguém explica') ideal para testes A/B contra o principal.",
            },
            {
                "title": _trim_to_chars(f"{primary_kw_title}: O Erro Invisível Que Custa Caro", max_t),
                "angle_type": "contraste",
                "char_count": 0,
                "why": "Front-loading exato da keyword na 1ª posição + tensão de perda para CTR alto na busca.",
            },
            {
                "title": _trim_to_chars(f"Como {primary_kw_title} Funciona de Verdade (Análise)", max_t),
                "angle_type": "autoridade_dados",
                "char_count": 0,
                "why": "Captura intenção de busca evergreen e posiciona o vídeo como referência analítica.",
            },
        ]

    for alt in alternatives:
        alt["char_count"] = len(alt["title"])

    ctr_triggers = ["Curiosidade / Contraste", "Segunda Pessoa (Você)", "Front-loading de Keyword"]
    if winning_pattern and winning_pattern not in ctr_triggers:
        ctr_triggers.append(winning_pattern)

    title_score = int(
        clamp(
            74
            + (8 if (42 <= len(cand_main) <= 62 if fmt == "longo" else 18 <= len(cand_main) <= 55) else 2)
            + (8 if niche_scan else 0)
            + (6 if gap_run else 0)
            + (4 if channel_data else 0),
            65,
            98,
        )
    )

    why_title_parts = [
        f"Posiciona a palavra-chave principal '{primary_kw}' no início do título para maximizar relevância na busca ({len(cand_main)} caracteres, leitura integral no mobile).",
        f"Evita clichês saturados como '{avoided_cliches[0]}' e ativa curiosidade em 2ª pessoa.",
    ]
    if top_outlier_title:
        why_title_parts.append(f"Incorpora o padrão validado pelo outlier de {top_outlier_ratio:.1f}x encontrado no Niche Finder.")
    if top_gap_angle:
        why_title_parts.append("Endereça diretamente a lacuna de oferta detectada no Gap Content.")

    best_title = {
        "title": cand_main,
        "char_count": len(cand_main),
        "word_count": len(cand_main.split()),
        "seo_score": title_score,
        "primary_keyword": primary_kw,
        "ctr_triggers": ctr_triggers[:4],
        "why_best": " ".join(why_title_parts),
        "evidence_citations": evidence_citations[:5],
        "avoided_cliches": avoided_cliches[:5],
        "alternatives": alternatives,
    }

    # -------------------------------------------------------------------------
    # 2) BEST DESCRIPTION (4 blocos + Above the Fold <= 155 chars)
    # -------------------------------------------------------------------------
    sec_kws = []
    for kw in niche_keywords + gap_keywords + outlier_terms:
        k_clean = str(kw).strip()
        if k_clean and normalize_text(k_clean) != normalize_text(primary_kw) and k_clean not in sec_kws:
            sec_kws.append(k_clean)
        if len(sec_kws) >= 6:
            break

    above_fold = _trim_to_chars(
        f"Entenda como {primary_kw} atua nos bastidores e por que quase ninguém percebe esse padrão no dia a dia.",
        155,
    )
    kw_line = ", ".join(sec_kws[:4]) if sec_kws else primary_kw
    q_excerpt = audience_questions[0] if audience_questions else f"Como aplicar {primary_kw} sem cair nas armadilhas comuns?"
    context_block = (
        f"Neste {'Short' if fmt == 'short' else 'vídeo'}, analisamos {primary_kw} sob uma ótica prática e direta, "
        f"conectando {kw_line}. Respondemos à principal dúvida da audiência: \"{q_excerpt}\""
    )

    if fmt == "longo":
        third_name = "Capítulos (Timestamps)"
        third_purpose = "Aumenta retenção por navegação e habilita Key Moments na busca do Google/YouTube."
        third_block = (
            "Capítulos:\n"
            f"00:00 O padrão invisível em {primary_kw_title}\n"
            "01:30 Por que a explicação comum falha\n"
            "04:45 O mecanismo real por trás do comportamento\n"
            "08:20 Como virar o jogo na prática"
        )
    else:
        third_name = "CTA & Loop de Retenção"
        third_purpose = "Estimula comentários de debate e replay imediato para impulsionar o algoritmo de Shorts."
        third_block = f"Você já passou por isso com {primary_kw}? Comente abaixo qual parte mais fez sentido para você."

    # 3-5 hashtags limpas
    raw_ht = [primary_kw] + sec_kws[:4] + (["shorts"] if fmt == "short" else [])
    hashtags: List[str] = []
    seen_ht: set[str] = set()
    for term in raw_ht:
        slug_ht = re.sub(r"[^a-z0-9]", "", normalize_text(term))
        if slug_ht and len(slug_ht) >= 3 and slug_ht not in seen_ht:
            seen_ht.add(slug_ht)
            hashtags.append(f"#{slug_ht}")
        if len(hashtags) >= 5:
            break
    while len(hashtags) < 3:
        fallback_ht = f"#youtube{len(hashtags) + 1}"
        if fallback_ht not in hashtags:
            hashtags.append(fallback_ht)
    hashtags_block = " ".join(hashtags)

    desc_text = f"{above_fold}\n\n{context_block}\n\n{third_block}\n\n{hashtags_block}"
    desc_sections = [
        {
            "name": "Above the Fold (<=155 chars)",
            "purpose": "Snippet visível antes do 'mostrar mais' e na prévia de busca com keyword frontal.",
            "excerpt": above_fold,
        },
        {
            "name": "Contexto & Dores da Audiência",
            "purpose": "Insere keywords secundárias de forma natural e responde dúvidas reais sem keyword stuffing.",
            "excerpt": context_block,
        },
        {
            "name": third_name,
            "purpose": third_purpose,
            "excerpt": third_block,
        },
        {
            "name": "Hashtags Estratégicas (3–5)",
            "purpose": "Classifica o tópico no grafo semântico do YouTube sem diluir relevância.",
            "excerpt": hashtags_block,
        },
    ]

    desc_score = int(
        clamp(
            76
            + (8 if len(above_fold) <= 155 else 0)
            + (6 if len(sec_kws) >= 3 else 2)
            + (6 if (niche_scan or gap_run) else 2),
            68,
            97,
        )
    )
    best_description = {
        "text": desc_text,
        "char_count": len(desc_text),
        "above_the_fold_preview": above_fold,
        "keywords_embedded": [primary_kw] + sec_kws[:5],
        "hashtags": hashtags,
        "sections": desc_sections,
        "why_best": (
            f"Combina abertura de {len(above_fold)} caracteres (<=155) com a palavra-chave '{primary_kw}' na primeira frase, "
            f"insere {len(sec_kws)} termos semânticos do nicho em linguagem natural e fecha com {len(hashtags)} hashtags focadas."
        ),
    }

    # -------------------------------------------------------------------------
    # 3) BEST TAGS (<= 500 chars, sem duplicatas, 4 tiers)
    # -------------------------------------------------------------------------
    candidate_tags: List[Dict[str, Any]] = []
    seen_tag_norm: set[str] = set()

    def _add_tag(tag_str: str, tier: str, score: int, source: str, reason: str) -> None:
        t = re.sub(r"[,;]+", " ", str(tag_str or "")).strip()
        t = re.sub(r"\s+", " ", t)
        if not t or len(t) < 2 or len(t) > 65:
            return
        tn = normalize_text(t)
        if not tn or tn in seen_tag_norm:
            return
        seen_tag_norm.add(tn)
        candidate_tags.append({"tag": t, "tier": tier, "score": score, "source": source, "reason": reason})

    # Tier 1: core
    _add_tag(primary_kw, "core", 98, "Tema Principal", "Palavra-chave exata do vídeo.")
    for tok in topic_tokens[:4]:
        _add_tag(tok, "core", 90, "Tema Principal", "Núcleo semântico de alta relevância.")
    if fmt == "short":
        _add_tag("shorts", "core", 88, "Formato", "Sinaliza inventário de YouTube Shorts.")

    # Tier 2: long_tail (Autocomplete + Gap Content)
    for ac in autocomplete_terms[:6]:
        _add_tag(ac, "long_tail", 92, "YouTube Autocomplete", "Busca literal sugerida por usuários reais.")
    for gk in gap_keywords[:5]:
        _add_tag(f"{primary_kw} {gk}" if gk not in normalize_text(primary_kw) else gk, "long_tail", 89, "Gap Content", "Termo de cauda longa com lacuna de oferta.")
    _add_tag(f"como funciona {primary_kw}", "long_tail", 84, "Intenção de Busca", "Captura buscas informacionais evergreen.")
    _add_tag(f"o que e {primary_kw}", "long_tail", 82, "Intenção de Busca", "Captura audiência topo de funil.")

    # Tier 3: semantic_outlier (Niche Finder micro-niches + outliers)
    for nk in niche_keywords[:6]:
        _add_tag(nk, "semantic_outlier", 91, "Niche Finder (Micro-Nicho)", "Termo TF-IDF de cluster com alta oportunidade.")
    for ot in outlier_terms[:6]:
        _add_tag(ot, "semantic_outlier", 87, "Niche Finder (Outliers)", "Vocabulário recorrente nos vídeos outliers.")

    # Tier 4: momentum (Google Trends + ano/região)
    for tr in trends_terms[:4]:
        _add_tag(tr, "momentum", 85, "Google Trends RSS", "Tópico em aceleração atual na região.")
    _add_tag(f"{primary_kw} {utc_now().year}", "momentum", 80, "Freshness", "Sinaliza conteúdo atualizado no ano corrente.")
    if reg == "BR":
        _add_tag(f"{primary_kw} brasil", "momentum", 78, "Geo BR", "Reforço regional para recomendação em português.")

    # Empacota respeitando estritamente len(csv_ready) <= 500
    candidate_tags.sort(key=lambda x: x["score"], reverse=True)
    selected_tags: List[Dict[str, Any]] = []
    csv_parts: List[str] = []
    cur_len = 0
    for ct in candidate_tags:
        t = ct["tag"]
        added_len = len(t) if not csv_parts else (len(t) + 2)  # ", "
        if cur_len + added_len > 500:
            continue
        csv_parts.append(t)
        selected_tags.append(ct)
        cur_len += added_len

    csv_ready = ", ".join(csv_parts)
    tier_summary = {
        "core": sum(1 for t in selected_tags if t["tier"] == "core"),
        "long_tail": sum(1 for t in selected_tags if t["tier"] == "long_tail"),
        "semantic_outlier": sum(1 for t in selected_tags if t["tier"] == "semantic_outlier"),
        "momentum": sum(1 for t in selected_tags if t["tier"] == "momentum"),
    }
    tags_score = int(
        clamp(
            70
            + (12 if 220 <= len(csv_ready) <= 500 else 6)
            + (4 * sum(1 for v in tier_summary.values() if v > 0)),
            65,
            98,
        )
    )
    best_tags = {
        "tags": selected_tags,
        "csv_ready": csv_ready,
        "total_chars": len(csv_ready),
        "max_chars": 500,
        "count": len(selected_tags),
        "tier_summary": tier_summary,
        "why_best": (
            f"Seleciona {len(selected_tags)} tags sem duplicatas ocupando {len(csv_ready)}/500 caracteres "
            f"em 4 camadas (core: {tier_summary['core']}, long-tail: {tier_summary['long_tail']}, "
            f"outliers semânticos: {tier_summary['semantic_outlier']}, momentum: {tier_summary['momentum']})."
        ),
    }

    evidence_coverage = int(clamp(55 + 15 * len(sources_used), 55, 100))
    overall_score = int(round(0.35 * title_score + 0.30 * desc_score + 0.25 * tags_score + 0.10 * evidence_coverage))

    pack_id = f"seo_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    created_at = utc_now_iso()
    payload: Dict[str, Any] = {
        "id": pack_id,
        "created_at": created_at,
        "topic": effective_topic,
        "format_mode": fmt,
        "region": reg,
        "overall_seo_score": overall_score,
        "subscores": {
            "title_score": title_score,
            "description_score": desc_score,
            "tags_score": tags_score,
            "evidence_coverage": evidence_coverage,
        },
        "sources_used": sources_used,
        "best_title": best_title,
        "best_description": best_description,
        "best_tags": best_tags,
    }

    with _DB_LOCK:
        conn = _open_db()
        try:
            conn.execute(
                """
                INSERT INTO seo_packs
                    (id, created_at, topic, format_mode, region, scan_id, gap_run_id, channel_ref, overall_score, payload_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pack_id,
                    created_at,
                    effective_topic,
                    fmt,
                    reg,
                    clean_scan_id or (niche_scan.get("id", "") if niche_scan else ""),
                    clean_gap_id or (str(gap_run.get("id", "")) if gap_run else ""),
                    clean_ch_ref,
                    overall_score,
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
            conn.execute(
                """
                DELETE FROM seo_packs
                WHERE id NOT IN (
                    SELECT id FROM seo_packs ORDER BY created_at DESC LIMIT ?
                )
                """,
                (MAX_STORED_SEO_PACKS,),
            )
            conn.commit()
        finally:
            conn.close()

    return payload


def list_seo_packs(limit: int = 25) -> Dict[str, Any]:
    lim = max(1, min(MAX_STORED_SEO_PACKS, int(limit or 25)))
    with _DB_LOCK:
        conn = _open_db()
        try:
            rows = conn.execute(
                """
                SELECT id, created_at, topic, format_mode, region, scan_id, gap_run_id, channel_ref, overall_score
                FROM seo_packs
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (lim,),
            ).fetchall()
        finally:
            conn.close()

    packs = [
        {
            "id": r["id"],
            "created_at": r["created_at"],
            "topic": r["topic"],
            "format_mode": r["format_mode"],
            "region": r["region"],
            "scan_id": r["scan_id"] or "",
            "gap_run_id": r["gap_run_id"] or "",
            "channel_ref": r["channel_ref"] or "",
            "overall_score": int(r["overall_score"] or 0),
        }
        for r in rows
    ]
    return {"packs": packs, "total": len(packs)}


def get_seo_pack(pack_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            row = conn.execute("SELECT payload_json FROM seo_packs WHERE id = ?", (pack_id,)).fetchone()
        finally:
            conn.close()
    if not row:
        raise KeyError(f"Pacote SEO '{pack_id}' não encontrado.")
    return json.loads(row["payload_json"])


def delete_seo_pack(pack_id: str) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = _open_db()
        try:
            cur = conn.execute("DELETE FROM seo_packs WHERE id = ?", (pack_id,))
            conn.commit()
            deleted = cur.rowcount
        finally:
            conn.close()
    if deleted == 0:
        raise KeyError(f"Pacote SEO '{pack_id}' não encontrado.")
    return {"deleted": True, "id": pack_id}
