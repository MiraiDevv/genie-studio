# Genie Studio workers

These are optional local workers. The package ships code only: no profiles, keys, databases, status files, history, media, or sample channel data.

## Backend contract

- Run CLI workers from this folder with the backend's `sys.executable` (prefer `-B` to leave the package tree untouched). Supply an allowlisted OS environment plus `GENIE_STUDIO_WORKSPACE`, an absolute, dedicated state directory separate from the installation and from any previous installation's data. There is no fallback. State lives in `_analytics/` and `_ideas/` in that workspace. Use one writer per workspace for each worker/history; atomic replacement prevents partial files, not lost concurrent updates.
- The backend may add `GENIE_STUDIO_YOUTUBE_API_KEY` for Gap Analysis or a standalone Thumb Lab process. Use a restricted YouTube Data API v3 key. It is sent only to Google's YouTube Data API as a request header. Workers do not read `.env`, ambient provider keys, or existing browser cookies. The backend should provide the key only for the job that needs it.
- Load `analyze_thumb_lab.py` with `importlib.util.spec_from_file_location`. Before invoking it in-process, call `configure_workspace(Path(...))`. For Feed Scan with a key, optionally call `configure_key_reader(reader)` with a zero-argument callable returning the scoped key or an empty string. A configured instance does not fall back to environment credentials. Bind one instance per workspace, before concurrent use; do not rebind it during jobs. CLI mode takes its workspace/key from the explicit environment instead. The module does not modify `sys.path` or create state on import.

## Capabilities and optional installations

Install dependencies into the same interpreter the backend uses. No worker installs anything automatically. Python 3.10+ syntax; availability of dependency wheels depends on the Python version and platform.

| Worker | Capability | Dependencies |
| --- | --- | --- |
| `hunt_youtube_ideas.py` | Public long-video/Shorts discovery, optional explicit channels, channel baselines and outlier rankings. Supply `--query` or `--channels`. | `requests` |
| `analyze_content_gap.py` | Deterministic gaps, YouTube AutoComplete and Google Trends/RSS signals; optional Data API search, comments and 30-day trend. `--use-ai` is accepted for compatibility but records `ai_status: disabled`; no AI data leaves this worker. | `requests`; optional `yt-dlp` for metadata-only discovery and `youtube-transcript-api>=1` for public transcript excerpts |
| `analyze_thumb_lab.py` | Upload/preview images, A/B/C audit and local analytics autopsy without network; optional Feed Scan using YouTube Data API and/or yt-dlp. Audits without a prior scan label their comparison `heuristic_baseline`. | `numpy` and `Pillow`; `requests` for Feed Scan; optional `yt-dlp` fallback. AVIF requires a Pillow build that supports it. SciPy is not required. |
| `sync_youtube_studio.py` | Reads Studio long-video analytics into `_analytics/videos.jsonl`; downloads public thumbnails. Runs only with `GENIE_STUDIO_ENABLE_SYNC=1` set by the backend after opt-in. Public videos only by default; `--all-visibility` also allows non-public metadata. | `requests`, `playwright`, and Playwright-managed Chromium (`<python> -m playwright install chromium`). First launch must be visible for manual sign-in. `--headless` requires an existing dedicated profile; Google may reject automation. |

Install a recent `yt-dlp` supporting `--no-plugin-dirs`, `--no-js-runtimes`, and `--no-remote-components` if using that optional feature. Its child process ignores local config, plugins and cache, does not use browser cookies or download media, and runs no remote components or external JavaScript. This isolation can reduce coverage as YouTube changes its extraction requirements. Without an API key or yt-dlp, Feed Scan can return an empty result marked `unavailable`.

## Local data and limits

- Studio uses only the Playwright-managed profile under `_analytics/.yt_studio_profile`. Never copy in an existing profile or package it for distribution. The profile can hold authenticated session cookies; deleting it signs the worker out. Sync expects Studio's current page/API shape; when it cannot confirm visibility, it skips the video instead of assuming it is public. It does not upload or publish.
- Runtime caches and reports can contain user queries, public comments/transcript excerpts, images, and channel metrics. Thumb Lab stores original candidate image bytes (including any embedded metadata), plus derived heatmaps/previews. Treat the state directory as private, trusted application data and exclude it from package builds and automatic sharing.
- Online collection runs only for a requested scan, hunt, gap analysis, or opted-in sync. Public HTML, unofficial Studio/Trends endpoints, account login, and API quotas can change or block runs. Fixture checks are not a live service verification.
