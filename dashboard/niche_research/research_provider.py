"""Hermes model inventory and one pinned inference route. No tool dispatcher, sessions,
profile writes, implicit auxiliary model, fallback chain, or model-controlled filesystem.
The host/configured inference service and installed Hermes code must be trusted.
"""
from __future__ import annotations

import json
from urllib.parse import urlsplit


class RouteError(ValueError):
    """Safe, user-facing errors. Never include SDK responses, headers or URLs."""


def _id(value, maximum=300):
    return isinstance(value, str) and 0 < len(value) <= maximum and value.strip() == value and value.isprintable()


def _disk_dict(path):
    try:
        value = json.loads(path.read_text(encoding='utf-8-sig'))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def catalog():
    # The interactive Hermes picker may probe, start refresh threads and save discoveries
    # even in nonblocking mode. Read only its installed tables, current profile and cache.
    from hermes_constants import get_hermes_home
    from hermes_cli.config import load_config_readonly, get_compatible_custom_providers
    from hermes_cli.auth import PROVIDER_REGISTRY
    from hermes_cli.model_switch import _declared_model_ids
    from hermes_cli.models_catalog_static import _PROVIDER_MODELS
    from hermes_cli.providers import custom_provider_slug
    from agent.secret_scope import get_secret_str

    cfg = load_config_readonly()
    home = get_hermes_home()
    sec = cfg.get('model') or {}
    sec = sec if isinstance(sec, dict) else {'default':sec}
    current = str(sec.get('provider') or '')
    model = str(sec.get('default') or sec.get('name') or '')
    ignored = set((cfg.get('model_catalog') or {}).get('excluded_providers') or [])
    declared = cfg.get('providers') or {}
    ignored.update(str(k) for k, e in declared.items() if isinstance(e, dict) and e.get('enabled') is False)
    auth = _disk_dict(home / 'auth.json')
    cache = _disk_dict(home / 'provider_models_cache.json')
    pools = auth.get('credential_pool') or {}
    logins = auth.get('providers') or {}
    rows = {}

    def add(provider, values):
        if not _id(provider,160) or provider == 'auto' or provider in ignored or provider.removeprefix('custom:') in ignored:
            return
        bucket = rows.setdefault(provider, {})
        bucket.update(dict.fromkeys(v for v in values if _id(v) and v != '__discovered_model_catalog__'))

    for provider, spec in PROVIDER_REGISTRY.items():
        if getattr(spec,'auth_type',None) == 'external_process':
            ignored.add(provider)  # May expose independent CLI tools, filesystem or MCP.
            continue
        if provider == current or provider in declared or pools.get(provider) or logins.get(provider) or any(
                get_secret_str(k, '') for k in getattr(spec,'api_key_env_vars',()) or ()):
            add(provider, (cache.get(provider) or {}).get('models') or _PROVIDER_MODELS.get(provider, []))
    # OpenRouter is a first-class Hermes route, but not necessarily a row in
    # PROVIDER_REGISTRY. Direct OpenAI accounts can likewise use the short alias.
    for provider, env in [('openrouter','OPENROUTER_API_KEY'), ('openai','OPENAI_API_KEY')]:
        if get_secret_str(env, '') or pools.get(provider) or logins.get(provider):
            add(provider, (cache.get(provider) or {}).get('models') or _PROVIDER_MODELS.get(provider, []))
    for key, entry in declared.items():
        if isinstance(entry, dict):
            add(str(key), [entry.get('model'), *_declared_model_ids(entry.get('models'))])
    for entry in get_compatible_custom_providers(cfg) or []:
        name = entry.get('provider_key') or entry.get('name')
        if name and entry.get('enabled') is not False:
            slug = custom_provider_slug(str(name))
            add(slug, [entry.get('model'), *_declared_model_ids(entry.get('models'))])
    try:
        from hermes_cli.local_runtime.bootstrap import staged_model_ids
        from hermes_cli.providers import LLAMACPP_PROVIDER_ID
        staged = staged_model_ids()
        if staged: add(LLAMACPP_PROVIDER_ID, staged)
    except ImportError:
        pass
    if current:
        add(current, [model])
    return {'providers':[{'id':k,'models':list(v)} for k,v in sorted(rows.items())],
            'default_provider': current if current in rows else '',
            'default_model':model if current in rows else ''}


