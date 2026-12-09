"""Relatórios portáteis da pesquisa de mercado. Sem acesso à rede ou credenciais."""
import csv
import html
import json
import re
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit, urlencode

# Cabeçalhos estáveis em português; o motor usa chaves independentes da apresentação.
SCHEMAS = {
    'nichos_rank': ('rank', 'posicao:position tema:theme subtema:subtheme publico:audience idioma:language formato:format canais_novos_validados:validated_new_channels situacao:situation testes_nao_verificados:unverified decisao:decision motivo:reason soma_melhor_video:sum_best_views exemplos:examples alertas:alerts'),
    'canais_novos': ('channels', 'canal:name channel_id:channel_id link:link idioma:language nicho:theme pais:country inscritos:subscribers primeiro_video:first_video videos:video_count percentual_formato:format_share formato:format confirmacao:format_source mediana_views:median_views media_views:mean_views videos_10mil:over_10k melhor_views:best_views melhor_link:best_link views_por_inscrito:views_per_sub views_por_hora:views_per_hour views_canal:channel_views historico:history delta_inscritos:delta_subscribers delta_views:delta_views'),
    'videos_destaque': ('videos','canal:channel channel_id:channel_id video_id:video_id titulo:title formato:format views:views views_por_hora:views_per_hour publicado:published link:link'),
    'ideias': ('ideas','tema:theme ideia:idea origem:origin evidencia:evidence video_id:video_id channel_id:channel_id multiplo_mediana:multiple formato:format idioma:language'),
}

def as_text(v):
    if isinstance(v,(list, dict)): return json.dumps(v,ensure_ascii=False)
    return '' if v is None else str(v)

def cell(v):
    s=as_text(v)
    return "'"+s if isinstance(v,str) and (s.lstrip().startswith(('=','+','-','@')) or s.startswith(('\t','\r','\n'))) else s

def history(folder,channels,run_dir):
    previous={}; ids={c.get('channel_id') for c in channels}
    for src in sorted(Path(folder).glob('PESQUISA_NICHO_*/canais_novos_*.csv'),reverse=True):
        if src.parent.resolve()==Path(run_dir).resolve(): continue
        try:
            with src.open(encoding='utf-8-sig',newline='') as fh:
                for row in csv.DictReader(fh):
                    cid=row.get('channel_id')
                    if cid in ids: previous.setdefault(cid,row)
        except (ValueError,csv.Error,OSError): continue
        if len(previous)==len(ids): break
    for ch in channels:
        prev=previous.get(ch.get('channel_id')); ch['history']='já visto' if prev else 'novo na lista'
        for key,col,out in [('subscribers','inscritos','delta_subscribers'),('channel_views','views_canal','delta_views')]:
            try: ch[out]=int(ch[key])-int(prev[col]) if prev is not None else None
            except (ValueError,TypeError,KeyError): ch[out]=None
    return channels

def esc(v): return html.escape(as_text(v),quote=True)
def url(v):
    try:
        p=urlsplit(v or ''); return esc(v) if p.scheme=='https' and p.hostname and not p.username else ''
    except (TypeError,ValueError):return ''

