"""Workspace and transport helpers for Genie Studio's local workers."""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit


WORKSPACE_ENV = "GENIE_STUDIO_WORKSPACE"


def workspace_path(relative: str, override: Path | None = None, *, workspace: Path | None = None) -> Path:
    """Resolve plugin-owned state; reject paths into the package or linked state."""
    raw = Path(workspace) if workspace is not None else Path(os.environ.get(WORKSPACE_ENV, ""))
    if not raw.is_absolute():
        raise ValueError(f"Set {WORKSPACE_ENV} to an absolute Genie Studio state directory.")
    root = raw.resolve()
    package = Path(__file__).resolve().parents[2]
    if root == Path(root.anchor) or root.is_relative_to(package):
        raise ValueError(f"{WORKSPACE_ENV} must be separate from the package and filesystem root.")
    if root.exists() and not root.is_dir():
        raise ValueError(f"{WORKSPACE_ENV} must point to a directory.")

    area = root / Path(relative).parts[0]
    target = Path(override) if override is not None else root / relative
    if not target.is_absolute() or not target.is_relative_to(area) or target.resolve() != target:
        raise ValueError("Worker state must be an absolute, non-linked path in its workspace area.")
    return target


def sqlite_path(relative: str, override: Path | None = None, *, workspace: Path | None = None) -> Path:
    path = workspace_path(relative, override, workspace=workspace)
    for suffix in ("-journal", "-shm", "-wal"):
        workspace_path(relative, path.with_name(path.name + suffix), workspace=workspace)
    return path


def atomic_bytes(path: Path, value: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as out:
            tmp = Path(out.name)
            out.write(value)
        tmp.replace(path)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def atomic_json(path: Path, value: object) -> None:
    atomic_bytes(path, json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8"))


def service_session():
    try:
        from requests import Session
    except ImportError:
        raise RuntimeError("Install the optional worker dependency 'requests'.") from None

    class WorkerSession(Session):
        def request(self, method, url, **kwargs):
            kwargs.setdefault("timeout", 12)
            return super().request(method, url, **kwargs)

    session = WorkerSession()
    session.trust_env = False  # Do not pick up netrc credentials, proxies, or local CA overrides.
    return session


def http_get(url: str, **kwargs):
    with service_session() as session:
        return session.get(url, allow_redirects=False, **kwargs)


def thumbnail_bytes(url: str, *, timeout: int = 8) -> bytes:
    if urlsplit(url).netloc != "i.ytimg.com" or urlsplit(url).scheme != "https":
        return b""
    limit = 6 * 1024 * 1024
    with service_session() as session, session.get(url, allow_redirects=False, timeout=timeout, stream=True) as res:
        if res.status_code != 200 or not res.headers.get("content-type", "").lower().startswith("image/"):
            return b""
        result = bytearray()
        for chunk in res.iter_content(65536):
            result.extend(chunk)
            if len(result) > limit:
                return b""
        return bytes(result)


def youtube_api_key() -> str:
    return os.environ.get("GENIE_STUDIO_YOUTUBE_API_KEY", "").strip()


def ytdlp_metadata(target: str, *, flat: bool = False, workspace: Path | None = None) -> dict:
    """Run metadata-only yt-dlp without local config, plugins, or browser cookies."""
    if importlib.util.find_spec("yt_dlp") is None:
        return {}
    args = [sys.executable, "-I", "-B", "-m", "yt_dlp", "--ignore-config", "--no-plugin-dirs",
            "--no-cache-dir", "--no-remote-components", "--no-js-runtimes", "--skip-download",
            "--dump-single-json", "--no-warnings", "--socket-timeout", "8", "--retries", "0",
            "--extractor-retries", "0"]
    if flat:
        args += ["--flat-playlist"]
    else:
        args += ["--no-playlist"]
    os_keys = {"SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL"}
    env = {k: v for k, v in os.environ.items() if k.upper() in os_keys}
    proc = subprocess.run([*args, "--", target], stdin=subprocess.DEVNULL, capture_output=True,
                          timeout=35, check=True, env=env, cwd=workspace_path("_ideas", workspace=workspace).parent)
    result = json.loads(proc.stdout)
    return result if isinstance(result, dict) else {}


def utf8_cli() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
