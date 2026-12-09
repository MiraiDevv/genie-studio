"""Genie Studio: uma pesquisa em segundo plano por perfil, histórico privado e downloads."""
import json
import os
import re
import threading
import time
import uuid
from contextvars import copy_context
from datetime import datetime,timezone
from pathlib import Path
from typing import Literal

from fastapi import APIRouter,HTTPException,Request as HTTPRequest
from fastapi.responses import FileResponse
from filelock import FileLock,Timeout
from pydantic import BaseModel,Field

if __package__: from .collector import Failure,key_for
else: from collector import Failure,key_for

from hermes_constants import get_hermes_home
from hermes_cli.config import save_env_value_secure

DATA_ROOT=get_hermes_home().resolve()/'plugin-data'/'genie-studio'
REGISTRY=DATA_ROOT/'niche-research'
DEFAULT_FOLDER=DATA_ROOT/'workspace'/'pesquisas'
router=APIRouter(prefix='/niche-research'); _mutex=threading.RLock()

def catalog():
    if __package__: from .research_runner import catalog as impl
    else: from research_runner import catalog as impl
    return impl()

def run_job(request,progress):
    if __package__: from .research_runner import run_job as impl
    else: from research_runner import run_job as impl
    return impl(request,progress)

class Request(BaseModel):
    reasoning_effort:Literal['none','low','medium','high','xhigh','max']|None=None
    provider:str=Field(min_length=1,max_length=160); model:str=Field(min_length=1,max_length=300)
    folder:str=Field(min_length=1,max_length=1000); mode:Literal['A','B']; topic:str=Field(default='',max_length=500)
    format:Literal['shorts','longos','ambos']; languages:list[Literal['pt','en','es','de','fr']]=Field(min_length=1,max_length=5)
    priority:str=Field(min_length=1,max_length=500); categories:list[str]=Field(default_factory=lambda:['27','28','24','22','25','26','19','20'],max_length=8)

def now():return datetime.now(timezone.utc).isoformat()
def _save(job):
    with _mutex:
        path=REGISTRY/(job['id']+'.json'); tmp=path.with_suffix('.tmp');tmp.write_text(json.dumps(job,ensure_ascii=False),encoding='utf-8')
        for attempt in range(8):
            try: os.replace(tmp,path);break
            except PermissionError:
                if attempt==7:raise
                time.sleep(.015*(attempt+1))

def _read(jid):
    with _mutex:return json.loads((REGISTRY/(jid+'.json')).read_text(encoding='utf-8'))

def _get(jid):
    if not re.fullmatch('[a-f0-9]{32}',jid):raise HTTPException(404,'Pesquisa não encontrada.')
    try:job=_read(jid)
    except (OSError,ValueError):raise HTTPException(404,'Pesquisa não encontrada.') from None
    if job['status'] in ('running','queued'):
        try:
            with FileLock(str(REGISTRY/'active.lock'),timeout=0):
                job=_read(jid)
                if job['status'] in ('running','queued'):
                    job.update(status='partial',message='Pesquisa interrompida ao fechar o Hermes. Reinicie com os mesmos parâmetros e pasta para reaproveitar as buscas salvas.');_save(job)
        except Timeout:pass
    return job

def _last_jobs():
    if not REGISTRY.is_dir(): return []
    paths=sorted(REGISTRY.glob('*.json'),key=lambda x:x.stat().st_mtime,reverse=True); jobs=[]
    for p in paths[:100]:
        try: jobs.append(_get(p.stem))
        except HTTPException:continue
    return jobs

def _key_present(folder):
    try: return bool(key_for(Path(folder)))
    except (Failure,OSError,UnicodeError): return False

@router.post('/youtube-key')
async def save_youtube_key(request:HTTPRequest):
    # Parse without automatic validation errors that could echo the secret.
    body=bytearray()
    try:
        async for chunk in request.stream():
            if len(body)+len(chunk)>1024: raise ValueError()
            body.extend(chunk)
        payload=json.loads(body)
        key=payload.get('key') if isinstance(payload,dict) else None
        if not isinstance(key,str) or not re.fullmatch(r'[A-Za-z0-9_-]{20,128}',key.strip()): raise ValueError()
    except (ValueError,UnicodeError):
        raise HTTPException(422,'Informe uma chave de API do YouTube válida.') from None
    try:
        save_env_value_secure('GENIE_STUDIO_YOUTUBE_API_KEY', key.strip())
    except Exception:
        raise HTTPException(500,'Não foi possível salvar a chave no perfil.') from None
    return {'key_configured':True}

@router.get('/options')
def options():
    jobs=_last_jobs();folder=jobs[0]['folder'] if jobs else str(DEFAULT_FOLDER)
    try: models=catalog()
    except Exception:models=dict(providers=[],default_provider='',default_model='',catalog_error='Catálogo indisponível. Informe o provedor e o ID do modelo configurados no Hermes.')
    from agent.reasoning_effort import codex_supported_efforts
    codex_models=next((p['models'] for p in models.get('providers',[]) if p['id']=='openai-codex'),[])
    return {**models,'scoped_model_worker':True,'youtube_key_write':True,'codex_reasoning':{m:codex_supported_efforts(m) for m in codex_models},'default_folder':folder,'key_configured':_key_present(folder)}