def check_runtime(provider, rt):
    from hermes_cli.providers import normalize_provider
    actual = rt.get('provider')
    source = rt.get('source') or ''
    mode = rt.get('api_mode')
    if not _id(provider,160) or provider.lower() == 'auto':
        raise RouteError('Selecione um provedor explícito do Hermes; auto não é permitido.')
    # `requested_provider` alone is *not* proof: even Hermes’ fallback rung stamps it.
    named = (actual == 'custom' and rt.get('requested_provider') == provider and
             (source.startswith(('custom_provider:', 'pool:')) or source == 'local-runtime'))
    direct = False
    if actual == 'custom' and source == 'direct-alias' and provider != 'custom':
        from hermes_cli.runtime_provider import expand_direct_api_alias
        expanded, url = expand_direct_api_alias(provider, None)
        direct = expanded == 'custom' and url and url.rstrip('/') == rt.get('base_url','').rstrip('/')
    if not actual or not (provider == actual or named or direct or
                          (actual != 'custom' and normalize_provider(provider) == actual)):
        raise RouteError('O Hermes resolveu outro provedor. A execução foi bloqueada sem fallback.')
    if rt.get('command') or rt.get('acp_command') or mode not in {'chat_completions','codex_responses','anthropic_messages','bedrock_converse'}:
        raise RouteError('Este transporte do Hermes não permite garantir inferência isolada, sem ferramentas externas.')
    url = urlsplit(rt.get('base_url',''))
    if url.scheme not in {'https','http'} or not url.hostname:
        raise RouteError('O provedor não expôs um endpoint HTTP de inferência isolado.')
    return mode