def cards(channels,videos):
    groups={}
    for v in videos: groups.setdefault(v.get('channel_id'),[]).append(v)
    def img(v):return ('<img loading="lazy" alt="" referrerpolicy="no-referrer" src="'+url(v)+'">') if url(v) else ''
    content=[]
    for c in channels:
        g=c.get; name=esc(g('name')); link=url(g('link') or ('https://www.youtube.com/channel/'+str(g('channel_id','')))); items=[]
        relevant=(v for v in groups.get(g('channel_id'),[]) if not g('format') or g('format')==v.get('format'))
        def views(v):
            try:return float(v.get('views') or 0)
            except (TypeError,ValueError):return 0
        for v in sorted(relevant,key=views,reverse=True)[:3]:
            items.append(f'<li>{img(v.get("thumbnail"))}<div><a href="{url(v.get("link"))}" rel="noreferrer">{esc(v.get("title"))}</a><br>{esc(v.get("views"))} views · {esc(v.get("views_per_hour"))} views/h</div></li>')
        stats=''.join(f'<div><dt>{label}</dt><dd>{esc(g(key)) or "—"}</dd></div>' for key,label in [('subscribers','Inscritos'),('video_count','Vídeos'),('views_per_hour','Views/h'),('first_video','1º vídeo público')]); content.append(f'<details><summary>{img(g("avatar"))}<h2>{name}</h2><p>{esc(g("language"))} · {esc(g("theme"))} · {esc(g("format"))}</p><dl>{stats}</dl></summary><ol>{"".join(items)}</ol><a href="{link}" rel="noreferrer">Abrir canal ↗</a></details>')
    return '''<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https:"><title>Niche Finder · Canais</title><style>*{box-sizing:border-box}body{background:#101519;color:#edeeea;font:16px system-ui;margin:clamp(20px,5vw,80px)}header{border-bottom:1px solid #394447;margin-bottom:24px}main{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;align-items:start}details{background:#1a2327;border:1px solid #364448;border-radius:12px;padding:16px;overflow-wrap:anywhere}summary{cursor:pointer}summary>img{width:42px;height:42px;object-fit:cover;border-radius:50%;vertical-align:middle}dl{display:grid;grid-template-columns:1fr 1fr;gap:8px}dd{margin:0}dt,small,p{color:#afbbba}a{color:#92decb}li{display:flex;gap:10px;margin:.8em 0}ol{padding:0}li img{width:96px;object-fit:contain}h2{font-size:20px}@media(max-width:900px){main{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:580px){main{grid-template-columns:1fr}}</style><header><small>CREATOR STUDIO / PESQUISA DE MERCADO</small><h1>Canais da pesquisa</h1><p>Abra um cartão para conferir os destaques. Views/h é a média desde a publicação.</p></header><main>'''+(''.join(content) or '<p>Nenhum canal nesta amostra. Consulte o resumo para cobertura e limitações.</p>')+'</main></html>'

def theme_review(rows):
    if not rows:return ''
    regions={'pt':'BR','en':'US','de':'DE','fr':'FR','es':'MX'}; items=[]
    for row in rows:
        theme=as_text(row.get('theme')); language=as_text(row.get('language')); fmt=esc(row.get('format'))
        if not theme:continue
        link='https://trends.google.com/trends/explore?'+urlencode({'gprop':'youtube','geo':regions.get(language,''),'q':theme})
        items.append(f'<article><h3>{esc(theme)} · {esc(language)} / {fmt}</h3><p>{esc(row.get("decision"))}: {esc(row.get("reason"))}</p><p>Testes não verificados: {esc(row.get("unverified")) or "consultar o relatório"}</p><a rel="noreferrer" href="{url(link)}">Conferir no Google Trends ↗</a></article>')
    return '<section><h2>Decisão e verificações por tema</h2><p>O link abre a Pesquisa do YouTube no Google Trends. Não é evidência de alta.</p>'+''.join(items)+'</section>'

def export_run(run_dir,data):
    root=Path(run_dir); root.mkdir(parents=True,exist_ok=True); m=re.search(r'\d{4}-\d{2}-\d{2}',root.name); stamp=m.group() if m else date.today().isoformat()
    history(root.parent,data.get('channels',[]),root); result=[]
    for prefix,(key,schema) in SCHEMAS.items():
        pairs=[field.split(':') for field in schema.split()]; path=root/f'{prefix}_{stamp}.csv';result.append(path)
        with path.open('w',newline='',encoding='utf-8-sig') as f:
            writer=csv.writer(f); writer.writerow([pt for pt,en in pairs]+['detalhes_adicionais']); known={en for pt,en in pairs}
            for row in data.get(key,[]):
                extra={k:v for k,v in row.items() if k not in known};writer.writerow([cell(row.get(en)) for pt,en in pairs]+[cell(extra) if extra else ''])
    h=root/f'cards_{stamp}.html'; page=cards(data.get('channels',[]),data.get('videos',[])); h.write_text(page.removesuffix('</html>')+theme_review(data.get('rank',[]))+'</html>',encoding='utf-8'); result.append(h)
    s=root/'resumo.md'; s.write_text(as_text(data.get('summary')),encoding='utf-8'); result.append(s)
    return [{'name':p.name,'path':str(p.resolve())} for p in result]