@router.get('/jobs')
def list_jobs():return {'jobs':[{k:j.get(k) for k in ('id','status','message','folder','provider','model','created_at','mode','topic','format','languages')} for j in _last_jobs()]}

@router.get('/jobs/{jid}')
def get_job(jid:str):return _get(jid)

def _file(job,record):
    p=Path(record['path']).resolve(); root=Path(job['run_dir']).resolve()
    if not (p.parent==root and p.name==record['name'] and p.suffix.lower() in {'.csv','.md','.html'} and p.is_file()):raise HTTPException(404,'Relatório não disponível.')
    return p

@router.get('/jobs/{jid}/files/{index}')
def download(jid:str,index:int):
    j=_get(jid)
    if not 0<=index<len(j['files']):raise HTTPException(404,'Arquivo não encontrado.')
    p=_file(j,j['files'][index]);return FileResponse(p,filename=p.name,media_type='application/octet-stream',headers={'X-Content-Type-Options':'nosniff'})

@router.post('/jobs',status_code=202)
def launch(req:Request):
    d=req.model_dump()
    if d['reasoning_effort'] is not None and d['provider']!='openai-codex':
        raise HTTPException(422,'O ajuste de raciocínio está disponível apenas no OpenAI Codex.')
    if any(d[k].strip()!=d[k] or not d[k].isprintable() for k in ('provider','model')):
        raise HTTPException(422,'Use o ID exato do provedor e do modelo, sem espaços nas extremidades.')
    d.update((k,v.strip()) for k,v in list(d.items()) if isinstance(v,str) and k not in ('provider','model'))
    if not all(d[k] for k in ('provider','model','priority')) or (d['mode']=='B' and not d['topic']):raise HTTPException(422,'Informe o modelo, o provedor e as opções da pesquisa.')
    if (not d['categories'] and d['mode']=='A') or set(d['categories'])-set('27 28 24 22 25 26 19 20'.split()) or len(set(d['languages']))!=len(d['languages']):raise HTTPException(422,'Confira categorias e idiomas.')
    folder=Path(d['folder']).expanduser()
    if not folder.is_absolute() or str(folder).startswith(('\\\\','//')) or '..' in folder.parts:raise HTTPException(422,'Escolha uma pasta local com caminho absoluto.')
    folder=folder.resolve();allowed=DEFAULT_FOLDER.resolve()
    if not allowed.is_relative_to(DATA_ROOT.resolve()) or not folder.is_relative_to(allowed):
        raise HTTPException(422,'Use a pasta de pesquisas do Genie Studio ou uma subpasta dela.')
    if not _key_present(folder):
        raise HTTPException(409,'Configure primeiro a chave do YouTube no Genie Studio.')
    d['folder']=str(folder);REGISTRY.mkdir(parents=True,exist_ok=True)
    lease=FileLock(str(REGISTRY/'active.lock'),thread_local=False)
    try:lease.acquire(timeout=0)
    except Timeout:raise HTTPException(409,'Já há uma pesquisa em andamento neste perfil.') from None
    try:
        # A lease acquired here proves there is no older worker running.
        for f in REGISTRY.glob('*.json'):
            try:old=json.loads(f.read_text(encoding='utf-8'))
            except (ValueError,OSError):continue
            if old.get('status') in ('queued','running'):
                old.update(status='partial',message='Execução anterior interrompida; o cache permanece na pasta escolhida.');_save(old)
        folder.mkdir(parents=True,exist_ok=True); stamp=datetime.now();base='PESQUISA_NICHO_'+stamp.strftime('%Y-%m-%d'); dest=folder/base;jid=uuid.uuid4().hex
        if dest.exists():dest=folder/(base+'_'+stamp.strftime('%H%M%S')+'_'+jid[:6]);
        dest.mkdir(exist_ok=False);d['run_dir']=str(dest)
        job=dict(**d,id=jid,created_at=now(),status='queued',message='Aguardando o teste de configuração.',result='',files=[]);_save(job)
        def work():
            def update(msg):job.update(status='running',message=str(msg)[:1000]);_save(job)
            try:
                update('Verificando a configuração da pesquisa.');r=run_job(d,update)
                if r.get('status') not in ('partial','done','error'):raise ValueError('status')
                files=[]
                for record in r.get('files',[]):
                    p=_file(job,record);files.append({'name':p.name,'path':str(p)})
                job.update(status=r['status'],message=str(r.get('message','')),result=str(r.get('result','')),files=files)
            except Exception:job.update(status='error',message='A pesquisa não terminou. Confira provedor, modelo, chave e permissões da pasta. Os dados já salvos foram preservados.')
            finally:
                try:job['finished_at']=now();_save(job)
                finally:lease.release()
        # Hermes binds the profile and access to its credentials to this request.
        # Pass that context to this worker only; never copy secrets into os.environ.
        threading.Thread(target=copy_context().run,args=(work,),daemon=True,name='genie-niche-research').start()
        return {'id':jid,'status':'queued'}
    except OSError:
        lease.release();raise HTTPException(400,'Não foi possível gravar na pasta escolhida.') from None
    except Exception:
        lease.release();raise