def open_model(provider, model, reasoning_effort=None):
    """Construct a direct text client; never call Hermes' auto-routed call_llm()."""
    from hermes_cli.runtime_provider import resolve_runtime_provider
    from agent.auxiliary_client import resolve_provider_client

    if not _id(model) or not _id(provider,160) or provider.lower() == 'auto':
        raise RouteError('Informe os IDs exatos do provedor e do modelo.')
    # The inventory is a picker, not an allowlist. A manually typed provider can
    # use ADC, AWS profiles or credentials acquired after the picker was opened.
    # Hermes resolves installed routes; unknown names never go to an auto route.
    from hermes_cli.auth import PROVIDER_REGISTRY
    from hermes_cli.config import load_config_readonly, get_compatible_custom_providers
    from hermes_cli.providers import custom_provider_slug
    cfg = load_config_readonly()
    declared = cfg.get('providers') or {}
    allowed = set(PROVIDER_REGISTRY) | set(declared) | {'openrouter','openai','custom','llamacpp','ollama','vllm'}
    allowed.update(custom_provider_slug(str(e.get('provider_key') or e['name'])) for e in get_compatible_custom_providers(cfg) or [] if (e.get('provider_key') or e.get('name')) and e.get('enabled') is not False)
    forbidden = set((cfg.get('model_catalog') or {}).get('excluded_providers') or [])
    forbidden.update(k for k,e in declared.items() if isinstance(e,dict) and e.get('enabled') is False)
    if provider not in allowed or provider in forbidden or provider.removeprefix('custom:') in forbidden or getattr(PROVIDER_REGISTRY.get(provider),'auth_type',None) == 'external_process':
        raise RouteError('Provedor não configurado ou incompatível com a execução isolada.')
    # The catalog is advisory for model IDs: local deployments and private aliases
    # need not appear there. The explicit wire model is checked, never defaulted.
    rt = resolve_runtime_provider(requested=provider,target_model=model)
    mode = check_runtime(provider, rt)
    actual = rt['provider']
    if reasoning_effort is not None:
        from agent.transports.codex import _codex_efforts_for_route
        if actual != 'openai-codex' or mode != 'codex_responses':
            raise RouteError('O ajuste de raciocínio está disponível apenas no OpenAI Codex. Selecione Padrão para este provedor.')
        supported = _codex_efforts_for_route(model,urlsplit(rt['base_url']).hostname,is_codex_backend=True)
        if reasoning_effort not in supported:
            raise RouteError('O modelo não aceita o nível de raciocínio escolhido. Selecione outro nível ou Padrão.')
    if actual == 'openai-codex' and mode == 'codex_responses':
        from agent.auxiliary_client import _codex_cloudflare_headers, _create_openai_client, CodexAuxiliaryClient
        key, url = rt.get('api_key'), rt['base_url']
        if not key:
            raise RouteError('Nenhuma credencial do OpenAI Codex foi resolvida para esta execução.')
        headers = {**_codex_cloudflare_headers(key, base_url=url), **(rt.get('extra_headers') or {})}
        client = CodexAuxiliaryClient(_create_openai_client(api_key=key, base_url=url, default_headers=headers), model)
    elif actual == 'custom':
        # Avoid the anonymous-custom/auto fallback path and a second, ambiguous
        # lookup of the endpoint/credential for colliding custom provider names.
        from agent.auxiliary_client import _create_openai_client, CodexAuxiliaryClient, AnthropicAuxiliaryClient
        key, url = rt.get('api_key'), rt['base_url']
        headers = rt.get('extra_headers') or {}
        if mode == 'anthropic_messages':
            from agent.anthropic_adapter import build_anthropic_client
            from agent.anthropic_credentials import anthropic_route_is_oauth
            inner = build_anthropic_client(key,url,requested_provider=provider)
            if headers: inner = inner.with_options(default_headers=headers)
            client = AnthropicAuxiliaryClient(inner,model,key,url,is_oauth=anthropic_route_is_oauth(url,key))
        elif mode in {'chat_completions','codex_responses'}:
            client = _create_openai_client(api_key=key or 'no-key-required',base_url=url,default_headers=headers)
            if mode == 'codex_responses': client = CodexAuxiliaryClient(client,model)
        else: raise RouteError('Transporte personalizado incompatível.')
    else:
        # This API just returns a client for an explicit provider, it does not run
        # the auxiliary call/recovery ladder. Hermes owns OAuth/transport details.
        client, resolved = resolve_provider_client(provider=actual,model=model,api_mode=mode,
                                explicit_base_url=rt['base_url'],explicit_api_key=rt.get('api_key'),main_runtime=rt)
        if not client or resolved != model:
            if client and callable(getattr(client,'close',None)): client.close()
            raise RouteError('O modelo exato não pôde ser resolvido. Nenhum substituto foi utilizado.')
    return TextModel(client,model,reasoning_effort)


class TextModel:
    def __init__(self, client, model, reasoning_effort=None):
        self.client, self.model, self.reasoning_effort = client, model, reasoning_effort

    def ask(self, instructions, task, payload, *, visual_evidence=(), timeout=180):
        content = json.dumps(payload, ensure_ascii=False, allow_nan=False)
        if visual_evidence:
            blocks = [{'type': 'text', 'text': content}]
            for caption, data_url in visual_evidence:
                blocks.extend(({'type': 'text', 'text': caption},
                               {'type': 'image_url', 'image_url': {'url': data_url}}))
            content = blocks
        messages = [{'role':'system','content':instructions}, {'role':'user','content':task},
                    {'role':'user','content':content}]
        kwargs = {} if self.reasoning_effort is None else {'extra_body':{'reasoning':{'effort':self.reasoning_effort}}}
        response = self.client.chat.completions.create(model=self.model,messages=messages,timeout=timeout,**kwargs)
        if not response.choices: raise RouteError('O provedor devolveu uma resposta vazia.')
        choice = response.choices[0]
        if getattr(choice,'finish_reason',None) in {'length','content_filter'} or getattr(choice.message,'tool_calls',None):
            raise RouteError('A resposta do modelo foi truncada, filtrada ou solicitou uma ferramenta não autorizada.')
        text = choice.message.content
        if not isinstance(text,str) or not text.strip(): raise RouteError('Resposta sem texto do modelo selecionado.')
        return text

    def close(self):
        if callable(getattr(self.client,'close',None)): self.client.close()
