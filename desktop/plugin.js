/**
 * Genie Studio — Plugin Nativo do Hermes Desktop
 *
 * Central de produção audiovisual integrada diretamente ao Hermes:
 * - Abas: Ideias, Moldes, Upload, Engajamento, Painel e Laboratório
 * - CRUD multi-canais de Moldes + Catálogo de Estilos de Edição (com prévias 9:16 animadas e customizáveis)
 * - Base do backend e importação opcional de uma pasta escolhida no Desktop
 * - Disparo de 1 clique direto para o chat do Hermes (host.newChat + host.composer)
 */

import {
  Codicon,
  host,
  KEYBINDS_AREA,
  PALETTE_AREA,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  STATUSBAR_AREAS,
  Tip,
  useValue,
  writeClipboardText
} from '@hermes/plugin-sdk'
import { createElement as h, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'

// === Niche Finder • Pesquisa: início ===
const NR_LANG = [['en','Inglês'],['pt','Português'],['es','Espanhol'],['de','Alemão'],['fr','Francês']]
const NR_CAT = [['27','Educação'],['28','Ciência e tecnologia'],['24','Entretenimento'],['22','Pessoas e blogs'],['25','Notícias'],['26','Como fazer'],['19','Viagens'],['20','Games']]
const NR_PRIO = ['Menos idiomas','Menos categorias','Shorts primeiro','Longos primeiro','Continuar no dia seguinte']
const NR_MANUAL = '__manual__'
const NR_EFFORT = {none:'Desativado',low:'Baixo',medium:'Médio',high:'Alto',xhigh:'Muito alto',max:'Máximo'}
const nrField = (label,node)=>h('label',null,h('span',{className:'gs-label'},label),node)
const nrSelect = (label,value,pairs,change)=>nrField(label,h('select',{'aria-label':label,className:'gs-select',value,onChange:e=>change(e.target.value)},pairs.map(([id,text])=>h('option',{key:id,value:id},text))))
const nrInput = (label,value,change,props={})=>nrField(label,h('input',{'aria-label':label,className:'gs-input',value,onChange:e=>change(e.target.value),...props}))
const nrGrid = (...items)=>h('div',{style:{display:'grid',gap:12,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 230px),1fr))'}},...items)
const nrCard = (title,...children)=>h('section',{className:'gs-card',style:{display:'grid',gap:10,padding:13,minWidth:0}},h('h2',{className:'gs-sec-title'},title),...children)
const nrButton=(text,click,props={})=>h('button',{type:'button',className:'gs-btn',onClick:click,...props},text)
function NrOrdered({title,choices,selected,change}) {
  const labels=Object.fromEntries(choices)
  const move=(i,d)=>{const ids=selected.slice(); [ids[i],ids[i+d]]=[ids[i+d],ids[i]]; change(ids)}
  const arrow=(label,txt,disabled,click)=>nrButton(txt,click,{'aria-label':label,title:label,disabled,className:'gs-btn gs-btn-icon'})
  return h('fieldset',{style:{minWidth:0,border:'1px solid var(--gs-border)',borderRadius:8,padding:12}},h('legend',{className:'gs-label'},title),
    [...selected,...choices.map(([id])=>id).filter(id=>!selected.includes(id))].map(id=>{
      const i=selected.indexOf(id), name=labels[id]
      return h('div',{key:id,className:'gs-row',style:{justifyContent:'space-between',minHeight:31}},
        h('label',null,h('input',{type:'checkbox','aria-label':'Incluir '+name,checked:i>=0,onChange:()=>change(i>=0?selected.filter(x=>x!==id):[...selected,id])}),` ${i>=0?(i+1)+'. ':''}${name}`),
        i>=0 && h('div',{className:'gs-row'},arrow('Priorizar '+name,'↑',i===0,()=>move(i,-1)),arrow('Adiar '+name,'↓',i===selected.length-1,()=>move(i,1))))
    }))
}
const NR_STATUS={queued:'Na fila',running:'Em andamento',done:'Concluída',partial:'Parcial',error:'Falhou'}
const nrActive=j=>j?.status==='queued' || j?.status==='running'
const nrStatus=s=>NR_STATUS[s] || 'Estado desconhecido'
const nrTitle=j=>j.topic || 'Descoberta de nichos'
const nrError=e=>String(e?.message || e || 'Resposta indisponível.').slice(0,650)
// The desktop REST bridge accepts JSON only. These exports already exist in the
// chosen local folder. Never open arbitrary schemes or a file outside this run.
function nrLocalReport(dir,file){
  const norm=x=>typeof x==='string'?x.replaceAll('\\','/'):''
  const root=norm(dir), name=file?.name, p=norm(file?.path)
  return /^(?:[a-z]:\/|\/(?!\/))/i.test(root) && !root.split('/').includes('..') &&
    typeof name==='string' && /^[\w.-]+\.(csv|md|html)$/i.test(name) && p===root+'/'+name
}
function useNrJobs(revision){
  const [rows,setRows]=useState(null), [err,setErr]=useState(''), [retry,setRetry]=useState(0)
  useEffect(()=>{
    let current=true,cancel;setErr('')
    async function load(){
      try{const data=await pluginCtx.rest('/niche-research/jobs');if(!current)return
        if(!Array.isArray(data?.jobs))throw Error('Histórico inválido.')
        setRows(data.jobs); if(data.jobs.some(nrActive))cancel=pluginCtx.setTimeout(load,4000)
      }catch(e){if(current)setErr(nrError(e))}
    }
    load();return ()=>{current=false;cancel?.()}
  },[revision,retry]);return {rows,err,refresh:()=>setRetry(n=>n+1)}
}
function NrJobDetail({id,back,finished}){
  const [job,setJob]=useState(null), [err,setErr]=useState(''), [retry,setRetry]=useState(0), [openErr,setOpenErr]=useState('')
  useEffect(()=>{
    let current=true,cancel;setErr('')
    async function load(){
      try{const data=await pluginCtx.rest('/niche-research/jobs/'+encodeURIComponent(id));if(!current)return
        if(!data || data.id!==id)throw Error('Resposta da pesquisa inválida.')
        setJob(data);if(nrActive(data))cancel=pluginCtx.setTimeout(load,2000);else finished()
      }catch(e){if(current)setErr(nrError(e))}
    }
    load();return ()=>{current=false;cancel?.()}
  },[id,retry,finished]);
  async function open(file){setOpenErr('');try{if(!await pluginCtx.os?.openExternal?.(file.path))throw Error()}catch{setOpenErr('Não foi possível abrir o arquivo. Abra o caminho indicado na máquina que executou a pesquisa.')}}
  return nrCard('Resultado da pesquisa',nrButton('Voltar ao formulário',back),
    err && h('p',{role:'alert'},'Não foi possível consultar a pesquisa: ',err,' ',nrButton('Tentar consulta novamente',()=>setRetry(n=>n+1))),
    !job && !err && h('p',{role:'status'},'Consultando pesquisa…'),job && h(Fragment,null,
      h('h3',null,nrTitle(job)),h('p',{role:'status'},h('strong',null,nrStatus(job.status)),job.message?' · '+job.message:''),
      h('p',null,[job.provider,job.model,job.format,(job.languages || []).join(' → ')].filter(Boolean).join(' · ')),
      job.result && h('div',{style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}},job.result),
      job.run_dir && h('p',null,'Pasta da execução: ',h('code',null,job.run_dir)),
      !!job.files?.length && h('ul',null,job.files.map(f=>h('li',{key:f.name,style:{marginBottom:7}},nrButton('Abrir '+f.name,()=>open(f),{disabled:!nrLocalReport(job.run_dir,f)}),' ',h('code',null,f.path)))),
      !nrActive(job) && !job.files?.length && h('p',null,'Nenhum arquivo exportado nesta execução.'),
      openErr && h('p',{role:'alert'},openErr)))
}
function NrYouTubeKey({available,onSaved}) {
  const input=useRef(null), posting=useRef(false)
  const [busy,setBusy]=useState(false), [notice,setNotice]=useState(''), [failed,setFailed]=useState(false)
  async function save(){
    if(posting.current)return
    const key=input.current.value.trim()
    input.current.value=''
    setFailed(true)
    if(!key){setNotice('Digite a nova chave.');return}
    posting.current=true;setBusy(true);setNotice('')
    try{
      const result=await pluginCtx.rest('/niche-research/youtube-key',{method:'POST',body:{key}})
      if(result?.key_configured!==true)throw Error()
      onSaved();setFailed(false);setNotice('Chave salva. A validade será testada ao iniciar a pesquisa.')
    }catch{setNotice('Não foi possível salvar a chave. Confira o valor e tente novamente.')}
    finally{posting.current=false;setBusy(false)}
  }
  return nrCard('Chave da API do YouTube',available ? h('div',null,
    nrGrid(nrField('Chave da API do YouTube',h('input',{ref:input,type:'password',className:'gs-input','aria-label':'Chave da API do YouTube',autoComplete:'new-password',spellCheck:false,maxLength:128,disabled:busy,placeholder:'Cole uma chave nova',onKeyDown:e=>{if(e.key==='Enter'){e.preventDefault();save()}}})),
      nrButton(busy?'Salvando…':'Salvar chave',save,{disabled:busy})),
    notice && h('p',{role:failed?'alert':'status'},notice)) :
    h('p',null,'Para salvar uma chave por aqui, atualize o gateway e recarregue esta aba.'))
}
function NicheResearchPane() {
  const [options,setOptions]=useState(null), [loadKey,setLoadKey]=useState(0), [optionsError,setOptionsError]=useState('')
  const [form,setForm]=useState({provider:'',model:'',folder:'',mode:'A',topic:'',format:'shorts',languages:NR_LANG.map(x=>x[0]),categories:NR_CAT.map(x=>x[0]),priority:NR_PRIO[0]})
  const [manualProvider,setManualProvider]=useState(false), [manualModel,setManualModel]=useState(false)
  const [effort,setEffort]=useState('')
  const [confirmed,setConfirmed]=useState(false), [busy,setBusy]=useState(false), [error,setError]=useState(''), [job,setJob]=useState(null)
  const [revision,setRevision]=useState(0), refresh=useCallback(()=>setRevision(n=>n+1),[])
  const history=useNrJobs(revision), active=history.rows?.some(nrActive)
  const posting=useRef(false)
  const update=(key,value)=>setForm(f=>({...f,[key]:value}))
  useEffect(()=>{
    let active=true; setOptionsError('')
    pluginCtx.rest('/niche-research/options').then(o=>{
      if (!active) return
      if (o?.scoped_model_worker!==true) {
        setOptions(null); setOptionsError('O gateway ainda usa a versão anterior do Niche Finder. No PowerShell, execute hermes gateway restart quando não houver tarefas em andamento. Depois, clique em Tentar novamente. Fechar só a janela não reinicia o serviço.'); return
      }
      const providers=o.providers || [], provider=o.default_provider || providers[0]?.id || '', models=providers.find(p=>p.id===provider)?.models || [], model=o.default_model || models[0] || ''
      setManualProvider(!providers.some(p=>p.id===provider)); setManualModel(!models.includes(model)); setOptions(o)
      setForm(f=>({...f,provider,model,folder:o.default_folder || ''}))
    }).catch(e=>{if(active)setOptionsError(String(e.message || e))})
    return ()=>{active=false}
  },[loadKey])
  const providers=options?.providers || [], models=providers.find(p=>p.id===form.provider)?.models || []
  const effortLevels=form.provider==='openai-codex' && options?.codex_reasoning
    ? (Object.hasOwn(options.codex_reasoning,form.model)?options.codex_reasoning[form.model]:['low','medium','high','xhigh']) : []
  const selectedEffort=effortLevels.includes(effort)?effort:''
  function chooseProvider(id){
    setEffort('')
    const manual=id===NR_MANUAL, list=providers.find(p=>p.id===id)?.models || []
    setManualProvider(manual); setManualModel(!list.length);setForm(f=>({...f,provider:manual?'':id,model:list[0] || ''}))
  }
  const catalogPairs=ids=>[...ids.map(id=>[id,id]),[NR_MANUAL,'Informar outro ID…']]
  const factor={shorts:1,longos:2,ambos:3}[form.format]*form.languages.length
  const min=factor*(form.mode==='A'?form.categories.length:5), max=form.mode==='A'?min:factor*7
  const exactIds=[form.provider,form.model].every(id=>id.trim()===id && !/\p{Cc}/u.test(id))
  const valid=options?.key_configured===true && exactIds && !active && confirmed && [form.provider,form.model,form.folder,form.priority].every(x=>x.trim()) && form.languages.length && (form.mode==='A'?form.categories.length:form.topic.trim())
  async function launch(event){
    event.preventDefault(); if(!valid || posting.current)return
    posting.current=true;setBusy(true);setError('')
    try {
      const body={...form,folder:form.folder.trim(),topic:form.mode==='B'?form.topic.trim():'',categories:form.mode==='A'?form.categories:[],priority:form.priority.trim()}
      if(selectedEffort)body.reasoning_effort=selectedEffort
      const created=await pluginCtx.rest('/niche-research/jobs',{method:'POST',body}); if(!created?.id)throw Error('Resposta sem identificador da pesquisa.')
      setJob(created.id);refresh();setConfirmed(false)
    } catch(e){setError(String(e.message || e))} finally {posting.current=false;setBusy(false)}
  }
  return h('section',{className:'gs-research',style:{display:'grid',gap:16,minWidth:0,overflowWrap:'anywhere'}},
    h('header',null,h('h1',null,'Niche Finder • Pesquisa'),h('p',{className:'gs-sec-sub'},'Descubra temas para canais sem aparecer ou investigue um nicho específico com dados públicos do YouTube. Um sinal da amostra não garante desempenho. Ao transformar um tema em ideia, procure uma tensão sustentada pelos fatos.')),
    optionsError && h('div',{role:'alert'},'Não foi possível carregar as opções: ',optionsError,' ',nrButton('Tentar novamente',()=>setLoadKey(k=>k+1))),
    job ? h(NrJobDetail,{key:job,id:job,finished:refresh,back:()=>setJob(null)}) : !options ? !optionsError && h('p',null,'Carregando catálogo…') : h('form',{onSubmit:launch,style:{display:'grid',gap:16}},
      h(NrYouTubeKey,{available:options.youtube_key_write===true,onSaved:()=>setOptions(o=>({...o,key_configured:true,profile_key_saved:true}))}),
      nrCard('Modelo e destino',options.catalog_error && h('p',null,options.catalog_error),
        h('p',{className:'gs-sec-sub'},'O provedor e o modelo valem só para esta pesquisa. Se o modelo de texto que você usa não estiver na lista, escolha “Informar outro ID…”. Não alteramos o chat nem substituímos sua escolha por outro modelo.'),
        !exactIds && h('p',{role:'alert'},'Confira os IDs: remova espaços nas extremidades ou caracteres de controle.'),
        nrGrid(nrSelect('Provedor',manualProvider?NR_MANUAL:form.provider,catalogPairs(providers.map(p=>p.id)),chooseProvider),
          nrSelect('Modelo',manualModel?NR_MANUAL:form.model,catalogPairs(models),id=>{setEffort('');setManualModel(id===NR_MANUAL);update('model',id===NR_MANUAL?'':id)})),
        (manualProvider || manualModel) && nrGrid(manualProvider && nrInput('ID do provedor',form.provider,v=>update('provider',v),{required:true,maxLength:160}),manualModel && nrInput('ID do modelo',form.model,v=>update('model',v),{required:true,maxLength:300})),
        nrSelect('Nível de raciocínio',selectedEffort,[['','Padrão do modelo'],...effortLevels.filter(id=>Object.hasOwn(NR_EFFORT,id)).map(id=>[id,NR_EFFORT[id]])],setEffort),
        h('p',{className:'gs-sec-sub'},!options.codex_reasoning?'Reinicie o gateway para habilitar a seleção.':form.provider!=='openai-codex'?'A seleção explícita está disponível no OpenAI Codex. Outros provedores usam o padrão do modelo.':'Vale só para esta pesquisa. Níveis mais altos podem aumentar o tempo e o custo.'),
        nrInput('Pasta de resultados',form.folder,v=>{update('folder',v);setConfirmed(false)},{required:true,placeholder:'Pasta de resultados no backend',maxLength:1000})),
      nrCard('Escopo da pesquisa',nrGrid(nrSelect('Modo',form.mode,[['A','A · Descobrir nichos em alta'],['B','B · Pesquisar um nicho específico']],v=>update('mode',v)),nrSelect('Formato',form.format,[['shorts','Shorts'],['longos','Vídeos longos'],['ambos','Shorts e longos']],v=>update('format',v))),
        form.mode==='B' && nrInput('Nicho específico',form.topic,v=>update('topic',v),{required:true,maxLength:500,placeholder:'Ex.: restauração de objetos antigos'}),
        h('p',{className:'gs-sec-sub'},'Marque o que entra e use as setas para ordenar. O primeiro idioma será usado no piloto.'),
        nrGrid(h(NrOrdered,{title:'Idiomas por prioridade',choices:NR_LANG,selected:form.languages,change:v=>update('languages',v)}),form.mode==='A' && h(NrOrdered,{title:'Categorias por prioridade',choices:NR_CAT,selected:form.categories,change:v=>update('categories',v)})),
        !form.languages.length && h('p',null,'Selecione pelo menos um idioma.'),form.mode==='A' && !form.categories.length && h('p',null,'Selecione pelo menos uma categoria.')),
      nrCard('Cota e checklist',h('p',{'aria-live':'polite'},h('strong',null,`${min===max?min:min+' a '+max} buscas estimadas para descoberta. `),max>70?'Pode ultrapassar a reserva de 70. ':'', 'Referência por projeto/dia: 100 buscas, sendo 70 para descobrir e 30 para validar e aprofundar. Não é saldo medido; confira a cota do projeto no Google Cloud.'),
        nrSelect('Prioridade se exceder a cota',form.priority,NR_PRIO.map(p=>[p,p]),v=>update('priority',v)),
        h('p',null,options.key_configured?'Chave do YouTube detectada; a validade será testada ao iniciar.':'Chave do YouTube não detectada. Use o campo acima para salvar uma chave antes de iniciar.'),
        h('ul',null,h('li',null,'Projeto Google com a YouTube Data API v3 ativada e chave restrita a essa API.'),h('li',null,'Python 3 com acesso a googleapis.com e permissão para gravar na pasta escolhida.'),h('li',null,'O início autoriza o teste da chave, o consumo de cota do projeto e o uso do modelo escolhido, que pode ter custo.')),
        h('label',null,h('input',{'aria-label':'Confirmo o checklist',type:'checkbox',checked:confirmed,onChange:e=>setConfirmed(e.target.checked)}),' Conferi os requisitos e autorizo esta pesquisa.'),
        active && h('p',{role:'status'},'Há uma pesquisa em andamento. Consulte o histórico abaixo.'),
        h('div',null,h('button',{type:'submit',className:'gs-btn gs-btn-primary',disabled:!valid || busy},busy?'Iniciando…':'Iniciar pesquisa')))),
    error && !job && h('p',{role:'alert'},'Não foi possível iniciar: ',error),
    nrCard('Histórico de pesquisas',nrButton('Atualizar histórico',history.refresh),
      history.err && h('p',{role:'alert'},'Não foi possível atualizar o histórico: ',history.err),
      !history.rows && !history.err && h('p',null,'Carregando histórico…'),
      history.rows?.length===0 && !history.err && h('p',null,'Nenhuma pesquisa neste perfil.'),
      !!history.rows?.length && h('ul',{style:{maxHeight:260,overflow:'auto'}},history.rows.map(r=>h('li',{key:r.id,style:{marginBottom:8}},nrButton(nrTitle(r),()=>{setError('');setJob(r.id)},{'aria-label':'Consultar '+nrTitle(r)}),' · ',[nrStatus(r.status),r.created_at && new Date(r.created_at).toLocaleString('pt-BR'),r.provider,r.model].filter(Boolean).join(' · '))))))
}
// === Niche Finder • Pesquisa: fim ===

const ID = 'genie-studio'
const ROUTE_PATH = `/${ID}`
const STYLE_EL_ID = 'hermes-genie-studio-css'
const STORAGE_KEY = `${ID}-ui-v1`

let pluginCtx = null

// ── Tema e CSS isolado (plugins em disco não são varridos pelo Tailwind) ─────

const STUDIO_CSS = `
.gs-root{
  --gs-bg:#0e0f12;
  --gs-titlebar-bg:#0d1117;
  --gs-surface:#14161b;
  --gs-surface-2:#1b1e26;
  --gs-surface-hover:rgba(255,255,255,0.06);
  --gs-border:rgba(255,255,255,0.075);
  --gs-border-strong:rgba(255,255,255,0.14);
  --gs-text:#eef0f4;
  --gs-text-2:#9aa0ae;
  --gs-text-3:#6e7482;
  --gs-accent:#4a84fe;
  --gs-accent-ink:#ffffff;
  --gs-accent-soft:rgba(74,132,254,0.14);
  --gs-accent-border:rgba(74,132,254,0.38);
  --gs-active-bg:rgba(255,255,255,0.08);
  --gs-brand:#22c55e;
  --gs-low:#22c55e;
  --gs-mid:#f59e0b;
  --gs-high:#f43f5e;
  --gs-info:#38bdf8;
  --gs-purple:#a855f7;
  --gs-shadow:0 8px 24px rgba(0,0,0,0.48);
  --gs-ease-out:cubic-bezier(0.23,1,0.32,1);
  --gs-titlebar-h:48px;
  --gs-win-controls-inset:max(152px,calc(100vw - env(titlebar-area-width,100vw) + 14px));
  display:flex;flex-direction:column;height:100%;width:100%;min-height:0;
  background:var(--gs-bg);color:var(--gs-text);
  font-family:'Segoe UI Variable Text','Segoe UI',-apple-system,BlinkMacSystemFont,sans-serif;
  font-size:12.5px;line-height:1.4;overflow:hidden;container:gs-studio / inline-size;
  -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
}
.gs-root[data-theme="light"]{
  --gs-bg:#f7f7f5;
  --gs-titlebar-bg:#f2f2ef;
  --gs-surface:#ffffff;
  --gs-surface-2:#f0f0ed;
  --gs-surface-hover:#e8e8e3;
  --gs-border:rgba(15,15,20,0.09);
  --gs-border-strong:rgba(15,15,20,0.17);
  --gs-text:#111114;
  --gs-text-2:#52525b;
  --gs-text-3:#686872;
  --gs-accent:#111114;
  --gs-accent-ink:#ffffff;
  --gs-accent-soft:rgba(17,17,20,0.07);
  --gs-accent-border:rgba(17,17,20,0.18);
  --gs-active-bg:rgba(17,17,20,0.08);
  --gs-brand:#16a34a;
  --gs-low:#16a34a;
  --gs-mid:#d97706;
  --gs-high:#e11d48;
  --gs-info:#0284c7;
  --gs-shadow:0 8px 22px rgba(0,0,0,0.08);
}
.gs-root[data-theme="hermes"]{
  --gs-bg:#0e0f12;
  --gs-titlebar-bg:#0d1117;
  --gs-surface:#13151a;
  --gs-surface-2:#1a1d24;
  --gs-surface-hover:rgba(255,255,255,0.06);
  --gs-border:rgba(255,255,255,0.07);
  --gs-border-strong:rgba(255,255,255,0.13);
  --gs-text:var(--ui-text-primary,#eef0f4);
  --gs-text-2:var(--ui-text-secondary,#969ca8);
  --gs-text-3:var(--ui-text-tertiary,#6b7280);
  --gs-accent:var(--ui-accent,#4a84fe);
  --gs-accent-ink:#ffffff;
  --gs-accent-soft:color-mix(in srgb,var(--gs-accent) 14%,transparent);
  --gs-accent-border:color-mix(in srgb,var(--gs-accent) 36%,transparent);
  --gs-active-bg:rgba(255,255,255,0.08);
  --gs-shadow:0 8px 24px rgba(0,0,0,0.45);
}
.gs-root *,.gs-root *::before,.gs-root *::after{box-sizing:border-box}
.gs-root ::-webkit-scrollbar{width:6px;height:6px}
.gs-root ::-webkit-scrollbar-track{background:transparent}
.gs-root ::-webkit-scrollbar-thumb{background:var(--gs-border-strong);border-radius:99px}
.gs-root ::-webkit-scrollbar-thumb:hover{background:var(--gs-text-3)}

/* Faixa 1 — Integrada à barra de título nativa do Hermes (48px exatos, alinhada aos botões — ❐ ×) */
.gs-topbar{
  position:relative;z-index:6;flex-shrink:0;height:var(--gs-titlebar-h);
  border-bottom:1px solid var(--gs-border);background:var(--gs-titlebar-bg);
  -webkit-app-region:drag;
}
.gs-topbar :is(button,summary,select,input,a,.gs-tools,.gs-theme-picker){-webkit-app-region:no-drag}
.gs-topbar-inner{
  width:100%;height:100%;display:flex;align-items:stretch;
  gap:4px;padding-inline-start:12px;
  padding-inline-end:var(--gs-win-controls-inset);
}
.gs-wordmark{
  display:inline-flex;align-items:center;gap:6px;white-space:nowrap;flex-shrink:0;
  font-size:12px;font-weight:620;letter-spacing:-.015em;color:var(--gs-text-2);user-select:none;
  padding-inline-end:10px;margin-inline-end:4px;position:relative;
}
.gs-wordmark::after{
  content:'';position:absolute;right:0;top:15px;bottom:15px;width:1px;background:var(--gs-border);
}
.gs-wordmark-mark{
  display:inline-grid;place-items:center;width:18px;height:18px;border-radius:4px;
  color:var(--gs-text-2);background:transparent;
}
.gs-nav{display:flex;align-items:stretch;gap:2px;min-width:0;height:100%}
.gs-nav-btn{
  position:relative;display:inline-flex;align-items:center;justify-content:center;gap:5px;
  height:100%;padding:0 10px;border:0;background:transparent;
  color:var(--gs-text-2);font:inherit;font-size:12px;font-weight:500;cursor:pointer;
  white-space:nowrap;transition:color 140ms ease;
}
.gs-nav-btn:hover{color:var(--gs-text)}
.gs-nav-btn[data-active="true"]{color:var(--gs-text);font-weight:600}
.gs-nav-btn[data-active="true"]::after{
  content:'';position:absolute;left:0;right:0;bottom:-1px;height:2px;
  background:var(--gs-accent);
}
.gs-nav-count{
  font-size:10px;font-weight:650;padding:1px 5px;border-radius:99px;
  background:var(--gs-surface-2);color:var(--gs-text-2);border:1px solid var(--gs-border);
}

/* Faixa 2 — Sub-barra contextual estilo Kanban (100% abaixo dos botões de janela) */
.gs-subbar{
  flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:10px;
  min-height:40px;padding:6px 18px;
  background:var(--gs-bg);border-bottom:1px solid var(--gs-border);
}
.gs-subbar-left{display:flex;align-items:center;gap:8px;min-width:0}
.gs-subbar-title{
  display:inline-flex;align-items:center;gap:7px;margin:0;
  font-size:13.5px;font-weight:680;letter-spacing:-.02em;color:var(--gs-text);white-space:nowrap;
}
.gs-subbar-molde{
  display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:99px;
  background:var(--gs-surface);border:1px solid var(--gs-border);
  font-size:11px;color:var(--gs-text-2);white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis;
}
.gs-topbar-right{
  display:flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0;flex-shrink:0;
}
.gs-tools{position:relative;display:flex;flex-shrink:0;height:100%}
.gs-tools > summary{height:100%;list-style:none}
.gs-tools > summary::-webkit-details-marker{display:none}
.gs-tools[open] > summary{color:var(--gs-text)}
.gs-tools-menu{
  position:absolute;top:calc(100% + 4px);inset-inline-start:0;z-index:30;width:206px;
  padding:4px;background:var(--gs-surface);border:1px solid var(--gs-border-strong);
  border-radius:9px;box-shadow:var(--gs-shadow);transform-origin:top left;
}
.gs-tool-option{
  display:flex;align-items:center;gap:8px;width:100%;min-height:30px;padding:4px 9px;text-align:left;
  border:0;border-radius:6px;background:transparent;color:var(--gs-text-2);font:inherit;font-size:12px;
  cursor:pointer;transition:background 120ms ease,color 120ms ease;
}
.gs-tool-option:hover,.gs-tool-option[aria-current]{color:var(--gs-text);background:var(--gs-surface-2)}
.gs-tool-option[aria-current]{font-weight:600}
.gs-theme-picker{position:relative;display:inline-flex;align-items:center;flex:none;color:var(--gs-text-2)}
.gs-theme-picker > span{position:absolute;inset-inline-start:7px;display:grid;place-items:center;pointer-events:none}
.gs-theme-picker select{
  max-width:100%;height:26px;padding:0 7px 0 23px;border-radius:6px;border:1px solid var(--gs-border);
  background:var(--gs-surface);color:var(--gs-text);font:inherit;font-size:11px;font-weight:550;cursor:pointer;
  transition:border-color 140ms ease,background 140ms ease;
}
.gs-theme-picker select:hover{border-color:var(--gs-border-strong);background:var(--gs-surface-2)}
.gs-root:not([data-theme="light"]) .gs-theme-picker select{color-scheme:dark}
.gs-subbar .gs-connect{height:26px;min-height:26px;max-width:168px;padding:0 9px;border-radius:6px;font-size:11px;min-width:0}
.gs-subbar .gs-connect,.gs-queue .gs-btn,.gs-upload-dialog .gs-btn{transition:background 140ms ease,border-color 140ms ease,color 140ms ease}
.gs-connect-copy{overflow:hidden;text-overflow:ellipsis}
.gs-root :is(button,summary,select,input,textarea):focus-visible{outline:2px solid var(--gs-info);outline-offset:1px}
@container gs-studio (max-width: 720px){
  .gs-wordmark{display:none}
  .gs-subbar{padding:6px 12px}
  .gs-subbar-molde{display:none}
}
@container gs-studio (max-width: 520px){
  .gs-topbar-inner{padding-inline-start:6px}
  .gs-nav-btn{font-size:11px;padding:0 6px;gap:3px}.gs-tools-caret{display:none}
  .gs-tools-menu{inset-inline-start:auto;inset-inline-end:0;transform-origin:top right}
  .gs-subbar .gs-connect{width:26px;justify-content:center;padding:0}.gs-connect-copy{display:none}
}
.gs-pill-btn{
  display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;
  border-radius:99px;border:1px solid var(--gs-border);background:var(--gs-surface);
  color:var(--gs-text-2);font-size:11px;font-weight:550;cursor:pointer;
  transition:border-color 140ms ease,color 140ms ease,background 140ms ease;white-space:nowrap;
}
.gs-pill-btn:hover{border-color:var(--gs-border-strong);color:var(--gs-text);background:var(--gs-surface-2)}
.gs-pill-btn[data-connected="true"]{color:var(--gs-text);border-color:rgba(34,197,94,0.32)}
.gs-dot{width:6px;height:6px;border-radius:99px;display:inline-block;flex-shrink:0}
.gs-dot-green{background:var(--gs-low)}
.gs-dot-amber{background:var(--gs-mid)}
.gs-dot-rose{background:var(--gs-high)}
.gs-dot-muted{background:var(--gs-text-3)}

/* Main Scroll Body */
.gs-scroll{
  flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;
  padding:14px 18px 36px;scrollbar-gutter:stable;
}
.gs-container{max-width:1220px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.gs-lab-record{white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto;font:inherit;line-height:1.5;margin:0;color:var(--gs-text-2)}
.gs-lab{display:grid;gap:12px;min-width:0}
.gs-lab h1,.gs-lab h2,.gs-lab h3,.gs-lab p{margin:0}
.gs-lab h1{font-size:18px;letter-spacing:-.025em}
.gs-lab h2{font-size:13.5px}.gs-lab h3{font-size:12px}
.gs-lab-head,.gs-lab-actions,.gs-lab-select{display:flex;gap:7px;align-items:center;flex-wrap:wrap}
.gs-lab-head{justify-content:space-between}
.gs-lab-actions label{display:inline-flex;align-items:center;gap:5px}
.gs-lab-select>label{flex:1 1 180px;min-width:0}
.gs-lab-panel{display:grid;gap:10px;min-width:0;padding:12px 14px;border:1px solid var(--gs-border);border-radius:10px;background:var(--gs-surface)}
.gs-lab-fold>summary{cursor:pointer;font-weight:650;padding:2px 0;font-size:12.5px}
.gs-lab-fold[open]>summary{margin-bottom:8px}
.gs-lab-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.gs-lab-stack{display:grid;gap:10px;min-width:0}
.gs-lab-field{display:grid;gap:3px;min-width:0;color:var(--gs-text-2);font-size:11px}
.gs-lab-field :is(input,select,textarea){width:100%;border:1px solid var(--gs-border-strong);border-radius:7px;background:var(--gs-bg);color:var(--gs-text);font:inherit;font-size:12px;padding:6px 8px}
.gs-lab-field textarea{min-height:54px;resize:vertical;font-size:12px}
.gs-lab-field textarea:focus-visible,.gs-lab-field :is(input,select):focus-visible,.gs-lab button:focus-visible,.gs-lab summary:focus-visible{outline:2px solid var(--gs-info);outline-offset:1px}
.gs-lab-note{color:var(--gs-text-2);font-size:11px}.gs-lab-err{color:var(--gs-high)}

.gs-lab-chartline{display:grid;grid-template-columns:minmax(90px,.7fr) minmax(55px,2fr) minmax(84px,1fr);gap:7px;align-items:center;min-width:0;padding:3px 0;font-variant-numeric:tabular-nums}
.gs-lab-track{height:7px;background:var(--gs-surface-2);border-radius:3px;overflow:hidden}
.gs-lab-bar{height:100%;background:var(--gs-brand)}.gs-lab-bar[data-key="videos_sugeridos"]{background:var(--gs-info)}
.gs-lab-figure{margin:0;display:grid;gap:5px}.gs-lab-warning{color:var(--gs-mid);font-size:10.5px}
.gs-lab-preview{max-height:180px;max-width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:7px}
.gs-lab-detail{white-space:pre-wrap;overflow-wrap:anywhere}.gs-lab-help{margin:0;padding-left:18px}
@media(max-width:760px){.gs-lab-grid{grid-template-columns:1fr}.gs-lab-chartline{grid-template-columns:minmax(75px,.7fr) minmax(32px,1fr) minmax(76px,.8fr)}}

/* Section Headers */
.gs-sec-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.gs-sec-title-wrap{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.gs-sec-title{margin:0;font-size:16px;font-weight:720;letter-spacing:-0.02em;color:var(--gs-text)}
.gs-sec-sub{font-size:11.5px;color:var(--gs-text-3);font-weight:500}
.gs-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.gs-research h1{margin:0 0 3px;font-size:17px;font-weight:720;letter-spacing:-0.02em}

/* Buttons & Inputs */
.gs-btn{
  display:inline-flex;align-items:center;justify-content:center;gap:5px;
  height:28px;padding:0 10px;border-radius:7px;border:1px solid var(--gs-border);
  background:var(--gs-surface);color:var(--gs-text);font-size:11.5px;font-weight:580;
  cursor:pointer;white-space:nowrap;
  transition:background 140ms ease,border-color 140ms ease,color 140ms ease,transform 140ms var(--gs-ease-out),opacity 140ms ease;
}
.gs-btn:hover{background:var(--gs-surface-2);border-color:var(--gs-border-strong)}
.gs-btn:active{transform:scale(0.97)}
.gs-btn:disabled{opacity:.45;cursor:not-allowed;transform:none}
.gs-btn-primary{
  background:var(--gs-accent);color:var(--gs-accent-ink);border-color:var(--gs-accent);font-weight:640;
}
.gs-btn-primary:hover{opacity:.9;background:var(--gs-accent);border-color:var(--gs-accent)}
.gs-btn-accent-soft{
  background:var(--gs-accent-soft);color:var(--gs-text);border-color:var(--gs-accent-border);font-weight:600;
}
.gs-btn-accent-soft:hover{background:color-mix(in srgb,var(--gs-accent) 22%,transparent);border-color:var(--gs-accent)}
.gs-btn-green{
  background:rgba(34,197,94,0.12);color:#4ade80;border-color:rgba(34,197,94,0.32);
}
.gs-root[data-theme="light"] .gs-btn-green{background:#dcfce7;color:#15803d;border-color:#86efac}
.gs-btn-green:hover{background:rgba(34,197,94,0.2);border-color:rgba(34,197,94,0.5)}
.gs-btn-danger{
  background:rgba(244,63,94,0.1);color:#fb7185;border-color:rgba(244,63,94,0.26);
}
.gs-btn-danger:hover{background:rgba(244,63,94,0.17);border-color:rgba(244,63,94,0.45)}
.gs-btn-sm{height:24px;padding:0 8px;font-size:11px;border-radius:6px}
.gs-btn-icon{width:24px;height:24px;padding:0;border-radius:6px}

.gs-input,.gs-textarea,.gs-select{
  width:100%;border-radius:7px;border:1px solid var(--gs-border);
  background:var(--gs-bg);color:var(--gs-text);font:inherit;font-size:12px;
  padding:5px 9px;outline:none;transition:border-color 140ms ease;
}
.gs-input:focus,.gs-textarea:focus,.gs-select:focus{border-color:var(--gs-border-strong)}
.gs-textarea{min-height:72px;resize:vertical;line-height:1.45}
.gs-label{display:block;font-size:11px;font-weight:620;color:var(--gs-text-2);margin-bottom:4px;letter-spacing:.01em}

/* Sync Banner */
.gs-sync-banner{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding:9px 12px;border-radius:9px;border:1px dashed var(--gs-border-strong);
  background:var(--gs-surface);
}
.gs-sync-banner-copy{display:flex;align-items:center;gap:8px;min-width:0;font-size:11.5px;color:var(--gs-text-2)}
.gs-sync-banner strong{color:var(--gs-text)}

/* Moldes Grid */
.gs-moldes-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(185px,1fr));
  gap:10px;
}
.gs-molde-card{
  position:relative;display:flex;flex-direction:column;justify-content:space-between;gap:8px;
  min-height:86px;padding:11px 12px;border-radius:10px;text-align:left;
  background:var(--gs-surface);border:1px solid var(--gs-border);
  cursor:pointer;transition:border-color 140ms ease,background 140ms ease,transform 140ms var(--gs-ease-out);
}
.gs-molde-card:hover{background:var(--gs-surface-2);border-color:var(--gs-border-strong);transform:translateY(-1px)}
.gs-molde-card[data-active="true"]{
  border-color:var(--gs-accent);box-shadow:0 0 0 1px var(--gs-accent);background:var(--gs-surface-2);
}
.gs-molde-top{display:flex;align-items:flex-start;justify-content:space-between;gap:6px}
.gs-molde-emoji{
  width:28px;height:28px;border-radius:7px;display:flex;align-items:center;justify-content:center;
  font-size:16px;background:var(--gs-surface-2);border:1px solid var(--gs-border);flex-shrink:0;
}
.gs-molde-actions{display:flex;gap:3px;opacity:0;transition:opacity 120ms ease}
.gs-molde-card:hover .gs-molde-actions,.gs-molde-card[data-active="true"] .gs-molde-actions{opacity:1}
.gs-molde-name{font-size:13px;font-weight:680;color:var(--gs-text);letter-spacing:-0.01em;margin:0}
.gs-molde-meta{font-size:11px;color:var(--gs-text-3);display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:2px}
.gs-molde-add{
  display:flex;align-items:center;justify-content:center;gap:6px;min-height:86px;
  border-radius:10px;border:1px dashed var(--gs-border-strong);
  background:transparent;color:var(--gs-text-2);font-size:12px;font-weight:600;
  cursor:pointer;transition:border-color 140ms ease,color 140ms ease,background 140ms ease;
}
.gs-molde-add:hover{border-color:var(--gs-text);color:var(--gs-text);background:var(--gs-surface)}

/* Quick Launch Panel */
.gs-launcher{
  display:grid;grid-template-columns:minmax(0,1.6fr) minmax(240px,1fr);gap:12px;
  padding:12px 14px;border-radius:10px;background:var(--gs-surface);
  border:1px solid var(--gs-border);
}
@media(max-width:860px){.gs-launcher{grid-template-columns:1fr}}
.gs-launcher-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.gs-launcher-badge{
  display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:99px;
  font-size:11px;font-weight:600;background:var(--gs-surface-2);color:var(--gs-text-2);
  border:1px solid var(--gs-border);
}
.gs-seg{
  display:inline-flex;padding:2px;border-radius:7px;background:var(--gs-bg);
  border:1px solid var(--gs-border);gap:2px;
}
.gs-seg-btn{
  border:0;background:transparent;color:var(--gs-text-2);font-size:11px;font-weight:600;
  padding:4px 8px;border-radius:5px;cursor:pointer;transition:background 130ms ease,color 130ms ease;
}
.gs-seg-btn[data-active="true"]{background:var(--gs-surface-2);color:var(--gs-text)}
.gs-skill-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.gs-chip{
  display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:99px;
  font-size:10.5px;font-weight:600;background:var(--gs-surface-2);color:var(--gs-text-2);
  border:1px solid var(--gs-border);
}
.gs-chip-btn{cursor:pointer;transition:background 130ms ease,border-color 130ms ease,color 130ms ease}
.gs-chip-btn:hover{border-color:var(--gs-border-strong);color:var(--gs-text)}
.gs-chip-btn[data-active="true"]{
  background:rgba(34,197,94,0.14);color:#4ade80;border-color:rgba(34,197,94,0.4);
}
.gs-root[data-theme="light"] .gs-chip-btn[data-active="true"]{background:#dcfce7;color:#15803d;border-color:#86efac}

/* Estilos de Edição (9:16 cards) */
.gs-tier-group{display:flex;flex-direction:column;gap:9px}
.gs-tier-label{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:680;color:var(--gs-text)}
.gs-tier-count{color:var(--gs-text-3);font-weight:600}
.gs-styles-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(148px,1fr));
  gap:10px;
}
.gs-style-card{
  position:relative;display:flex;flex-direction:column;padding:0;overflow:hidden;
  border-radius:10px;background:var(--gs-surface);border:1px solid var(--gs-border);
  text-align:left;cursor:pointer;transition:transform 150ms var(--gs-ease-out),border-color 150ms ease,box-shadow 150ms ease;
}
.gs-style-card:hover{transform:translateY(-2px);border-color:var(--gs-border-strong);box-shadow:var(--gs-shadow)}
.gs-style-card[data-active="true"]{border-color:var(--gs-low);box-shadow:0 0 0 1px var(--gs-low)}
.gs-poster{position:relative;width:100%;aspect-ratio:9/14;overflow:hidden;background:#15151a}
.gs-poster svg,.gs-poster img{display:block;width:100%;height:100%;object-fit:cover}
.gs-tier-pill{
  position:absolute;top:7px;left:7px;z-index:2;
  display:inline-flex;align-items:center;gap:4px;
  padding:3px 7px;border-radius:99px;font-size:10px;font-weight:700;
  background:rgba(10,10,14,0.82);backdrop-filter:blur(6px);
  border:1px solid rgba(255,255,255,0.12);color:#e4e4e7;
}
.gs-tier-pill[data-tier="low"]{color:#4ade80}
.gs-tier-pill[data-tier="mid"]{color:#fbbf24}
.gs-tier-pill[data-tier="high"]{color:#fb7185}
.gs-in-use-badge{
  position:absolute;bottom:7px;left:7px;z-index:2;
  padding:2px 6px;border-radius:5px;font-size:10px;font-weight:750;
  background:var(--gs-low);color:#052e16;
}
.gs-style-foot{padding:8px 9px;display:flex;flex-direction:column;gap:1px}
.gs-style-name{font-size:11.5px;font-weight:680;color:var(--gs-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gs-style-tag{font-size:10.5px;color:var(--gs-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* Motion preview animations on hover / playing */
.gs-style-card:hover .gs-m-float,.gs-playing .gs-m-float{
  transform-box:fill-box;transform-origin:center;animation:gs-float 2.8s ease-in-out infinite;
}
.gs-style-card:hover .gs-m-spin,.gs-playing .gs-m-spin{
  transform-box:fill-box;transform-origin:center;animation:gs-spin 9s linear infinite;
}
.gs-style-card:hover .gs-m-pulse,.gs-playing .gs-m-pulse{
  transform-box:fill-box;transform-origin:center;animation:gs-pulse 2.2s ease-in-out infinite;
}
.gs-style-card:hover .gs-m-slide,.gs-playing .gs-m-slide{
  transform-box:fill-box;transform-origin:center;animation:gs-slide 2.6s ease-in-out infinite;
}
@keyframes gs-float{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-5px) scale(1.03)}}
@keyframes gs-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes gs-pulse{0%,100%{opacity:.55;transform:scale(.97)}50%{opacity:1;transform:scale(1.04)}}
@keyframes gs-slide{0%,100%{transform:translateX(0)}50%{transform:translateX(5px)}}
@media(prefers-reduced-motion:reduce){
  .gs-style-card:hover .gs-m-float,.gs-playing .gs-m-float,
  .gs-style-card:hover .gs-m-spin,.gs-playing .gs-m-spin,
  .gs-style-card:hover .gs-m-pulse,.gs-playing .gs-m-pulse,
  .gs-style-card:hover .gs-m-slide,.gs-playing .gs-m-slide{animation:none}
  .gs-btn:active{transform:none}
}

/* Cards, KPIs, Ideias, Upload Pipeline, Engajamento */
.gs-card{
  background:var(--gs-surface);border:1px solid var(--gs-border);border-radius:10px;
  padding:12px 14px;display:flex;flex-direction:column;gap:8px;
}
.gs-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.gs-kpi{
  background:var(--gs-surface);border:1px solid var(--gs-border);border-radius:10px;
  padding:11px 13px;display:flex;flex-direction:column;gap:3px;
}
.gs-kpi-label{font-size:11px;color:var(--gs-text-3);font-weight:600}
.gs-kpi-val{font-size:19px;font-weight:780;letter-spacing:-0.025em;color:var(--gs-text);font-variant-numeric:tabular-nums}
.gs-kpi-sub{font-size:11px;color:var(--gs-text-2)}

.gs-ideas-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px}
.gs-badge{
  display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:99px;
  font-size:10.5px;font-weight:680;background:var(--gs-surface-2);color:var(--gs-text-2);
  border:1px solid var(--gs-border);
}
.gs-badge-green{background:rgba(34,197,94,0.13);color:#4ade80;border-color:rgba(34,197,94,0.28)}
.gs-badge-amber{background:rgba(245,158,11,0.13);color:#fbbf24;border-color:rgba(245,158,11,0.28)}
.gs-badge-rose{background:rgba(244,63,94,0.13);color:#fb7185;border-color:rgba(244,63,94,0.28)}
.gs-badge-blue{background:rgba(56,189,248,0.13);color:#38bdf8;border-color:rgba(56,189,248,0.28)}
.gs-root[data-theme="light"] .gs-badge-green{background:#dcfce7;color:#15803d}
.gs-root[data-theme="light"] .gs-badge-amber{background:#fef3c7;color:#b45309}
.gs-root[data-theme="light"] .gs-badge-rose{background:#ffe4e6;color:#be123c}
.gs-root[data-theme="light"] .gs-badge-blue{background:#e0f2fe;color:#0369a1}

/* Mesa de produção */
.gs-scroll[data-section="upload"]{padding:14px 18px 36px}
.gs-queue{width:100%;max-width:980px;margin:0 auto;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:15px}
.gs-queue h1,.gs-queue h2,.gs-queue p,.gs-upload-dialog h2,.gs-upload-dialog p{margin:0}
.gs-queue-title{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:10px 18px}
.gs-queue-title h1{font-size:clamp(18px,2.2cqw,23px);font-weight:700;letter-spacing:-.03em;line-height:1.2;margin:2px 0 4px}
.gs-eyebrow{font:650 9.5px/1.3 ui-monospace,Consolas,monospace;letter-spacing:.12em;text-transform:uppercase;color:var(--gs-text-2)}
.gs-queue-title p,.gs-queue-hint,.gs-upload-dialog p{color:var(--gs-text-2);font-size:12px}
.gs-queue .gs-queue-add{min-height:30px;padding-inline:12px;gap:6px}
.gs-queue-bar{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 12px;border-bottom:1px solid var(--gs-border);padding-bottom:10px}
.gs-queue-segments{display:flex;align-items:center;gap:2px;max-width:100%;padding:3px;background:var(--gs-surface);border:1px solid var(--gs-border);border-radius:8px}
.gs-queue-segment{
  min-height:28px;display:inline-flex;align-items:center;justify-content:center;gap:5px;white-space:nowrap;
  border:1px solid transparent;border-radius:6px;background:none;color:var(--gs-text-2);font:inherit;font-size:11.5px;font-weight:580;padding:0 9px;cursor:pointer;
}
.gs-queue-segment:hover{color:var(--gs-text)}
.gs-queue-segment[aria-pressed="true"]{border-color:var(--gs-border-strong);background:var(--gs-surface-hover);color:var(--gs-text)}
.gs-queue-n{color:var(--gs-text-2);font:600 10.5px ui-monospace,Consolas,monospace}
.gs-queue-search{display:flex;position:relative;align-items:center;min-width:150px;max-width:240px;flex:1}
.gs-queue-search > span{position:absolute;left:8px;color:var(--gs-text-2);pointer-events:none;display:grid}
.gs-queue-search input{padding-left:28px;min-height:28px}
.gs-queue-content{display:grid;gap:10px;min-width:0}
.gs-queue-hint{font-size:11.5px}
.gs-queue-focus{background:var(--gs-surface);border:1px solid var(--gs-border-strong);border-radius:10px;padding:12px 14px;display:grid;gap:10px}
.gs-queue-focus-head{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px}
.gs-queue-focus-body{display:grid;grid-template-columns:minmax(112px,156px) minmax(0,1fr);gap:12px;align-items:center}
.gs-queue-focus-body h2{font-size:clamp(14px,1.7cqw,18px);letter-spacing:-.02em;line-height:1.25;overflow-wrap:anywhere}
.gs-queue-thumb{
  display:grid;place-items:center;position:relative;overflow:hidden;width:100%;aspect-ratio:16/9;
  background:var(--gs-surface-2);color:var(--gs-text-2);border:1px solid var(--gs-border-strong);border-radius:7px;
}
.gs-queue-thumb-placeholder{display:grid;justify-items:center;gap:3px;font-size:10px;line-height:1.1}
.gs-queue-thumb-placeholder small{font-size:inherit}
.gs-queue-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.gs-queue-meta{min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;color:var(--gs-text-2);font-size:11.5px;overflow-wrap:anywhere}
.gs-queue-focus .gs-queue-meta{margin-top:4px}
.gs-queue-status{display:inline-flex;align-items:center;gap:5px;color:var(--gs-text);font-size:11.5px;font-weight:620;min-width:0}
.gs-queue-status i{width:6px;height:6px;border-radius:100%;background:var(--gs-info);flex-shrink:0}
.gs-queue-status[data-stage="ready"] i,.gs-queue-status[data-stage="published"] i{background:var(--gs-low)}
.gs-queue-progress{display:grid;gap:5px;min-width:0}
.gs-queue-progress-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;color:var(--gs-text-2);font-size:11.5px}
.gs-queue-pct{color:var(--gs-text);font-size:12.5px;font-weight:670;font-variant-numeric:tabular-nums;white-space:nowrap}
.gs-queue-meter{width:100%;height:4px;overflow:hidden;border-radius:9px;background:var(--gs-surface-hover)}
.gs-queue-meter > span{height:100%;display:block;border-radius:inherit;background:var(--gs-accent);transition:width 180ms var(--gs-ease-out)}
.gs-queue-list{display:grid;list-style:none;padding:0;margin:0;min-width:0}
.gs-queue-list li{border-bottom:1px solid var(--gs-border);min-width:0}
.gs-queue-row{
  display:grid;width:100%;grid-template-columns:clamp(64px,10cqw,108px) minmax(0,1fr) auto auto;align-items:center;gap:10px;
  padding:8px 6px;border:0;border-radius:7px;background:none;text-align:left;color:var(--gs-text);font:inherit;cursor:pointer;
}
.gs-queue-row:hover{background:var(--gs-surface)}
.gs-queue-row-copy{min-width:0;display:grid;gap:3px}
.gs-queue-row-copy > strong{font-size:12.5px;line-height:1.3;overflow-wrap:anywhere}
.gs-queue-row > .gs-queue-pct{min-width:38px;text-align:right}
.gs-queue-arrow{color:var(--gs-text-2);display:grid}
.gs-queue-empty{padding:20px 14px;background:var(--gs-surface);border:1px dashed var(--gs-border-strong);border-radius:9px;display:grid;justify-items:start;gap:6px}
.gs-queue-empty h2{font-size:14px}.gs-queue-empty p{color:var(--gs-text-2)}
.gs-upload-dialog{
  --gs-dialog-gutter:16px;position:fixed;inset:0;margin:auto;width:min(520px,calc(100% - 2 * var(--gs-dialog-gutter)));
  max-height:calc(100dvh - 64px);overflow:auto;padding:0;border-radius:12px;
  border:1px solid var(--gs-border-strong);background:var(--gs-surface);color:var(--gs-text);box-shadow:var(--gs-shadow);
}
.gs-upload-dialog::backdrop{background:rgba(0,0,0,.68)}
.gs-upload-dialog-inner{padding:16px;display:grid;gap:12px;min-width:0}
.gs-upload-dialog-head,.gs-upload-dialog-foot{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.gs-upload-dialog-head h2{font-size:17px;letter-spacing:-.025em;line-height:1.2;margin:2px 0;overflow-wrap:anywhere}
.gs-upload-dialog-foot{align-items:center;flex-wrap:wrap;padding-top:10px;border-top:1px solid var(--gs-border)}
.gs-upload-dialog-foot .gs-row{flex-wrap:wrap}
.gs-upload-dialog-foot .gs-btn{min-height:28px}
.gs-upload-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
.gs-upload-field{display:grid;align-content:start;gap:4px;min-width:0}
.gs-upload-field[data-wide="true"]{grid-column:1/-1}
.gs-upload-field small{color:var(--gs-text-2)}
.gs-upload-notes{white-space:pre-wrap;overflow-wrap:anywhere;max-height:110px;overflow:auto}
.gs-checklist{list-style:none;display:grid;gap:3px;margin:0;padding:0}
.gs-checklist label{
  min-height:34px;display:grid;grid-template-columns:22px minmax(0,1fr) auto;align-items:center;gap:7px;padding:4px 8px;
  background:var(--gs-bg);border:1px solid var(--gs-border);border-radius:6px;color:var(--gs-text);cursor:pointer;overflow-wrap:anywhere;
}
.gs-checklist label:hover{background:var(--gs-surface-2)}
.gs-checklist label > span:first-of-type{grid-column:2;grid-row:1}
.gs-checklist-display,.gs-checklist input{grid-area:1/1;justify-self:center}
.gs-checklist input{width:16px;height:16px;margin:0;opacity:0;cursor:pointer}
.gs-checklist-display{display:grid;place-items:center;width:16px;height:16px;border:1px solid var(--gs-border-strong);border-radius:50%}
.gs-checklist input:checked + .gs-checklist-display{color:var(--gs-accent-ink);background:var(--gs-accent);border-color:var(--gs-accent)}
.gs-checklist input:focus-visible + .gs-checklist-display{outline:2px solid var(--gs-info);outline-offset:2px}
.gs-checklist small{color:var(--gs-text-2);font-size:10.5px}
.gs-upload-confirm{display:grid;gap:8px;border:1px solid var(--gs-border-strong);padding:9px;border-radius:7px}
@container gs-studio (max-width:510px){
  .gs-queue{gap:12px}.gs-queue-bar{gap:8px}.gs-queue-segments{width:100%;min-width:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}
  .gs-queue-segment{padding:2px;gap:3px;min-height:34px;min-width:0;font-size:11px;white-space:normal;line-height:1.12}
  .gs-queue-search{max-width:none;flex-basis:100%}
  .gs-queue-focus{padding:10px}.gs-queue-focus-body{grid-template-columns:72px minmax(0,1fr);gap:8px}
  .gs-queue-row{padding-inline:3px;gap:6px;grid-template-columns:60px minmax(0,1fr) auto auto}
  .gs-queue-row-copy > strong{font-size:12px}.gs-queue-row > .gs-queue-pct{min-width:30px;font-size:11.5px}
  .gs-queue-thumb-placeholder small{display:none}
}
@media(max-width:520px){.gs-upload-fields{grid-template-columns:minmax(0,1fr)}.gs-upload-dialog-inner{padding:12px}.gs-upload-dialog{--gs-dialog-gutter:10px}}
@media(prefers-reduced-motion:reduce){.gs-queue-meter > span{transition:none}}
.gs-check-row{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--gs-text-2);cursor:pointer}
.gs-check-row input{accent-color:var(--gs-low);cursor:pointer}
.gs-progress{height:4px;border-radius:99px;background:var(--gs-surface-2);overflow:hidden}
.gs-progress-fill{height:100%;border-radius:99px;background:var(--gs-low);transition:width 180ms var(--gs-ease-out)}

/* Analytics Bars */
.gs-bar-row{display:grid;grid-template-columns:110px minmax(0,1fr) 52px;align-items:center;gap:8px;font-size:11.5px}
.gs-bar-track{height:7px;border-radius:99px;background:var(--gs-surface-2);overflow:hidden}
.gs-bar-fill{height:100%;border-radius:99px;background:var(--gs-info)}
.gs-bar-fill-green{background:var(--gs-low)}
.gs-bar-fill-amber{background:var(--gs-mid)}
.gs-bar-fill-rose{background:var(--gs-high)}

/* Modal Backdrop & Box (com margem superior para não encostar nos botões do Hermes) */
.gs-modal-backdrop{
  position:fixed;inset:0;z-index:80;background:rgba(0,0,0,0.65);
  backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:46px 16px 20px;
}
.gs-modal{
  width:min(620px,100%);max-height:min(84vh,720px);overflow-y:auto;
  background:var(--gs-surface);border:1px solid var(--gs-border-strong);
  border-radius:12px;padding:16px 18px;box-shadow:var(--gs-shadow);
  display:flex;flex-direction:column;gap:12px;color:var(--gs-text);
}
.gs-modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.gs-modal-title{margin:0;font-size:15.5px;font-weight:720;letter-spacing:-0.02em}
.gs-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
@media(max-width:580px){.gs-form-grid{grid-template-columns:1fr}}
.gs-emoji-grid{display:flex;flex-wrap:wrap;gap:5px}
.gs-emoji-btn{
  width:28px;height:28px;border-radius:7px;border:1px solid var(--gs-border);
  background:var(--gs-bg);font-size:15px;cursor:pointer;display:flex;align-items:center;justify-content:center;
}
.gs-emoji-btn[data-active="true"]{border-color:var(--gs-accent);background:var(--gs-surface-2)}

.gs-inspect-layout{display:grid;grid-template-columns:170px minmax(0,1fr);gap:14px;align-items:start}
@media(max-width:600px){.gs-inspect-layout{grid-template-columns:1fr}}
.gs-spec-list{display:flex;flex-direction:column;gap:7px;margin:0}
.gs-spec-item{border-top:1px solid var(--gs-border);padding-top:6px}
.gs-spec-k{font-size:11px;font-weight:680;color:var(--gs-text);margin-bottom:2px}
.gs-spec-v{font-size:11.5px;color:var(--gs-text-2);margin:0}

.gs-divider{border:0;border-top:1px solid var(--gs-border);margin:2px 0}
.gs-muted{color:var(--gs-text-2)}
.gs-dim{color:var(--gs-text-3)}
.gs-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px}

/* Statusbar pill */
.gs-sb-pill{
  display:inline-flex;align-items:center;gap:5px;height:100%;padding:0 7px;
  border:0;background:transparent;color:var(--ui-text-tertiary);
  font-size:11px;font-weight:600;cursor:pointer;transition:color 140ms ease,background 140ms ease;
}
.gs-sb-pill:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}

/* YouTube Studio Auto-Sync Panel & Video Cards */
.gs-sync-panel{
  background:var(--gs-surface);border:1px solid rgba(34,197,94,0.32);border-radius:10px;
  padding:12px 14px;display:flex;flex-direction:column;gap:8px;
}
.gs-sync-panel[data-state="error"]{border-color:rgba(244,63,94,0.42)}
.gs-sync-log{
  max-height:130px;overflow-y:auto;padding:8px 10px;border-radius:7px;
  background:var(--gs-bg);border:1px solid var(--gs-border);
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:10.5px;line-height:1.45;
  color:var(--gs-text-2);white-space:pre-wrap;
}
.gs-vid-head{display:grid;grid-template-columns:168px minmax(0,1fr);gap:12px;align-items:start}
@media(max-width:720px){.gs-vid-head{grid-template-columns:1fr}}
.gs-vid-thumb{
  width:100%;aspect-ratio:16/9;border-radius:8px;overflow:hidden;
  background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;align-items:center;justify-content:center;color:var(--gs-text-3);font-size:11px;
}
.gs-vid-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.gs-traffic-table{width:100%;border-collapse:collapse;font-size:11.5px}
.gs-traffic-table th,.gs-traffic-table td{
  padding:5px 7px;border-bottom:1px solid var(--gs-border);text-align:right;font-variant-numeric:tabular-nums;
}
.gs-traffic-table th:first-child,.gs-traffic-table td:first-child{text-align:left}
.gs-traffic-table th{font-size:10.5px;color:var(--gs-text-3);font-weight:650}
.gs-desc-box{
  padding:8px 10px;border-radius:7px;background:var(--gs-bg);border:1px solid var(--gs-border);
  font-size:11.5px;color:var(--gs-text-2);white-space:pre-wrap;max-height:190px;overflow-y:auto;
}

/* Ideias Tab — Outlier Hunter Layout */
.gs-ideas-subbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.gs-subtabs{
  display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:8px;
  background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-subtab{
  border:0;background:transparent;color:var(--gs-text-2);font-size:11.5px;font-weight:580;
  padding:4px 10px;border-radius:6px;cursor:pointer;white-space:nowrap;
  transition:background 130ms ease,color 130ms ease;
}
.gs-subtab:hover{color:var(--gs-text)}
.gs-subtab[data-active="true"]{background:var(--gs-active-bg);color:var(--gs-text);font-weight:640;box-shadow:inset 0 0 0 1px var(--gs-border-strong)}
.gs-credit-pill{
  display:inline-flex;align-items:center;gap:7px;padding:4px 10px;border-radius:99px;
  background:var(--gs-surface);border:1px solid var(--gs-border);font-size:11px;color:var(--gs-text-2);
}
.gs-credit-bar{width:54px;height:4px;border-radius:99px;background:var(--gs-surface-2);overflow:hidden}
.gs-credit-fill{height:100%;background:var(--gs-text);border-radius:99px}

.gs-hunt-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.gs-pill-seg{
  display:inline-flex;align-items:center;padding:2px;border-radius:7px;
  background:var(--gs-surface);border:1px solid var(--gs-border);gap:2px;
}
.gs-pill-seg-btn{
  border:0;background:transparent;color:var(--gs-text-2);font-size:11px;font-weight:580;
  padding:4px 9px;border-radius:5px;cursor:pointer;white-space:nowrap;
  transition:background 130ms ease,color 130ms ease;
}
.gs-pill-seg-btn:hover{color:var(--gs-text)}
.gs-pill-seg-btn[data-active="true"]{
  background:var(--gs-active-bg);color:var(--gs-text);font-weight:650;
  box-shadow:inset 0 0 0 1px var(--gs-border-strong);
}
.gs-white-cta{
  display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 12px;border-radius:7px;
  border:1px solid var(--gs-accent);background:var(--gs-accent);color:var(--gs-accent-ink);
  font-size:11.5px;font-weight:660;cursor:pointer;white-space:nowrap;
  transition:opacity 140ms ease,transform 140ms var(--gs-ease-out);
}
.gs-white-cta:hover{opacity:.9}
.gs-white-cta:active{transform:scale(0.97)}
.gs-white-cta:disabled{opacity:.52;cursor:not-allowed;transform:none}
.gs-snapshot-select{
  height:28px;padding:0 10px;border-radius:7px;border:1px solid var(--gs-border-strong);
  background:var(--gs-surface-2);color:var(--gs-text);font-size:11.5px;font-weight:620;
  cursor:pointer;outline:none;max-width:260px;
}

.gs-channel-block{display:flex;flex-direction:column;gap:9px}
.gs-channel-head{display:flex;align-items:center;gap:9px}
.gs-ch-avatar{
  width:30px;height:30px;border-radius:99px;overflow:hidden;flex-shrink:0;
  background:var(--gs-surface-2);border:1px solid var(--gs-border-strong);
  display:flex;align-items:center;justify-content:center;font-weight:750;font-size:13px;color:var(--gs-text);
}
.gs-ch-avatar img{width:100%;height:100%;object-fit:cover;display:block}
.gs-ch-title-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.gs-ch-name{font-size:13.5px;font-weight:720;letter-spacing:-0.015em;color:var(--gs-text);text-decoration:none}
.gs-ch-name:hover{text-decoration:underline}
.gs-ch-meta{font-size:11px;color:var(--gs-text-3);margin-top:1px}
.gs-mult-pill{
  display:inline-flex;align-items:center;padding:1px 7px;border-radius:99px;
  font-size:10.5px;font-weight:750;font-variant-numeric:tabular-nums;
  background:var(--gs-surface-2);color:var(--gs-text);border:1px solid var(--gs-border-strong);
}
.gs-mult-pill[data-hot="true"]{
  background:var(--gs-accent-soft);color:var(--gs-text);border-color:var(--gs-accent-border);
}

.gs-carousel{
  display:flex;gap:10px;overflow-x:auto;padding-bottom:8px;
  scrollbar-width:thin;scrollbar-color:var(--gs-border-strong) transparent;
}
.gs-outlier-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(216px,1fr));gap:10px}
.gs-outlier-grid[data-short="true"]{grid-template-columns:repeat(auto-fill,minmax(170px,1fr))}
.gs-v-card{
  position:relative;flex:0 0 218px;display:flex;flex-direction:column;gap:6px;
  padding:8px;border-radius:10px;background:var(--gs-surface);border:1px solid var(--gs-border);
  transition:border-color 140ms ease,transform 140ms var(--gs-ease-out),background 140ms ease;
}
.gs-carousel .gs-v-card[data-short="true"]{flex:0 0 168px}
.gs-outlier-grid .gs-v-card{flex:initial;width:100%}
.gs-v-card:hover{border-color:var(--gs-border-strong);background:var(--gs-surface-2);transform:translateY(-1px)}
.gs-v-card-top{display:flex;align-items:center;justify-content:space-between;gap:5px}
.gs-v-card-metrics{display:flex;align-items:center;gap:5px;min-width:0;font-size:11px;color:var(--gs-text-2);font-weight:600}
.gs-v-menu-btn{
  width:22px;height:22px;border-radius:5px;border:0;background:transparent;color:var(--gs-text-2);
  display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;
}
.gs-v-menu-btn:hover{background:var(--gs-surface-hover);color:var(--gs-text)}
.gs-v-menu{
  position:absolute;top:32px;right:8px;z-index:20;min-width:184px;
  background:var(--gs-surface);border:1px solid var(--gs-border-strong);border-radius:9px;
  padding:4px;box-shadow:var(--gs-shadow);display:flex;flex-direction:column;gap:1px;
}
.gs-v-menu-item{
  border:0;background:transparent;color:var(--gs-text);font-size:11.5px;font-weight:550;
  text-align:left;padding:6px 8px;border-radius:6px;cursor:pointer;display:flex;align-items:center;gap:6px;
}
.gs-v-menu-item:hover{background:var(--gs-surface-2)}
.gs-v-thumb-wrap{
  position:relative;width:100%;aspect-ratio:16/9;border-radius:7px;overflow:hidden;
  background:#09090b;cursor:pointer;
}
.gs-v-thumb-wrap[data-short="true"]{aspect-ratio:9/14}
.gs-v-thumb-wrap img{width:100%;height:100%;object-fit:cover;display:block}
.gs-v-dur{
  position:absolute;right:5px;bottom:5px;padding:1px 5px;border-radius:4px;
  background:rgba(0,0,0,0.82);color:#fff;font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;
}
.gs-v-title{
  font-size:11.5px;font-weight:680;line-height:1.3;color:var(--gs-text);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
  min-height:30px;cursor:pointer;
}
.gs-v-foot{font-size:10.5px;color:var(--gs-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* Gap Content Tab */
.gs-gap-root{display:flex;flex-direction:column;gap:12px}
.gs-gap-banner{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding:9px 12px;border-radius:9px;background:var(--gs-surface);
  border:1px solid rgba(245,158,11,0.42);color:var(--gs-text);font-size:11.5px;
}
.gs-gap-search-card{
  display:flex;flex-direction:column;gap:9px;padding:12px 14px;border-radius:10px;
  background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-gap-form-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.gs-gap-input{
  flex:1 1 220px;height:30px;padding:0 10px;border-radius:7px;
  border:1px solid var(--gs-border-strong);background:var(--gs-bg);color:var(--gs-text);
  font-size:12px;outline:none;transition:border-color 140ms ease;
}
.gs-gap-input:focus{border-color:var(--gs-accent)}
.gs-gap-select{
  height:30px;padding:0 9px;border-radius:7px;border:1px solid var(--gs-border-strong);
  background:var(--gs-bg);color:var(--gs-text);font-size:11.5px;font-weight:600;
  cursor:pointer;outline:none;
}
.gs-gap-checks{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11.5px;color:var(--gs-text-2)}
.gs-gap-check{display:inline-flex;align-items:center;gap:5px;cursor:pointer;user-select:none}
.gs-gap-check input{accent-color:var(--gs-brand);cursor:pointer}
.gs-gap-sources{
  display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:9px;
  background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-gap-sources-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.gs-gap-source-pill{
  display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:99px;
  background:var(--gs-surface-2);border:1px solid var(--gs-border);
  font-size:11px;font-weight:600;color:var(--gs-text-2);
}
.gs-gap-source-pill[data-status="ok"]{border-color:rgba(34,197,94,0.38);color:var(--gs-text)}
.gs-gap-source-pill[data-status="running"]{border-color:rgba(56,189,248,0.42);color:var(--gs-text)}
.gs-gap-source-pill[data-status="fallback"]{border-color:rgba(245,158,11,0.42);color:var(--gs-text)}
.gs-gap-source-pill[data-status="error"]{border-color:rgba(244,63,94,0.42);color:var(--gs-high)}
.gs-gap-api-badge{
  padding:1px 5px;border-radius:99px;font-size:9.5px;font-weight:750;
  background:rgba(34,197,94,0.14);color:var(--gs-low);border:1px solid rgba(34,197,94,0.32);
}
.gs-gap-trend-meta{
  display:flex;align-items:center;gap:7px;flex-wrap:wrap;
  padding:6px 9px;border-radius:7px;background:var(--gs-bg);border:1px solid var(--gs-border);
  font-size:11px;color:var(--gs-text-2);
}
.gs-gap-trend-badge{
  display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:99px;
  font-size:10.5px;font-weight:720;background:var(--gs-surface-2);color:var(--gs-text);
  border:1px solid var(--gs-border-strong);
}
.gs-gap-trend-badge[data-dir="rising"]{background:rgba(34,197,94,0.14);color:var(--gs-low);border-color:rgba(34,197,94,0.38)}
.gs-gap-trend-badge[data-dir="stable"]{background:rgba(56,189,248,0.13);color:var(--gs-info);border-color:rgba(56,189,248,0.38)}
.gs-gap-trend-badge[data-dir="declining"]{background:rgba(244,63,94,0.13);color:var(--gs-high);border-color:rgba(244,63,94,0.38)}
.gs-gap-rss-grid{margin-top:8px;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px}
.gs-gap-rss-col{
  padding:8px 10px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:6px;
}
.gs-gap-rss-col strong{font-size:10.5px;color:var(--gs-text);text-transform:uppercase;letter-spacing:0.04em}
.gs-gap-rss-pills{display:flex;flex-wrap:wrap;gap:5px}
.gs-gap-rss-pill{
  display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:99px;
  border:1px solid var(--gs-border-strong);background:var(--gs-surface);color:var(--gs-text);
  font-size:11px;font-weight:580;cursor:pointer;transition:border-color 130ms ease,background 130ms ease;
}
.gs-gap-rss-pill:hover{border-color:var(--gs-accent);background:var(--gs-surface-2)}
.gs-gap-rss-pill[data-match="true"]{
  border-color:rgba(34,197,94,0.55);background:rgba(34,197,94,0.12);color:var(--gs-text);
}
.gs-gap-rss-traffic{font-size:10px;color:var(--gs-text-3);font-weight:600}
.gs-gap-progress-wrap{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--gs-text-2)}
.gs-gap-progress-track{flex:1;height:5px;border-radius:99px;background:var(--gs-surface-2);overflow:hidden}
.gs-gap-progress-fill{height:100%;border-radius:99px;background:var(--gs-brand);transition:width 220ms var(--gs-ease-out)}
.gs-gap-edu{
  padding:9px 12px;border-radius:9px;background:var(--gs-surface);border:1px solid var(--gs-border);
  font-size:11.5px;color:var(--gs-text-2);
}
.gs-gap-edu summary{
  cursor:pointer;font-weight:680;color:var(--gs-text);list-style:none;
  display:flex;align-items:center;justify-content:space-between;gap:8px;
}
.gs-gap-edu summary::-webkit-details-marker{display:none}
.gs-gap-edu-body{margin-top:8px;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px}
.gs-gap-edu-box{padding:8px 10px;border-radius:7px;background:var(--gs-bg);border:1px solid var(--gs-border)}
.gs-gap-edu-box strong{display:block;color:var(--gs-text);margin-bottom:2px;font-size:11.5px}
.gs-gap-history-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.gs-gap-hero{
  display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:11px;
  background:var(--gs-surface);border:1.5px solid var(--gs-brand);box-shadow:var(--gs-shadow);
}
.gs-gap-hero-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.gs-gap-hero-eyebrow{
  display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:780;
  text-transform:uppercase;letter-spacing:0.06em;color:var(--gs-brand);margin-bottom:4px;
}
.gs-gap-hero-title{margin:0;font-size:16.5px;font-weight:780;letter-spacing:-0.02em;color:var(--gs-text);line-height:1.25}
.gs-gap-score-box{
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  min-width:72px;padding:7px 11px;border-radius:10px;flex-shrink:0;
  background:var(--gs-surface-2);border:1px solid var(--gs-border-strong);
}
.gs-gap-score-num{font-size:22px;font-weight:850;line-height:1;font-variant-numeric:tabular-nums;color:var(--gs-brand)}
.gs-gap-score-lbl{font-size:9.5px;font-weight:700;color:var(--gs-text-3);margin-top:2px;text-transform:uppercase}
.gs-gap-badges{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:6px}
.gs-gap-badge{
  display:inline-flex;align-items:center;padding:2px 7px;border-radius:99px;
  font-size:10.5px;font-weight:680;background:var(--gs-surface-2);color:var(--gs-text);
  border:1px solid var(--gs-border-strong);
}
.gs-gap-badge[data-tone="longo"]{border-color:rgba(56,189,248,0.42);color:var(--gs-info)}
.gs-gap-badge[data-tone="short"]{border-color:rgba(168,85,247,0.42);color:var(--gs-purple)}
.gs-gap-badge[data-tone="ambos"]{border-color:rgba(34,197,94,0.42);color:var(--gs-low)}
.gs-gap-hero-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:9px}
.gs-gap-box{
  padding:9px 11px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:4px;
}
.gs-gap-box-title{font-size:10.5px;font-weight:760;text-transform:uppercase;letter-spacing:0.04em;color:var(--gs-text-2)}
.gs-gap-box-warn{border-color:rgba(244,63,94,0.32)}
.gs-gap-box-warn .gs-gap-box-title{color:var(--gs-high)}
.gs-gap-exec-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px}
.gs-gap-exec-item{
  padding:8px 10px;border-radius:8px;background:var(--gs-surface-2);border:1px solid var(--gs-border);
  font-size:11.5px;color:var(--gs-text);
}
.gs-gap-exec-item strong{display:block;font-size:10px;color:var(--gs-text-3);margin-bottom:2px;text-transform:uppercase}
.gs-gap-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.gs-gap-market-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.gs-gap-market-card{
  padding:11px 13px;border-radius:9px;background:var(--gs-surface);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:7px;
}
.gs-gap-market-card h3{margin:0;font-size:12.5px;font-weight:750;color:var(--gs-text)}
.gs-gap-kv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.gs-gap-kv{padding:6px 8px;border-radius:7px;background:var(--gs-bg);border:1px solid var(--gs-border)}
.gs-gap-kv span{display:block;font-size:10px;color:var(--gs-text-3)}
.gs-gap-kv strong{font-size:12.5px;font-weight:750;color:var(--gs-text);font-variant-numeric:tabular-nums}
.gs-gap-list{display:flex;flex-direction:column;gap:10px}
.gs-gap-card{
  padding:12px 14px;border-radius:10px;background:var(--gs-surface);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:9px;transition:border-color 140ms ease;
}
.gs-gap-card:hover{border-color:var(--gs-border-strong)}
.gs-gap-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.gs-gap-subscores{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:6px}
.gs-gap-sub-item{display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--gs-text-2)}
.gs-gap-sub-top{display:flex;justify-content:space-between;gap:5px;font-variant-numeric:tabular-nums}
.gs-gap-sub-track{height:4px;border-radius:99px;background:var(--gs-surface-2);overflow:hidden}
.gs-gap-sub-fill{height:100%;border-radius:99px;background:var(--gs-info)}
.gs-gap-evidence{
  padding:10px 12px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:9px;
}
.gs-gap-ev-section{display:flex;flex-direction:column;gap:5px}
.gs-gap-ev-section h4{margin:0;font-size:10.5px;font-weight:760;color:var(--gs-text-2);text-transform:uppercase;letter-spacing:0.04em}
.gs-gap-ev-chips{display:flex;flex-wrap:wrap;gap:5px}
.gs-gap-ev-chip{
  padding:2px 8px;border-radius:99px;background:var(--gs-surface-2);border:1px solid var(--gs-border);
  font-size:11px;color:var(--gs-text);
}
.gs-gap-ev-list{display:flex;flex-direction:column;gap:5px}
.gs-gap-ev-row{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:6px 9px;border-radius:7px;background:var(--gs-surface);border:1px solid var(--gs-border);
  font-size:11.5px;color:var(--gs-text);
}
.gs-gap-ev-link{
  border:0;background:transparent;color:var(--gs-text);font-size:11.5px;font-weight:620;
  text-align:left;cursor:pointer;padding:0;text-decoration:underline;text-underline-offset:2px;
}
.gs-gap-ev-link:hover{color:var(--gs-info)}

/* Thumb Lab — Visual Gap, Simulador YouTube 168x94, Auditor A/B/C & Autópsia */
.gs-tlab-root{display:flex;flex-direction:column;gap:12px}
.gs-tlab-section{
  display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:10px;
  background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-tlab-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.gs-tlab-head h2{margin:0;font-size:14px;font-weight:750;letter-spacing:-0.015em;color:var(--gs-text)}
.gs-tlab-sub{margin:2px 0 0;font-size:11.5px;color:var(--gs-text-2)}
.gs-tlab-swatches{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.gs-tlab-swatch{
  display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:99px;
  background:var(--gs-bg);border:1px solid var(--gs-border-strong);font-size:11px;color:var(--gs-text);
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;
}
.gs-tlab-swatch-dot{width:12px;height:12px;border-radius:99px;border:1px solid rgba(128,128,128,0.45);flex-shrink:0}
.gs-tlab-dist-bar{
  display:flex;height:8px;border-radius:99px;overflow:hidden;
  background:var(--gs-surface-2);border:1px solid var(--gs-border);
}
.gs-tlab-dist-seg{height:100%;transition:width 220ms var(--gs-ease-out)}
.gs-tlab-recs{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px}
.gs-tlab-rec{
  padding:9px 11px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border-strong);
  display:flex;flex-direction:column;gap:5px;
}
.gs-tlab-rec strong{font-size:12px;color:var(--gs-text)}
.gs-tlab-comp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.gs-tlab-comp-card{
  display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:8px;
  background:var(--gs-bg);border:1px solid var(--gs-border);
}
.gs-tlab-comp-card img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:5px;display:block;background:#09090b}
.gs-tlab-comp-title{
  font-size:11px;font-weight:620;color:var(--gs-text);line-height:1.28;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
}
.gs-tlab-slot-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:10px}
.gs-tlab-slot{
  padding:9px 10px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:6px;transition:border-color 140ms ease;
}
.gs-tlab-slot[data-active="true"]{border-color:rgba(34,197,94,0.62);box-shadow:0 0 0 1px rgba(34,197,94,0.28)}
.gs-tlab-slot-preview{
  position:relative;width:100%;aspect-ratio:16/9;max-height:112px;border-radius:7px;overflow:hidden;
  background:var(--gs-surface-2);border:1px dashed var(--gs-border-strong);
  display:flex;align-items:center;justify-content:center;color:var(--gs-text-3);font-size:11.5px;
  cursor:pointer;transition:border-color 140ms ease,background 140ms ease;
}
.gs-tlab-slot-preview:hover{border-color:var(--gs-accent);background:var(--gs-surface-hover)}
.gs-tlab-slot-preview[data-dragover="true"]{
  border-color:var(--gs-brand);border-style:solid;background:rgba(34,197,94,0.12);color:var(--gs-text);
}
.gs-tlab-slot-preview img{width:100%;height:100%;object-fit:cover;display:block}
.gs-tlab-drop-hint{
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;
  padding:8px;text-align:center;pointer-events:none;
}
.gs-tlab-drop-hint strong{font-size:11.5px;color:var(--gs-text);font-weight:650}
.gs-tlab-drop-hint span{font-size:10.5px;color:var(--gs-text-3)}
.gs-tlab-char-count{font-size:10.5px;font-weight:680;font-variant-numeric:tabular-nums;color:var(--gs-text-3)}
.gs-tlab-char-count[data-over="true"]{color:var(--gs-high)}
.gs-tlab-controls{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}

/* Simulador Real do YouTube (#0f0f0f Dark / #ffffff Light) */
.gs-tlab-yt-stage{
  position:relative;padding:12px;border-radius:10px;border:1px solid var(--gs-border-strong);
  transition:background 140ms ease,color 140ms ease;overflow:hidden;
}
.gs-tlab-yt-stage[data-yt-theme="dark"]{background:#0f0f0f;color:#f1f1f1}
.gs-tlab-yt-stage[data-yt-theme="light"]{background:#ffffff;color:#0f0f0f}
.gs-tlab-yt-suggested{display:flex;flex-direction:column;gap:8px;max-width:440px}
.gs-tlab-yt-sug-row{display:flex;align-items:flex-start;gap:9px;padding:4px;border-radius:7px}
.gs-tlab-yt-sug-row[data-user="true"]{outline:1.5px solid rgba(34,197,94,0.62);background:rgba(34,197,94,0.08)}
.gs-tlab-yt-sug-thumb{
  position:relative;width:168px;height:94px;flex-shrink:0;border-radius:7px;overflow:hidden;background:#18181b;
}
.gs-tlab-yt-sug-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.gs-tlab-yt-home{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.gs-tlab-yt-mobile{display:flex;flex-direction:column;gap:12px;max-width:320px;margin:0 auto}
.gs-tlab-yt-card{display:flex;flex-direction:column;gap:6px;padding:4px;border-radius:8px}
.gs-tlab-yt-card[data-user="true"]{outline:1.5px solid rgba(34,197,94,0.62);background:rgba(34,197,94,0.08)}
.gs-tlab-yt-card-thumb{
  position:relative;width:100%;aspect-ratio:16/9;border-radius:8px;overflow:hidden;background:#18181b;
}
.gs-tlab-yt-card-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.gs-tlab-yt-dur{
  position:absolute;right:5px;bottom:5px;padding:1px 4px;border-radius:4px;
  background:rgba(0,0,0,0.84);color:#ffffff;font-size:10.5px;font-weight:700;font-variant-numeric:tabular-nums;
}
.gs-tlab-yt-title{
  font-size:13px;font-weight:640;line-height:1.28;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
}
.gs-tlab-yt-meta{font-size:11px;opacity:0.68;margin-top:2px}
.gs-tlab-blink-overlay{
  position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;
  background:rgba(9,9,11,0.95);color:#f5f5f7;text-align:center;padding:18px;
}

/* Módulo 3 — Auditor A/B/C + Heatmaps */
.gs-tlab-winners{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px}
.gs-tlab-winner-card{
  padding:10px 12px;border-radius:9px;background:var(--gs-bg);border:1.5px solid var(--gs-brand);
  display:flex;flex-direction:column;gap:3px;
}
.gs-tlab-audit-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px}
.gs-tlab-audit-card{
  padding:11px 13px;border-radius:10px;background:var(--gs-bg);border:1px solid var(--gs-border-strong);
  display:flex;flex-direction:column;gap:9px;
}
.gs-tlab-visual-pair{display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:start}
.gs-tlab-visual-box{
  display:flex;flex-direction:column;gap:4px;padding:7px;border-radius:8px;
  background:var(--gs-surface);border:1px solid var(--gs-border);font-size:10.5px;color:var(--gs-text-2);
}
.gs-tlab-visual-box img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:5px;display:block;background:#09090b}
.gs-tlab-168-frame{width:168px;max-width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:5px;display:block;margin:auto}

/* Módulo 4 — Autópsia Visual do Canal */
.gs-tlab-autopsy-headline{
  padding:10px 12px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border-strong);
  font-size:13px;font-weight:720;color:var(--gs-text);
}
.gs-tlab-autopsy-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px}
.gs-tlab-mini-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(146px,1fr));gap:8px}
.gs-tlab-mini-card{
  display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:8px;
  background:var(--gs-bg);border:1px solid var(--gs-border);
}
.gs-tlab-mini-card img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:5px;display:block;background:#09090b}

/* ── Niche Finder (NexLev+) ── */
.gs-nf-root{display:flex;flex-direction:column;gap:12px}
.gs-nf-header{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.gs-nf-header h1{margin:0;font-size:17px;font-weight:750;letter-spacing:-0.025em;color:var(--gs-text)}
.gs-nf-header p{margin:3px 0 0;font-size:12px;color:var(--gs-text-2)}
.gs-nf-section{
  display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:10px;
  background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-nf-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.gs-nf-section-head h2,.gs-nf-section-head h3{margin:0;font-size:13.5px;font-weight:720;letter-spacing:-0.015em;color:var(--gs-text)}
.gs-nf-sub{margin:2px 0 0;font-size:11.5px;color:var(--gs-text-2)}
.gs-nf-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.gs-nf-input,.gs-nf-select,.gs-nf-textarea{
  background:var(--gs-bg);color:var(--gs-text);border:1px solid var(--gs-border-strong);
  border-radius:7px;padding:5px 9px;font-size:12px;font-family:inherit;outline:none;
}
.gs-nf-input:focus,.gs-nf-select:focus,.gs-nf-textarea:focus{border-color:var(--gs-brand)}
.gs-nf-input{min-height:29px}
.gs-nf-select{min-height:29px;cursor:pointer}
.gs-nf-textarea{width:100%;min-height:58px;resize:vertical}
.gs-nf-check{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--gs-text-2);cursor:pointer;user-select:none}
.gs-nf-presets{display:flex;flex-wrap:wrap;gap:5px}
.gs-nf-preset-btn{
  padding:4px 9px;border-radius:999px;border:1px solid var(--gs-border-strong);
  background:var(--gs-bg);color:var(--gs-text-2);font-size:11px;font-weight:580;cursor:pointer;
  transition:background 130ms ease,border-color 130ms ease,color 130ms ease;
}
.gs-nf-preset-btn:hover,.gs-nf-preset-btn[data-active="true"]{
  background:var(--gs-surface-hover);border-color:var(--gs-brand);color:var(--gs-text);
}
.gs-nf-filters-panel{
  padding:10px 12px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:9px;
}
.gs-nf-filters-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.gs-nf-field{display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--gs-text-2)}
.gs-nf-field label{font-weight:600;color:var(--gs-text-2)}
.gs-nf-field input,.gs-nf-field select{width:100%;min-height:27px;padding:4px 7px;font-size:11.5px}
.gs-nf-kpi-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(136px,1fr));gap:8px}
.gs-nf-kpi-card{
  padding:9px 11px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:2px;
}
.gs-nf-kpi-label{font-size:10px;font-weight:650;text-transform:uppercase;letter-spacing:0.04em;color:var(--gs-text-3)}
.gs-nf-kpi-val{font-size:16.5px;font-weight:780;letter-spacing:-0.02em;color:var(--gs-text);font-variant-numeric:tabular-nums}
.gs-nf-kpi-sub{font-size:10.5px;color:var(--gs-text-2)}
.gs-nf-badge{
  display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;
  font-size:10.5px;font-weight:680;border:1px solid var(--gs-border-strong);background:var(--gs-surface-2);color:var(--gs-text-2);
  white-space:nowrap;
}
.gs-nf-badge-low{border-color:rgba(34,197,94,0.35);background:rgba(34,197,94,0.12);color:var(--gs-low)}
.gs-nf-badge-mid{border-color:rgba(245,158,11,0.35);background:rgba(245,158,11,0.12);color:var(--gs-mid)}
.gs-nf-badge-high{border-color:rgba(244,63,94,0.35);background:rgba(244,63,94,0.12);color:var(--gs-high)}
.gs-nf-badge-info{border-color:rgba(56,189,248,0.35);background:rgba(56,189,248,0.12);color:var(--gs-info)}
.gs-nf-badge-purple{border-color:rgba(168,85,247,0.35);background:rgba(168,85,247,0.13);color:var(--gs-purple)}
.gs-nf-badge-brand{border-color:rgba(34,197,94,0.42);background:rgba(34,197,94,0.14);color:var(--gs-brand)}
.gs-nf-niche-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px}
.gs-nf-niche-card{
  padding:11px 13px;border-radius:10px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:8px;
}
.gs-nf-niche-card:hover{border-color:var(--gs-border-strong)}
.gs-nf-score-ring{
  min-width:38px;height:38px;border-radius:9px;display:flex;align-items:center;justify-content:center;
  font-size:14px;font-weight:800;border:1.5px solid var(--gs-brand);color:var(--gs-brand);background:rgba(34,197,94,0.08);
  flex-shrink:0;font-variant-numeric:tabular-nums;
}
.gs-nf-metrigs-row{display:flex;flex-wrap:wrap;gap:5px}
.gs-nf-channel-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px}
.gs-nf-channel-card{
  padding:10px 12px;border-radius:10px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:8px;
}
.gs-nf-channel-head{display:flex;align-items:center;gap:8px;min-width:0}
.gs-nf-avatar{
  width:34px;height:34px;border-radius:50%;object-fit:cover;background:var(--gs-surface-2);
  border:1px solid var(--gs-border-strong);flex-shrink:0;display:flex;align-items:center;justify-content:center;
  font-weight:720;font-size:12.5px;color:var(--gs-text-2);overflow:hidden;
}
.gs-nf-avatar img{width:100%;height:100%;object-fit:cover;display:block}
.gs-nf-video-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.gs-nf-video-card{
  border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border);overflow:hidden;
  display:flex;flex-direction:column;
}
.gs-nf-thumb-wrap{position:relative;aspect-ratio:16/9;background:#09090b;overflow:hidden}
.gs-nf-thumb-wrap img{width:100%;height:100%;object-fit:cover;display:block}
.gs-nf-thumb-badge{
  position:absolute;top:6px;left:6px;padding:1px 6px;border-radius:5px;font-size:10.5px;font-weight:760;
  background:rgba(9,9,11,0.86);color:#22c55e;border:1px solid rgba(34,197,94,0.42);
}
.gs-nf-thumb-dur{
  position:absolute;bottom:5px;right:5px;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;
  background:rgba(9,9,11,0.86);color:#f4f4f6;
}
.gs-nf-video-body{padding:8px 10px;display:flex;flex-direction:column;gap:6px;flex:1}
.gs-nf-video-title{font-size:12px;font-weight:680;color:var(--gs-text);line-height:1.3;margin:0}
.gs-nf-actions{display:flex;flex-wrap:wrap;gap:5px;margin-top:auto}
.gs-nf-btn{
  padding:4px 8px;border-radius:6px;border:1px solid var(--gs-border-strong);background:var(--gs-surface-2);
  color:var(--gs-text);font-size:11px;font-weight:580;cursor:pointer;display:inline-flex;align-items:center;gap:4px;
  transition:background 130ms ease,transform 130ms var(--gs-ease-out);
}
.gs-nf-btn:hover:not(:disabled){background:var(--gs-surface-hover)}
.gs-nf-btn:active:not(:disabled){transform:scale(0.97)}
.gs-nf-btn:disabled{opacity:0.48;cursor:not-allowed}
.gs-nf-btn-primary{background:var(--gs-accent);color:var(--gs-accent-ink);border-color:transparent;font-weight:640}
.gs-nf-btn-primary:hover:not(:disabled){opacity:0.9;background:var(--gs-accent)}
.gs-nf-btn-danger{border-color:rgba(244,63,94,0.38);color:var(--gs-high)}
.gs-nf-sparkline{width:100%;height:30px;display:block}
.gs-nf-alert-list{display:flex;flex-direction:column;gap:6px}
.gs-nf-alert-item{
  padding:8px 10px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;
}
.gs-nf-alert-item[data-unread="true"]{border-color:rgba(245,158,11,0.45);background:rgba(245,158,11,0.06)}
.gs-nf-bars{display:flex;flex-direction:column;gap:6px}
.gs-nf-bar-row{display:grid;grid-template-columns:58px 1fr 108px;gap:8px;align-items:center;font-size:11.5px}
.gs-nf-bar-track{height:8px;border-radius:999px;background:var(--gs-surface-2);overflow:hidden}
.gs-nf-bar-fill{height:100%;border-radius:999px;background:var(--gs-brand);transition:width 220ms var(--gs-ease-out)}
.gs-nf-sentiment-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:6px}
.gs-nf-sentiment-card{padding:8px 10px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border)}
.gs-nf-table-wrap{overflow-x:auto;border:1px solid var(--gs-border);border-radius:9px;background:var(--gs-bg)}
.gs-nf-table{width:100%;border-collapse:collapse;font-size:11.5px}
.gs-nf-table th,.gs-nf-table td{padding:7px 9px;text-align:left;border-bottom:1px solid var(--gs-border);vertical-align:middle}
.gs-nf-table th{font-size:10px;text-transform:uppercase;letter-spacing:0.04em;color:var(--gs-text-3);background:var(--gs-surface-2);cursor:pointer;user-select:none}
.gs-nf-winner-cell{background:rgba(34,197,94,0.1);color:var(--gs-low);font-weight:720}
.gs-nf-transcript-drawer{
  padding:11px 13px;border-radius:10px;background:var(--gs-bg);border:1.5px solid var(--gs-info);
  display:flex;flex-direction:column;gap:8px;
}
.gs-nf-transcript-box{
  max-height:190px;overflow-y:auto;padding:8px 10px;border-radius:8px;background:var(--gs-surface);
  border:1px solid var(--gs-border);font-size:11.5px;line-height:1.5;white-space:pre-wrap;color:var(--gs-text);
}
.gs-nf-swipe-pills{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.gs-nf-swipe-pill{
  display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;
  border:1px solid var(--gs-border-strong);background:var(--gs-bg);color:var(--gs-text-2);
  font-size:11.5px;font-weight:600;cursor:pointer;
}
.gs-nf-swipe-pill[data-active="true"]{background:var(--gs-active-bg);color:var(--gs-text);border-color:var(--gs-border-strong)}
.gs-nf-swipe-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0}
.gs-nf-swipe-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px}
.gs-nf-swipe-card{
  padding:10px 12px;border-radius:10px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:7px;
}
.gs-nf-swipe-card[data-pinned="true"]{border-color:var(--gs-mid)}
.gs-nf-export-preview{
  padding:10px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border-strong);
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;max-height:190px;overflow:auto;white-space:pre-wrap;
}
.gs-nf-compare-chips{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.gs-nf-chip{
  display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;
  background:var(--gs-surface-2);border:1px solid var(--gs-border-strong);font-size:11px;color:var(--gs-text);
}
.gs-nf-candidates{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:6px;margin-top:6px}
.gs-nf-candidate-btn{
  display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:8px;text-align:left;
  background:var(--gs-bg);border:1px solid var(--gs-border-strong);color:var(--gs-text);cursor:pointer;
}
.gs-nf-candidate-btn:hover{border-color:var(--gs-brand);background:var(--gs-surface-hover)}
.gs-nf-resolution-banner{
  padding:8px 11px;border-radius:9px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.32);
  display:flex;flex-direction:column;gap:6px;font-size:11.5px;color:var(--gs-text);
}
.gs-nf-alt-chips{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.gs-nf-alt-chip{
  padding:2px 8px;border-radius:999px;border:1px solid var(--gs-border-strong);background:var(--gs-surface);
  color:var(--gs-text);font-size:11px;font-weight:580;cursor:pointer;
}
.gs-nf-alt-chip:hover{border-color:var(--gs-info);background:var(--gs-surface-hover)}
.gs-nf-seo-grid{display:flex;flex-direction:column;gap:10px}
.gs-nf-seo-card{
  padding:12px 14px;border-radius:10px;background:var(--gs-surface);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:9px;
}
.gs-nf-seo-hero-title{
  padding:9px 11px;border-radius:8px;background:var(--gs-bg);border:1.5px solid var(--gs-brand);
  font-size:15px;font-weight:760;letter-spacing:-0.015em;color:var(--gs-text);
}
.gs-nf-why-box{
  padding:8px 10px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  border-left:3px solid var(--gs-brand);display:flex;flex-direction:column;gap:5px;font-size:11.5px;color:var(--gs-text-2);
}
.gs-nf-why-box strong{color:var(--gs-text)}
.gs-nf-seo-atf{
  padding:8px 10px;border-radius:8px;background:var(--gs-surface-2);border:1px dashed var(--gs-border-strong);
  font-size:11.5px;color:var(--gs-text);
}
.gs-nf-seo-desc{
  padding:9px 11px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  font-size:11.5px;line-height:1.5;white-space:pre-wrap;color:var(--gs-text);max-height:200px;overflow-y:auto;
}
.gs-nf-tag-meter{display:flex;flex-direction:column;gap:4px}
.gs-nf-tag-meter-track{height:6px;border-radius:999px;background:var(--gs-surface-2);overflow:hidden}
.gs-nf-tag-meter-fill{height:100%;border-radius:999px;background:var(--gs-brand);transition:width 220ms var(--gs-ease-out)}
.gs-nf-alt-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px}
.gs-nf-alt-card{
  padding:7px 9px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:3px;font-size:11.5px;
}

/* ── Keyword Companion (vidIQ sem extensão) + Previsor de Títulos IA (100->0) ── */
.gs-kw-root{display:flex;flex-direction:column;gap:12px;min-width:0}
.gs-kw-searchbar{
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  padding:10px 12px;border-radius:10px;background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-kw-searchbar input{flex:1 1 240px;height:30px}
.gs-kw-searchbar select{height:30px;width:auto}
.gs-kw-workbench{
  display:grid;grid-template-columns:330px minmax(0,1fr);gap:14px;align-items:start;min-width:0;
}
@container gs-studio (max-width: 940px){.gs-kw-workbench{grid-template-columns:minmax(0,1fr)}}
.gs-kw-companion{
  display:flex;flex-direction:column;gap:10px;min-width:0;
  padding:14px;border-radius:11px;background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-kw-comp-head{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding-bottom:8px;border-bottom:1px solid var(--gs-border);
}
.gs-kw-comp-brand{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:720;color:var(--gs-text)}
.gs-kw-comp-badge{
  width:22px;height:22px;border-radius:6px;display:grid;place-items:center;
  background:var(--gs-accent);color:#fff;font-size:11px;font-weight:800;letter-spacing:-.04em;
}
.gs-kw-block{display:flex;flex-direction:column;gap:8px;padding-top:6px}
.gs-kw-block + .gs-kw-block{border-top:1px solid var(--gs-border);padding-top:12px}
.gs-kw-block-title{font-size:12px;font-weight:680;color:var(--gs-text-2);display:flex;align-items:center;justify-content:space-between;gap:6px}
.gs-kw-gauge-wrap{display:flex;flex-direction:column;align-items:center;gap:2px;padding:4px 0 6px}
.gs-kw-gauge-svg{width:176px;height:102px;overflow:visible;display:block}
.gs-kw-gauge-num{font-size:32px;font-weight:820;letter-spacing:-0.04em;font-variant-numeric:tabular-nums;line-height:1;margin-top:-32px;color:var(--gs-text)}
.gs-kw-gauge-sub{font-size:11.5px;color:var(--gs-text-2);margin-top:3px}
.gs-kw-gauge-tier{font-size:11px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase}
.gs-kw-meter{display:flex;flex-direction:column;gap:4px}
.gs-kw-meter-row{display:flex;align-items:center;justify-content:space-between;font-size:11px}
.gs-kw-meter-lbl{color:var(--gs-text-3);font-weight:650;letter-spacing:0.04em;text-transform:uppercase}
.gs-kw-meter-val{font-weight:720}
.gs-kw-meter-track{height:5px;border-radius:99px;background:var(--gs-surface-2);overflow:hidden}
.gs-kw-meter-fill{height:100%;border-radius:99px;transition:width 240ms var(--gs-ease-out)}
.gs-kw-vph-svg{width:100%;height:78px;display:block}
.gs-kw-vph-axis{display:flex;justify-content:space-between;font-size:10.5px;color:var(--gs-text-3)}
.gs-kw-statbox{
  padding:10px 11px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:10px;
}
.gs-kw-term-line{font-size:11px;color:var(--gs-text-3);letter-spacing:0.03em}
.gs-kw-term-line strong{color:var(--gs-text);font-weight:700}
.gs-kw-stat-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 8px}
.gs-kw-stat-item{display:flex;align-items:center;gap:8px;min-width:0}
.gs-kw-stat-ico{
  width:26px;height:26px;border-radius:7px;background:var(--gs-surface-2);border:1px solid var(--gs-border);
  display:grid;place-items:center;color:var(--gs-text-2);flex-shrink:0;
}
.gs-kw-stat-k{font-size:9.5px;font-weight:680;color:var(--gs-text-3);text-transform:uppercase;letter-spacing:0.04em;line-height:1.2}
.gs-kw-stat-v{font-size:13.5px;font-weight:780;color:var(--gs-text);font-variant-numeric:tabular-nums;line-height:1.25}
.gs-kw-ratio-grid{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 10px;
  padding-top:8px;border-top:1px solid var(--gs-border);font-size:11px;
}
.gs-kw-ratio-row{display:flex;align-items:center;justify-content:space-between;gap:4px;color:var(--gs-text-2)}
.gs-kw-ratio-row strong{color:var(--gs-text);font-variant-numeric:tabular-nums}
.gs-kw-ac-list{display:flex;flex-wrap:wrap;gap:5px}
.gs-kw-ac-pill{
  display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:99px;
  background:var(--gs-bg);border:1px solid var(--gs-border);color:var(--gs-text-2);
  font-size:11px;cursor:pointer;transition:border-color 130ms ease,color 130ms ease,background 130ms ease;
}
.gs-kw-ac-pill:hover{border-color:var(--gs-border-strong);color:var(--gs-text);background:var(--gs-surface-2)}
.gs-kw-ac-pill[data-gap="true"]{border-color:rgba(34,197,94,0.45);background:rgba(34,197,94,0.1);color:var(--gs-text)}

/* Coluna direita — Previsor de Títulos IA (100->0) + Evidências SERP */
.gs-kw-right{display:flex;flex-direction:column;gap:12px;min-width:0}
.gs-kw-panel{
  display:flex;flex-direction:column;gap:10px;padding:13px 15px;border-radius:11px;
  background:var(--gs-surface);border:1px solid var(--gs-border);min-width:0;
}
.gs-kw-ai-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
@container gs-studio (max-width: 720px){.gs-kw-ai-grid{grid-template-columns:1fr}}
.gs-kw-winner{
  padding:13px 15px;border-radius:10px;background:var(--gs-bg);
  border:1.5px solid var(--gs-brand);display:flex;flex-direction:column;gap:9px;
}
.gs-kw-winner-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.gs-kw-score-badge{
  min-width:52px;height:48px;padding:0 10px;border-radius:9px;display:flex;flex-direction:column;
  align-items:center;justify-content:center;flex-shrink:0;font-variant-numeric:tabular-nums;
  border:1.5px solid var(--gs-border-strong);background:var(--gs-surface);
}
.gs-kw-score-badge strong{font-size:19px;font-weight:850;line-height:1}
.gs-kw-score-badge span{font-size:9px;color:var(--gs-text-3);font-weight:700;text-transform:uppercase}
.gs-kw-score-badge[data-tier="top"]{border-color:rgba(34,197,94,0.55);background:rgba(34,197,94,0.12);color:#4ade80}
.gs-kw-score-badge[data-tier="good"]{border-color:rgba(74,132,254,0.55);background:rgba(74,132,254,0.12);color:#7aa7ff}
.gs-kw-score-badge[data-tier="mid"]{border-color:rgba(245,158,11,0.5);background:rgba(245,158,11,0.12);color:#fbbf24}
.gs-kw-score-badge[data-tier="low"]{border-color:rgba(244,63,94,0.45);background:rgba(244,63,94,0.1);color:#fb7185}
.gs-kw-rank-list{display:flex;flex-direction:column;gap:8px}
.gs-kw-rank-card{
  padding:11px 13px;border-radius:9px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:8px;transition:border-color 130ms ease;
}
.gs-kw-rank-card:hover{border-color:var(--gs-border-strong)}
.gs-kw-rank-card[data-rank="1"]{border-color:rgba(34,197,94,0.5)}
.gs-kw-subscores{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}
@container gs-studio (max-width: 780px){.gs-kw-subscores{grid-template-columns:repeat(2,minmax(0,1fr))}}
.gs-kw-sub-cell{display:flex;flex-direction:column;gap:3px;font-size:10.5px;color:var(--gs-text-2)}
.gs-kw-sub-cell-top{display:flex;justify-content:space-between;font-variant-numeric:tabular-nums}
.gs-kw-cite-list{display:flex;flex-direction:column;gap:5px}
.gs-kw-cite-row{
  display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;align-items:start;
  padding:6px 8px;border-radius:7px;background:var(--gs-surface);border:1px solid var(--gs-border);font-size:11px;
}
.gs-kw-cite-id{
  padding:1px 6px;border-radius:5px;font-family:ui-monospace,Consolas,monospace;font-size:10px;font-weight:750;
  background:var(--gs-accent-soft);color:var(--gs-text);border:1px solid var(--gs-accent-border);cursor:pointer;white-space:nowrap;
}
.gs-kw-serp-row[data-highlight="true"]{background:rgba(74,132,254,0.12)}
/* ── Outliers & Gap BR/US ── */
.gs-og-root{display:flex;flex-direction:column;gap:14px;min-width:0}
.gs-og-searchcard{
  display:flex;flex-direction:column;gap:10px;padding:14px 16px;
  border-radius:11px;background:var(--gs-surface);border:1px solid var(--gs-border);
}
.gs-og-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.gs-og-presets{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.gs-og-preset{
  padding:4px 10px;border-radius:99px;font-size:11px;font-weight:600;
  background:var(--gs-surface-2);color:var(--gs-text-2);border:1px solid var(--gs-border);
  cursor:pointer;transition:all 120ms ease;
}
.gs-og-preset:hover{color:var(--gs-text);border-color:var(--gs-accent-border);background:var(--gs-accent-soft)}
.gs-og-progress{
  display:flex;flex-direction:column;gap:6px;padding:11px 14px;border-radius:9px;
  background:var(--gs-surface-2);border:1px solid var(--gs-accent-border);
}
.gs-og-progress-track{height:6px;border-radius:99px;background:var(--gs-bg);overflow:hidden}
.gs-og-progress-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--gs-accent),#22c55e);transition:width 220ms var(--gs-ease-out)}
.gs-og-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:9px}
.gs-og-kpi{
  padding:10px 12px;border-radius:9px;background:var(--gs-surface);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:3px;
}
.gs-og-kpi-lbl{font-size:10.5px;text-transform:uppercase;letter-spacing:0.04em;color:var(--gs-text-3);font-weight:650}
.gs-og-kpi-val{font-size:19px;font-weight:800;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;color:var(--gs-text)}
.gs-og-kpi-sub{font-size:11px;color:var(--gs-text-2)}
.gs-og-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,390px),1fr));gap:12px}
.gs-og-card{
  display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:11px;
  background:var(--gs-surface);border:1px solid var(--gs-border);min-width:0;
  transition:border-color 140ms ease;
}
.gs-og-card:hover{border-color:var(--gs-border-strong)}
.gs-og-card[data-verdict="GAP_OCEANO_AZUL"]{border-color:rgba(34,197,94,0.48)}
.gs-og-card-top{display:grid;grid-template-columns:136px minmax(0,1fr);gap:11px;align-items:start}
@container gs-studio (max-width: 560px){.gs-og-card-top{grid-template-columns:minmax(0,1fr)}}
.gs-og-thumb-wrap{position:relative;border-radius:8px;overflow:hidden;background:var(--gs-bg);aspect-ratio:16/9}
.gs-og-thumb-wrap img{width:100%;height:100%;object-fit:cover;display:block}
.gs-og-dur{
  position:absolute;right:5px;bottom:5px;padding:1px 5px;border-radius:4px;
  background:rgba(0,0,0,0.82);color:#fff;font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;
}
.gs-og-origin{
  position:absolute;left:5px;top:5px;padding:2px 6px;border-radius:4px;
  background:rgba(0,0,0,0.82);color:#fff;font-size:10px;font-weight:750;letter-spacing:0.03em;
}
.gs-og-badges{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.gs-og-mult{
  padding:2px 8px;border-radius:99px;font-size:11px;font-weight:800;font-variant-numeric:tabular-nums;
  background:rgba(34,197,94,0.16);color:#4ade80;border:1px solid rgba(34,197,94,0.42);
}
.gs-og-mult[data-lvl="mega"]{background:rgba(245,158,11,0.18);color:#fbbf24;border-color:rgba(245,158,11,0.5)}
.gs-og-verdict{
  padding:2px 8px;border-radius:99px;font-size:10.5px;font-weight:750;letter-spacing:0.02em;
  border:1px solid var(--gs-border-strong);background:var(--gs-surface-2);color:var(--gs-text-2);
}
.gs-og-verdict[data-tier="ALTO"]{background:rgba(34,197,94,0.14);color:#4ade80;border-color:rgba(34,197,94,0.44)}
.gs-og-verdict[data-tier="BOM"]{background:rgba(56,189,248,0.14);color:#38bdf8;border-color:rgba(56,189,248,0.42)}
.gs-og-verdict[data-tier="MEDIO"]{background:rgba(245,158,11,0.14);color:#fbbf24;border-color:rgba(245,158,11,0.4)}
.gs-og-verdict[data-tier="BAIXO"]{background:rgba(244,63,94,0.12);color:#fb7185;border-color:rgba(244,63,94,0.38)}
.gs-og-metrics{
  display:flex;flex-wrap:wrap;gap:10px;font-size:11px;color:var(--gs-text-2);font-variant-numeric:tabular-nums;
}
.gs-og-br-box{
  padding:8px 10px;border-radius:8px;background:var(--gs-bg);border:1px solid var(--gs-border);
  display:flex;flex-direction:column;gap:5px;font-size:11.5px;
}
.gs-og-ev-list{display:flex;flex-direction:column;gap:4px;margin-top:4px;padding-top:5px;border-top:1px dashed var(--gs-border)}
.gs-og-ev-item{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--gs-text-2)}
.gs-og-actions{display:flex;flex-wrap:wrap;gap:6px;padding-top:4px;border-top:1px solid var(--gs-border)}
`

// ── Dados iniciais: Skills reais do Hermes, Moldes e Catálogo de Estilos ─────

const KNOWN_SKILLS = [
  'pesquisa-tema',
  'angulos',
  'titulos',
  'thumbnails',
  'aberturas',
  'roteiro',
  'producao',
  'retencao',
  'analise-canal'
]

const EMOJI_CHOICES = [
  '🧠', '🎭', '🐦', '⚡', '🎬', '🖋️', '👁️', '🔥', '🎨', '🏛️',
  '🐱', '🤡', '🦜', '🐟', '🐔', '🏰', '⛰️', '🧟', '📜', '🎙️'
]

const DEFAULT_STYLES = [
  {
    id: 'talking-caption',
    tier: 'low',
    name: 'Talking Head + Legenda Viva',
    tag: 'Corte dinâmico · 9:16',
    use: 'Ideal para falas diretas de alta proximidade com legendas em destaque palavra por palavra na cor de impacto.',
    specs: [
      ['Ritmo', 'Jump-cuts limpos nas respirações; micro zoom-in de 106% nas frases de virada.'],
      ['Texto em tela', 'Legenda curta (2–4 palavras por bloco) em caixa alta com sombra dura e destaque amarelo/laranja.'],
      ['Som', 'Voz tratada (-14 LUFS) + trilha de pulso baixo (-26 dB) sem competir com a fala.'],
      ['Material', 'Câmera frontal ou avatar + legenda sincronizada automaticamente.']
    ],
    art: `<rect width="180" height="300" fill="#18181b"/><rect x="0" y="0" width="180" height="195" fill="#27272a"/><circle cx="90" cy="96" r="36" fill="#d6b49c"/><path d="M52 100c2-34 74-36 76 0-8-22-66-22-76 0Z" fill="#18181b"/><path d="M34 210c8-46 104-46 112 0Z" fill="#09090b"/><g class="gs-m-float"><rect x="14" y="218" width="152" height="44" rx="8" fill="#09090b" opacity=".88"/><text x="90" y="242" text-anchor="middle" fill="#facc15" font-family="Arial Black,sans-serif" font-size="16" font-weight="900">UMA IDEIA CLARA</text><text x="90" y="256" text-anchor="middle" fill="#ffffff" font-family="monospace" font-size="9">LEGENDA DINÂMICA</text></g>`
  },
  {
    id: 'espiral-choque',
    tier: 'low',
    name: 'Espiral Hipnótica + Choque',
    tag: 'Alta retenção · 0–3s',
    use: 'Para abrir Shorts acusatórios com impacto visual imediato e leitura em menos de 1 segundo.',
    specs: [
      ['Ritmo', 'Troca de palavra-chave exatamente a cada batida ou sílaba forte; zero frames mortos.'],
      ['Texto em tela', 'Tipografia ultra-pesada branca com contorno preto espesso centralizada no terço superior.'],
      ['Som', 'Riser curto de 0.3s na entrada + corte seco no final da pergunta.'],
      ['Material', 'Fundo geométrico giratório de alto contraste + tipografia cinética.']
    ],
    art: `<rect width="180" height="300" fill="#6d28d9"/><g class="gs-m-spin" opacity=".75"><path fill="#9333ea" d="M90 150 90-20 175 15Zm0 0 170 40-35 90Zm0 0 40 170-90 15Zm0 0-140 120-40-90Zm0 0-170-60 55-85Z"/></g><circle cx="90" cy="150" r="14" fill="#faf5ff"/><g class="gs-m-pulse"><text x="90" y="96" text-anchor="middle" fill="#ffffff" stroke="#09090b" stroke-width="4" paint-order="stroke" font-family="Arial Black,sans-serif" font-size="22" font-weight="900">AS PESSOAS</text><text x="90" y="122" text-anchor="middle" fill="#fde047" stroke="#09090b" stroke-width="4" paint-order="stroke" font-family="Arial Black,sans-serif" font-size="22" font-weight="900">NÃO NOTAM</text></g>`
  },
  {
    id: 'tipografia-foco',
    tier: 'low',
    name: 'Tipografia em Foco',
    tag: 'Minimalismo editorial',
    use: 'Quando a virada está na diferença entre duas frases e qualquer imagem literal só distrairia.',
    specs: [
      ['Ritmo', 'Revele os termos na ordem exata em que a narração os ressignifica.'],
      ['Texto em tela', 'Apenas 2–5 palavras-chave em alto contraste, nunca a transcrição inteira.'],
      ['Som', 'Narração seca em primeiro plano; corte a trilha antes da palavra decisiva.'],
      ['Material', 'Fundo limpo, contraste tipográfico e sublinhado animado.']
    ],
    art: `<rect width="180" height="300" fill="#2e1065"/><path fill="#4c1d95" d="M0 115 180 40v28L0 148Zm0 85 180-90v36L0 232Z"/><rect x="14" y="88" width="152" height="120" rx="8" fill="#170833" transform="rotate(-4 90 148)"/><g class="gs-m-float" fill="#fff7ed" font-family="Arial Black,sans-serif" font-weight="900"><text x="26" y="136" font-size="28">NÃO É</text><text x="24" y="176" font-size="34">MEDO.</text></g><path d="M26 188h114" stroke="#facc15" stroke-width="4" class="gs-m-slide"/><text x="22" y="268" fill="#fde047" font-family="monospace" font-size="9.5" letter-spacing="1.6">VIRADA DE SENTIDO</text>`
  },
  {
    id: 'timeline-ui',
    tier: 'low',
    name: 'UI Editorial & Timeline',
    tag: 'Clean SaaS · Explicativo',
    use: 'Para quebrar processos, etapas mentais ou sistemas usando cartões claros estilo interface moderna.',
    specs: [
      ['Ritmo', 'Um bloco entra por frase; destaque com barra amarela/verde quando o ponto virar.'],
      ['Texto em tela', 'Rótulos curtos e limpos com fonte sans-serif moderna sobre fundo off-white.'],
      ['Som', 'Cliques táteis sutis (-18 dB) na entrada dos cartões.'],
      ['Material', 'Componentes vetoriais de UI, barras de progresso e linhas do tempo.']
    ],
    art: `<rect width="180" height="300" fill="#eceae4"/><rect x="14" y="54" width="152" height="162" rx="12" fill="#ffffff" stroke="#d4d4d8"/><g class="gs-m-slide"><rect x="26" y="88" width="44" height="16" rx="4" fill="#18181b"/><rect x="74" y="88" width="52" height="16" rx="4" fill="#eab308"/><rect x="26" y="114" width="102" height="16" rx="4" fill="#3f3f46"/><rect x="46" y="140" width="96" height="16" rx="4" fill="#22c55e"/></g><line x1="88" y1="68" x2="88" y2="196" stroke="#ef4444" stroke-width="2" class="gs-m-pulse"/><rect x="22" y="236" width="136" height="26" rx="6" fill="#18181b"/><text x="90" y="253" text-anchor="middle" fill="#fafaf9" font-family="sans-serif" font-size="10" font-weight="700">EDITAR MAIS RÁPIDO</text>`
  },
  {
    id: 'gameplay-narrado',
    tier: 'low',
    name: 'Gameplay Narrado (Audio-First)',
    tag: 'Ensaio longo · 12–20 min',
    use: 'Quando o roteiro precisa funcionar de olhos fechados e o movimento contínuo segura o olhar sem roubar foco.',
    specs: [
      ['Ritmo', 'Gameplay fluida e previsível; troque o clipe apenas na virada de ato ou reset de 90s.'],
      ['Texto em tela', 'Quase zero; apenas citações ou perguntas centrais breves em momentos-chave.'],
      ['Som', 'Áudio do jogo mutado ou abaixo de -32 dB; narração domina 100%.'],
      ['Material', 'Captura própria em 60fps de jogos de movimento contínuo.']
    ],
    art: `<rect width="180" height="300" fill="#0f2937"/><circle cx="136" cy="84" r="24" fill="#f59e0b" opacity=".85"/><path fill="#1e3a4c" d="M0 142 36 96 76 122 118 82 180 132v168H0Z"/><path fill="#134e4a" d="M0 184 54 134 94 168 134 146 180 174v126H0Z"/><g class="gs-m-float"><path fill="#2dd4bf" d="m66 300 18-62 44-20-10-24 14 4 16 26-34 32-8 44Z"/></g><path d="M90 144v14m-7-7h14" stroke="#f8fafc" stroke-width="1.5" class="gs-m-pulse"/><text x="16" y="276" fill="#e2e8f0" font-family="monospace" font-size="10">AUDIO-FIRST · 60FPS</text>`
  },
  {
    id: 'broll-cotidiano',
    tier: 'low',
    name: 'B-Roll Cotidiano',
    tag: 'Espelho real · Íntimo',
    use: 'Para ancorar uma ideia abstrata em gestos comuns: café esfriando, tela acesa às 2h, janela chovendo.',
    specs: [
      ['Ritmo', 'Planos de 3–5 segundos alternando gesto, ambiente e consequência.'],
      ['Texto em tela', 'Opcional e discreto; deixe a imagem sustentar o silêncio.'],
      ['Som', 'Foley sutil (chuva, teclado, xícara) em -28 dB por baixo da voz.'],
      ['Material', 'Clipes próprios ou banco licenciado com color grading quente coerente.']
    ],
    art: `<rect width="180" height="300" fill="#5c2d23"/><rect x="26" y="56" width="128" height="148" rx="4" fill="#e6b47d"/><rect x="32" y="62" width="116" height="136" fill="#c7815e"/><path d="M32 152h116M90 62v136" stroke="#5c2d23" stroke-width="6"/><rect x="0" y="206" width="180" height="94" fill="#2e1817"/><g class="gs-m-float"><ellipse cx="92" cy="232" rx="38" ry="10" fill="#4a2623"/><path fill="#f5d5b8" d="M72 198h38v24c0 14-38 14-38 0Z"/><path d="M110 204c18-4 18 16 0 15" fill="none" stroke="#f5d5b8" stroke-width="5"/><path d="M91 192c-12-10 8-12 0-24" fill="none" stroke="#fff7ed" stroke-width="2" class="gs-m-pulse"/></g>`
  },
  {
    id: 'desenho-linha',
    tier: 'low',
    name: 'Caderno & Linha Contínua',
    tag: 'Papel · Esboço vivo',
    use: 'Para ligar causa e consequência de forma orgânica sem cara de apresentação corporativa.',
    specs: [
      ['Ritmo', 'Desenhe um traço por ideia; conecte os pontos só no momento do insight.'],
      ['Texto em tela', 'Anotações curtas ao lado dos nós, estilo caderno de campo.'],
      ['Som', 'Som sutil de caneta no papel nas viradas principais.'],
      ['Material', 'Papel pautado claro + vetor de linha única + 1 cor de destaque.']
    ],
    art: `<rect width="180" height="300" fill="#efe4c8"/><path d="M16 64h148M16 90h148M16 116h148M16 142h148M16 168h148M16 194h148M16 220h148" stroke="#d4c49e" stroke-width="1"/><g class="gs-m-float" fill="none" stroke="#1f2937" stroke-width="3"><path d="M46 92v84c0 32 88 32 88 0V104"/><circle cx="46" cy="92" r="13" fill="#d97706"/><circle cx="134" cy="104" r="12" fill="#16a34a"/><path d="m120 152 14-14 14 14" class="gs-m-pulse"/></g><text x="24" y="266" fill="#1f2937" font-family="monospace" font-size="10">LIGUE OS PONTOS</text>`
  },
  {
    id: 'colunas-noir',
    tier: 'low',
    name: 'Colunas Noir & Luz Dura',
    tag: 'Clássico · Editorial',
    use: 'Estética preto e branco arquitetônica para temas de poder, moralidade, solidão e sistema.',
    specs: [
      ['Ritmo', 'Zoom lento contínuo (Ken Burns 100%→108%) com cortes secos em impactos musicais.'],
      ['Texto em tela', 'Serifada espaçada branca sobre faixas pretas limpas.'],
      ['Som', 'Drone grave minimalista + silêncio absoluto antes do aforismo final.'],
      ['Material', 'Silhuetas de alto contraste, vinheta suave e granulação de filme.']
    ],
    art: `<rect width="180" height="300" fill="#f4f4f5"/><rect x="0" y="0" width="180" height="62" fill="#09090b"/><rect x="0" y="238" width="180" height="62" fill="#09090b"/><g fill="#18181b" class="gs-m-float"><rect x="18" y="62" width="18" height="176"/><rect x="46" y="74" width="14" height="164"/><rect x="120" y="74" width="14" height="164"/><rect x="144" y="62" width="18" height="176"/></g><rect x="82" y="136" width="16" height="44" rx="8" fill="#09090b" class="gs-m-pulse"/><text x="90" y="274" text-anchor="middle" fill="#f4f4f5" font-family="Georgia,serif" font-size="11" letter-spacing="2">ARQUITETURA</text>`
  },
  {
    id: 'mapa-geopolitico',
    tier: 'mid',
    name: 'Mapa & Narrativa Visual',
    tag: 'Contexto · Documental',
    use: 'Perfeito para histórias de território, sociedade, economia ou cultura com zoom em regiões e legendas.',
    specs: [
      ['Ritmo', 'Comece no plano aberto e aproxime a região exata citada na narração.'],
      ['Texto em tela', 'Legenda baixa limpa + rótulos mínimos sobre o mapa.'],
      ['Som', 'Trilha investigativa discreta com marcação sutil de transição.'],
      ['Material', 'Mapas vetoriais estilizados, setas animadas e paleta petróleo/ocre.']
    ],
    art: `<rect width="180" height="300" fill="#134e6f"/><path d="M52 74 96 66 132 104 118 164 82 214 68 190 54 134Z" fill="#2e8b57" stroke="#d9f99d" stroke-width="2" class="gs-m-float"/><circle cx="96" cy="126" r="6" fill="#facc15" class="gs-m-pulse"/><text x="90" y="252" text-anchor="middle" fill="#f8fafc" font-family="sans-serif" font-size="12" font-weight="700">um continente</text><text x="90" y="268" text-anchor="middle" fill="#facc15" font-family="sans-serif" font-size="12" font-weight="800">inteiro</text>`
  },
  {
    id: 'palco-studio-3d',
    tier: 'mid',
    name: 'Palco Motion & Avatar',
    tag: 'Estilo Genie · Brand',
    use: 'Cenas estilizadas com tela central iluminada, piso geométrico e personagem/mascote reagindo ao argumento.',
    specs: [
      ['Ritmo', 'Entradas elásticas (spring) e troca de cena no palco central a cada tópico.'],
      ['Texto em tela', 'Projetado na "tela" do cenário para integrar texto ao ambiente.'],
      ['Som', 'Whooshes limpos + pops suaves na entrada de ícones.'],
      ['Material', 'Cenário vetorial em perspectiva + personagem modular com 3 expressões.']
    ],
    art: `<rect width="180" height="300" fill="#f8fafc"/><rect x="18" y="68" width="144" height="86" rx="14" fill="#09090b"/><text x="90" y="118" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="26" font-weight="800" letter-spacing="-1">studio</text><path fill="#2563eb" d="M0 182h180v118H0Z"/><path fill="#3b82f6" d="M0 182h45v30H0Zm90 0h45v30H90ZM45 212h45v30H45Zm90 0h45v30h-45ZM0 242h45v30H0Zm90 0h45v30H90Z"/><circle cx="56" cy="264" r="24" fill="#ffffff" stroke="#09090b" stroke-width="3" class="gs-m-float"/><circle cx="49" cy="260" r="3" fill="#09090b"/><circle cx="63" cy="260" r="3" fill="#09090b"/><path d="M48 270c4 5 12 5 16 0" fill="none" stroke="#09090b" stroke-width="2.5"/><path d="M134 224l6 14 14 6-14 6-6 14-6-14-14-6 14-6Z" fill="#ffffff" class="gs-m-pulse"/>`
  },
  {
    id: 'arquivo-recortes',
    tier: 'mid',
    name: 'Arquivo Forense & Recortes',
    tag: 'Investigativo · Provas',
    use: 'Para expor estudos, manchetes, citações verificáveis e contradições com destaque marca-texto.',
    specs: [
      ['Ritmo', 'Mostre o documento inteiro por 1.5s e dê zoom na linha sublinhada durante a leitura.'],
      ['Texto em tela', 'Sempre inclua fonte e ano legíveis para reforçar autoridade editorial.'],
      ['Som', 'Textura de papel e clique de arquivo discretos.'],
      ['Material', 'Recortes limpos com marca-texto vermelho/âmbar e fundo grafite fosco.']
    ],
    art: `<rect width="180" height="300" fill="#27272a"/><rect x="34" y="58" width="114" height="168" rx="4" fill="#a8a29e" transform="rotate(9 90 142)"/><g class="gs-m-float"><rect x="20" y="64" width="122" height="168" rx="4" fill="#e7e0cf" transform="rotate(-5 90 142)"/><g transform="rotate(-5 90 142)"><text x="32" y="92" fill="#18181b" font-family="Georgia,serif" font-size="16" font-weight="700">DOSSIÊ</text><path d="M32 108h96M32 120h88M32 132h92M32 144h76M32 168h94M32 180h82" stroke="#71717a" stroke-width="2.5"/><rect x="30" y="150" width="94" height="10" fill="#dc2626" opacity=".78" class="gs-m-pulse"/></g></g><text x="18" y="276" fill="#e7e0cf" font-family="monospace" font-size="9.5">FONTE · EVIDÊNCIA</text>`
  },
  {
    id: 'quadro-explicativo',
    tier: 'mid',
    name: 'Quadro de Mecanismo',
    tag: 'Causa → Efeito · Blueprint',
    use: 'Para tornar visível um ciclo psicológico (ex: ansiedade → procrastinação → culpa) passo a passo.',
    specs: [
      ['Ritmo', 'Revele cada caixa no tempo exato da fala; segure 2s no diagrama fechado.'],
      ['Texto em tela', 'Rótulos de 1–2 palavras dentro de nós com setas direcionais.'],
      ['Som', 'Voz clara + pausa de 0.6s antes de fechar o ciclo visual.'],
      ['Material', 'Grade azul-petróleo ou carvão + blocos de alto contraste.']
    ],
    art: `<rect width="180" height="300" fill="#0c222b"/><path d="M20 56h140M20 92h140M20 128h140M20 164h140M20 200h140M20 236h140M44 46v204M90 46v204M136 46v204" stroke="#1e3a46" stroke-width="1"/><g class="gs-m-float"><rect x="24" y="84" width="84" height="36" rx="7" fill="#86efac"/><text x="66" y="106" text-anchor="middle" fill="#052e16" font-family="monospace" font-size="12" font-weight="700">GATILHO</text><rect x="72" y="170" width="84" height="36" rx="7" fill="#fbbf24"/><text x="114" y="192" text-anchor="middle" fill="#451a03" font-family="monospace" font-size="12" font-weight="700">LOOP</text><path d="M66 120v26h48v24m-7-7 7 7 7-7" fill="none" stroke="#f8fafc" stroke-width="2.5" class="gs-m-pulse"/></g>`
  },
  {
    id: 'anime-confessional-halftone',
    tier: 'mid',
    name: 'Anime Confessional & Halftone',
    tag: 'Poético · 9:16 / 1:1',
    use: 'Shorts/Reels reflexivos e confessionais com cenas emocionais de anime, retícula halftone, tarja preta central e palavras gigantes pinceladas ao fundo (estilo Kitey).',
    specs: [
      ['Ritmo', 'Média de 1,8s por plano (~44 cortes em 80s); hook 0–5s acelerado (0,4–0,8s + flash P&B limiarizado em 0:01) e final em loop perfeito.'],
      ['Texto em tela', 'Tarja preta sólida centralizada (caixa alta branca + 1 palavra-gatilho em vermelho #EF4444 ou amarelo #FACC15) + palavra gigante pincelada amarela/vermelha atrás da tarja nos picos emocionais.'],
      ['Textura & Cor', 'Overlay sutil de retícula halftone (bolinhas 15–22% opacidade em Overlay/Multiply) sobre cenas emocionais limpas de anime (sem legenda original).'],
      ['Som', 'Voz intimista/calma em primeiro plano + piano minimalista contínuo (-22 dB) + leve respiro entre blocos confessionais.']
    ],
    art: `<defs><pattern id="gs-ht" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.4" fill="#09090b" opacity=".24"/></pattern></defs><rect width="180" height="300" fill="#dbeafe"/><circle cx="90" cy="126" r="46" fill="#fde6d2"/><path d="M40 124c4-48 96-50 100 0-8-22-24-30-50-30s-42 8-50 30Z" fill="#1e293b"/><path d="M56 172h68l16 128H40Z" fill="#334155"/><rect width="180" height="300" fill="url(#gs-ht)"/><text x="90" y="164" text-anchor="middle" fill="#facc15" font-family="Arial Black,sans-serif" font-size="44" font-weight="900" opacity=".92" transform="rotate(-4 90 164)" class="gs-m-pulse">MEDO</text><rect x="20" y="136" width="140" height="30" rx="2" fill="#09090b"/><text x="90" y="156" text-anchor="middle" fill="#ffffff" font-family="Arial Black,sans-serif" font-size="13" font-weight="900">DE SER <tspan fill="#ef4444">RUIM</tspan></text><text x="90" y="278" text-anchor="middle" fill="#0f172a" font-family="monospace" font-size="9.5" font-weight="700">HALFTONE · LOOP POÉTICO</text>`
  },
  {
    id: 'tela-dividida',
    tier: 'mid',
    name: 'Contraste Split-Screen',
    tag: 'Expectativa vs Realidade',
    use: 'Para desmontar ilusões comparando dois mundos simultâneos (ex: o que você acha vs o que realmente acontece).',
    specs: [
      ['Ritmo', 'Mostre o lado A primeiro, quebre a tela ao meio na conjunção "mas" revelando o lado B.'],
      ['Texto em tela', 'Dois rótulos espelhados em cores opostas.'],
      ['Som', 'Impacto seco no corte da divisão.'],
      ['Material', 'Composição bipartida vertical ou horizontal com contraste de cor quente vs fria.']
    ],
    art: `<rect width="180" height="150" fill="#fef3c7"/><rect y="150" width="180" height="150" fill="#18181b"/><text x="90" y="92" text-anchor="middle" fill="#18181b" font-family="Arial Black,sans-serif" font-size="18" class="gs-m-float">O ALÍVIO</text><text x="90" y="226" text-anchor="middle" fill="#f43f5e" font-family="Arial Black,sans-serif" font-size="18" class="gs-m-float">A CONTA</text><line x1="0" y1="150" x2="180" y2="150" stroke="#f43f5e" stroke-width="4" class="gs-m-pulse"/>`
  },
  {
    id: 'nanquim-risografia',
    tier: 'high',
    name: 'Nanquim & Risografia (Remotion)',
    tag: '100% Código · Autoral',
    use: 'Assinatura visual do canal: animação 2D em código com papel quente, traço vivo (ink boiling) e sobreposição risográfica.',
    specs: [
      ['Ritmo', 'Sincronize entradas elásticas e cortes secos às pausas da narração; feche com 2s congelados em papel limpo.'],
      ['Texto em tela', 'Instrument Serif + Syne + Space Mono com terracota (#C84B31) e marca-texto (#E8D44D).'],
      ['Som', 'Narração 1.0 + trilha minimalista 0.14 com fade-out nos últimos 30 frames e grafismos reativos.'],
      ['Material', '100% vetorial em Remotion (SVG/CSS), papel #F1ECE1, InkBoilingFilter e PaperGrainOverlay.']
    ],
    art: `<rect width="180" height="300" fill="#f1ece1"/><rect x="10" y="12" width="160" height="248" fill="none" stroke="#141413" stroke-width="1.2" opacity=".32"/><rect x="20" y="64" width="110" height="22" fill="#e8d44d" transform="rotate(-2 75 75)" class="gs-m-slide"/><text x="26" y="80" fill="#141413" font-family="Georgia,serif" font-style="italic" font-size="16" font-weight="700">TRAÇO VIVO</text><g class="gs-m-float"><circle cx="96" cy="156" r="36" fill="#1d4e5f" opacity=".8"/><circle cx="86" cy="148" r="36" fill="#c84b31" opacity=".8"/><circle cx="86" cy="148" r="36" fill="none" stroke="#141413" stroke-width="3"/></g><path d="M24 218q18-16 36 0t36 0 36 0 24 0" fill="none" stroke="#141413" stroke-width="3" class="gs-m-pulse"/><rect y="268" width="180" height="32" fill="#141413"/><text x="90" y="288" text-anchor="middle" fill="#f1ece1" font-family="monospace" font-size="9.5">NANQUIM · 100% CÓDIGO</text>`
  },
  {
    id: 'projecao-luz',
    tier: 'high',
    name: 'Projeção na Escuridão (Motion 5s)',
    tag: 'Inserts · Âmbar & Ciano',
    use: 'Inserts autorais de até 5s com luz projetada no escuro: use cores distintas para separar cenas ou emoções.',
    specs: [
      ['Ritmo', 'Duração cirúrgica de 3–5s nos momentos de virada conceitual; entrada e saída por corte limpo ou feixe.'],
      ['Texto em tela', '1 conceito ou citação curta iluminada por holofote direcional.'],
      ['Som', 'Cue sheet dedicado: clique de projetor + sub grave curto + respiro.'],
      ['Material', 'Fundo #0A0A0D, feixe âmbar (#F59E0B) ou ciano (#06B6D4) com grão sutil.']
    ],
    art: `<rect width="180" height="300" fill="#09090d"/><polygon points="90,34 16,250 164,250" fill="#f59e0b" opacity=".16" class="gs-m-pulse"/><polygon points="90,34 46,250 134,250" fill="#06b6d4" opacity=".14"/><circle cx="90" cy="34" r="7" fill="#fde68a"/><g class="gs-m-float"><text x="90" y="158" text-anchor="middle" fill="#fef3c7" font-family="Georgia,serif" font-size="18" font-weight="700">PROJEÇÃO</text><line x1="48" y1="170" x2="132" y2="170" stroke="#06b6d4" stroke-width="2"/></g><text x="90" y="274" text-anchor="middle" fill="#94a3b8" font-family="monospace" font-size="9.5">ÂMBAR · CIANO · 5S</text>`
  },
  {
    id: 'cel-ink-surreal',
    tier: 'high',
    name: 'Cel-Ink & Anomalia Surreal',
    tag: 'Ilustração 2D · Guache',
    use: 'Cenas simbólicas desenhadas com traço nanquim G-pen e uma única anomalia física concreta (zero colagem).',
    specs: [
      ['Ritmo', 'Poucas ilustrações de altíssimo impacto que se transformam na descoberta central.'],
      ['Texto em tela', 'Nenhum ou no máximo 2 palavras brutalistas fora da zona da imagem.'],
      ['Som', 'Contraste entre ambiência densa e silêncio seco antes do impacto.'],
      ['Material', 'Ilustração 2D coesa em 2 níveis de sombra hard-cel + paleta 60-30-10.']
    ],
    art: `<rect width="180" height="300" fill="#eae0c8"/><circle cx="90" cy="142" r="52" fill="#18181c"/><g class="gs-m-float"><path d="M58 142c16-24 48-24 64 0-16 24-48 24-64 0Z" fill="#eae0c8" stroke="#18181c" stroke-width="3"/><circle cx="90" cy="142" r="14" fill="#ff4f00" class="gs-m-pulse"/><circle cx="90" cy="142" r="6" fill="#18181c"/></g><rect x="24" y="236" width="132" height="28" fill="#18181c"/><text x="90" y="254" text-anchor="middle" fill="#ff4f00" font-family="Arial Black,sans-serif" font-size="11">ANOMALIA 2D</text>`
  },
  {
    id: 'pixel-novela',
    tier: 'high',
    name: 'Pixel Art 32×32 Novela',
    tag: 'Seriado · OpenMotion',
    use: 'Episódios seriados em grade pixel-exact 32×32 com drama exagerado, triple zoom e dublagem multi-voz.',
    specs: [
      ['Ritmo', '20–45s em ritmo de telenovela: plano-contraplano, shock lines e gancho dramático.'],
      ['Texto em tela', 'Balões ou legendas pixel nítidas sem anti-aliasing (nearest-neighbor).'],
      ['Som', 'Dublagem multi-voz + trilha dramática + SFX de novela.'],
      ['Material', 'Sprites 32×32 em grade lógica única (zero mixels, zero blur).']
    ],
    art: `<rect width="180" height="300" fill="#1e1b4b"/><g class="gs-m-float"><rect x="54" y="96" width="72" height="72" fill="#ef4444"/><rect x="66" y="84" width="48" height="12" fill="#ef4444"/><rect x="78" y="68" width="24" height="16" fill="#22c55e"/><rect x="66" y="114" width="12" height="12" fill="#ffffff"/><rect x="102" y="114" width="12" height="12" fill="#ffffff"/><rect x="70" y="118" width="6" height="6" fill="#09090b"/><rect x="106" y="118" width="6" height="6" fill="#09090b"/><rect x="78" y="144" width="24" height="8" fill="#09090b"/></g><rect x="22" y="220" width="136" height="34" fill="#09090b" stroke="#facc15" stroke-width="3"/><text x="90" y="241" text-anchor="middle" fill="#facc15" font-family="monospace" font-size="11" font-weight="700">TRAIÇÃO NO POMAR!</text>`
  }
]

const UPLOAD_STAGES = [
  { id: 'radar', label: 'Pauta e ângulo' },
  { id: 'packaging', label: 'Título e thumbnail' },
  { id: 'script', label: 'Abertura e roteiro' },
  { id: 'editing', label: 'Edição e revisão' },
  { id: 'ready', label: 'Pronto para upload' },
  { id: 'published', label: 'Publicado · registro local' }
]

const DEFAULT_CHECKLIST = [
  { id: 'title', label: 'Título validado para o ângulo escolhido', done: false },
  { id: 'thumbs', label: 'Thumbnail legível e complementar ao título', done: false },
  { id: 'hook', label: 'Abertura começa a cumprir a promessa do clique', done: false },
  { id: 'audio', label: 'Áudio, cortes e legendas revisados', done: false },
  { id: 'seo', label: 'Descrição e metadados revisados', done: false },
  { id: 'd3', label: 'Revisão de métricas reais planejada', done: false }
]

const DEFAULT_STATE = {
  theme: 'dark',
  activeTab: 'upload',
  activeMoldeId: '',
  moldes: [],
  customStyles: [],
  localIdeas: [],
  uploads: []
}

// ── Parsers leves (YAML de content-history + JSONL de videos) ────────────────

function parseContentHistoryYaml(raw) {
  if (!raw || typeof raw !== 'string') return []
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const entries = []
  let cur = null
  let curListKey = null
  let curScalarKey = null

  const cleanVal = v => {
    const t = v.trim()
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
      return t.slice(1, -1).replace(/''/g, "'")
    }
    return t
  }

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const entryStart = line.match(/^-\s+([a-zA-Z0-9_]+):\s*(.*)$/)
    if (entryStart) {
      if (cur) entries.push(cur)
      cur = { source: 'disk' }
      curListKey = null
      curScalarKey = null
      const [, k, v] = entryStart
      cur[k] = cleanVal(v)
      continue
    }
    if (!cur) continue

    const listItem = line.match(/^\s{2,}-\s+(.*)$/)
    if (listItem && curListKey) {
      if (!Array.isArray(cur[curListKey])) cur[curListKey] = []
      cur[curListKey].push(cleanVal(listItem[1]))
      continue
    }

    const kv = line.match(/^\s{2}([a-zA-Z0-9_]+):\s*(.*)$/)
    if (kv) {
      const [, k, rawVal] = kv
      const val = rawVal.trim()
      curListKey = null
      curScalarKey = null
      if (!val) {
        cur[k] = []
        curListKey = k
      } else if (val.startsWith('[') && val.endsWith(']')) {
        cur[k] = val
          .slice(1, -1)
          .split(',')
          .map(s => cleanVal(s))
          .filter(Boolean)
      } else {
        cur[k] = cleanVal(val)
        if ((val.startsWith("'") && !val.endsWith("'")) || (val.startsWith('"') && !val.endsWith('"'))) {
          curScalarKey = k
        } else if (!val.startsWith("'") && !val.startsWith('"')) {
          curScalarKey = k
        }
      }
      continue
    }

    if (curScalarKey && /^\s{4,}\S/.test(line)) {
      const prev = String(cur[curScalarKey] || '')
      const nextChunk = line.trim().replace(/['"]$/, '')
      cur[curScalarKey] = (prev.replace(/^['"]/, '') + ' ' + nextChunk).trim()
    }
  }
  if (cur) entries.push(cur)
  return entries
}

function parseVideosJsonl(raw) {
  if (!raw || typeof raw !== 'string') return []
  const out = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const obj = JSON.parse(trimmed)
      if (obj && typeof obj === 'object') out.push(obj)
    } catch {
      /* ignora linha inválida */
    }
  }
  return out
}

// ── Helpers de formatação e disparo no Hermes ────────────────────────────────

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  return new Intl.NumberFormat('pt-BR').format(Number(n))
}

function fmtPct(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  return `${Number(n).toFixed(digits).replace('.', ',')}%`
}

function makeSlug(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || `item-${Date.now()}`
}

function buildMoldePrompt({ molde, style, mode, entry }) {
  const skillsLine = molde.skills?.length
    ? `Carregue e siga as skills: ${molde.skills.join(', ')}.`
    : ''
  const taskLine =
    mode === 'radar'
      ? 'Escopo desta rodada: Radar de Outliers + Ângulo original. Busque vídeos recentes acima da média do próprio canal, verifique a lacuna em PT-BR e proponha um ângulo autoral sem copiar criadores.'
      : `Escopo desta rodada: Avalie a ideia/referência abaixo, valide demanda e proponha ângulo original + plano de embalagem (títulos e capas complementares).\n\nMaterial informado:\n${entry}`
  const styleBlock = style
    ? `\n\nEstilo de edição definido para este molde: ${style.name} (${style.tier === 'low' ? 'Consumo baixo' : style.tier === 'mid' ? 'Consumo médio' : 'Consumo alto'}).\nUso: ${style.use}\n${(style.specs || []).map(([k, v]) => `- ${k}: ${v}`).join('\n')}`
    : ''

  return [
    `[Genie Studio · Molde: ${molde.emoji} ${molde.name}]`,
    `Formato: ${molde.format} · Duração referência: ${molde.duration}`,
    `Nicho: ${molde.niche}`,
    skillsLine,
    molde.instructions ? `Diretrizes do molde:\n${molde.instructions}` : '',
    taskLine + styleBlock
  ]
    .filter(Boolean)
    .join('\n\n')
}

async function dispatchToHermes(prompt, { submit = false, label = 'Briefing' } = {}) {
  try {
    host.newChat()
    const run = async () => {
      try {
        if (submit) {
          const ok = host.composer?.submit?.('new', prompt)
          if (ok) {
            host.notify({ kind: 'success', message: `${label} enviado para um novo chat do Hermes.` })
            return
          }
        }
        const okDraft = await host.composer?.setDraft?.('new', prompt)
        if (okDraft) {
          host.composer?.focus?.('new')
          host.notify({
            kind: 'success',
            message: `${label} preenchido no chat do Hermes. Revise e pressione Enter.`
          })
          return
        }
      } catch {
        /* fallback para área de transferência */
      }
      await writeClipboardText(prompt)
      host.notify({
        kind: 'info',
        message: `${label} copiado para a área de transferência — cole no chat (Ctrl+V).`
      })
    }

    if (pluginCtx?.setTimeout) {
      pluginCtx.setTimeout(() => void run(), 220)
    } else {
      setTimeout(() => void run(), 220)
    }
  } catch {
    await writeClipboardText(prompt)
    host.notify({ kind: 'info', message: `${label} copiado — cole no chat do Hermes.` })
  }
}

// ── Persistência reativa simples ─────────────────────────────────────────────

function loadInitialState(storageKey) {
  try {
    const saved = pluginCtx?.storage?.get?.(storageKey, null)
    if (saved && typeof saved === 'object') {
      return {
        ...DEFAULT_STATE,
        ...saved,
        moldes: Array.isArray(saved.moldes) ? saved.moldes : [],
        customStyles: Array.isArray(saved.customStyles) ? saved.customStyles : [],
        localIdeas: Array.isArray(saved.localIdeas) ? saved.localIdeas : [],
        uploads: Array.isArray(saved.uploads) ? saved.uploads : DEFAULT_STATE.uploads
      }
    }
  } catch {
    /* usa default */
  }
  return DEFAULT_STATE
}

// ── Componente de Prévia 9:16 do Estilo ──────────────────────────────────────

function StylePoster({ style, active, playing }) {
  const tierLabel =
    style.tier === 'low' ? 'Consumo baixo' : style.tier === 'mid' ? 'Consumo médio' : 'Consumo alto'
  const dotCls =
    style.tier === 'low' ? 'gs-dot gs-dot-green' : style.tier === 'mid' ? 'gs-dot gs-dot-amber' : 'gs-dot gs-dot-rose'

  const uploadedImage = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(style.previewImage || '') ? style.previewImage : ''
  const builtIn = DEFAULT_STYLES.includes(style)
  const safeColor = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || '') ? value : fallback
  const bg = safeColor(style.bgColor, '#1d4ed8')
  const accent = safeColor(style.accentColor, '#facc15')
  const svgProps = { viewBox: '0 0 180 300', preserveAspectRatio: 'xMidYMid slice', role: 'presentation', 'aria-hidden': true }
  return h(
    'div',
    { className: `gs-poster${playing ? ' gs-playing' : ''}` },
    uploadedImage
      ? h('img', { src: uploadedImage, alt: style.name })
      : builtIn
        ? h('svg', { ...svgProps, dangerouslySetInnerHTML: { __html: style.art } })
        : h('svg', svgProps,
            h('rect', { width: 180, height: 300, fill: bg }),
            h('circle', { cx: 90, cy: 128, r: 46, fill: accent, opacity: 0.28, className: 'gs-m-pulse' }),
            h('rect', { x: 18, y: 102, width: 144, height: 58, rx: 10, fill: '#09090b', opacity: 0.82, className: 'gs-m-float' }),
            h('text', { x: 90, y: 137, textAnchor: 'middle', fill: accent, fontFamily: 'Arial Black,sans-serif', fontSize: 14, fontWeight: 900 }, String(style.name || '').slice(0, 14).toUpperCase())),
    h('span', { className: 'gs-tier-pill', 'data-tier': style.tier }, h('span', { className: dotCls }), tierLabel),
    active ? h('span', { className: 'gs-in-use-badge' }, 'Em uso') : null
  )
}

// ── Modais (Criar/Editar Molde, Inspecionar Estilo, Criar Estilo, Nova Ideia, Novo Upload) ──

function MoldeModal({ open, initial, allStyles, onClose, onSave, onDelete }) {
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState('🧠')
  const [format, setFormat] = useState('Vídeo Longo')
  const [duration, setDuration] = useState('12–15 min')
  const [niche, setNiche] = useState('')
  const [defaultStyleId, setDefaultStyleId] = useState('')
  const [skills, setSkills] = useState([])
  const [customSkill, setCustomSkill] = useState('')
  const [instructions, setInstructions] = useState('')

  useEffect(() => {
    if (!open) return
    setName(initial?.name || '')
    setEmoji(initial?.emoji || '🎬')
    setFormat(initial?.format || 'Vídeo Longo')
    setDuration(initial?.duration || '12–15 min')
    setNiche(initial?.niche || '')
    setDefaultStyleId(initial?.defaultStyleId || allStyles[0]?.id || '')
    setSkills(Array.isArray(initial?.skills) ? [...initial.skills] : [])
    setCustomSkill('')
    setInstructions(initial?.instructions || '')
  }, [open, initial, allStyles])

  if (!open) return null

  const toggleSkill = sk => {
    setSkills(prev => (prev.includes(sk) ? prev.filter(s => s !== sk) : [...prev, sk]))
  }

  const addCustomSkill = () => {
    const clean = customSkill.trim()
    if (!clean) return
    if (!skills.includes(clean)) setSkills(prev => [...prev, clean])
    setCustomSkill('')
  }

  const handleSubmit = e => {
    e.preventDefault()
    if (!name.trim()) {
      host.notify({ kind: 'warning', message: 'Digite um nome para o molde.' })
      return
    }
    onSave({
      id: initial?.id || `${makeSlug(name)}-${Date.now().toString(36).slice(-4)}`,
      name: name.trim(),
      emoji: emoji.trim() || '🎬',
      format,
      duration: duration.trim() || '12–15 min',
      niche: niche.trim(),
      defaultStyleId,
      skills,
      instructions: instructions.trim()
    })
  }

  return h(
    'div',
    { className: 'gs-modal-backdrop', onClick: e => e.target === e.currentTarget && onClose() },
    h(
      'form',
      { className: 'gs-modal', onSubmit: handleSubmit },
      h(
        'div',
        { className: 'gs-modal-head' },
        h('h2', { className: 'gs-modal-title' }, initial ? `Editar molde · ${initial.name}` : 'Novo molde de canal'),
        h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onClose }, 'Fechar')
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Ícone do canal / molde'),
        h(
          'div',
          { className: 'gs-emoji-grid' },
          EMOJI_CHOICES.map(em =>
            h(
              'button',
              {
                key: em,
                type: 'button',
                className: 'gs-emoji-btn',
                'data-active': String(emoji === em),
                onClick: () => setEmoji(em)
              },
              em
            )
          )
        )
      ),
      h(
        'div',
        { className: 'gs-form-grid' },
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Nome do molde *'),
          h('input', {
            className: 'gs-input',
            value: name,
            onChange: e => setName(e.target.value),
            placeholder: 'Ex: Meu Canal Longo, Shorts Diários...'
          })
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Formato'),
          h(
            'select',
            { className: 'gs-select', value: format, onChange: e => setFormat(e.target.value) },
            h('option', { value: 'Vídeo Longo' }, 'Vídeo Longo'),
            h('option', { value: 'Shorts / Reels' }, 'Shorts / Reels'),
            h('option', { value: 'Híbrido' }, 'Híbrido'),
            h('option', { value: 'Série' }, 'Série'),
            h('option', { value: 'Análise & Otimização' }, 'Análise & Otimização')
          )
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Duração alvo'),
          h('input', {
            className: 'gs-input',
            value: duration,
            onChange: e => setDuration(e.target.value),
            placeholder: '12–15 min ou 25–35 s'
          })
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Estilo de edição padrão'),
          h(
            'select',
            { className: 'gs-select', value: defaultStyleId, onChange: e => setDefaultStyleId(e.target.value) },
            h('option', { value: '' }, 'Sem estilo fixo'),
            allStyles.map(st => h('option', { key: st.id, value: st.id }, `${st.name} (${st.tier})`))
          )
        )
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Nicho e posicionamento'),
        h('input', {
          className: 'gs-input',
          value: niche,
          onChange: e => setNiche(e.target.value),
          placeholder: 'Ex.: educação, cultura ou projetos manuais'
        })
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Skills do Hermes vinculadas'),
        h(
          'div',
          { className: 'gs-skill-chips' },
          KNOWN_SKILLS.map(sk =>
            h(
              'button',
              {
                key: sk,
                type: 'button',
                className: 'gs-chip gs-chip-btn',
                'data-active': String(skills.includes(sk)),
                onClick: () => toggleSkill(sk)
              },
              sk
            )
          )
        ),
        h(
          'div',
          { className: 'gs-row', style: { marginTop: '8px' } },
          h('input', {
            className: 'gs-input',
            style: { flex: 1 },
            value: customSkill,
            onChange: e => setCustomSkill(e.target.value),
            placeholder: 'Adicionar outra skill pelo nome...'
          }),
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: addCustomSkill }, '+ Skill')
        )
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Regras editoriais / Prompt-base do molde'),
        h('textarea', {
          className: 'gs-textarea',
          value: instructions,
          onChange: e => setInstructions(e.target.value),
          placeholder: 'Instruções permanentes que o Hermes deve seguir ao produzir para este canal...'
        })
      ),
      h(
        'div',
        { className: 'gs-sec-head' },
        initial && onDelete
          ? h(
              'button',
              { type: 'button', className: 'gs-btn gs-btn-danger', onClick: () => onDelete(initial.id) },
              'Excluir molde'
            )
          : h('span'),
        h(
          'div',
          { className: 'gs-row' },
          h('button', { type: 'button', className: 'gs-btn', onClick: onClose }, 'Cancelar'),
          h('button', { type: 'submit', className: 'gs-btn gs-btn-primary' }, initial ? 'Salvar alterações' : 'Criar molde')
        )
      )
    )
  )
}

function StyleInspectorModal({ style, activeMolde, isApplied, onClose, onApply, onDelete }) {
  const [playing, setPlaying] = useState(true)
  if (!style) return null

  return h(
    'div',
    { className: 'gs-modal-backdrop', onClick: e => e.target === e.currentTarget && onClose() },
    h(
      'div',
      { className: 'gs-modal' },
      h(
        'div',
        { className: 'gs-modal-head' },
        h(
          'div',
          null,
          h('h2', { className: 'gs-modal-title' }, style.name),
          h('div', { className: 'gs-sec-sub', style: { marginTop: '3px' } }, style.tag || 'Estilo de edição')
        ),
        h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onClose }, 'Fechar')
      ),
      h(
        'div',
        { className: 'gs-inspect-layout' },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          h(StylePoster, { style, active: isApplied, playing }),
          !style.previewImage
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'gs-btn gs-btn-sm',
                  onClick: () => setPlaying(p => !p)
                },
                playing ? 'Pausar animação' : 'Animar prévia'
              )
            : null
        ),
        h(
          'div',
          null,
          h('p', { style: { margin: '0 0 12px', color: 'var(--gs-text-2)' } }, style.use),
          h(
            'div',
            { className: 'gs-spec-list' },
            (style.specs || []).map(([k, v], idx) =>
              h(
                'div',
                { key: idx, className: 'gs-spec-item' },
                h('div', { className: 'gs-spec-k' }, k),
                h('p', { className: 'gs-spec-v' }, v)
              )
            )
          )
        )
      ),
      h(
        'div',
        { className: 'gs-sec-head' },
        style.custom && onDelete
          ? h(
              'button',
              { type: 'button', className: 'gs-btn gs-btn-danger', onClick: () => onDelete(style.id) },
              'Excluir estilo'
            )
          : h('span', { className: 'gs-dim', style: { fontSize: '12px' } }, 'Estilo integrado do catálogo'),
        h(
          'div',
          { className: 'gs-row' },
          h(
            'button',
            {
              type: 'button',
              className: 'gs-btn',
              onClick: () => {
                const text = `Estilo de edição: ${style.name}\n${style.use}\n${(style.specs || []).map(([k, v]) => `- ${k}: ${v}`).join('\n')}`
                void writeClipboardText(text)
                host.notify({ kind: 'success', message: 'Especificações do estilo copiadas.' })
              }
            },
            'Copiar regras'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'gs-btn gs-btn-primary',
              disabled: isApplied,
              onClick: () => onApply(style)
            },
            isApplied
              ? `Em uso em ${activeMolde?.name || 'molde'}`
              : `Aplicar em ${activeMolde?.name || 'molde ativo'}`
          )
        )
      )
    )
  )
}

function CreateStyleModal({ open, onClose, onSave }) {
  const [name, setName] = useState('')
  const [tier, setTier] = useState('low')
  const [tag, setTag] = useState('')
  const [use, setUse] = useState('')
  const [ritmo, setRitmo] = useState('')
  const [texto, setTexto] = useState('')
  const [som, setSom] = useState('')
  const [material, setMaterial] = useState('')
  const [bgColor, setBgColor] = useState('#1d4ed8')
  const [accentColor, setAccentColor] = useState('#facc15')
  const [previewImage, setPreviewImage] = useState('')

  useEffect(() => {
    if (!open) return
    setName('')
    setTier('low')
    setTag('')
    setUse('')
    setRitmo('')
    setTexto('')
    setSom('')
    setMaterial('')
    setBgColor('#1d4ed8')
    setAccentColor('#facc15')
    setPreviewImage('')
  }, [open])

  if (!open) return null

  const handleImageFile = e => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!/^image\/(?:png|jpe?g|gif|webp|avif)$/i.test(file.type) || file.size > 6 * 1024 * 1024) {
      host.notify({ kind: 'warning', message: 'Use uma imagem PNG, JPEG, GIF, WebP ou AVIF de até 6 MB.' })
      return
    }
    const reader = new FileReader()
    reader.onload = () => setPreviewImage(String(reader.result || ''))
    reader.readAsDataURL(file)
  }

  const handleSubmit = e => {
    e.preventDefault()
    if (!name.trim()) {
      host.notify({ kind: 'warning', message: 'Dê um nome ao novo estilo de edição.' })
      return
    }
    onSave({
      id: `custom-${makeSlug(name)}-${Date.now().toString(36).slice(-4)}`,
      custom: true,
      tier,
      name: name.trim(),
      tag: tag.trim() || 'Estilo personalizado',
      use: use.trim() || 'Estilo personalizado configurado no Genie Studio.',
      previewImage: previewImage || '',
      bgColor,
      accentColor,
      specs: [
        ['Ritmo', ritmo.trim() || 'Definido conforme narração.'],
        ['Texto em tela', texto.trim() || 'Palavras-chave de alto contraste.'],
        ['Som', som.trim() || 'Narração limpa em primeiro plano.'],
        ['Material', material.trim() || 'Assets próprios / código.']
      ]
    })
  }

  return h(
    'div',
    { className: 'gs-modal-backdrop', onClick: e => e.target === e.currentTarget && onClose() },
    h(
      'form',
      { className: 'gs-modal', onSubmit: handleSubmit },
      h(
        'div',
        { className: 'gs-modal-head' },
        h('h2', { className: 'gs-modal-title' }, 'Novo estilo de edição'),
        h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onClose }, 'Fechar')
      ),
      h(
        'div',
        { className: 'gs-form-grid' },
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Nome do estilo *'),
          h('input', {
            className: 'gs-input',
            value: name,
            onChange: e => setName(e.target.value),
            placeholder: 'Ex: Motion Noir Rápido'
          })
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Nível de consumo'),
          h(
            'select',
            { className: 'gs-select', value: tier, onChange: e => setTier(e.target.value) },
            h('option', { value: 'low' }, 'Consumo baixo'),
            h('option', { value: 'mid' }, 'Consumo médio'),
            h('option', { value: 'high' }, 'Consumo alto')
          )
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Rótulo curto'),
          h('input', {
            className: 'gs-input',
            value: tag,
            onChange: e => setTag(e.target.value),
            placeholder: 'Ex: 9:16 · Remotion'
          })
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Capa / GIF real (opcional)'),
          h('input', {
            type: 'file',
            accept: 'image/png,image/jpeg,image/gif,image/webp,image/avif',
            className: 'gs-input',
            style: { padding: '5px 8px' },
            onChange: handleImageFile
          })
        )
      ),
      !previewImage
        ? h(
            'div',
            { className: 'gs-form-grid' },
            h(
              'div',
              null,
              h('label', { className: 'gs-label' }, 'Cor de fundo do card'),
              h('input', { type: 'color', value: bgColor, onChange: e => setBgColor(e.target.value), className: 'gs-input', style: { height: '36px', padding: '2px' } })
            ),
            h(
              'div',
              null,
              h('label', { className: 'gs-label' }, 'Cor de destaque'),
              h('input', { type: 'color', value: accentColor, onChange: e => setAccentColor(e.target.value), className: 'gs-input', style: { height: '36px', padding: '2px' } })
            )
          )
        : null,
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Quando usar este estilo'),
        h('input', {
          className: 'gs-input',
          value: use,
          onChange: e => setUse(e.target.value),
          placeholder: 'Descreva o propósito narrativo/visual...'
        })
      ),
      h(
        'div',
        { className: 'gs-form-grid' },
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Ritmo'),
          h('input', { className: 'gs-input', value: ritmo, onChange: e => setRitmo(e.target.value) })
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Texto em tela'),
          h('input', { className: 'gs-input', value: texto, onChange: e => setTexto(e.target.value) })
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Som'),
          h('input', { className: 'gs-input', value: som, onChange: e => setSom(e.target.value) })
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Material / Stack'),
          h('input', { className: 'gs-input', value: material, onChange: e => setMaterial(e.target.value) })
        )
      ),
      h(
        'div',
        { className: 'gs-row', style: { justifyContent: 'flex-end' } },
        h('button', { type: 'button', className: 'gs-btn', onClick: onClose }, 'Cancelar'),
        h('button', { type: 'submit', className: 'gs-btn gs-btn-primary' }, 'Salvar estilo')
      )
    )
  )
}

function IdeaModal({ open, onClose, onSave }) {
  const [title, setTitle] = useState('')
  const [topic, setTopic] = useState('')
  const [question, setQuestion] = useState('')
  const [angle, setAngle] = useState('')
  const [concepts, setConcepts] = useState('')

  useEffect(() => {
    if (!open) return
    setTitle('')
    setTopic('')
    setQuestion('')
    setAngle('')
    setConcepts('')
  }, [open])

  if (!open) return null

  const handleSubmit = e => {
    e.preventDefault()
    if (!title.trim()) {
      host.notify({ kind: 'warning', message: 'Informe um título provisório para a ideia.' })
      return
    }
    onSave({
      id: `idea-${makeSlug(title)}-${Date.now().toString(36).slice(-4)}`,
      source: 'local',
      status: 'radar',
      completed_at: new Date().toISOString().slice(0, 10),
      title: title.trim(),
      topic: topic.trim(),
      central_question: question.trim(),
      angle: angle.trim(),
      concepts: concepts
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    })
  }

  return h(
    'div',
    { className: 'gs-modal-backdrop', onClick: e => e.target === e.currentTarget && onClose() },
    h(
      'form',
      { className: 'gs-modal', onSubmit: handleSubmit },
      h(
        'div',
        { className: 'gs-modal-head' },
        h('h2', { className: 'gs-modal-title' }, 'Nova ideia de vídeo'),
        h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onClose }, 'Fechar')
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Título provisório / Promessa *'),
        h('input', {
          className: 'gs-input',
          value: title,
          onChange: e => setTitle(e.target.value),
          placeholder: 'Digite o título ou a pergunta da pauta'
        })
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Tema / Trend gatilho'),
        h('input', { className: 'gs-input', value: topic, onChange: e => setTopic(e.target.value) })
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Pergunta central'),
        h('input', { className: 'gs-input', value: question, onChange: e => setQuestion(e.target.value) })
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Ângulo / Recorte original'),
        h('textarea', { className: 'gs-textarea', value: angle, onChange: e => setAngle(e.target.value) })
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Conceitos / Tags (separados por vírgula)'),
        h('input', {
          className: 'gs-input',
          value: concepts,
          onChange: e => setConcepts(e.target.value),
          placeholder: 'Separe os conceitos por vírgulas'
        })
      ),
      h(
        'div',
        { className: 'gs-row', style: { justifyContent: 'flex-end' } },
        h('button', { type: 'button', className: 'gs-btn', onClick: onClose }, 'Cancelar'),
        h('button', { type: 'submit', className: 'gs-btn gs-btn-primary' }, 'Salvar ideia')
      )
    )
  )
}

function UploadDialog({ children, onClose, titleId, initialFocus }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    initialFocus?.current?.focus()
    return () => { if (dialog.open) dialog.close() }
  }, [initialFocus])
  return h('dialog', {
    ref, className: 'gs-upload-dialog', 'aria-labelledby': titleId,
    onCancel: event => { event.preventDefault(); onClose() },
    onClick: event => { if (event.target === event.currentTarget) onClose() }
  }, children)
}

function uploadReview(item) {
  const checks = Array.isArray(item.checklist) ? item.checklist.filter(c => c && typeof c.id === 'string') : []
  const done = checks.filter(c => c.done).length
  return { checks, done, pct: checks.length ? Math.round(100 * done / checks.length) : null }
}

function uploadDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : ''
}

const uploadDateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeZone: 'UTC' })
const uploadDateLabel = value => uploadDateFormat.format(new Date(`${value}T00:00:00Z`))

function uploadCover(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

function UploadEditor({ initial, activeMolde, moldes, allStyles, onClose, onSave }) {
  const [title, setTitle] = useState(initial?.title || '')
  const [moldeId, setMoldeId] = useState(initial?.moldeId ?? activeMolde?.id ?? '')
  const [styleId, setStyleId] = useState(initial?.styleId ?? activeMolde?.defaultStyleId ?? '')
  const [stage, setStage] = useState(UPLOAD_STAGES.some(s => s.id === initial?.stage) ? initial.stage : 'radar')
  const [dueDate, setDueDate] = useState(uploadDate(initial?.dueDate))
  const [scheduledDate, setScheduledDate] = useState(uploadDate(initial?.scheduledDate))
  const [notes, setNotes] = useState(initial?.notes || '')
  const [coverUrl, setCoverUrl] = useState(initial?.coverUrl || '')
  const [error, setError] = useState('')
  const titleInput = useRef(null)
  const handleSubmit = event => {
    event.preventDefault()
    if (!title.trim()) return setError('Informe um título para o vídeo.')
    const cover = uploadCover(coverUrl.trim())
    if (coverUrl.trim() && !cover) return setError('Use um link HTTPS válido para a imagem da capa.')
    onSave({
      ...initial,
      id: initial?.id || `up-${makeSlug(title)}-${Date.now().toString(36)}`,
      title: title.trim(), moldeId, styleId, stage, dueDate, scheduledDate,
      notes: notes.trim(), coverUrl: cover,
      checklist: Array.isArray(initial?.checklist) ? initial.checklist : DEFAULT_CHECKLIST.map(c => ({ ...c }))
    })
  }
  const field = (label, id, control, { wide, hint } = {}) => h('div', { className: 'gs-upload-field', 'data-wide': String(Boolean(wide)) },
    h('label', { htmlFor: id, className: 'gs-label' }, label), control,
    hint ? h('small', { id: `${id}-hint` }, hint) : null)
  return h(UploadDialog, { titleId: 'gs-upload-editor-title', onClose, initialFocus: titleInput },
    h('form', { className: 'gs-upload-dialog-inner', onSubmit: handleSubmit },
      h('header', { className: 'gs-upload-dialog-head' },
        h('div', null, h('div', { className: 'gs-eyebrow' }, 'Fila local'),
          h('h2', { id: 'gs-upload-editor-title' }, initial ? 'Editar vídeo' : 'Adicionar vídeo'),
          h('p', null, 'Este registro não envia arquivos ao YouTube.')),
        h('button', { type: 'button', className: 'gs-btn gs-btn-icon', 'aria-label': 'Fechar', onClick: onClose }, h(Codicon, { name: 'close' }))),
      h('div', { className: 'gs-upload-fields' },
        field('Título do vídeo', 'gs-upload-title', h('input', { ref: titleInput, id: 'gs-upload-title', className: 'gs-input', required: true, value: title, onChange: e => setTitle(e.target.value) }), { wide: true }),
        field('Molde / Canal', 'gs-upload-molde', h('select', { id: 'gs-upload-molde', className: 'gs-select', value: moldeId, onChange: e => {
          const id = e.target.value
          setMoldeId(id)
          setStyleId(moldes.find(m => m.id === id)?.defaultStyleId || '')
        } }, h('option', { value: '' }, 'Sem molde'), moldeId && !moldes.some(m => m.id === moldeId) ? h('option', { value: moldeId }, 'Molde indisponível') : null,
        moldes.map(m => h('option', { key: m.id, value: m.id }, m.name)))),
        field('Estilo de edição', 'gs-upload-style', h('select', { id: 'gs-upload-style', className: 'gs-select', value: styleId, onChange: e => setStyleId(e.target.value) },
          h('option', { value: '' }, 'Sem estilo'), styleId && !allStyles.some(s => s.id === styleId) ? h('option', { value: styleId }, 'Estilo indisponível') : null,
          allStyles.map(s => h('option', { key: s.id, value: s.id }, s.name)))),
        initial ? null : field('Etapa inicial', 'gs-upload-stage', h('select', { id: 'gs-upload-stage', className: 'gs-select', value: stage, onChange: e => setStage(e.target.value) },
          UPLOAD_STAGES.filter(s => s.id !== 'published').map(s => h('option', { key: s.id, value: s.id }, s.label))), { wide: true }),
        field('Prazo interno', 'gs-upload-due', h('input', { id: 'gs-upload-due', type: 'date', className: 'gs-input', value: dueDate, onChange: e => setDueDate(e.target.value) })),
        initial?.stage === 'published' ? null : field('Publicação planejada', 'gs-upload-scheduled', h('input', {
          id: 'gs-upload-scheduled', type: 'date', className: 'gs-input', value: scheduledDate, 'aria-describedby': 'gs-upload-scheduled-hint', onChange: e => setScheduledDate(e.target.value)
        }), { hint: 'Opcional. Não agenda no YouTube.' }),
        field('Link da capa (opcional)', 'gs-upload-cover', h('input', { id: 'gs-upload-cover', type: 'url', className: 'gs-input', placeholder: 'https://…', value: coverUrl, onChange: e => setCoverUrl(e.target.value) }), { wide: true }),
        field('Notas / caminho do roteiro', 'gs-upload-notes', h('textarea', { id: 'gs-upload-notes', rows: 3, className: 'gs-textarea', value: notes, onChange: e => setNotes(e.target.value) }), { wide: true })),
      error ? h('p', { role: 'alert' }, error) : null,
      h('footer', { className: 'gs-upload-dialog-foot' },
        h('button', { type: 'button', className: 'gs-btn', onClick: onClose }, 'Cancelar'),
        h('button', { type: 'submit', className: 'gs-btn gs-btn-primary' }, initial ? 'Salvar alterações' : 'Adicionar à produção'))))
}

const UPLOAD_CHECK_ICONS = { title: 'symbol-text', thumbs: 'file-media', hook: 'book', audio: 'unmute', seo: 'tag', d3: 'graph' }

function UploadReviewDialog({ item, molde, onClose, onToggle, onEdit, onMove, onRemove, onBrief }) {
  const [confirm, setConfirm] = useState('')
  const stageIndex = Math.max(0, UPLOAD_STAGES.findIndex(s => s.id === item.stage))
  const previous = UPLOAD_STAGES[stageIndex - 1]
  const next = UPLOAD_STAGES[stageIndex + 1]
  const { checks, done, pct } = uploadReview(item)
  return h(UploadDialog, { titleId: 'gs-upload-review-title', onClose },
    h('div', { className: 'gs-upload-dialog-inner' },
      h('header', { className: 'gs-upload-dialog-head' },
        h('div', null, h('div', { className: 'gs-eyebrow' }, 'Checklist de produção'),
          h('h2', { id: 'gs-upload-review-title' }, item.title),
          h('p', null, [molde?.name, UPLOAD_STAGES[stageIndex].label].filter(Boolean).join(' · '))),
        h('button', { type: 'button', className: 'gs-btn gs-btn-icon', 'aria-label': 'Fechar checklist', onClick: onClose }, h(Codicon, { name: 'close' }))),
      h(UploadProgress, { done, total: checks.length, pct }),
      checks.length ? h('ul', { className: 'gs-checklist' }, checks.map(c => h('li', { key: c.id },
        h('label', null,
          h('span', null, c.label),
          h('input', { type: 'checkbox', checked: Boolean(c.done), onChange: () => onToggle(c.id) }),
          h('span', { className: 'gs-checklist-display', 'aria-hidden': true }, c.done ? h(Codicon, { name: 'check', size: '0.7rem' }) : null),
          h('small', { 'aria-hidden': true }, h(Codicon, { name: UPLOAD_CHECK_ICONS[c.id] || 'checklist', size: '0.86rem' })))))) : null,
      item.notes ? h('p', { className: 'gs-upload-notes' }, item.notes) : null,
      confirm ? h('div', { className: 'gs-upload-confirm' },
        h('p', null, confirm === 'remove' ? 'Remover este vídeo e seu checklist da fila local?' : 'O vídeo já foi publicado? Esta ação registra a publicação só no Studio.'),
        h('div', { className: 'gs-row' },
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => setConfirm('') }, 'Voltar'),
          h('button', { type: 'button', className: `gs-btn gs-btn-sm ${confirm === 'remove' ? 'gs-btn-danger' : 'gs-btn-primary'}`, onClick: () => {
            if (confirm === 'remove') onRemove()
            else { setConfirm(''); onMove(1) }
          } }, confirm === 'remove' ? 'Confirmar remoção' : 'Confirmar publicação'))) : null,
      h('footer', { className: 'gs-upload-dialog-foot' },
        h('div', { className: 'gs-row' },
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onEdit }, 'Editar dados'),
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onBrief }, 'Abrir rascunho no Hermes'),
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => setConfirm('remove') }, 'Remover')),
        h('div', { className: 'gs-row' },
          previous ? h('button', { type: 'button', className: 'gs-btn gs-btn-sm', title: previous.label, onClick: () => { setConfirm(''); onMove(-1) } }, 'Voltar etapa') : null,
          next ? h('button', { type: 'button', className: 'gs-btn gs-btn-sm gs-btn-primary', title: next.label, onClick: () => {
            if (next.id === 'published') setConfirm('publish')
            else { setConfirm(''); onMove(1) }
          } }, next.id === 'published' ? 'Registrar publicação' : 'Avançar etapa') : null))))
}

const UPLOAD_VIEWS = [
  { id: 'production', label: 'Produção', empty: 'Nenhum vídeo em produção', hint: 'Adicione um vídeo para acompanhar o trabalho da ideia à edição.' },
  { id: 'ready', label: 'Fila de Upload', empty: 'Nenhum vídeo na fila', hint: 'Vídeos movidos para “Pronto para upload” aparecem aqui.' },
  { id: 'scheduled', label: 'Agenda', empty: 'Nenhuma publicação planejada', hint: 'Abra um vídeo e use “Editar dados” para incluir uma data na agenda local.' },
  { id: 'published', label: 'Publicados', empty: 'Nenhuma publicação registrada', hint: 'Registre aqui a publicação de vídeos que já foram ao ar.' }
]

function uploadView(item) {
  return item.stage === 'published' ? 'published' : item.stage === 'ready' ? 'ready' : 'production'
}

function UploadProgress({ done, total, pct }) {
  return h('div', { className: 'gs-queue-progress' },
    h('div', { className: 'gs-queue-progress-head' },
      h('span', null, total ? `${done} de ${total} verificações concluídas` : 'Sem itens no checklist'),
      h('strong', { className: 'gs-queue-pct' }, pct === null ? '—' : `${pct}%`)),
    pct === null ? null : h('div', { className: 'gs-queue-meter', role: 'progressbar', 'aria-label': 'Progresso do checklist', 'aria-valuenow': pct, 'aria-valuetext': `${done} de ${total} verificações concluídas` },
      h('span', { style: { width: `${pct}%` } })))
}

function UploadCover({ item }) {
  const url = uploadCover(item.coverUrl)
  const [failedUrl, setFailedUrl] = useState('')
  return h('span', { className: 'gs-queue-thumb', 'aria-hidden': true },
    h('span', { className: 'gs-queue-thumb-placeholder' }, h(Codicon, { name: 'file-media', size: '1.15rem' }), h('small', null, 'Sem capa')),
    url && url !== failedUrl ? h('img', { src: url, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', onError: () => setFailedUrl(url) }) : null)
}

function UploadQueue({ uploads, moldes, styles, activeMolde, onSave, onMove, onToggle, onRemove }) {
  const [view, setView] = useState('production')
  const [query, setQuery] = useState('')
  const [overlay, setOverlay] = useState(null)
  const add = useRef(null)
  const trigger = useRef(null)
  const opened = useRef(false)
  const item = overlay?.id ? uploads.find(u => u?.id === overlay.id) : null
  const getMolde = id => moldes.find(m => m.id === id)
  const getStyle = id => styles.find(s => s.id === id)
  const counts = { production: [], ready: [], scheduled: [], published: [] }
  for (const u of uploads) {
    if (!u || typeof u.id !== 'string') continue
    const section = uploadView(u)
    counts[section].push(u)
    if (section !== 'published' && uploadDate(u.scheduledDate)) counts.scheduled.push(u)
  }
  counts.scheduled.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))
  const current = UPLOAD_VIEWS.find(v => v.id === view)
  const normalize = text => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR')
  const q = normalize(query.trim())
  const rows = counts[view].filter(u => !q || normalize([u.title, getMolde(u.moldeId)?.name, getStyle(u.styleId)?.name].filter(Boolean).join(' ')).includes(q))
  const focus = view === 'production' && !q ? rows[0] : null
  const open = (event, kind, id) => {
    trigger.current = event.currentTarget
    opened.current = true
    setOverlay({ kind, id })
  }
  const close = () => setOverlay(null)
  useEffect(() => {
    if (!overlay && opened.current) {
      opened.current = false
      const target = trigger.current?.isConnected ? trigger.current : add.current
      target?.focus()
    }
  }, [overlay])
  const switchTo = next => { setView(next); setQuery('') }
  const meta = (u, includeStyle) => {
    const stage = UPLOAD_STAGES.find(s => s.id === u.stage)
    const date = view === 'scheduled' ? uploadDate(u.scheduledDate) : view !== 'published' ? uploadDate(u.dueDate) : ''
    return h('span', { className: 'gs-queue-meta' },
      h('span', { className: 'gs-queue-status', 'data-stage': u.stage }, h('i', { 'aria-hidden': true }), stage?.label || 'Etapa a confirmar'),
      h('span', null, getMolde(u.moldeId)?.name || 'Sem molde'),
      includeStyle && getStyle(u.styleId) ? h('span', null, getStyle(u.styleId).name) : null,
      date ? h('time', { dateTime: date }, `${view === 'scheduled' ? 'Planejado' : 'Prazo'}: ${uploadDateLabel(date)}`) : null)
  }
  return h('section', { className: 'gs-queue', 'aria-labelledby': 'gs-queue-title' },
    h('header', { className: 'gs-queue-title' },
      h('div', null, h('div', { className: 'gs-eyebrow' }, 'Mesa de produção'),
        h('h1', { id: 'gs-queue-title' }, 'Upload'),
        h('p', null, 'Acompanhe a produção, revise as pendências e prepare a publicação.')),
      h('button', { ref: add, type: 'button', className: 'gs-btn gs-btn-primary gs-queue-add', onClick: e => open(e, 'edit') },
        h(Codicon, { name: 'add' }), 'Adicionar vídeo')),
    h('div', { className: 'gs-queue-bar' },
      h('div', { className: 'gs-queue-segments', role: 'group', 'aria-label': 'Visões da fila' },
        UPLOAD_VIEWS.map(v => h('button', { key: v.id, type: 'button', className: 'gs-queue-segment', 'aria-pressed': view === v.id, onClick: () => switchTo(v.id) },
          h('span', null, v.label), h('span', { className: 'gs-queue-n' }, counts[v.id].length)))),
      counts[view].length > 0 ? h('label', { className: 'gs-queue-search' },
        h('span', { 'aria-hidden': true }, h(Codicon, { name: 'search' })),
        h('input', { type: 'search', className: 'gs-input', 'aria-label': 'Buscar nesta lista', placeholder: 'Buscar nesta lista', value: query, onChange: e => setQuery(e.target.value) })) : null),
    h('div', { className: 'gs-queue-content' },
      view === 'scheduled' ? h('p', { className: 'gs-queue-hint' }, 'Agenda local: estas datas não agendam nem publicam vídeos no YouTube.') : null,
      !rows.length ? h('section', { className: 'gs-queue-empty' },
        h('h2', { role: q ? 'status' : undefined }, q ? 'Nenhum vídeo encontrado' : current.empty),
        h('p', null, q ? 'Tente outro título, canal ou estilo de edição.' : current.hint),
        q ? h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => setQuery('') }, 'Limpar busca') : null) : null,
      focus ? (() => {
        const { checks, done, pct } = uploadReview(focus)
        return h('article', { className: 'gs-queue-focus' },
          h('div', { className: 'gs-queue-focus-head' },
            h('span', { className: 'gs-eyebrow' }, 'Em destaque'),
            h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: e => open(e, 'review', focus.id) },
              h(Codicon, { name: 'checklist' }), 'Ver checklist')),
          h('div', { className: 'gs-queue-focus-body' }, h(UploadCover, { item: focus }),
            h('div', null, h('h2', null, focus.title), meta(focus, true))),
          h(UploadProgress, { done, total: checks.length, pct }))
      })() : null,
      rows.length > (focus ? 1 : 0) ? h('ul', { className: 'gs-queue-list', 'aria-label': current.label },
        (focus ? rows.slice(1) : rows).map(u => {
          const { pct } = uploadReview(u)
          return h('li', { key: u.id }, h('button', { type: 'button', className: 'gs-queue-row', onClick: e => open(e, 'review', u.id) },
            h(UploadCover, { item: u }),
            h('span', { className: 'gs-queue-row-copy' }, h('strong', null, u.title), meta(u, false)),
            h('span', { className: 'gs-queue-pct', 'aria-label': pct === null ? 'Sem checklist' : `${pct}% do checklist` }, pct === null ? '—' : `${pct}%`),
            h('span', { className: 'gs-queue-arrow', 'aria-hidden': true }, h(Codicon, { name: 'chevron-right' }))))
        })) : null),
    overlay?.kind === 'edit' ? h(UploadEditor, { initial: item, activeMolde, moldes, allStyles: styles, onClose: close, onSave: u => {
      onSave(u)
      if (!item) switchTo(uploadView(u))
      close()
    } }) : null,
    overlay?.kind === 'review' && item ? h(UploadReviewDialog, {
      key: item.id, item, molde: getMolde(item.moldeId), onClose: close,
      onToggle: id => onToggle(item.id, id),
      onEdit: () => setOverlay({ id: item.id, kind: 'edit' }),
      onMove: dir => {
        const nextStage = UPLOAD_STAGES[Math.max(0, UPLOAD_STAGES.findIndex(s => s.id === item.stage) + dir)]
        if (!nextStage) return
        onMove(item.id, nextStage.id)
        if (uploadView(item) !== uploadView({ stage: nextStage.id })) switchTo(uploadView({ stage: nextStage.id }))
      },
      onRemove: () => { onRemove(item.id); close() },
      onBrief: () => {
        const prompt = `Vídeo na etapa “${UPLOAD_STAGES.find(s => s.id === item.stage)?.label || 'a confirmar'}”: “${item.title}” (${getMolde(item.moldeId)?.name || 'Sem molde'} · Estilo: ${getStyle(item.styleId)?.name || 'Padrão'}).\nNotas: ${item.notes || 'Sem notas'}.\nAjude-me a concluir esta etapa respeitando o fluxo editorial e as aprovações.`
        close()
        void dispatchToHermes(prompt, { submit: false, label: 'Etapa de produção' })
      }
    }) : null)
}
// ── Cache de thumbnails locais + Modal de Sync YouTube Studio ───────────────

function VideoThumb({ video, backendAvailable, localImport }) {
  const [src, setSrc] = useState('')

  useEffect(() => {
    let alive = true
    if (src || !backendAvailable || !video?._has_local_thumb || !pluginCtx?.rest) return
    pluginCtx
      .rest(`/thumb-b64/${encodeURIComponent(video.id)}`)
      .then(res => {
        if (!alive || !res?.ok || !res.url) return
        setSrc(res.url)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [video.id, video._has_local_thumb, backendAvailable, src])

  const fallbackUrl = localImport ? '' : (video.thumbnail?.url || (video.youtube_video_id ? `https://i.ytimg.com/vi/${video.youtube_video_id}/hqdefault.jpg` : ''))
  const imgSrc = src || fallbackUrl

  return h(
    'div',
    { className: 'gs-vid-thumb' },
    imgSrc
      ? h('img', { src: imgSrc, alt: video.titulo || video.id, loading: 'lazy' })
      : h('span', null, video.thumbnail?.texto_na_imagem || 'Sem miniatura local')
  )
}

function SyncYouTubeModal({ open, syncStatus, syncReady, onClose, onStart }) {
  const [limit, setLimit] = useState('0')
  const [updateExisting, setUpdateExisting] = useState(false)
  const [headless, setHeadless] = useState(false)
  const [allVisibility, setAllVisibility] = useState(false)

  useEffect(() => {
    if (!open) return
    setHeadless(false)
    setAllVisibility(false)
    setUpdateExisting(false)
  }, [open])

  if (!open) return null

  const handleSubmit = e => {
    e.preventDefault()
    if (!syncReady) return
    onStart({
      limit: Number(limit) || 0,
      update_existing: updateExisting,
      headless: Boolean(headless && syncStatus?.has_profile),
      all_visibility: allVisibility
    })
  }

  return h(
    'div',
    { className: 'gs-modal-backdrop', onClick: e => e.target === e.currentTarget && onClose() },
    h(
      'form',
      { className: 'gs-modal', onSubmit: handleSubmit },
      h(
        'div',
        { className: 'gs-modal-head' },
        h(
          'div',
          null,
          h('h2', { className: 'gs-modal-title' }, 'Sincronizar Vídeos Longos do YouTube Studio'),
          h(
            'div',
            { className: 'gs-sec-sub', style: { marginTop: '3px' } },
            'Varre automaticamente todos os vídeos longos, baixa thumbnails e grava em videos.jsonl sem repetir.'
          )
        ),
        h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onClose }, 'Fechar')
      ),
      !syncReady ? h('p', { role: 'status', className: 'gs-muted' }, SYNC_SETUP_MESSAGE) : null,
      h(
        'div',
        { className: 'gs-card', style: { background: 'var(--gs-bg)', gap: '6px' } },
        h('strong', { style: { fontSize: '12.5px' } }, 'O que será coletado automaticamente de cada vídeo longo novo:'),
        h(
          'div',
          { style: { fontSize: '12px', color: 'var(--gs-text-2)', lineHeight: 1.55 } },
          '• Título, Descrição completa, Tags, Data de envio, URL e download da Thumbnail em _analytics/thumbnails/\n' +
            '• Insights: Visualizações, Tempo de exibição (h), Inscritos ganhos, Impressões, CTR %, Espectadores únicos\n' +
            '• Por origem de tráfego: Impressões, CTR %, Visualizações, Duração média e Watch time (h)\n' +
            '• Retenção média (%), Likes / Dislikes / % Gostei, Demografia principal e comparação automática com a baseline'
        )
      ),
      h(
        'div',
        { className: 'gs-form-grid' },
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Quantidade de vídeos novos'),
          h(
            'select',
            { className: 'gs-select', value: limit, onChange: e => setLimit(e.target.value) },
            h('option', { value: '0' }, 'Todos os vídeos longos novos'),
            h('option', { value: '3' }, 'Apenas os 3 mais recentes (teste rápido)'),
            h('option', { value: '10' }, 'Até 10 vídeos novos')
          )
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Sessão do YouTube Studio'),
          h(
            'div',
            { className: 'gs-chip', style: { height: '34px', padding: '0 10px' } },
            h('span', { className: syncStatus?.has_profile ? 'gs-dot gs-dot-green' : 'gs-dot gs-dot-amber' }),
            syncStatus?.has_profile
              ? 'Perfil de navegador isolado disponível'
              : 'Primeiro uso: ao iniciar, faça login na janela isolada do sincronizador.'
          )
        )
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        h(
          'label',
          { className: 'gs-check-row', style: { fontSize: '12.5px', color: 'var(--gs-text)' } },
          h('input', {
            type: 'checkbox',
            checked: !updateExisting,
            onChange: e => setUpdateExisting(!e.target.checked)
          }),
          h('span', null, 'Pular vídeos já existentes em videos.jsonl (sem repetidos — recomendado)')
        ),
        h(
          'label',
          { className: 'gs-check-row', style: { fontSize: '12.5px' } },
          h('input', {
            type: 'checkbox',
            checked: allVisibility,
            onChange: e => setAllVisibility(e.target.checked)
          }),
          h('span', null, 'Incluir vídeos privados/rascunhos (por padrão varre apenas públicos e não listados)')
        ),
        syncStatus?.has_profile
          ? h(
              'label',
              { className: 'gs-check-row', style: { fontSize: '12.5px' } },
              h('input', {
                type: 'checkbox',
                checked: headless,
                onChange: e => setHeadless(e.target.checked)
              }),
              h('span', null, 'Executar em segundo plano sem abrir janela do Chrome (headless)')
            )
          : null
      ),
      h(
        'div',
        { className: 'gs-row', style: { justifyContent: 'flex-end' } },
        h('button', { type: 'button', className: 'gs-btn', onClick: onClose }, 'Cancelar'),
        h(
          'button',
          { type: 'submit', className: 'gs-btn gs-btn-primary', disabled: !syncReady },
          h(Codicon, { name: 'sync', size: '0.8rem' }),
          'Iniciar varredura automática'
        )
      )
    )
  )
}

const HUNT_PRESETS = [
  { id: 'custom', label: 'Busca personalizada', query: '', shortQuery: '' },
  { id: 'tech', label: 'Tecnologia', query: 'tecnologia aplicada guia passo a passo', shortQuery: 'dicas de tecnologia em um minuto' },
  { id: 'making', label: 'Projetos manuais', query: 'projetos manuais em casa passo a passo', shortQuery: 'projetos manuais rápidos' },
  { id: 'science', label: 'Ciência', query: 'como funciona ciência do cotidiano', shortQuery: 'curiosidades de ciência' }
]

function getPresetQuery(presetId, mode) {
  const found = HUNT_PRESETS.find(p => p.id === presetId) || HUNT_PRESETS[0]
  return mode === 'shorts' ? found.shortQuery || found.query : found.query
}

function HuntModal({ open, defaultMode, onClose, onRun }) {
  const [mode, setMode] = useState(defaultMode || 'longos')
  const [preset, setPreset] = useState('custom')
  const [query, setQuery] = useState('')
  const [channels, setChannels] = useState('')
  const [maxChannels, setMaxChannels] = useState('6')

  useEffect(() => {
    if (!open) return
    const nextMode = defaultMode || 'longos'
    setMode(nextMode)
    if (preset !== 'custom') {
      setQuery(getPresetQuery(preset, nextMode))
    }
  }, [open, defaultMode])

  if (!open) return null

  const applyPreset = id => {
    setPreset(id)
    if (id !== 'custom') {
      setQuery(getPresetQuery(id, mode))
    }
  }

  const handleModeChange = nextMode => {
    setMode(nextMode)
    if (preset !== 'custom') {
      setQuery(getPresetQuery(preset, nextMode))
    }
  }

  const handleSubmit = e => {
    e.preventDefault()
    if (!query.trim()) return
    onRun({
      mode,
      query: query.trim(),
      channels: channels.trim(),
      max_channels: Number(maxChannels) || 6
    })
  }

  return h(
    'div',
    { className: 'gs-modal-backdrop', onClick: e => e.target === e.currentTarget && onClose() },
    h(
      'form',
      { className: 'gs-modal', onSubmit: handleSubmit },
      h(
        'div',
        { className: 'gs-modal-head' },
        h(
          'div',
          null,
          h('h2', { className: 'gs-modal-title' }, mode === 'shorts' ? 'Caçar Shorts em alta' : 'Caçar vídeos longos em alta'),
          h('div', { className: 'gs-sec-sub', style: { marginTop: '3px' } }, 'Busca canais reais no YouTube agora e calcula o multiplicador de outlier de cada vídeo.')
        ),
        h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: onClose }, 'Fechar')
      ),
      h(
        'div',
        { className: 'gs-row' },
        HUNT_PRESETS.map(p =>
          h(
            'button',
            {
              key: p.id,
              type: 'button',
              className: 'gs-chip gs-chip-btn',
              'data-active': String(preset === p.id),
              onClick: () => applyPreset(p.id)
            },
            p.label
          )
        )
      ),
      h(
        'div',
        { className: 'gs-form-grid' },
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Formato da caçada'),
          h(
            'select',
            { className: 'gs-select', value: mode, onChange: e => handleModeChange(e.target.value) },
            h('option', { value: 'longos' }, 'Vídeos longos em alta'),
            h('option', { value: 'shorts' }, 'Shorts em alta')
          )
        ),
        h(
          'div',
          null,
          h('label', { className: 'gs-label' }, 'Quantidade de canais'),
          h(
            'select',
            { className: 'gs-select', value: maxChannels, onChange: e => setMaxChannels(e.target.value) },
            h('option', { value: '4' }, '4 canais (muito rápido ~4s)'),
            h('option', { value: '6' }, '6 canais (~6s)'),
            h('option', { value: '10' }, '10 canais (~10s)')
          )
        )
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Palavras-chave de busca (separe múltiplas buscas por vírgula)'),
        h('input', {
          className: 'gs-input',
          value: query,
          onChange: e => {
            setPreset('custom')
            setQuery(e.target.value)
          },
          placeholder: 'Digite um tema ou escolha um preset',
          required: true
        })
      ),
      h(
        'div',
        null,
        h('label', { className: 'gs-label' }, 'Canais específicos para rastrear (opcional, separados por vírgula)'),
        h('input', {
          className: 'gs-input',
          value: channels,
          onChange: e => setChannels(e.target.value),
          placeholder: 'Nome, @handle ou link do YouTube'
        })
      ),
      h(
        'div',
        { className: 'gs-row', style: { justifyContent: 'flex-end' } },
        h('button', { type: 'button', className: 'gs-btn', onClick: onClose }, 'Cancelar'),
        h('button', { type: 'submit', className: 'gs-white-cta' }, 'Caçar agora')
      )
    )
  )
}

function labTime(value, zone) {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf())) return '—'
  const options = { dateStyle: 'short', timeStyle: 'short' }
  try {
    return new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: zone || undefined }).format(date)
  } catch {
    return new Intl.DateTimeFormat('pt-BR', options).format(date)
  }
}

const LAB_CONTRACT = [
  ['subject','Assunto'], ['audience','Público'], ['angle','Ângulo'], ['tension','Tensão real'],
  ['tension_type','Tipo de tensão'], ['central_question','Pergunta central'], ['difference','O que foge do genérico'],
  ['click_reason','Por que clicaria'], ['title','Título escolhido ou recomendado'], ['title_role','O que o título informa'],
  ['thumbnail','Capa escolhida ou recomendada'], ['thumbnail_role','O que a capa acrescenta'], ['promise','Promessa do clique'],
  ['evidence','Fatos, fontes e lastro'], ['hook','Hook / texto de abertura'], ['first_delivery','Primeira entrega (até 30s em longos)'],
  ['payoff','Entrega final'], ['limitations','Limites da promessa']
]
const LAB_ARC = [['block','Bloco / trecho'], ['entry_question','Pergunta de entrada'], ['discovery','Descoberta entregue'],
  ['support','Exemplo, argumento ou fonte'], ['next_question','Por que ver o próximo bloco'], ['revision','O que revisar ou cortar']]
const LAB_TEST = [['hypothesis','Hipótese'], ['evidence','Evidência e fonte'], ['alternatives','O que contraria / outras explicações'],
  ['change','Uma variável a mudar'], ['keep_fixed','O que fica constante'], ['metric','Métrica e segmento'],
  ['window','Janela de comparação'], ['refute','O que refutaria a hipótese'], ['next_video','ID do próximo vídeo'],
  ['result','Resultado real, se já medido'], ['decision','Decisão editorial após observar']]
const LAB_STATES = { planejada:'Planejada', observada:'Observada na base', publicada:'Publicada (confirmada)',
  proposto:'Proposto', planejado:'Planejado', aprovado:'Aprovado', em_teste:'Em teste', concluido:'Concluído', descartado:'Descartado' }
const LAB_ORIGINS = { navegacao:'Navegação', videos_sugeridos:'Sugeridos', pesquisa_do_youtube:'Pesquisa',
  paginas_do_canal:'Páginas do canal', playlists:'Playlists' }
const labLocalNum = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })
const labNum = value => Number.isFinite(value) ? labLocalNum.format(value) : '—'
const labBlankHistory = kind => ({ kind, state: kind === 'test' ? 'planejado' : 'planejada', title: '', thumbnail: '', asset: '', hook: '',
  start: '', end: '', method: '', metric: '', result: '', notes: '' })

function labField(label, value, onChange, opts = {}) {
  const common = { value: value ?? '', onChange: e => onChange(e.target.value), disabled: opts.disabled,
    maxLength: opts.max || 4000, placeholder: opts.placeholder }
  return h('label', { key: label, className: 'gs-lab-field' }, h('span', null, label),
    opts.options ? h('select', common, opts.options.map(([v, text]) => h('option', { key: v, value: v }, text)))
      : opts.type ? h('input', { ...common, type: opts.type }) : h('textarea', { ...common, rows: opts.rows || 2 }))
}

function labMergeDraft(existing, proposal, replace) {
  const out = { ...existing }
  for (const key of ['contract','experiment']) {
    const usable = Object.fromEntries(Object.entries(proposal[key] || {}).filter(([, value]) => value))
    const current = Object.fromEntries(Object.entries(existing[key] || {}).filter(([, value]) => value))
    if (Object.keys(usable).length) out[key] = replace ? { ...current, ...usable } : { ...usable, ...current }
  }
  for (const key of ['titles','covers','arc']) {
    if (proposal[key]?.length && (replace || !existing[key]?.length)) out[key] = proposal[key]
  }
  return out
}

function LabTraffic({ rows, selected, onPick }) {
  const [mode, setMode] = useState('video')
  const [format, setFormat] = useState('longo')
  const [min, setMin] = useState('250')
  const [only, setOnly] = useState(false)
  const current = rows.find(row => row.id === selected)
  const pairKeys = ['navegacao', 'videos_sugeridos']
  const pairs = rows.filter(row => row.format === format).filter(row => !only || pairKeys.every(k => {
    const source = row.sources[k]
    return Number.isFinite(source?.ctr) && !source.suspect && Number.isFinite(source.impressions) && source.impressions >= Number(min || 0)
  }))
  const shown = mode === 'video' ? (current ? [current] : []) : pairs
  const keys = mode === 'video' ? Object.keys(LAB_ORIGINS) : pairKeys
  const scale = Math.max(1, ...shown.flatMap(row => keys.map(k => row.sources[k]).filter(x => x && !x.suspect && Number.isFinite(x.ctr)).map(x => x.ctr)))
  return h('div', { className:'gs-lab-panel' }, h('h2', null, 'CTR por origem'),
    h('div', { className:'gs-lab-actions'},
      h('button', { className:'gs-btn', type:'button', 'aria-pressed':mode==='video', onClick:()=>setMode('video') }, 'Vídeo selecionado'),
      h('button', { className:'gs-btn', type:'button', 'aria-pressed':mode==='pairs', onClick:()=>setMode('pairs') }, 'Navegação × Sugeridos')),
    mode === 'pairs' ? h('div', { className:'gs-lab-select' },
      labField('Formato',format,setFormat,{options:[['longo','Longos'],['short','Shorts']]}),
      labField('Mínimo de impressões por origem',min,setMin,{type:'number'}),
      h('label',null,h('input',{type:'checkbox',checked:only,onChange:e=>setOnly(e.target.checked)}),' Só pares válidos acima do piso')) : null,
    h('p',{className:'gs-lab-note'},`Escala comum: 0–${labNum(scale)}% · ${shown.length} ${shown.length === 1 ? 'vídeo' : 'vídeos'}. A janela e as impressões aparecem em cada linha; idades diferentes não são comparação causal.`),
    h('p',{className:'gs-lab-note'},'Valores suspeitos permanecem visíveis, sem barra e fora da seleção de pares válidos. Ausência de dados não é zero.'),
    shown.length ? shown.map(row => h('figure',{key:row.id,className:'gs-lab-figure'},
      h('figcaption',{className:'gs-lab-detail'}, mode === 'pairs'
        ? h('button',{className:'gs-btn gs-btn-sm',type:'button',onClick:()=>onPick(row.id)},row.title || row.id) : h('strong',null,row.title || row.id),
      h('div',{className:'gs-lab-note'},`${row.window || 'Janela não informada'}${row.published_at ? ` · publicado ${row.published_at}` : ''}${row.updated_at ? ` · base atualizada em ${row.updated_at}` : ''}`),
      row.source ? h('div',{className:'gs-lab-note'},row.source) : null),
      keys.map(k => {
        const x = row.sources[k] || {}
        const valid = Number.isFinite(x.ctr) && !x.suspect
        return h('div',{key:k,className:'gs-lab-chartline'},h('span',null,LAB_ORIGINS[k]),
          h('div',{className:'gs-lab-track','aria-hidden':'true'},valid ? h('div',{className:'gs-lab-bar','data-key':k,'data-lab-bar':'',style:{width:`${(x.ctr/scale)*100}%`}}) : null),
          h('span',null,Number.isFinite(x.ctr) ? `${labNum(x.ctr)}%` : '—',` · ${labNum(x.impressions)} imp.`,
            x.suspect ? h('span',{className:'gs-lab-warning'},' · suspeito') : null))
      }))) : h('p',{className:'gs-lab-note'},'Nenhum dado neste recorte. Selecione um vídeo publicado ou ajuste o filtro.'))
}

function LabCover({ asset }) {
  const [image,setImage] = useState('')
  useEffect(() => {
    let active = true
    void pluginCtx?.rest?.(`/editorial/cover/${encodeURIComponent(asset)}`).then(response => {
      if (active && /^data:image\/(jpeg|png|webp|avif);base64,/.test(response?.url || '')) setImage(response.url)
    }).catch(() => {})
    return () => { active = false }
  },[asset])
  return image ? h('img',{className:'gs-lab-preview',src:image,alt:'Miniatura arquivada na captura'}) : null
}

function LabHistory({ project, entry, setEntry, apiAction, uploadCover, busy, data, hasAnalytics }) {
  const change = (key,value) => setEntry(x=>({...x,[key]:value}))
  return h('div',{className:'gs-lab-stack'},
    h('section',{className:'gs-lab-panel'},h('div',{className:'gs-lab-head'},h('h2',null,'Registrar versão ou teste'),
      hasAnalytics ? h('button',{type:'button',className:'gs-btn',disabled:busy,onClick:()=>void apiAction('import-current')},'Importar versão atual da base') : null),
      h('p',{className:'gs-lab-note'},'A importação congela os dados observados. Confirme à parte o que foi publicado e em qual janela. O formulário não publica nem inicia experiências no YouTube.'),
      h('div',{className:'gs-lab-actions'},
        h('button',{type:'button',className:'gs-btn',disabled:busy,onClick:()=>setEntry({...labBlankHistory('version'), title:data.contract?.title || '', thumbnail:data.contract?.thumbnail || '', hook:data.contract?.hook || ''})},'Usar contrato como versão planejada'),
        h('button',{type:'button',className:'gs-btn',disabled:busy,onClick:()=>setEntry({...labBlankHistory('test'),title:data.experiment?.hypothesis || '',metric:data.experiment?.metric || '',notes:data.experiment?.change || ''})},'Usar cartão como teste planejado')),
      h('div',{className:'gs-lab-grid'},
        labField('Tipo de registro',entry.kind,v=>setEntry(labBlankHistory(v)),{options:[['version','Versão'],['test','Teste']]}),
        labField('Estado',entry.state,v=>change('state',v),{options:(entry.kind==='test' ? ['planejado','em_teste','concluido','descartado'] : ['planejada','publicada']).map(s=>[s,LAB_STATES[s]])}),
        labField(entry.kind==='test' ? 'Nome ou hipótese do teste' : 'Título exato da versão',entry.title,v=>change('title',v),{type:'text',max:600}),
        labField('Capa, referência ou variante',entry.thumbnail,v=>change('thumbnail',v),{type:'text',max:2000}),
        labField('Início da exibição ou medição',entry.start,v=>change('start',v),{type:'date'}),
        labField('Fim da janela (se conhecido)',entry.end,v=>change('end',v),{type:'date'}),
        ...(entry.kind==='test' ? [
          labField('Método',entry.method,v=>change('method',v),{options:[['','Não informado'],['AB plataforma','A/B na plataforma'],['observacional','Sequencial / observacional']]}),
          labField('Métrica',entry.metric,v=>change('metric',v),{type:'text',max:1000}),
          labField('Resultado observado (não estimativa)',entry.result,v=>change('result',v),{max:8000})
        ] : [labField('Abertura desta versão',entry.hook,v=>change('hook',v),{max:8000})]),
        labField('Notas e procedência',entry.notes,v=>change('notes',v))),
      h('div',{className:'gs-lab-actions'},h('label',{className:'gs-lab-field'},h('span',null,'Anexar capa (opcional, até 4 MiB)'),
        h('input',{type:'file',accept:'image/png,image/jpeg,image/webp,image/avif',disabled:busy,onChange:e=>{
          const file=e.target.files?.[0];e.target.value='';if(file)void uploadCover(file)
        }})),
        entry.asset ? h('button',{type:'button',className:'gs-btn gs-btn-sm',disabled:busy,onClick:()=>change('asset','')},'Remover anexo do registro') : null),
      entry.asset ? h(LabCover,{key:entry.asset,asset:entry.asset}) : null,
      h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn gs-btn-primary',disabled:busy || !entry.title.trim(),onClick:()=>void apiAction('history',entry)},'Registrar no histórico'))),
    h('section',{className:'gs-lab-panel'},h('h2',null,'Histórico preservado'),
      project.history.length ? [...project.history].reverse().map(row=>h('details',{key:row.id,className:'gs-lab-fold'},
        h('summary',null,`${row.kind==='test' ? 'Teste' : 'Versão'} · ${LAB_STATES[row.state] || row.state} · ${row.title}`),
        h('div',{className:'gs-lab-stack'},
          h('p',{className:'gs-lab-note'},`Registro: ${row.registered_at ? labTime(row.registered_at,'America/Sao_Paulo') : '—'} · ${row.source || '—'}${row.observed_at ? ` · dado da base em ${row.observed_at}` : ''}`),
          row.asset ? h(LabCover,{key:row.asset,asset:row.asset}) : null,
          row.state==='observada' ? h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn',disabled:busy,onClick:()=>setEntry({
            ...labBlankHistory('version'),title:row.title,thumbnail:row.thumbnail || '',asset:row.asset || '',
            notes:'Baseada em uma captura da base. Confirme manualmente a exibição, a janela e a abertura.'
          })},'Usar captura no formulário')) : null,
          [['Capa',row.thumbnail],['Abertura',row.hook],['Janela real',row.start || row.end ? `${row.start || '—'} → ${row.end || '—'}` : row.data_window],
           ['Método',row.method],['Métrica',row.metric],['Resultado',row.result],['Notas',row.notes]].filter(([,v])=>v).map(([k,v])=>h('p',{key:k,className:'gs-lab-detail'},h('strong',null,k+': '),v)),
          row.snapshot ? h('p',{className:'gs-lab-note'},`Recorte da base, não por variante: ${labNum(row.snapshot.impressoes)} impressões · CTR ${labNum(row.snapshot.ctr)}${Number.isFinite(row.snapshot.ctr) ? '%' : ''} · ${labNum(row.snapshot.views)} views.`) : null,
          row.studio_test ? h('details',null,h('summary',null,'Teste de capas arquivado na coleta (não é CTR por capa)'),
            h('pre',{className:'gs-lab-record'},JSON.stringify(row.studio_test,null,2))) : null)))
        : h('p',{className:'gs-lab-note'},'Nenhuma versão ou teste registrado neste dossiê.')))
}

function EditorialLab() {
  const [catalog,setCatalog] = useState(null)
  const [id,setId] = useState('')
  const [page,setPage] = useState('dossier')
  const [newId,setNewId] = useState('')
  const [creating,setCreating] = useState(false)
  const [project,setProject] = useState(null)
  const [incomingTests,setIncomingTests] = useState([])
  const [label,setLabel] = useState('')
  const [data,setData] = useState({})
  const [material,setMaterial] = useState('')
  const [answers,setAnswers] = useState('')
  const [proposal,setProposal] = useState(null)
  const [replace,setReplace] = useState(false)
  const [entry,setEntry] = useState(()=>labBlankHistory('version'))
  const [busy,setBusy] = useState('')
  const [message,setMessage] = useState('')
  const [error,setError] = useState('')
  const [reload,setReload] = useState(false)
  const [dirty,setDirty] = useState(false)
  const operationLock = useRef(false)
  const editRevision = useRef(0)
  const selected = catalog?.projects?.find(x=>x.id===id)
  const path = `/editorial/projects/${encodeURIComponent(id)}`

  const reportError = err => {
    const text = String(err?.message || err || '')
    setError(text.slice(0,280) || 'Não foi possível completar a ação.')
    if (/\b404\b|not found/i.test(text)) setReload(true)
  }
  const load = useCallback(async () => {
    setError('')
    try {
      const result = await pluginCtx?.rest?.('/editorial/catalog')
      if (!result?.ok) throw Error('O catálogo do Laboratório não está disponível.')
      setCatalog(result); setReload(false)
      setId(old=>old || result.projects[0]?.id || '')
    } catch (err) { reportError(err) }
  },[])
  useEffect(()=>{void load()},[load])

  useEffect(()=>{
    if (!id) return
    let active = true
    setProject(null); setIncomingTests([]); setProposal(null); setEntry(labBlankHistory('version')); setMessage('')
    void (async()=>{
      try {
        const res = await pluginCtx.rest(path)
        if (!res?.ok || !res.project) throw Error('Não foi possível ler o dossiê.')
        if (!active) return
        const known = catalog?.projects?.find(x=>x.id===id)
        const incoming = res.project.data || {}
        setProject(res.project); setIncomingTests(res.incoming_experiments || []); setLabel(res.project.label || known?.label || id)
        setData({format:known?.format || 'longo',...incoming})
        setMaterial(incoming.intake?.material || ''); setAnswers(incoming.intake?.answers || ''); setDirty(false)
      } catch (err) { if (active) reportError(err) }
    })()
    return ()=>{active=false}
  },[id,path])

  const pick = next => {
    if (busy || !next || id===next || (dirty && !window.confirm('Trocar de dossiê sem salvar as alterações?'))) return
    setId(next)
  }
  const markEdited = () => { ++editRevision.current; setDirty(true) }
  const changeData = fn => {setData(fn);markEdited()}
  const fields = (list,group) => h('div',{className:'gs-lab-grid'},list.map(([key,caption])=>labField(caption,data[group]?.[key],
    value=>changeData(old=>({...old,[group]:{...old[group],[key]:value}})))))

  const operation = async (name,fn) => {
    if (operationLock.current) return
    operationLock.current = true
    setBusy(name);setError('');setMessage('')
    try { await fn() } catch (err) { reportError(err) } finally { operationLock.current = false; setBusy('') }
  }
  const save = () => operation('salvar',async()=>{
    const edit = editRevision.current
    const res = await pluginCtx.rest(path,{method:'PUT',body:{label,revision:project.revision,data:{...data,intake:{material,answers}}}})
    if (!res?.ok || !res.project) throw Error('Não foi possível confirmar o salvamento.')
    setProject(res.project);if (edit === editRevision.current) setDirty(false)
    setMessage('Dossiê salvo. O histórico continua separado.');void load()
  })
  const apiAction = (route,body) => operation('histórico',async()=>{
    const res = await pluginCtx.rest(`${path}/${route}`,{method:'POST',body:body || {}})
    if (!res?.ok || !res.project) throw Error('Não foi possível confirmar o registro.')
    setProject(res.project)
    if (route==='history') setEntry(labBlankHistory(body.kind))
    setMessage(res.duplicate ? 'Este registro já estava no histórico.' : 'Registro confirmado no histórico.');void load()
  })
  const uploadCover = file => operation('capa',async()=>{
    if (!file.size || file.size > 4*1024*1024) throw Error('Escolha uma imagem de até 4 MiB.')
    const res = await pluginCtx.rest('/editorial/cover-upload',{method:'POST',upload:{filename:file.name,contentType:file.type,bytes:await file.arrayBuffer()}})
    if (!res?.ok || !res.asset) throw Error('Não foi possível arquivar a imagem.')
    setEntry(old=>({...old,asset:res.asset}));setMessage('Capa arquivada localmente. Confirme o registro no histórico.')
  })
  const ask = () => operation('IA',async()=>{
    const previous = proposal?.questions?.length ? `Perguntas anteriores:\n${proposal.questions.join('\n')}\n\n` : ''
    const res = await pluginCtx.rest(`${path}/assist`,{method:'POST',timeoutMs:110000,body:{material,answers:answers.trim() ? (previous + answers).slice(0,16000) : '',data}})
    if (!res?.ok) throw Error('A IA não respondeu. O dossiê não foi alterado.')
    setProposal(res)
  })
  const apply = () => {
    changeData(old=>labMergeDraft(old,proposal.draft,replace));setMessage('Proposta aplicada ao formulário. Confira e salve quando estiver pronta.')
    setProposal(p=>({...p,draft:{}}))
  }
  const pages = [['dossier','Dossiê'],['history','Versões e testes'],['traffic','Tráfego por origem'],['experiment','Próximo teste']]

  return h('section',{className:'gs-lab','aria-label':'Laboratório Editorial'},
    h('header',{className:'gs-lab-head'},h('div',null,h('h1',null,'Laboratório Editorial'),
      h('p',{className:'gs-lab-note'},'Da promessa do clique ao próximo teste, com um dossiê por vídeo.')),
      h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn',disabled:!!busy,onClick:()=>void load()},'Atualizar base'),
        reload && host.restartGateway ? h('button',{type:'button',className:'gs-btn',disabled:!!busy,onClick:()=>void operation('gateway',async()=>{
          if (await host.restartGateway() === false) throw Error('O reinício não foi confirmado.')
          await load()
        })},'Recarregar gateway') : null,
        h('button',{type:'button',className:'gs-btn gs-btn-primary',disabled:!project || !!busy,onClick:()=>void save()},'Salvar dossiê'))),
    error ? h('p',{role:'alert',className:'gs-lab-err'},error) : null,
    message || busy ? h('p',{role:'status',className:'gs-lab-note'},busy ? (busy==='IA' ? 'A IA está lendo o material…' : 'Processando…') : message) : null,
    catalog ? h('section',{className:'gs-lab-panel'},
      h('div',{className:'gs-lab-select'},labField('Vídeo ou pauta',id,pick,{disabled:!!busy,options:[['','Selecione um vídeo'],
        ...catalog.projects.map(x=>[x.id,x.label]),...(!selected && id ? [[id,label||id]] : [])]}),
        project ? labField('Nome do dossiê',label,value=>{setLabel(value);markEdited()},{type:'text',max:300}) : null,
        project ? labField('Formato',data.format,value=>changeData(x=>({...x,format:value})),{options:[['longo','Longo'],['short','Short']]}) : null),
      h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn',disabled:!!busy,onClick:()=>setCreating(!creating)},'Nova pauta'),
        id ? h('span',{className:'gs-lab-note'},`ID: ${id}${dirty ? ' · alterações não salvas' : ''}`) : null),
      creating ? h('div',{className:'gs-lab-select'},labField('ID da pauta',newId,setNewId,{type:'text',max:120,placeholder:'ex.: minha-pauta'}),
        h('button',{type:'button',className:'gs-btn',disabled:!!busy || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(newId),onClick:()=>{ pick(newId);setCreating(false);setNewId('');setPage('dossier') }},'Abrir pauta')) : null) : !error ? h('p',{className:'gs-lab-note'},'Lendo a base do Studio…') : null,
    project ? h('nav',{className:'gs-lab-actions','aria-label':'Área do Laboratório'},pages.map(([key,name])=>h('button',{key,type:'button',className:`gs-btn${page===key?' gs-btn-primary':''}`,'aria-current':page===key?'page':undefined,onClick:()=>setPage(key)},name))) : null,
    incomingTests.length && (page==='dossier' || page==='experiment') ? h('section',{className:'gs-lab-panel'},
      h('h2',null,'Testes aprovados para este vídeo'),
      ...incomingTests.map(card=>h('div',{key:card.project_id,className:'gs-lab-stack'},
        h('p',null,h('strong',null,card.hypothesis),` · veio de ${card.project_label}`),
        card.change ? h('p',{className:'gs-lab-note'},card.change) : null,
        h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn',disabled:!!busy,onClick:()=>{
          if (data.experiment?.hypothesis && !window.confirm('Substituir o cartão atual pelo teste aprovado?')) return
          changeData(old=>({...old,experiment_status:'aprovado',experiment:Object.fromEntries(LAB_TEST.slice(0,8).filter(([key])=>card[key]).map(([key])=>[key,card[key]]))}))
          setPage('experiment')
        }},'Trazer para este cartão'))))) : null,
    project && page==='dossier' ? h('div',{className:'gs-lab-stack'},
      h('section',{className:'gs-lab-panel'},h('h2',null,'Entrada rápida'),
        h('p',{className:'gs-lab-note'},'Cole ideia, roteiro, transcrição ou briefing. O botão envia esse material ao modelo ativo do Hermes junto aos dados válidos do vídeo, se houver. Nada é salvo automaticamente.'),
        labField('Material para a IA',material,v=>{setMaterial(v);markEdited()},{rows:6,max:80000,placeholder:'Cole seu material aqui. Se já publicou, diga o que foi ao ar e quais dados são confirmados.'}),
        h('div',{className:'gs-lab-actions'},h('button',{className:'gs-btn gs-btn-primary',type:'button',disabled:!!busy,onClick:()=>void ask()},'Preencher com IA')),
        proposal?.questions?.length ? h('div',{className:'gs-lab-stack'},h('h3',null,'O que ainda falta'),
          h('ol',{className:'gs-lab-help'},proposal.questions.map((q,i)=>h('li',{key:i},q))),
          labField('Suas respostas',answers,v=>{setAnswers(v);markEdited()},{rows:3,max:15000,placeholder:'Responda em texto corrido ou numere as respostas.'}),
          h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn',disabled:!!busy || !answers.trim(),onClick:()=>void ask()},'Responder e atualizar proposta'))) : null,
        proposal && Object.keys(proposal.draft || {}).length ? h('div',{className:'gs-lab-stack'},h('h3',null,'Proposta da IA — ainda não aplicada'),
          h('p',{className:'gs-lab-note'},'Revise antes de aplicar. Publicação, métricas e resultados precisam de fonte ou confirmação.'),
          h('details',null,h('summary',null,'Ver proposta'),h('div',{className:'gs-lab-stack'},
            ...[['Contrato',LAB_CONTRACT,proposal.draft.contract], ['Próximo teste',LAB_TEST,proposal.draft.experiment]].map(([title,labels,values])=>h('section',{key:title},h('h3',null,title),
              ...labels.filter(([k])=>values?.[k]).map(([k,label])=>h('p',{key:k,className:'gs-lab-detail'},h('strong',null,label+': '),values[k])))),
            ...[['Títulos',proposal.draft.titles],['Conceitos de capa',proposal.draft.covers]].filter(([,items])=>items?.length).map(([title,items])=>h('div',{key:title},h('h3',null,title),h('ol',{className:'gs-lab-help'},items.map((t,i)=>h('li',{key:i},t))))),
            ...[...(proposal.draft.arc||[])].map((row,i)=>h('div',{key:i},h('h3',null,`Bloco ${i+1}`),...LAB_ARC.filter(([k])=>row[k]).map(([k,name])=>h('p',{key:k},h('strong',null,name+': '),row[k])))))),
          h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn',disabled:!!busy,onClick:apply},'Aplicar proposta'),
            h('label',{className:'gs-lab-note'},h('input',{type:'checkbox',checked:replace,onChange:e=>setReplace(e.target.checked)}),' Também substituir campos editoriais já preenchidos'))) : null,
        proposal?.history_prefill?.title ? h('div',{className:'gs-lab-actions'},
          h('button',{type:'button',className:'gs-btn',disabled:!!busy,onClick:()=>{
            const prefill = proposal.history_prefill
            setEntry({...labBlankHistory(prefill.kind),...prefill});setPage('history')
          }},'Revisar registro sugerido'), h('span',{className:'gs-lab-note'},'Trechos literais do seu relato, ainda não registrados.')) : null),
      h('details',{className:'gs-lab-panel gs-lab-fold',open:true},h('summary',null,'Contrato de clique'), fields(LAB_CONTRACT,'contract')),
      h('details',{className:'gs-lab-panel gs-lab-fold'},h('summary',null,'Títulos e conceitos de capa'),
        h('p',{className:'gs-lab-note'},data.format==='longo' ? 'Resolva 10 títulos e 3 conceitos antes do roteiro integral. Um item por linha.' : 'Uma opção por linha. Sem aplicar a fórmula de longos.'),
        ...[['titles','Títulos candidatos',10],['covers','Conceitos de capa',3]].map(([k,text,max])=>labField(text,(data[k]||[]).join('\n'),value=>changeData(x=>({...x,[k]:value.split('\n').slice(0,max)})),{rows:k==='titles'?7:4,max:9000}))),
      h('details',{className:'gs-lab-panel gs-lab-fold'},h('summary',null,`Mapa de avanço do roteiro · ${data.arc?.length || 0} blocos`),
        h('p',{className:'gs-lab-note'},'Registre o que muda para o espectador em cada bloco. Sem roteiro publicado, trate este mapa como planejamento.'),
        ...((data.arc||[]).map((row,i)=>h('section',{className:'gs-lab-panel',key:i},h('div',{className:'gs-lab-head'},h('h3',null,`Bloco ${i+1}`),
          h('button',{type:'button',className:'gs-btn gs-btn-sm',onClick:()=>changeData(x=>({...x,arc:x.arc.filter((_,j)=>i!==j)}))},'Remover bloco')),
          h('div',{className:'gs-lab-grid'},LAB_ARC.map(([k,text])=>labField(text,row[k],v=>changeData(x=>({...x,arc:x.arc.map((item,j)=>i===j?{...item,[k]:v}:item)})),{max:2000})))))),
        h('div',{className:'gs-lab-actions'},h('button',{type:'button',className:'gs-btn',disabled:(data.arc?.length||0)>=24,onClick:()=>changeData(x=>({...x,arc:[...(x.arc||[]),{}]}))},'Adicionar bloco')))) : null,
    project && page==='history' ? h(LabHistory,{project,entry,setEntry,apiAction,uploadCover,busy:!!busy,data,hasAnalytics:selected?.has_analytics}) : null,
    project && page==='traffic' ? h(LabTraffic,{rows:catalog.traffic || [],selected:id,onPick:pick}) : null,
    project && page==='experiment' ? h('section',{className:'gs-lab-panel'},h('div',{className:'gs-lab-head'},h('h2',null,'Cartão do próximo teste'),
      h('button',{type:'button',className:'gs-btn',onClick:()=>setPage('dossier')},'Abrir entrada com IA')),
      h('p',{className:'gs-lab-note'},'Uma variável por vez. Resultado e decisão são preenchidos por você.'),
      labField('Estado do cartão',data.experiment_status || 'proposto',v=>changeData(x=>({...x,experiment_status:v})),{options:['proposto','aprovado','em_teste','concluido','descartado'].map(s=>[s,LAB_STATES[s]])}),
      fields(LAB_TEST.filter(([key])=>key!=='next_video'),'experiment'),
      labField('Vincular ao próximo vídeo',data.experiment?.next_video || '',v=>changeData(x=>({...x,experiment:{...x.experiment,next_video:v}})),{
        options:[['','Sem vínculo'],...catalog.projects.filter(x=>x.id!==id).map(x=>[x.id,x.label]),
          ...(data.experiment?.next_video && !catalog.projects.some(x=>x.id===data.experiment.next_video) ? [[data.experiment.next_video,data.experiment.next_video]] : [])]})) : null)
}

// ── Gap Content (Motor Multi-Fonte de Lacunas de Mercado) ───────────────────

const GAP_DEFAULT_SOURCES = {
  youtube_api: { status: 'pending', items: 0, quota_est: 0 },
  yt_dlp: { status: 'pending', items: 0 },
  autocomplete: { status: 'pending', items: 0 },
  google_trends: { status: 'pending', items: 0 }
}

function gapFormatBadge(fmt) {
  const norm = String(fmt || '').toLowerCase()
  if (norm === 'short' || norm === 'shorts') return { text: 'Short', tone: 'short' }
  if (norm === 'ambos' || norm === 'both' || norm === 'longo+short' || norm === 'cruzado') {
    return { text: 'Longo + Short', tone: 'ambos' }
  }
  return { text: 'Vídeo Longo', tone: 'longo' }
}

function gapSourceStateText(status) {
  if (status === 'ok') return 'OK'
  if (status === 'running') return 'Coletando…'
  if (status === 'fallback') return 'Fallback'
  if (status === 'error') return 'Erro'
  return 'Aguardando'
}

function gapSubscoreNum(subscores, keys) {
  if (!subscores || typeof subscores !== 'object') return null
  for (const k of keys) {
    const val = subscores[k]
    if (typeof val === 'number' && Number.isFinite(val)) return val
  }
  return null
}

function gapMatchesFilter(gap, filter) {
  if (filter === 'todos') return true
  const fmt = String(gap?.format || '').toLowerCase()
  const gtype = String(gap?.gap_type || '').toLowerCase()
  if (filter === 'longos') return fmt === 'longo' || fmt === 'long' || fmt === 'video_longo'
  if (filter === 'shorts') return fmt === 'short' || fmt === 'shorts'
  if (filter === 'cruzados') return fmt === 'ambos' || fmt === 'cruzado' || gtype.includes('cross')
  return true
}

function buildGapHermesPrompt(gap, run, activeMolde) {
  const fmt = gapFormatBadge(gap?.format).text
  const ev = gap?.evidence || {}
  const comments = (ev.audience_comments || []).slice(0, 3).map(c => {
    if (typeof c === 'string') return `- "${c}"`
    const likes = c.likes ?? c.like_count
    return `- "${c.text || c.comment || ''}"${likes ? ` (${likes} curtidas)` : ''}`
  })
  const autoQ = (ev.autocomplete_queries || []).slice(0, 4).map(q => (typeof q === 'string' ? q : q.query || q.text || ''))
  const avoid = Array.isArray(gap?.saturated_angles_to_avoid)
    ? gap.saturated_angles_to_avoid.join('; ')
    : String(gap?.saturated_angles_to_avoid || '')
  const lines = [
    `Desenvolva um roteiro/embalagem 100% original em PT-BR para o molde "${activeMolde?.name || 'Meu Canal'}" explorando este Gap Content comprovado:`,
    `Tema pesquisado: ${run?.query || gap?.title || ''}`,
    `Gap #${gap?.rank || 1}: ${gap?.title || ''} (Gap Score: ${Math.round(Number(gap?.gap_score || 0))}/100 · Formato: ${fmt} · Tipo: ${gap?.gap_type_label || gap?.gap_type || 'Gap'})`,
    gap?.why_it_is_a_gap ? `Por que é um Gap real: ${Array.isArray(gap.why_it_is_a_gap) ? gap.why_it_is_a_gap.join(' | ') : gap.why_it_is_a_gap}` : '',
    avoid ? `Zona saturada (EVITAR): ${avoid}` : '',
    gap?.execution?.long_angle ? `Ângulo Longo sugerido: ${gap.execution.long_angle}` : '',
    gap?.execution?.short_angle ? `Ângulo Short sugerido: ${gap.execution.short_angle}` : '',
    gap?.execution?.hook_idea ? `Ideia de Hook: ${gap.execution.hook_idea}` : '',
    autoQ.length ? `Buscas reais (Autocomplete): ${autoQ.join(', ')}` : '',
    comments.length ? `Comentários reais do público:\n${comments.join('\n')}` : ''
  ].filter(Boolean)
  return lines.join('\n')
}

function GapContentTab({ activeMolde, onDispatchHermes, onPromoteUpload, onSaveGapIdea, initialQuery = '', onOpenSeo = null }) {
  const [runs, setRuns] = useState([])
  const [selectedRunId, setSelectedRunId] = useState('')
  const [gapStatus, setGapStatus] = useState({
    state: 'idle',
    query: '',
    mode: 'ambos',
    phase: 'Pronto para pesquisar',
    progress: 0,
    sources: GAP_DEFAULT_SOURCES,
    last_run_id: null,
    last_error: null
  })
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false)
  const [apiStale, setApiStale] = useState(false)
  const [restartingGw, setRestartingGw] = useState(false)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [loadError, setLoadError] = useState('')

  const [query, setQuery] = useState(initialQuery || '')
  useEffect(() => {
    if (initialQuery) setQuery(initialQuery)
  }, [initialQuery])
  const [mode, setMode] = useState('ambos')
  const [compareUs, setCompareUs] = useState(true)
  const [useAi, setUseAi] = useState(true)
  const [useTrendsRss, setUseTrendsRss] = useState(true)
  const [forceRefresh, setForceRefresh] = useState(false)
  const [formatFilter, setFormatFilter] = useState('todos')
  const [expandedEvidence, setExpandedEvidence] = useState({})

  const mountedRef = useRef(true)

  const loadGapData = useCallback(async () => {
    if (!pluginCtx?.rest) {
      if (mountedRef.current) setLoading(false)
      return false
    }
    try {
      const res = await pluginCtx.rest('/gap/data')
      if (!mountedRef.current) return false
      if (!res?.ok) {
        setLoading(false)
        return false
      }
      setApiStale(false)
      setLoadError('')
      const list = Array.isArray(res.runs) ? res.runs : []
      setRuns(list)
      setApiKeyConfigured(Boolean(res.api_key_configured))
      if (res.status && typeof res.status === 'object') {
        setGapStatus(prev => ({ ...prev, ...res.status }))
      }
      setSelectedRunId(prev => (prev && list.some(r => r.id === prev) ? prev : list[0]?.id || ''))
      setLoading(false)
      return true
    } catch (err) {
      if (!mountedRef.current) return false
      const msg = err instanceof Error ? err.message : String(err || '')
      if (/404|not found/i.test(msg)) {
        setApiStale(true)
      } else {
        setLoadError(msg || 'Não foi possível carregar os dados de Gap Content.')
      }
      setLoading(false)
      return false
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void loadGapData()
    return () => {
      mountedRef.current = false
    }
  }, [loadGapData])

  useEffect(() => {
    if (gapStatus.state !== 'running' || !pluginCtx?.rest) return undefined
    const poll = () => {
      pluginCtx
        .rest('/gap/status')
        .then(st => {
          if (!mountedRef.current || !st || typeof st !== 'object') return
          setGapStatus(prev => ({ ...prev, ...st }))
          if (st.state !== 'running') {
            void loadGapData().then(() => {
              if (mountedRef.current && st.last_run_id) setSelectedRunId(st.last_run_id)
            })
            if (st.state === 'done') {
              host.notify?.({ kind: 'success', message: `Análise de Gap Content concluída para "${st.query || query}".` })
            } else if (st.state === 'error' && st.last_error) {
              host.notify?.({ kind: 'error', message: `Gap Content falhou: ${st.last_error}` })
            }
          }
        })
        .catch(err => {
          if (!mountedRef.current) return
          const msg = err instanceof Error ? err.message : String(err || '')
          if (/404|not found/i.test(msg)) setApiStale(true)
        })
    }
    const dispose = pluginCtx.setInterval
      ? pluginCtx.setInterval(poll, 2000)
      : (() => {
          const timer = window.setInterval(poll, 2000)
          return () => window.clearInterval(timer)
        })()
    return () => {
      dispose?.()
    }
  }, [gapStatus.state, loadGapData, query])

  const handleRestartGateway = async () => {
    if (!host.restartGateway || restartingGw) return
    setRestartingGw(true)
    try {
      await host.restartGateway()
      if (mountedRef.current) {
        const ok = await loadGapData()
        if (ok) {
          host.notify?.({ kind: 'success', message: 'Gateway atualizado! Motor de Gap Content pronto.' })
        }
      }
    } catch {
      host.notify?.({ kind: 'error', message: 'Não foi possível reiniciar o Gateway pelo Studio.' })
    } finally {
      if (mountedRef.current) setRestartingGw(false)
    }
  }

  const handleAnalyze = async e => {
    e?.preventDefault?.()
    const cleanQuery = query.trim()
    if (!cleanQuery || submitting || gapStatus.state === 'running') return
    if (!pluginCtx?.rest) {
      host.notify?.({ kind: 'error', message: 'Backend REST do Genie Studio indisponível.' })
      return
    }
    setSubmitting(true)
    setLoadError('')
    try {
      const res = await pluginCtx.rest('/gap/analyze', {
        method: 'POST',
        body: {
          query: cleanQuery,
          mode,
          region: 'BR',
          compare_us: compareUs,
          use_ai: useAi,
          use_trends_rss: useTrendsRss,
          max_videos: 15,
          force_refresh: forceRefresh
        }
      })
      if (!mountedRef.current) return
      if (!res?.ok) {
        setLoadError(res?.error || 'Não foi possível iniciar a análise de Gap Content.')
        return
      }
      setApiStale(false)
      if (res.status && typeof res.status === 'object') {
        setGapStatus(prev => ({ ...prev, ...res.status, state: res.status.state || 'running' }))
      } else {
        setGapStatus(prev => ({
          ...prev,
          state: 'running',
          query: cleanQuery,
          mode,
          phase: 'Iniciando coleta nas 4 fontes…',
          progress: 5
        }))
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err || '')
      if (/404|not found/i.test(msg)) {
        setApiStale(true)
      } else {
        setLoadError(msg || 'Erro ao iniciar análise de Gap Content.')
      }
    } finally {
      if (mountedRef.current) setSubmitting(false)
    }
  }

  const handleStop = async () => {
    if (!pluginCtx?.rest) return
    try {
      await pluginCtx.rest('/gap/stop', { method: 'POST', body: {} })
      if (!mountedRef.current) return
      setGapStatus(prev => ({ ...prev, state: 'idle', phase: 'Cancelado pelo usuário' }))
      host.notify?.({ kind: 'info', message: 'Pesquisa de Gap Content interrompida.' })
    } catch {
      /* ignore */
    }
  }

  const handleDeleteRun = async runId => {
    if (!runId || !pluginCtx?.rest) return
    try {
      const res = await pluginCtx.rest(`/gap/runs/${encodeURIComponent(runId)}`, { method: 'DELETE' })
      if (!mountedRef.current) return
      if (res?.ok !== false) {
        setRuns(prev => {
          const next = prev.filter(r => r.id !== runId)
          setSelectedRunId(cur => (cur === runId ? next[0]?.id || '' : cur))
          return next
        })
        host.notify?.({ kind: 'info', message: 'Pesquisa removida do histórico.' })
      }
    } catch {
      host.notify?.({ kind: 'error', message: 'Não foi possível excluir a pesquisa.' })
    }
  }

  const isRunning = gapStatus.state === 'running'
  const activeRun = useMemo(() => runs.find(r => r.id === selectedRunId) || runs[0] || null, [runs, selectedRunId])
  const allGaps = useMemo(() => (Array.isArray(activeRun?.gaps) ? activeRun.gaps : []), [activeRun])
  const winnerGap = useMemo(() => {
    if (!allGaps.length) return null
    return allGaps.find(g => g.id === activeRun?.winner_gap_id) || allGaps[0]
  }, [allGaps, activeRun])
  const filteredGaps = useMemo(() => allGaps.filter(g => gapMatchesFilter(g, formatFilter)), [allGaps, formatFilter])

  const liveSources = useMemo(() => {
    const base = isRunning ? gapStatus.sources : activeRun?.sources_summary || gapStatus.sources
    return { ...GAP_DEFAULT_SOURCES, ...(base || {}) }
  }, [isRunning, gapStatus.sources, activeRun])

  const toggleEvidence = gapId => {
    setExpandedEvidence(prev => ({ ...prev, [gapId]: !prev[gapId] }))
  }

  const renderEvidencePanel = gap => {
    const ev = gap?.evidence || {}
    const comments = Array.isArray(ev.audience_comments) ? ev.audience_comments : []
    const autoQueries = Array.isArray(ev.autocomplete_queries) ? ev.autocomplete_queries : []
    const trendQueries = Array.isArray(ev.trends_queries) ? ev.trends_queries : []
    const weakComps = Array.isArray(ev.weak_or_old_competitors) ? ev.weak_or_old_competitors : []
    const outliers = Array.isArray(ev.demand_outliers) ? ev.demand_outliers : []
    const hasAny = comments.length || autoQueries.length || trendQueries.length || weakComps.length || outliers.length

    return h(
      'div',
      { className: 'gs-gap-evidence', 'data-evidence-panel': gap.id },
      !hasAny
        ? h('div', { className: 'gs-muted', style: { fontSize: '12px' } }, 'Nenhuma evidência detalhada registrada para este gap.')
        : null,
      comments.length > 0
        ? h(
            'div',
            { className: 'gs-gap-ev-section' },
            h('h4', null, `Comentários minerados (${comments.length})`),
            h(
              'div',
              { className: 'gs-gap-ev-list' },
              comments.map((c, idx) => {
                const text = typeof c === 'string' ? c : c.text || c.comment || ''
                const likes = typeof c === 'object' ? (c.likes ?? c.like_count) : null
                const bucket = typeof c === 'object' ? (c.bucket || c.category || c.type) : null
                return h(
                  'div',
                  { key: idx, className: 'gs-gap-ev-row' },
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                    h('span', null, `"${text}"`),
                    bucket ? h('span', { className: 'gs-dim', style: { fontSize: '11px' } }, `Categoria: ${bucket}`) : null
                  ),
                  likes !== null && likes !== undefined
                    ? h('span', { className: 'gs-gap-badge', style: { flexShrink: 0 } }, `👍 ${fmtNum(likes)}`)
                    : null
                )
              })
            )
          )
        : null,
      autoQueries.length > 0
        ? h(
            'div',
            { className: 'gs-gap-ev-section' },
            h('h4', null, `Autocomplete do YouTube (${autoQueries.length})`),
            h(
              'div',
              { className: 'gs-gap-ev-chips' },
              autoQueries.map((q, idx) => {
                const label = typeof q === 'string' ? q : q.query || q.text || ''
                return h('span', { key: idx, className: 'gs-gap-ev-chip' }, label)
              })
            )
          )
        : null,
      trendQueries.length > 0
        ? h(
            'div',
            { className: 'gs-gap-ev-section' },
            h('h4', null, `Google Trends (${trendQueries.length})`),
            h(
              'div',
              { className: 'gs-gap-ev-chips' },
              trendQueries.map((q, idx) => {
                const label =
                  typeof q === 'string'
                    ? q
                    : `${q.query || q.text || ''}${q.value ? ` (${q.value})` : q.growth ? ` (${q.growth})` : ''}`
                return h('span', { key: idx, className: 'gs-gap-ev-chip' }, label)
              })
            )
          )
        : null,
      weakComps.length > 0
        ? h(
            'div',
            { className: 'gs-gap-ev-section' },
            h('h4', null, `Concorrentes fracos ou antigos (${weakComps.length})`),
            h(
              'div',
              { className: 'gs-gap-ev-list' },
              weakComps.map((v, idx) =>
                h(
                  'div',
                  { key: idx, className: 'gs-gap-ev-row' },
                  v.url
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'gs-gap-ev-link',
                          onClick: () => void pluginCtx?.os?.openExternal?.(v.url)
                        },
                        `↗ ${v.title || v.url}`
                      )
                    : h('span', null, v.title || String(v)),
                  h(
                    'span',
                    { className: 'gs-dim', style: { flexShrink: 0, fontSize: '11.5px' } },
                    [
                      v.channel || v.channel_name,
                      v.views !== undefined ? `${fmtNum(v.views)} views` : null,
                      v.age_months !== undefined ? `${Math.round(v.age_months)}m atrás` : v.published_ago
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  )
                )
              )
            )
          )
        : null,
      outliers.length > 0
        ? h(
            'div',
            { className: 'gs-gap-ev-section' },
            h('h4', null, `Outliers de demanda (${outliers.length})`),
            h(
              'div',
              { className: 'gs-gap-ev-list' },
              outliers.map((v, idx) =>
                h(
                  'div',
                  { key: idx, className: 'gs-gap-ev-row' },
                  v.url
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'gs-gap-ev-link',
                          onClick: () => void pluginCtx?.os?.openExternal?.(v.url)
                        },
                        `↗ ${v.title || v.url}`
                      )
                    : h('span', null, v.title || String(v)),
                  h(
                    'span',
                    { className: 'gs-dim', style: { flexShrink: 0, fontSize: '11.5px' } },
                    [
                      v.outlier_ratio ? `${Number(v.outlier_ratio).toFixed(1)}x` : v.multiplier_text,
                      v.views !== undefined ? `${fmtNum(v.views)} views` : null,
                      v.channel || v.channel_name
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  )
                )
              )
            )
          )
        : null
    )
  }

  const renderGapActionButtons = gap =>
    h(
      'div',
      { className: 'gs-gap-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'gs-white-cta',
          onClick: () =>
            void onDispatchHermes?.(buildGapHermesPrompt(gap, activeRun, activeMolde), {
              submit: true,
              label: 'Gap Content'
            })
        },
        '⚡ Criar no Hermes'
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'gs-btn gs-btn-sm',
          onClick: () =>
            onPromoteUpload?.({
              title: gap.title,
              status: 'radar',
              angle: `Gap Score ${Math.round(Number(gap.gap_score || 0))}/100 (${gapFormatBadge(gap.format).text}) — ${gap.execution?.hook_idea || gap.why_it_is_a_gap || ''}`
            })
        },
        '→ Enviar p/ Upload'
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'gs-btn gs-btn-sm',
          onClick: () => onSaveGapIdea?.(gap, activeRun)
        },
        '☆ Salvar'
      )
    )

  const renderMarketSide = (title, obj) => {
    if (!obj || typeof obj !== 'object') {
      return h(
        'div',
        { className: 'gs-gap-market-card' },
        h('h3', null, title),
        h('div', { className: 'gs-muted', style: { fontSize: '12px' } }, 'Sem dados neste formato para esta pesquisa.')
      )
    }
    const count = obj.video_count ?? obj.count ?? obj.total_videos
    const medianViews = obj.median_views ?? obj.avg_views
    const avgAge = obj.avg_age_months ?? obj.median_age_months
    const outlierRatio = obj.avg_outlier_ratio ?? obj.max_outlier_ratio ?? obj.top_outlier_ratio
    return h(
      'div',
      { className: 'gs-gap-market-card' },
      h('h3', null, title),
      h(
        'div',
        { className: 'gs-gap-kv-grid' },
        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Vídeos analisados'), h('strong', null, count ?? '—')),
        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Views medianas'), h('strong', null, medianViews !== undefined ? fmtNum(medianViews) : '—')),
        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Idade média'), h('strong', null, avgAge !== undefined ? `${Number(avgAge).toFixed(1)} meses` : '—')),
        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Força outlier'), h('strong', null, outlierRatio !== undefined ? `${Number(outlierRatio).toFixed(1)}x` : '—'))
      ),
      obj.summary || obj.note
        ? h('p', { className: 'gs-muted', style: { margin: 0, fontSize: '12px' } }, obj.summary || obj.note)
        : null
    )
  }

  const sourceDefs = [
    ['youtube_api', 'YouTube Data API v3'],
    ['yt_dlp', 'yt-dlp'],
    ['autocomplete', 'Autocomplete'],
    ['google_trends', 'Google Trends']
  ]

  const progressPct = Math.max(0, Math.min(100, Number(gapStatus.progress || (isRunning ? 10 : activeRun ? 100 : 0))))

  return h(
    'div',
    { className: 'gs-gap-root' },
    // Banner de 404 / Gateway desatualizado
    apiStale
      ? h(
          'div',
          { className: 'gs-gap-banner', role: 'alert' },
          h(
            'div',
            { className: 'gs-sync-banner-copy' },
            h('span', { className: 'gs-dot gs-dot-amber' }),
            h('span', null, 'As rotas de Gap Content já estão instaladas, mas o Gateway do Hermes ainda está na versão anterior em memória.')
          ),
          host.restartGateway
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'gs-white-cta',
                  disabled: restartingGw,
                  onClick: () => void handleRestartGateway()
                },
                restartingGw ? 'Atualizando Gateway…' : 'Atualizar Gateway agora'
              )
            : null
        )
      : null,

    loadError ? h('div', { className: 'gs-gap-banner', role: 'alert' }, loadError) : null,

    // Formulário de Pesquisa
    h(
      'form',
      { className: 'gs-gap-search-card', onSubmit: handleAnalyze },
      h(
        'div',
        { className: 'gs-gap-form-row' },
        h('input', {
          type: 'text',
          className: 'gs-gap-input',
          'aria-label': 'Tema para buscar Gap Content',
          placeholder: 'Digite o tema ou a pergunta que você quer investigar',
          value: query,
          onChange: e => setQuery(e.target.value),
          disabled: isRunning
        }),
        h(
          'select',
          {
            className: 'gs-gap-select',
            'aria-label': 'Modo de formato',
            value: mode,
            onChange: e => setMode(e.target.value),
            disabled: isRunning
          },
          h('option', { value: 'ambos' }, 'Ambos (Longo + Short)'),
          h('option', { value: 'longos' }, 'Só Longos'),
          h('option', { value: 'shorts' }, 'Só Shorts')
        ),
        isRunning
          ? h(
              'button',
              { type: 'button', className: 'gs-btn gs-btn-danger', onClick: () => void handleStop() },
              'Parar'
            )
          : h(
              'button',
              {
                type: 'submit',
                className: 'gs-white-cta',
                disabled: submitting || !query.trim()
              },
              submitting ? 'Iniciando…' : 'Encontrar Gap Content'
            )
      ),
      h(
        'div',
        { className: 'gs-gap-checks' },
        h(
          'label',
          { className: 'gs-gap-check' },
          h('input', { type: 'checkbox', checked: compareUs, onChange: e => setCompareUs(e.target.checked), disabled: isRunning }),
          'Comparar EUA (US→BR)'
        ),
        h(
          'label',
          { className: 'gs-gap-check' },
          h('input', { type: 'checkbox', checked: useAi, onChange: e => setUseAi(e.target.checked), disabled: isRunning }),
          'Síntese IA'
        ),
        h(
          'label',
          { className: 'gs-gap-check' },
          h('input', { type: 'checkbox', checked: useTrendsRss, onChange: e => setUseTrendsRss(e.target.checked), disabled: isRunning }),
          'Feed RSS Google Trends'
        ),
        h(
          'label',
          { className: 'gs-gap-check' },
          h('input', { type: 'checkbox', checked: forceRefresh, onChange: e => setForceRefresh(e.target.checked), disabled: isRunning }),
          'Ignorar cache'
        )
      )
    ),

    // Painel das 4 Fontes ao vivo
    (() => {
      const gtInfo = liveSources.google_trends || {}
      const trendDir = gtInfo.trend_direction
      const dirMeta =
        trendDir === 'rising'
          ? { text: '↑ Em alta', tone: 'rising' }
          : trendDir === 'stable'
            ? { text: '→ Estável', tone: 'stable' }
            : trendDir === 'declining'
              ? { text: '↓ Em queda', tone: 'declining' }
              : null
      const trendSrcLabel =
        gtInfo.trend_source === 'youtube_temporal_proxy'
          ? 'YouTube 30d vs 12m'
          : gtInfo.trend_source === 'google_trends'
            ? 'Google Trends'
            : null
      const velRatio = gtInfo.temporal_metrics?.velocity_ratio
      const gtNote = gtInfo.note || (gtInfo.trends_http_status && gtInfo.trends_http_status !== 200 ? `Google Trends HTTP ${gtInfo.trends_http_status}` : '')
      const showTrendMeta = Boolean(dirMeta || trendSrcLabel || (velRatio !== undefined && velRatio !== null) || gtNote)

      const rssBr = Array.isArray(gtInfo.rss_trending_br) ? gtInfo.rss_trending_br : []
      const rssUs = Array.isArray(gtInfo.rss_trending_us) ? gtInfo.rss_trending_us : []
      const rssMatches = Array.isArray(gtInfo.rss_matches) ? gtInfo.rss_matches : []
      const matchSet = new Set(rssMatches.map(m => String(typeof m === 'string' ? m : m?.title || '').toLowerCase()).filter(Boolean))
      const showRssRadar = Boolean(gtInfo.rss_enabled && (rssBr.length > 0 || rssUs.length > 0))

      const renderRssColumn = (colTitle, items) =>
        items.length > 0
          ? h(
              'div',
              { className: 'gs-gap-rss-col' },
              h('strong', null, colTitle),
              h(
                'div',
                { className: 'gs-gap-rss-pills' },
                items.map((item, idx) => {
                  const title = typeof item === 'string' ? item : item?.title || ''
                  const traffic = typeof item === 'object' ? item?.approx_traffic : ''
                  const isMatch = matchSet.has(title.toLowerCase())
                  return h(
                    'button',
                    {
                      key: `${colTitle}-${idx}`,
                      type: 'button',
                      className: 'gs-gap-rss-pill',
                      'data-rss-pill': title,
                      'data-match': String(isMatch),
                      title: 'Clique para pesquisar este tema no Gap Content',
                      onClick: () => setQuery(title)
                    },
                    h('span', null, title),
                    traffic ? h('span', { className: 'gs-gap-rss-traffic' }, traffic) : null
                  )
                })
              )
            )
          : null

      return h(
        Fragment,
        null,
        h(
          'section',
          { className: 'gs-gap-sources', 'aria-label': 'Fontes de dados do Gap Content' },
          h(
            'div',
            { className: 'gs-gap-sources-row' },
            sourceDefs.map(([key, label]) => {
              const info = liveSources[key] || { status: 'pending', items: 0 }
              const st = info.status || 'pending'
              return h(
                'span',
                { key, className: 'gs-gap-source-pill', 'data-source': key, 'data-status': st },
                h('strong', { style: { color: 'var(--gs-text)' } }, label),
                key === 'youtube_api' && apiKeyConfigured ? h('span', { className: 'gs-gap-api-badge' }, 'API ativa') : null,
                key === 'google_trends' && dirMeta ? h('span', { className: 'gs-gap-trend-badge', 'data-dir': dirMeta.tone }, dirMeta.text) : null,
                h('span', null, gapSourceStateText(st)),
                info.items ? h('span', { className: 'gs-dim' }, `· ${info.items}`) : null,
                key === 'youtube_api' && info.quota_est ? h('span', { className: 'gs-dim' }, `· ~${info.quota_est} quota`) : null
              )
            })
          ),
          showTrendMeta
            ? h(
                'div',
                { className: 'gs-gap-trend-meta', 'data-trend-meta': 'true' },
                h('strong', { style: { color: 'var(--gs-text)' } }, 'Tendência:'),
                dirMeta ? h('span', { className: 'gs-gap-trend-badge', 'data-dir': dirMeta.tone }, dirMeta.text) : null,
                trendSrcLabel ? h('span', { className: 'gs-gap-badge' }, `Origem: ${trendSrcLabel}`) : null,
                velRatio !== undefined && velRatio !== null
                  ? h('span', { className: 'gs-gap-badge' }, `Velocidade: ${Number(velRatio).toFixed(2)}x`)
                  : null,
                gtNote ? h('span', { className: 'gs-dim' }, gtNote) : null
              )
            : null,
          h(
            'div',
            { className: 'gs-gap-progress-wrap' },
            h('div', { className: 'gs-gap-progress-track' }, h('div', { className: 'gs-gap-progress-fill', style: { width: `${progressPct}%` } })),
            h('span', null, `${Math.round(progressPct)}%`),
            h('span', { className: 'gs-dim' }, `· ${gapStatus.phase || (isRunning ? 'Coletando dados…' : 'Pronto')}`)
          )
        ),
        showRssRadar
          ? h(
              'details',
              { className: 'gs-gap-edu', open: rssMatches.length > 0, 'data-rss-radar': 'true' },
              h(
                'summary',
                null,
                h(
                  'span',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  'Radar RSS Oficial do Google Trends (BR / US)',
                  rssMatches.length > 0 ? h('span', { className: 'gs-gap-api-badge' }, `${rssMatches.length} match${rssMatches.length > 1 ? 'es' : ''}`) : null
                ),
                h('span', { className: 'gs-dim' }, 'Clique em uma pílula para pesquisar')
              ),
              h(
                'div',
                { className: 'gs-gap-rss-grid' },
                renderRssColumn('Brasil (BR)', rssBr),
                renderRssColumn('Estados Unidos (US)', rssUs)
              )
            )
          : null
      )
    })(),

    // Bloco recolhível educativo
    h(
      'details',
      { className: 'gs-gap-edu' },
      h('summary', null, h('span', null, 'O que é Gap Content e por que funciona'), h('span', { className: 'gs-dim' }, 'Expandir')),
      h(
        'div',
        { className: 'gs-gap-edu-body' },
        h(
          'div',
          { className: 'gs-gap-edu-box' },
          h('strong', null, 'Outlier vs. Gap Content'),
          'Outlier mostra o que já viralizou (pode estar saturado). Gap Content cruza demanda real com oferta fraca, antiga ou incompleta — mostrando exatamente onde há espaço vazio para vencer.'
        ),
        h(
          'div',
          { className: 'gs-gap-edu-box' },
          h('strong', null, 'Os 4 Subscores'),
          'Demanda (buscas, views/dia, outliers), Fraqueza da Oferta (vídeos antigos ou canais pequenos), Lacuna Semântica (perguntas sem resposta nos comentários) e Gap Cruzado (Short→Longo ou Longo→Short).'
        )
      )
    ),

    // Histórico de Pesquisas
    runs.length > 0
      ? h(
          'div',
          { className: 'gs-gap-history-bar' },
          h(
            'div',
            { className: 'gs-row' },
            h('strong', { style: { fontSize: '13px' } }, `Histórico (${runs.length})`),
            h(
              'select',
              {
                className: 'gs-gap-select',
                style: { height: '32px', maxWidth: '380px' },
                'aria-label': 'Histórico de pesquisas de Gap Content',
                value: activeRun?.id || '',
                onChange: e => setSelectedRunId(e.target.value)
              },
              runs.map(r =>
                h(
                  'option',
                  { key: r.id, value: r.id },
                  `${r.query || r.id} · ${r.mode || 'ambos'}${r.created_at ? ` · ${String(r.created_at).slice(0, 10)}` : ''}`
                )
              )
            )
          ),
          activeRun
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'gs-btn gs-btn-sm',
                  onClick: () => void handleDeleteRun(activeRun.id)
                },
                'Excluir pesquisa'
              )
            : null
        )
      : null,

    // Estado vazio
    !loading && !activeRun && !isRunning
      ? h(
          'div',
          { className: 'gs-card', style: { alignItems: 'center', padding: '40px 24px', textAlign: 'center', gap: '10px' } },
          h('strong', { style: { fontSize: '15.5px' } }, 'Nenhuma pesquisa de Gap Content ainda'),
          h(
            'p',
            { className: 'gs-muted', style: { margin: 0, maxWidth: '520px' } },
            'Digite um tema acima e clique em "Encontrar Gap Content" para cruzar YouTube Data API v3, yt-dlp, Autocomplete e Google Trends e descobrir o maior vazio de mercado em Longos e Shorts.'
          )
        )
      : null,

    // Card Herói — "Maior Gap Content Encontrado"
    winnerGap
      ? h(
          'section',
          { className: 'gs-gap-hero', 'aria-label': 'Maior Gap Content Encontrado' },
          h(
            'div',
            { className: 'gs-gap-hero-top' },
            h(
              'div',
              { style: { flex: 1, minWidth: '220px' } },
              h('div', { className: 'gs-gap-hero-eyebrow' }, `★ Maior Gap Content Encontrado · #${winnerGap.rank || 1}`),
              h('h2', { className: 'gs-gap-hero-title' }, winnerGap.title),
              h(
                'div',
                { className: 'gs-gap-badges' },
                h(
                  'span',
                  { className: 'gs-gap-badge', 'data-tone': gapFormatBadge(winnerGap.format).tone },
                  gapFormatBadge(winnerGap.format).text
                ),
                winnerGap.gap_type_label || winnerGap.gap_type
                  ? h('span', { className: 'gs-gap-badge' }, winnerGap.gap_type_label || winnerGap.gap_type)
                  : null
              )
            ),
            h(
              'div',
              { className: 'gs-gap-score-box' },
              h('span', { className: 'gs-gap-score-num' }, Math.round(Number(winnerGap.gap_score || 0))),
              h('span', { className: 'gs-gap-score-lbl' }, 'Gap Score')
            )
          ),
          h(
            'div',
            { className: 'gs-gap-hero-grid' },
            h(
              'div',
              { className: 'gs-gap-box' },
              h('span', { className: 'gs-gap-box-title' }, 'Por que este é o maior Gap Content'),
              h(
                'div',
                { style: { fontSize: '12.5px', color: 'var(--gs-text)' } },
                Array.isArray(winnerGap.why_it_is_a_gap)
                  ? winnerGap.why_it_is_a_gap.join(' · ')
                  : winnerGap.why_it_is_a_gap || 'Demanda comprovada com oferta insuficiente ou desatualizada.'
              )
            ),
            h(
              'div',
              { className: 'gs-gap-box gs-gap-box-warn' },
              h('span', { className: 'gs-gap-box-title' }, 'Zona Saturada — O que evitar'),
              Array.isArray(winnerGap.saturated_angles_to_avoid) && winnerGap.saturated_angles_to_avoid.length
                ? h(
                    'ul',
                    { style: { margin: 0, paddingLeft: '16px', fontSize: '12.5px', color: 'var(--gs-text)' } },
                    winnerGap.saturated_angles_to_avoid.map((item, i) => h('li', { key: i }, item))
                  )
                : h(
                    'div',
                    { style: { fontSize: '12.5px', color: 'var(--gs-text)' } },
                    typeof winnerGap.saturated_angles_to_avoid === 'string' && winnerGap.saturated_angles_to_avoid
                      ? winnerGap.saturated_angles_to_avoid
                      : 'Evite repetir abordagens genéricas já cobertas pelos top vídeos.'
                  )
            )
          ),
          winnerGap.execution
            ? h(
                'div',
                { className: 'gs-gap-exec-grid' },
                winnerGap.execution.long_angle
                  ? h('div', { className: 'gs-gap-exec-item' }, h('strong', null, 'Ângulo Vídeo Longo'), winnerGap.execution.long_angle)
                  : null,
                winnerGap.execution.short_angle
                  ? h('div', { className: 'gs-gap-exec-item' }, h('strong', null, 'Ângulo Short'), winnerGap.execution.short_angle)
                  : null,
                winnerGap.execution.hook_idea
                  ? h('div', { className: 'gs-gap-exec-item' }, h('strong', null, 'Ideia de Hook'), winnerGap.execution.hook_idea)
                  : null
              )
            : null,
          renderGapActionButtons(winnerGap)
        )
      : null,

    // Resumo de Mercado Longos vs. Shorts + Ponte Cross-Format
    activeRun?.market_overview
      ? h(
          'section',
          { className: 'gs-gap-market-grid', 'aria-label': 'Resumo de Mercado Longos vs. Shorts' },
          renderMarketSide('Mercado: Vídeos Longos', activeRun.market_overview.longos),
          renderMarketSide('Mercado: Shorts', activeRun.market_overview.shorts),
          h(
            'div',
            { className: 'gs-gap-market-card' },
            h('h3', null, 'Ponte Cross-Format'),
            h(
              'p',
              { style: { margin: 0, fontSize: '12.5px', color: 'var(--gs-text)' } },
              typeof activeRun.market_overview.cross_format_opportunity === 'string'
                ? activeRun.market_overview.cross_format_opportunity
                : activeRun.market_overview.cross_format_opportunity?.summary ||
                    activeRun.market_overview.cross_format_opportunity?.description ||
                    'Nenhuma assimetria cross-format crítica detectada nesta rodada.'
            )
          )
        )
      : null,

    // Lista Completa de Gaps Ranqueados
    allGaps.length > 0
      ? h(
          'section',
          { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          h(
            'div',
            { className: 'gs-sec-head' },
            h(
              'div',
              { className: 'gs-sec-title-wrap' },
              h('h2', { className: 'gs-sec-title', style: { fontSize: '16px' } }, `Gaps Ranqueados (${filteredGaps.length})`)
            ),
            h(
              'div',
              { className: 'gs-row' },
              [
                ['todos', 'Todos'],
                ['longos', 'Longos'],
                ['shorts', 'Shorts'],
                ['cruzados', 'Cruzados']
              ].map(([fid, lbl]) =>
                h(
                  'button',
                  {
                    key: fid,
                    type: 'button',
                    className: 'gs-chip gs-chip-btn',
                    'data-active': String(formatFilter === fid),
                    onClick: () => setFormatFilter(fid)
                  },
                  lbl
                )
              )
            )
          ),
          filteredGaps.length === 0
            ? h('div', { className: 'gs-card', style: { padding: '20px', color: 'var(--gs-text-2)' } }, 'Nenhum gap neste filtro de formato.')
            : h(
                'div',
                { className: 'gs-gap-list' },
                filteredGaps.map(gap => {
                  const fmtInfo = gapFormatBadge(gap.format)
                  const subs = gap.subscores || {}
                  const dVal = gapSubscoreNum(subs, ['demand', 'demanda', 'D', 'd_longo', 'd_short'])
                  const wVal = gapSubscoreNum(subs, ['supply_weakness', 'weakness', 'fraqueza_oferta', 'W', 'w_longo', 'w_short'])
                  const sVal = gapSubscoreNum(subs, ['semantic_gap', 'semantic', 'lacuna_semantica', 'S', 's_semantico'])
                  const xVal = gapSubscoreNum(subs, ['cross_format', 'gap_cruzado', 'X', 'x_cross'])
                  const gVal = gapSubscoreNum(subs, ['geo_bonus', 'bonus_geo', 'geo'])
                  const isOpen = Boolean(expandedEvidence[gap.id])

                  const subBars = [
                    ['Demanda', dVal],
                    ['Fraqueza da Oferta', wVal],
                    ['Lacuna Semântica', sVal],
                    ['Gap Cruzado', xVal]
                  ].filter(([, v]) => v !== null)

                  return h(
                    'article',
                    { key: gap.id, className: 'gs-gap-card', 'data-gap-id': gap.id },
                    h(
                      'div',
                      { className: 'gs-gap-card-head' },
                      h(
                        'div',
                        { style: { flex: 1, minWidth: '200px' } },
                        h(
                          'div',
                          { className: 'gs-gap-badges', style: { marginTop: 0, marginBottom: '6px' } },
                          h('span', { className: 'gs-gap-badge' }, `#${gap.rank || '?'}`),
                          h('span', { className: 'gs-gap-badge', 'data-tone': fmtInfo.tone }, fmtInfo.text),
                          gap.gap_type_label || gap.gap_type
                            ? h('span', { className: 'gs-gap-badge' }, gap.gap_type_label || gap.gap_type)
                            : null,
                          gVal ? h('span', { className: 'gs-gap-api-badge' }, `+${Math.round(gVal)} US→BR`) : null
                        ),
                        h('h3', { style: { margin: 0, fontSize: '15px', fontWeight: 800, color: 'var(--gs-text)' } }, gap.title)
                      ),
                      h(
                        'div',
                        { className: 'gs-gap-score-box', style: { minWidth: '68px', padding: '6px 10px' } },
                        h('span', { className: 'gs-gap-score-num', style: { fontSize: '20px' } }, Math.round(Number(gap.gap_score || 0))),
                        h('span', { className: 'gs-gap-score-lbl' }, 'Score')
                      )
                    ),
                    gap.why_it_is_a_gap
                      ? h(
                          'p',
                          { style: { margin: 0, fontSize: '12.5px', color: 'var(--gs-text-2)' } },
                          Array.isArray(gap.why_it_is_a_gap) ? gap.why_it_is_a_gap.join(' · ') : gap.why_it_is_a_gap
                        )
                      : null,
                    subBars.length > 0
                      ? h(
                          'div',
                          { className: 'gs-gap-subscores' },
                          subBars.map(([lbl, val]) =>
                            h(
                              'div',
                              { key: lbl, className: 'gs-gap-sub-item' },
                              h('div', { className: 'gs-gap-sub-top' }, h('span', null, lbl), h('strong', null, `${Math.round(val)}/100`)),
                              h(
                                'div',
                                { className: 'gs-gap-sub-track' },
                                h('div', { className: 'gs-gap-sub-fill', style: { width: `${Math.max(0, Math.min(100, val))}%` } })
                              )
                            )
                          )
                        )
                      : null,
                    h(
                      'div',
                      { className: 'gs-gap-actions', style: { justifyContent: 'space-between' } },
                      renderGapActionButtons(gap),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'gs-btn gs-btn-sm',
                          'aria-expanded': String(isOpen),
                          onClick: () => toggleEvidence(gap.id)
                        },
                        isOpen ? 'Ocultar Provas Reais' : 'Ver Provas Reais'
                      ),
                      onOpenSeo
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'gs-btn gs-btn-sm',
                              onClick: () =>
                                onOpenSeo({
                                  topic: gap.title || activeRun?.query || '',
                                  format_mode: String(gap.format || '').toLowerCase().includes('short') ? 'short' : 'longo',
                                  gap_run_id: activeRun?.id || ''
                                })
                            },
                            'Gerar SEO 3-em-1'
                          )
                        : null
                    ),
                    isOpen ? renderEvidencePanel(gap) : null
                  )
                })
              )
        )
      : null
  )
}

// ── Thumb Lab (Visual Gap, Simulador 168×94, Auditor A/B/C & Autópsia) ──────

const TLAB_SUBSCORE_LABELS = [
  ['survival_168', 'Sobrevivência 168×94'],
  ['feed_standout_delta_e', 'Destaque no Feed (Delta-E)'],
  ['contrast_dark_mode', 'Contraste Dark Mode'],
  ['timestamp_safety', 'Zona Livre do Timestamp'],
  ['title_thumb_synergy', 'Sinergia Título × Capa']
]

function tlabBlankSlots() {
  return [
    { label: 'A', asset: '', data_url: '', width: 0, height: 0, title: '', overlay_text: '' },
    { label: 'B', asset: '', data_url: '', width: 0, height: 0, title: '', overlay_text: '' },
    { label: 'C', asset: '', data_url: '', width: 0, height: 0, title: '', overlay_text: '' }
  ]
}

function tlabClipSuggestedTitle(text) {
  const clean = String(text || '').trim()
  if (clean.length <= 52) return clean
  return `${clean.slice(0, 51)}…`
}

// === Thumb Lab AI: início ===
const TLAB_AI_PATH = '/thumb-lab/ai'
const TLAB_AI_MANUAL = '__thumb_manual__'
const TLAB_AI_EFFORT = { none: 'Desativado', low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo' }
const tlabAiGrid = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))' }

function tlabAiSnapshot(audit) {
  const { query, feed_dna, winner_home, winner_suggested, summary } = audit
  const variants = (audit.results || audit.variants || []).map(row => {
    const { label, asset, title, overlay_text, overall_score, suggested_score, home_score, subscores, metrics, synergy, issues, strengths, preview_168_asset, heatmap_asset } = row
    return { label, asset, title, overlay_text, overall_score, suggested_score, home_score, subscores, metrics, synergy, issues, strengths, preview_168_asset, heatmap_asset }
  })
  return { query, feed_dna, winner_home, winner_suggested, summary, variants }
}

function tlabAiField(label, input) {
  return h('label', { style: { minWidth: 0 } }, h('span', { className: 'gs-label' }, label), input)
}

function tlabAiSelect(label, value, options, onChange, disabled) {
  return tlabAiField(label, h('select', { 'aria-label': label, className: 'gs-select', value, disabled, onChange: e => onChange(e.target.value) },
    options.map(([value, name]) => h('option', { key: value, value }, name))))
}

function tlabAiResult(result) {
  const { analysis } = result
  const picks = [['Melhor para começar', analysis.recommended], ['Home', analysis.home], ['Sugeridos (168×94)', analysis.suggested]]
  const report = (label, text) => h('div', null, h('strong', null, label), h('p', { style: { margin: '4px 0 0' } }, text))
  return h('div', { className: 'gs-gap-box', style: { display: 'grid', gap: 12, overflowWrap: 'anywhere' }, 'aria-label': 'Recomendação da IA' },
    h('div', { style: tlabAiGrid }, picks.map(([label, pick]) => h('div', { key: label },
      h('span', { className: 'gs-label' }, label), h('strong', null, pick ? `Variante ${pick}` : 'Sem escolha comparativa')))),
    h('p', { style: { margin: 0 } }, analysis.rationale),
    h('div', { style: tlabAiGrid }, analysis.variants.map(v => h('article', { className: 'gs-tlab-audit-card', key: v.label },
      report(`Variante ${v.label}`, v.assessment), report('Ajuste sugerido', v.adjustment)))),
    report('O que falta validar', analysis.limitations), report('Próximo teste', analysis.next_test),
    h('small', { className: 'gs-muted' }, 'CTR, retenção e abertura do vídeo não foram medidos nesta análise.'),
    h('small', { className: 'gs-muted' }, `${result.provider} · ${result.model} · Pensamento: ${TLAB_AI_EFFORT[result.reasoning_effort] || 'Padrão'} · ${result.images_included ? 'Dados e imagens' : 'Somente dados'}`))
}

function ThumbLabAiPane({ active, audit, stale, auditing }) {
  const [catalog, setCatalog] = useState(null)
  const [catalogStatus, setCatalogStatus] = useState('idle')
  const [provider, setProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [manualModel, setManualModel] = useState('')
  const [effort, setEffort] = useState('')
  const [includeImages, setIncludeImages] = useState(true)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState(null)
  const mounted = useRef(false)
  const inFlight = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const loadCatalog = useCallback(async () => {
    setCatalogStatus('loading')
    try {
      const data = await pluginCtx?.rest?.(`${TLAB_AI_PATH}/options`)
      if (!mounted.current) return
      if (!data?.thumb_lab_ai) { setCatalogStatus('old'); return }
      const first = data.providers.find(p => p.id === data.default_provider) || data.providers[0]
      setCatalog(data)
      setProvider(first?.id || '')
      const initialModel = first?.id === data.default_provider ? data.default_model : ''
      setSelectedModel(initialModel && !first?.models.includes(initialModel) ? TLAB_AI_MANUAL : initialModel || first?.models[0] || TLAB_AI_MANUAL)
      setManualModel(initialModel || '')
      setEffort('')
      setCatalogStatus('ready')
    } catch (error) {
      if (mounted.current) setCatalogStatus(/404|not found/i.test(String(error)) ? 'old' : 'error')
    }
  }, [])
  useEffect(() => {
    if (active && catalogStatus === 'idle') void loadCatalog()
  }, [active, catalogStatus, loadCatalog])

  const models = catalog?.providers.find(p => p.id === provider)?.models || []
  const model = selectedModel === TLAB_AI_MANUAL ? manualModel : selectedModel
  const effortLevels = provider === 'openai-codex' && model
    ? catalog?.codex_reasoning?.[model] || Object.keys(TLAB_AI_EFFORT) : []
  const selectedEffort = effortLevels.includes(effort) ? effort : ''
  const ready = catalogStatus === 'ready' && provider && model && model === model.trim() && audit?.ai_signature && !stale && !auditing
  const result = outcome?.audit === audit && !stale && !auditing ? outcome : null

  async function analyze() {
    if (!ready || inFlight.current || !pluginCtx?.rest) return
    inFlight.current = true
    setBusy(true)
    setOutcome(null)
    try {
      const response = await pluginCtx.rest(`${TLAB_AI_PATH}/analyze`, {
        method: 'POST', timeoutMs: 240000,
        body: { provider, model, reasoning_effort: selectedEffort || null, include_images: includeImages, audit: tlabAiSnapshot(audit), audit_signature: audit.ai_signature }
      })
      if (!response?.analysis) throw new Error('O gateway não devolveu uma análise.')
      if (mounted.current) setOutcome({ audit, response })
    } catch (error) {
      const message = error?.message || 'Não foi possível completar a análise.'
      const timedOut = /timeout|timed out|\b50[48]\b/i.test(message)
      if (mounted.current) setOutcome({ audit, error: timedOut ? 'A análise excedeu o tempo de espera. O provedor pode ter consumido cota; não houve reenvio automático. Experimente um nível menor se decidir tentar de novo.' : message })
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const optionError = ['error', 'old'].includes(catalogStatus)
  return h('section', { className: active ? 'gs-tlab-section gs-tlab-ai' : 'gs-tlab-ai', 'aria-label': 'Análise de IA', style: active ? undefined : { display: 'none' } },
    h('div', { className: 'gs-tlab-head' }, h('div', null,
      h('h2', null, 'Análise de IA'),
      h('p', { className: 'gs-tlab-sub' }, 'Compare as capas e os títulos usando as notas, os alertas e o feed concorrente da auditoria. O parecer orienta o próximo teste; não prevê CTR.'))),
    optionError ? h('div', { className: 'gs-gap-box', role: 'alert' },
      h('p', null, catalogStatus === 'old' ? 'Reinicie o gateway para carregar a análise de IA. A auditoria técnica continua disponível.' : 'O catálogo de modelos do Hermes está indisponível.'),
      h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => void loadCatalog() }, 'Tentar novamente')) : null,
    catalogStatus === 'ready' && !catalog?.providers.length ? h('p', { className: 'gs-muted' }, 'Configure um provedor de IA no Hermes para analisar as capas.') : null,
    h('div', { style: tlabAiGrid },
      tlabAiSelect('Provedor', provider, catalog?.providers.length ? catalog.providers.map(p => [p.id, p.id]) : [['', '—']], value => {
        setProvider(value); setSelectedModel(catalog.providers.find(p => p.id === value)?.models[0] || TLAB_AI_MANUAL); setManualModel(''); setEffort('')
      }, !provider || busy),
      tlabAiSelect('Modelo', selectedModel, provider ? [...models.map(m => [m, m]), [TLAB_AI_MANUAL, 'Informar outro ID…']] : [['', '—']], value => { setSelectedModel(value); setEffort('') }, !provider || busy),
      tlabAiSelect('Nível de pensamento', selectedEffort, [['', 'Padrão do modelo'], ...effortLevels.map(level => [level, TLAB_AI_EFFORT[level] || level])], setEffort, !effortLevels.length || busy),
      selectedModel === TLAB_AI_MANUAL && provider ? tlabAiField('ID do modelo', h('input', { className: 'gs-input', type: 'text', maxLength: 300, disabled: busy, value: manualModel, onChange: e => { setManualModel(e.target.value); setEffort('') } })) : null),
    provider && provider !== 'openai-codex' ? h('small', { className: 'gs-muted' }, 'O ajuste de pensamento está disponível para OpenAI Codex; os demais provedores usam o padrão do modelo.') : null,
    h('label', { className: 'gs-row' }, h('input', { type: 'checkbox', checked: includeImages, disabled: busy, onChange: e => setIncludeImages(e.target.checked) }), 'Incluir imagens (prévia 168×94 e heatmap)'),
    h('small', { className: 'gs-muted' }, 'A análise envia esses dados ao provedor escolhido. Para modelos sem visão, desmarque Incluir imagens.'),
    h('div', { className: 'gs-row', style: { flexWrap: 'wrap' } },
      h('button', { type: 'button', className: 'gs-white-cta', disabled: !ready || busy, onClick: () => void analyze() }, 'Analisar com IA'),
      busy || catalogStatus === 'loading' ? h('span', { className: 'gs-muted', role: 'status' }, busy ? 'Analisando as variantes…' : 'Carregando modelos…') : null),
    stale ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Atualize a auditoria: a imagem, o título, o texto na capa ou o feed mudou.')
      : !audit ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Audite ao menos uma variante primeiro. Com duas ou três, a IA pode recomendar uma para testar.')
      : !audit.ai_signature && catalogStatus === 'ready' ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Atualize a auditoria. Se o aviso persistir, confira se o tema, os títulos e o texto de capa têm no máximo 500 caracteres cada.') : null,
    result?.error ? h('p', { className: 'gs-gap-box gs-gap-box-warn', role: 'alert' }, result.error) : null,
    result?.response ? tlabAiResult(result.response) : null)
}
// === Thumb Lab AI: fim ===

function ThumbLabTab({ activeMolde, onDispatchHermes, initialSubTab = '', initialQuery = '' }) {
  const [labSubTab, setLabSubTab] = useState(initialSubTab || 'simulador')
  const [scans, setScans] = useState([])
  const [selectedScanId, setSelectedScanId] = useState('')
  const [scanQuery, setScanQuery] = useState(initialQuery || '')
  useEffect(() => {
    if (initialSubTab) setLabSubTab(initialSubTab)
  }, [initialSubTab])
  useEffect(() => {
    if (initialQuery) setScanQuery(initialQuery)
  }, [initialQuery])
  const [scanning, setScanning] = useState(false)
  const [apiStale, setApiStale] = useState(false)
  const [restartingGw, setRestartingGw] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  // Módulo 2: Simulador A/B/C
  const [slots, setSlots] = useState(tlabBlankSlots)
  const [activeSlotLabel, setActiveSlotLabel] = useState('A')
  const [uploadingLabel, setUploadingLabel] = useState('')
  const [dragOverLabel, setDragOverLabel] = useState(null)
  const fileInputRefs = useRef({})
  const [simMode, setSimMode] = useState('suggested') // suggested | home | mobile
  const [ytTheme, setYtTheme] = useState('dark') // dark | light
  const [userPos, setUserPos] = useState(1)
  const [blinkState, setBlinkState] = useState('idle') // idle | flash | covered
  const blinkTimerRef = useRef(null)

  // Módulo 3: Auditor A/B/C
  const [auditing, setAuditing] = useState(false)
  const [auditRun, setAuditRun] = useState(null)
  const auditResult = auditRun?.result || null

  // Módulo 4: Autópsia Visual do Canal
  const [autopsy, setAutopsy] = useState(null)
  const [autopsyLoading, setAutopsyLoading] = useState(true)
  const [autopsyMode, setAutopsyMode] = useState('nav') // nav | suggested

  const mountedRef = useRef(true)

  const handleErr = useCallback(err => {
    if (!mountedRef.current) return
    const msg = err instanceof Error ? err.message : String(err || '')
    if (/404|not found/i.test(msg)) setApiStale(true)
    else setErrorMsg(msg || 'Não foi possível completar a operação no Thumb Lab.')
  }, [])

  const loadHistory = useCallback(async () => {
    if (!pluginCtx?.rest) return false
    try {
      const res = await pluginCtx.rest('/thumb-lab/history')
      if (!mountedRef.current) return false
      if (!res?.ok) return false
      setApiStale(false)
      const list = Array.isArray(res.scans) ? res.scans : []
      setScans(list)
      setSelectedScanId(prev => (prev && list.some(s => s.id === prev) ? prev : list[0]?.id || ''))
      return true
    } catch (err) {
      handleErr(err)
      return false
    }
  }, [handleErr])

  const loadAutopsy = useCallback(
    async (force = false) => {
      if (!pluginCtx?.rest) {
        if (mountedRef.current) setAutopsyLoading(false)
        return false
      }
      if (mountedRef.current) setAutopsyLoading(true)
      try {
        const res = await pluginCtx.rest(force ? '/thumb-lab/autopsy?force_refresh=true' : '/thumb-lab/autopsy')
        if (!mountedRef.current) return false
        if (res?.ok !== false) {
          setAutopsy(res.autopsy || res)
        }
        setAutopsyLoading(false)
        return true
      } catch (err) {
        handleErr(err)
        if (mountedRef.current) setAutopsyLoading(false)
        return false
      }
    },
    [handleErr]
  )

  useEffect(() => {
    mountedRef.current = true
    void loadHistory()
    void loadAutopsy(false)
    return () => {
      mountedRef.current = false
      if (blinkTimerRef.current) {
        window.clearTimeout(blinkTimerRef.current)
        blinkTimerRef.current = null
      }
    }
  }, [loadHistory, loadAutopsy])

  const handleRestartGateway = async () => {
    if (!host.restartGateway || restartingGw) return
    setRestartingGw(true)
    try {
      await host.restartGateway()
      if (mountedRef.current) {
        setApiStale(false)
        await loadHistory()
        await loadAutopsy(false)
        host.notify?.({ kind: 'success', message: 'Gateway atualizado! Thumb Lab pronto.' })
      }
    } catch {
      host.notify?.({ kind: 'error', message: 'Não foi possível reiniciar o Gateway pelo Studio.' })
    } finally {
      if (mountedRef.current) setRestartingGw(false)
    }
  }

  const handleFeedScan = async e => {
    e?.preventDefault?.()
    const q = scanQuery.trim()
    if (!q || scanning || !pluginCtx?.rest) return
    setScanning(true)
    setErrorMsg('')
    try {
      const res = await pluginCtx.rest('/thumb-lab/feed-scan', {
        method: 'POST',
        body: { query: q, region: 'BR', max_videos: 12, force_refresh: false }
      })
      if (!mountedRef.current) return
      const scan = res?.scan || (res?.id ? res : null)
      if (!res?.ok || !scan) {
        setErrorMsg(res?.error || 'Não foi possível analisar o feed concorrente.')
        return
      }
      setScans(prev => [scan, ...prev.filter(s => s.id !== scan.id)])
      setSelectedScanId(scan.id)
      host.notify?.({ kind: 'success', message: `Feed concorrente analisado para "${q}".` })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setScanning(false)
    }
  }

  const handleDeleteScan = async scanId => {
    if (!scanId || !pluginCtx?.rest) return
    try {
      const res = await pluginCtx.rest(`/thumb-lab/history/${encodeURIComponent(scanId)}`, { method: 'DELETE' })
      if (!mountedRef.current) return
      if (res?.ok !== false) {
        setScans(prev => {
          const next = prev.filter(s => s.id !== scanId)
          setSelectedScanId(cur => (cur === scanId ? next[0]?.id || '' : cur))
          return next
        })
        host.notify?.({ kind: 'info', message: 'Scan removido do histórico.' })
      }
    } catch (err) {
      handleErr(err)
    }
  }

  const updateSlot = (label, patch) => {
    setSlots(prev => prev.map(s => (s.label === label ? { ...s, ...patch } : s)))
  }

  const handleUploadSlot = async (label, file) => {
    if (!file || !pluginCtx?.rest) return
    if (file.size > 6 * 1024 * 1024) {
      setErrorMsg('Escolha uma imagem de até 6 MiB.')
      return
    }
    setUploadingLabel(label)
    setErrorMsg('')
    try {
      const bytes = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : new ArrayBuffer(0)
      const res = await pluginCtx.rest('/thumb-lab/upload', {
        method: 'POST',
        upload: { filename: file.name || `variante-${label}.png`, contentType: file.type || 'image/png', bytes }
      })
      if (!mountedRef.current) return
      if (!res?.ok || !res.asset) {
        setErrorMsg(res?.error || 'Falha ao enviar a imagem da variante.')
        return
      }
      updateSlot(label, {
        asset: res.asset,
        data_url: res.data_url || '',
        width: res.width || 0,
        height: res.height || 0
      })
      setActiveSlotLabel(label)
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setUploadingLabel('')
    }
  }

  const activeScan = useMemo(() => scans.find(s => s.id === selectedScanId) || scans[0] || null, [scans, selectedScanId])
  const feedDna = activeScan?.feed_dna || null
  const scanVideos = useMemo(() => {
    const raw = activeScan?.videos || activeScan?.competitors || activeScan?.items || []
    return Array.isArray(raw) ? raw : []
  }, [activeScan])

  const activeSlot = useMemo(() => slots.find(s => s.label === activeSlotLabel) || slots[0], [slots, activeSlotLabel])
  const uploadedSlots = useMemo(() => slots.filter(s => s.asset), [slots])

  const simItems = useMemo(() => {
    const comps = scanVideos.slice(0, 7).map((v, idx) => ({
      key: v.video_id || `comp-${idx}`,
      isUser: false,
      title: v.title || 'Vídeo concorrente',
      channel: v.channel || v.channel_name || 'Canal concorrente',
      views: v.views != null ? `${fmtNum(v.views)} views` : v.views_text || 'Views não informadas',
      duration: v.duration || '—',
      thumb: v.thumb_data_url || v.thumbnail || v.thumbnail_url || ''
    }))
    const userItem = {
      key: `user-${activeSlot.label}`,
      isUser: true,
      title: activeSlot.title || `Variante ${activeSlot.label} — Seu vídeo em teste`,
      channel: activeMolde?.name || 'Meu Canal',
      views: 'Prévia · Não publicado',
      duration: '—',
      thumb: activeSlot.data_url || ''
    }
    const clampedPos = Math.max(0, Math.min(comps.length, userPos))
    const merged = [...comps]
    merged.splice(clampedPos, 0, userItem)
    return merged
  }, [scanVideos, activeSlot, activeMolde, userPos])

  const handleShufflePosition = () => {
    const maxPos = Math.max(1, Math.min(7, scanVideos.length || 5))
    setUserPos(prev => (prev + 1) % (maxPos + 1))
  }

  const handleBlinkTest = () => {
    if (blinkTimerRef.current) window.clearTimeout(blinkTimerRef.current)
    setBlinkState('flash')
    blinkTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setBlinkState('covered')
      blinkTimerRef.current = null
    }, 500)
  }

  const auditInput = {
    scan_id: activeScan?.id || null,
    query: activeScan?.query || scanQuery.trim(),
    variants: uploadedSlots.map(s => ({ label: s.label, asset: s.asset, title: s.title || '', overlay_text: s.overlay_text || '' }))
  }
  const auditInputKey = JSON.stringify(auditInput)

  const handleRunAudit = async (switchToAuditor = false) => {
    if (auditing || !pluginCtx?.rest) return
    if (!auditInput.variants.length) {
      setErrorMsg('Envie pelo menos 1 imagem em A, B ou C antes de auditar.')
      return
    }
    setAuditing(true)
    setErrorMsg('')
    if (switchToAuditor) setLabSubTab('auditor')
    try {
      const res = await pluginCtx.rest('/thumb-lab/audit', { method: 'POST', body: auditInput })
      if (!mountedRef.current) return
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Não foi possível auditar as variantes.')
        return
      }
      setAuditRun({ result: res.audit || res, key: auditInputKey })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setAuditing(false)
    }
  }

  const buildAuditHermesPrompt = () => {
    const list = auditResult?.results || auditResult?.variants || []
    const lines = [
      `Refine nossa embalagem A/B/C (títulos e thumbnails) para o molde "${activeMolde?.name || 'Meu Canal'}" com base nesta auditoria real do Thumb Lab:`,
      activeScan?.query ? `Tema do feed concorrente: ${activeScan.query}` : '',
      auditResult?.winner_suggested ? `Vencedor Sugeridos (168×94): Variante ${auditResult.winner_suggested}` : '',
      auditResult?.winner_home ? `Vencedor Home: Variante ${auditResult.winner_home}` : '',
      auditResult?.summary ? `Resumo: ${auditResult.summary}` : '',
      ...list.map(
        v =>
          `- Variante ${v.label} ("${v.title || ''}"): Geral ${Math.round(v.overall_score || 0)} | Sugeridos ${Math.round(v.suggested_score || 0)} | Home ${Math.round(v.home_score || 0)} | Problemas: ${(v.issues || []).join('; ') || 'nenhum'}`
      )
    ].filter(Boolean)
    return lines.join('\n')
  }

  const auditVariants = auditResult?.results || auditResult?.variants || []
  const autopsyTop = autopsyMode === 'nav' ? autopsy?.top_nav || [] : autopsy?.top_suggested || []
  const autopsyBottom = autopsyMode === 'nav' ? autopsy?.bottom_nav || [] : autopsy?.bottom_suggested || []
  const autopsyPattern = autopsyMode === 'nav' ? autopsy?.patterns?.top_vs_bottom_nav : autopsy?.patterns?.top_vs_bottom_suggested

  const renderAutopsyGallery = (title, items) =>
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      h('strong', { style: { fontSize: '13px', color: 'var(--gs-text)' } }, title),
      items.length === 0
        ? h('div', { className: 'gs-muted', style: { fontSize: '12px' } }, 'Sem vídeos suficientes neste recorte.')
        : h(
            'div',
            { className: 'gs-tlab-mini-grid' },
            items.map((v, idx) =>
              h(
                'article',
                { key: v.video_id || v.id || idx, className: 'gs-tlab-mini-card' },
                v.thumb_data_url ? h('img', { src: v.thumb_data_url, alt: v.title || 'Capa' }) : null,
                h('div', { className: 'gs-tlab-comp-title' }, v.title || v.id),
                h(
                  'div',
                  { className: 'gs-dim', style: { fontSize: '11px' } },
                  [
                    v.ctr !== undefined ? `CTR ${Number(v.ctr).toFixed(1)}%` : null,
                    v.impressions !== undefined ? `${fmtNum(v.impressions)} imp.` : null
                  ]
                    .filter(Boolean)
                    .join(' · ')
                )
              )
            )
          )
    )

  return h(
    'div',
    { className: 'gs-tlab-root' },
    // Banner de 404 / Gateway desatualizado
    apiStale
      ? h(
          'div',
          { className: 'gs-gap-banner', role: 'alert' },
          h(
            'div',
            { className: 'gs-sync-banner-copy' },
            h('span', { className: 'gs-dot gs-dot-amber' }),
            h('span', null, 'As rotas do Thumb Lab já estão instaladas, mas o Gateway do Hermes ainda está rodando a versão anterior em memória.')
          ),
          host.restartGateway
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'gs-white-cta',
                  disabled: restartingGw,
                  onClick: () => void handleRestartGateway()
                },
                restartingGw ? 'Atualizando Gateway…' : 'Atualizar Gateway agora'
              )
            : null
        )
      : null,

    errorMsg ? h('div', { className: 'gs-gap-banner', role: 'alert' }, errorMsg) : null,

    // Sub-abas do Thumb Lab
    h(
      'div',
      { className: 'gs-ideas-subbar' },
      h(
        'div',
        { className: 'gs-subtabs', role: 'tablist', 'aria-label': 'Módulos do Thumb Lab' },
        [
          ['visual-gap', 'Visual Gap'],
          ['simulador', uploadedSlots.length > 0 ? `Simulador & Upload (${uploadedSlots.length})` : 'Simulador & Upload'],
          ['auditor', auditResult ? 'Auditor A/B/C ✓' : 'Auditor A/B/C'],
          ['autopsia', 'Autópsia']
        ].map(([id, lbl]) =>
          h(
            'button',
            {
              key: id,
              type: 'button',
              className: 'gs-subtab',
              'data-active': String(labSubTab === id),
              onClick: () => setLabSubTab(id)
            },
            lbl
          )
        )
      )
    ),

    // ── MÓDULO 1: Visual Gap do Tema ─────────────────────────────────────────
    labSubTab === 'visual-gap'
      ? h(
      'section',
      { className: 'gs-tlab-section', 'aria-label': 'Módulo 1 — Visual Gap do Tema' },
      h(
        'div',
        { className: 'gs-tlab-head' },
        h(
          'div',
          null,
          h('h2', null, '1. Visual Gap do Tema'),
          h('p', { className: 'gs-tlab-sub' }, 'Analise as 12 capas concorrentes do YouTube para mapear paleta saturada, brilho dominante e onde se destacar.')
        ),
        scans.length > 0
          ? h(
              'div',
              { className: 'gs-row' },
              h(
                'select',
                {
                  className: 'gs-gap-select',
                  style: { height: '32px', maxWidth: '280px' },
                  'aria-label': 'Histórico de scans do Thumb Lab',
                  value: activeScan?.id || '',
                  onChange: e => setSelectedScanId(e.target.value)
                },
                scans.map(s => h('option', { key: s.id, value: s.id }, `${s.query || s.id}${s.created_at ? ` · ${String(s.created_at).slice(0, 10)}` : ''}`))
              ),
              activeScan
                ? h(
                    'button',
                    { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => void handleDeleteScan(activeScan.id) },
                    'Excluir scan'
                  )
                : null
            )
          : null
      ),
      h(
        'form',
        { className: 'gs-gap-form-row', onSubmit: handleFeedScan },
        h('input', {
          type: 'text',
          className: 'gs-gap-input',
          maxLength: 500,
          'aria-label': 'Tema para analisar feed concorrente',
          placeholder: 'Digite o tema do vídeo',
          value: scanQuery,
          onChange: e => setScanQuery(e.target.value),
          disabled: scanning
        }),
        h(
          'button',
          { type: 'submit', className: 'gs-white-cta', disabled: scanning || !scanQuery.trim() },
          scanning ? 'Analisando feed…' : 'Analisar Feed Concorrente'
        ),
        h(
          'button',
          { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => setLabSubTab('simulador') },
          '→ Testar minhas capas neste feed'
        )
      ),
      feedDna
        ? h(
            Fragment,
            null,
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              h(
                'div',
                { className: 'gs-row', style: { justifyContent: 'space-between', fontSize: '12px', color: 'var(--gs-text-2)' } },
                h('strong', { style: { color: 'var(--gs-text)' } }, `Brilho do Feed (${feedDna.videos_analyzed || scanVideos.length} capas)`),
                h(
                  'span',
                  null,
                  `Escuro ${Math.round(feedDna.dark_pct || 0)}% · Médio ${Math.round(feedDna.medium_pct || 0)}% · Claro ${Math.round(feedDna.light_pct || 0)}%`
                )
              ),
              h(
                'div',
                { className: 'gs-tlab-dist-bar' },
                h('div', { className: 'gs-tlab-dist-seg', style: { width: `${feedDna.dark_pct || 0}%`, background: '#27272a' } }),
                h('div', { className: 'gs-tlab-dist-seg', style: { width: `${feedDna.medium_pct || 0}%`, background: '#71717a' } }),
                h('div', { className: 'gs-tlab-dist-seg', style: { width: `${feedDna.light_pct || 0}%`, background: '#e4e4e7' } })
              )
            ),
            Array.isArray(feedDna.saturated_palette) && feedDna.saturated_palette.length > 0
              ? h(
                  'div',
                  { className: 'gs-tlab-swatches' },
                  h('span', { style: { fontSize: '12px', fontWeight: 700, color: 'var(--gs-text-2)' } }, 'Paleta saturada:'),
                  feedDna.saturated_palette.map((c, idx) => {
                    const hex = typeof c === 'string' ? c : c.hex || c.color || '#333333'
                    const pct = typeof c === 'object' && c.pct !== undefined ? ` (${Math.round(c.pct)}%)` : ''
                    return h(
                      'span',
                      { key: `${hex}-${idx}`, className: 'gs-tlab-swatch' },
                      h('span', { className: 'gs-tlab-swatch-dot', style: { background: hex } }),
                      `${hex}${pct}`
                    )
                  })
                )
              : null,
            Array.isArray(feedDna.visual_gap_recommendations) && feedDna.visual_gap_recommendations.length > 0
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                  h('strong', { style: { fontSize: '12.5px', color: 'var(--gs-brand)', textTransform: 'uppercase' } }, 'Visual Gap Recomendado'),
                  h(
                    'div',
                    { className: 'gs-tlab-recs' },
                    feedDna.visual_gap_recommendations.map((rec, idx) =>
                      h(
                        'div',
                        { key: idx, className: 'gs-tlab-rec' },
                        h('strong', null, rec.title),
                        rec.reason ? h('span', { style: { fontSize: '12px', color: 'var(--gs-text-2)' } }, rec.reason) : null,
                        Array.isArray(rec.recommended_palette) && rec.recommended_palette.length
                          ? h(
                              'div',
                              { className: 'gs-tlab-swatches' },
                              rec.recommended_palette.map((hex, i) =>
                                h(
                                  'span',
                                  { key: `${hex}-${i}`, className: 'gs-tlab-swatch' },
                                  h('span', { className: 'gs-tlab-swatch-dot', style: { background: hex } }),
                                  hex
                                )
                              )
                            )
                          : null,
                        rec.impact ? h('span', { className: 'gs-gap-api-badge', style: { alignSelf: 'flex-start' } }, rec.impact) : null
                      )
                    )
                  )
                )
              : null,
            scanVideos.length > 0
              ? h(
                  'div',
                  { className: 'gs-tlab-comp-grid' },
                  scanVideos.slice(0, 12).map((v, idx) =>
                    h(
                      'article',
                      { key: v.video_id || idx, className: 'gs-tlab-comp-card' },
                      v.thumb_data_url || v.thumbnail || v.thumbnail_url
                        ? h('img', { src: v.thumb_data_url || v.thumbnail || v.thumbnail_url, alt: v.title || 'Capa concorrente', loading: 'lazy' })
                        : null,
                      h('div', { className: 'gs-tlab-comp-title' }, v.title || 'Sem título'),
                      h('div', { className: 'gs-dim', style: { fontSize: '10.5px' } }, v.channel || v.channel_name || '')
                    )
                  )
                )
              : null
          )
        : h('p', { className: 'gs-muted', style: { margin: 0, fontSize: '12.5px' } }, 'Pesquise um tema acima para mapear o DNA visual da concorrência.')
    )
      : null,

    // ── MÓDULO 2: Simulador Real de Feed & Sugeridos (168×94) ────────────────
    labSubTab === 'simulador'
      ? h(
      'section',
      { className: 'gs-tlab-section', 'aria-label': 'Módulo 2 — Simulador Real de Feed e Sugeridos' },
      h(
        'div',
        { className: 'gs-tlab-head' },
        h(
          'div',
          null,
          h('h2', null, '2. Simulador Real de Feed & Sugeridos (168×94)'),
          h('p', { className: 'gs-tlab-sub' }, 'Envie até 3 variantes (A / B / C) e teste sua capa lado a lado com o feed real do YouTube em 168×94, Home e Mobile.')
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'gs-white-cta',
            disabled: auditing || uploadedSlots.length === 0,
            onClick: () => void handleRunAudit(true)
          },
          auditing ? 'Auditando variantes…' : '⚡ Auditar Variantes A/B/C'
        )
      ),
      h(
        'div',
        { className: 'gs-tlab-slot-grid' },
        slots.map(slot => {
          const titleLen = slot.title.length
          const triggerUpload = () => fileInputRefs.current[slot.label]?.click()
          return h(
            'div',
            {
              key: slot.label,
              className: 'gs-tlab-slot',
              'data-slot': slot.label,
              'data-active': String(activeSlotLabel === slot.label)
            },
            h(
              'div',
              { className: 'gs-row', style: { justifyContent: 'space-between' } },
              h('strong', null, `Variante ${slot.label}`),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-chip gs-chip-btn',
                  'data-active': String(activeSlotLabel === slot.label),
                  onClick: () => setActiveSlotLabel(slot.label)
                },
                activeSlotLabel === slot.label ? 'Ativa no simulador' : `Simular ${slot.label}`
              )
            ),
            h('input', {
              type: 'file',
              accept: 'image/png,image/jpeg,image/webp,image/avif',
              'aria-label': `Enviar imagem da variante ${slot.label}`,
              style: { display: 'none' },
              ref: el => {
                fileInputRefs.current[slot.label] = el
              },
              onChange: e => {
                const file = e.target.files?.[0]
                if (file) void handleUploadSlot(slot.label, file)
                e.target.value = ''
              }
            }),
            h(
              'div',
              {
                className: 'gs-tlab-slot-preview',
                role: 'button',
                tabIndex: 0,
                'data-dropzone': slot.label,
                'data-dragover': String(dragOverLabel === slot.label),
                title: 'Clique ou arraste sua thumbnail aqui',
                onClick: triggerUpload,
                onKeyDown: e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    triggerUpload()
                  }
                },
                onDragEnter: e => {
                  e.preventDefault()
                  e.stopPropagation()
                  setDragOverLabel(slot.label)
                },
                onDragOver: e => {
                  e.preventDefault()
                  e.stopPropagation()
                  setDragOverLabel(slot.label)
                },
                onDragLeave: e => {
                  e.preventDefault()
                  e.stopPropagation()
                  setDragOverLabel(cur => (cur === slot.label ? null : cur))
                },
                onDrop: e => {
                  e.preventDefault()
                  e.stopPropagation()
                  setDragOverLabel(null)
                  const file = e.dataTransfer?.files?.[0]
                  if (file) void handleUploadSlot(slot.label, file)
                }
              },
              slot.data_url
                ? h('img', { src: slot.data_url, alt: `Variante ${slot.label}` })
                : uploadingLabel === slot.label
                  ? h('span', null, 'Enviando…')
                  : h(
                      'div',
                      { className: 'gs-tlab-drop-hint' },
                      h('span', { style: { fontSize: '15px', lineHeight: 1 } }, '⬆'),
                      h('strong', null, 'Clique ou arraste sua thumbnail aqui'),
                      h('span', null, 'PNG, JPG ou WebP · 1280×720')
                    )
            ),
            h(
              'div',
              { className: 'gs-row', style: { gap: '6px' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-btn gs-btn-sm',
                  style: { flex: 1, justifyContent: 'center' },
                  disabled: uploadingLabel === slot.label,
                  onClick: triggerUpload
                },
                uploadingLabel === slot.label
                  ? 'Enviando…'
                  : slot.data_url
                    ? 'Trocar Thumbnail'
                    : 'Escolher / Arrastar Thumbnail'
              ),
              slot.data_url
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'gs-btn gs-btn-sm',
                      onClick: () => updateSlot(slot.label, { asset: '', data_url: '', width: 0, height: 0 })
                    },
                    'Remover'
                  )
                : null
            ),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h(
                'div',
                { className: 'gs-row', style: { justifyContent: 'space-between' } },
                h('span', { style: { fontSize: '11px', color: 'var(--gs-text-2)' } }, 'Título'),
                h('span', { className: 'gs-tlab-char-count', 'data-over': String(titleLen > 48) }, `${titleLen}/48 chars`)
              ),
              h('input', {
                type: 'text',
                className: 'gs-input',
                style: { height: '26px', fontSize: '11.5px' },
                maxLength: 500,
                placeholder: `Título da variante ${slot.label}...`,
                value: slot.title,
                onChange: e => updateSlot(slot.label, { title: e.target.value })
              })
            ),
            h('input', {
              type: 'text',
              className: 'gs-input',
              style: { height: '26px', fontSize: '11.5px' },
              maxLength: 500,
              placeholder: 'Texto na capa (opcional, 0–3 palavras)',
              value: slot.overlay_text,
              onChange: e => updateSlot(slot.label, { overlay_text: e.target.value })
            })
          )
        })
      ),

      // Controles do Simulador
      h(
        'div',
        { className: 'gs-tlab-controls' },
        h(
          'div',
          { className: 'gs-row', style: { flexWrap: 'wrap' } },
          h(
            'div',
            { className: 'gs-pill-seg' },
            [
              ['suggested', 'Sugeridos 168×94'],
              ['home', 'Home 360×202'],
              ['mobile', 'Mobile 320px']
            ].map(([mId, lbl]) =>
              h(
                'button',
                {
                  key: mId,
                  type: 'button',
                  className: 'gs-pill-seg-btn',
                  'data-active': String(simMode === mId),
                  onClick: () => setSimMode(mId)
                },
                lbl
              )
            )
          ),
          h(
            'div',
            { className: 'gs-pill-seg' },
            [
              ['dark', 'YouTube Dark'],
              ['light', 'YouTube Light']
            ].map(([tId, lbl]) =>
              h(
                'button',
                {
                  key: tId,
                  type: 'button',
                  className: 'gs-pill-seg-btn',
                  'data-active': String(ytTheme === tId),
                  onClick: () => setYtTheme(tId)
                },
                lbl
              )
            )
          )
        ),
        h(
          'div',
          { className: 'gs-row' },
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: handleShufflePosition }, 'Embaralhar Posição'),
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm gs-btn-accent-soft', onClick: handleBlinkTest }, 'Teste do Piscar (0,5s)')
        )
      ),

      // Palco YouTube Real
      h(
        'div',
        { className: 'gs-tlab-yt-stage', 'data-yt-theme': ytTheme, 'data-sim-mode': simMode, 'data-user-pos': String(userPos) },
        blinkState === 'covered'
          ? h(
              'div',
              { className: 'gs-tlab-blink-overlay', 'data-blink-overlay': 'true' },
              h('strong', { style: { fontSize: '16px' } }, '⏱ 0,5s encerrados — Qual capa você viu primeiro?'),
              h('span', { style: { fontSize: '12.5px', opacity: 0.8 } }, 'Se a sua capa não puxou o olhar em meio segundo, o contraste ou a silhueta em 168×94 precisa melhorar.'),
              h('button', { type: 'button', className: 'gs-white-cta', onClick: () => setBlinkState('idle') }, 'Revelar feed')
            )
          : null,
        simMode === 'suggested'
          ? h(
              'div',
              { className: 'gs-tlab-yt-suggested' },
              simItems.map(item =>
                h(
                  'div',
                  { key: item.key, className: 'gs-tlab-yt-sug-row', 'data-user': String(item.isUser) },
                  h(
                    'div',
                    { className: 'gs-tlab-yt-sug-thumb' },
                    item.thumb ? h('img', { src: item.thumb, alt: item.title }) : null,
                    h('span', { className: 'gs-tlab-yt-dur' }, item.duration)
                  ),
                  h(
                    'div',
                    { style: { minWidth: 0, flex: 1 } },
                    h('div', { className: 'gs-tlab-yt-title' }, tlabClipSuggestedTitle(item.title)),
                    h('div', { className: 'gs-tlab-yt-meta' }, item.channel),
                    h('div', { className: 'gs-tlab-yt-meta' }, item.views)
                  )
                )
              )
            )
          : h(
              'div',
              { className: simMode === 'mobile' ? 'gs-tlab-yt-mobile' : 'gs-tlab-yt-home' },
              simItems.map(item =>
                h(
                  'div',
                  { key: item.key, className: 'gs-tlab-yt-card', 'data-user': String(item.isUser) },
                  h(
                    'div',
                    { className: 'gs-tlab-yt-card-thumb' },
                    item.thumb ? h('img', { src: item.thumb, alt: item.title }) : null,
                    h('span', { className: 'gs-tlab-yt-dur' }, item.duration)
                  ),
                  h('div', { className: 'gs-tlab-yt-title' }, item.title),
                  h('div', { className: 'gs-tlab-yt-meta' }, `${item.channel} · ${item.views}`)
                )
              )
            )
      )
    )
      : null,

    // ── MÓDULO 3: Auditor A/B/C + Heatmap + Sobrevivência 168px ──────────────
    labSubTab === 'auditor'
      ? h(
      'section',
      { className: 'gs-tlab-section', 'aria-label': 'Módulo 3 — Auditor A/B/C e Heatmap' },
      h(
        'div',
        { className: 'gs-tlab-head' },
        h(
          'div',
          null,
          h('h2', null, '3. Auditor A/B/C + Heatmap + Sobrevivência 168px'),
          h('p', { className: 'gs-tlab-sub' }, 'Visão computacional pura (CIELAB Delta-E, saliência visual, zona do timestamp e redução real para 168×94).')
        ),
        h(
          'div',
          { className: 'gs-row' },
          h(
            'button',
            {
              type: 'button',
              className: 'gs-white-cta',
              disabled: auditing || uploadedSlots.length === 0,
              onClick: () => void handleRunAudit()
            },
            auditing ? 'Auditando variantes…' : 'Auditar Variantes A/B/C'
          ),
          auditResult
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'gs-btn gs-btn-sm',
                  onClick: () => onDispatchHermes?.(buildAuditHermesPrompt())
                },
                'Refinar no Hermes'
              )
            : null
        )
      ),
      auditResult
        ? h(
            Fragment,
            null,
            h(
              'div',
              { className: 'gs-tlab-winners' },
              h(
                'div',
                { className: 'gs-tlab-winner-card' },
                h('span', { className: 'gs-gap-hero-eyebrow', style: { marginBottom: 0 } }, 'Vencedor Sugeridos (168×94)'),
                h('strong', { style: { fontSize: '17px' } }, `Variante ${auditResult.winner_suggested || '—'}`)
              ),
              h(
                'div',
                { className: 'gs-tlab-winner-card' },
                h('span', { className: 'gs-gap-hero-eyebrow', style: { marginBottom: 0 } }, 'Vencedor Home'),
                h('strong', { style: { fontSize: '17px' } }, `Variante ${auditResult.winner_home || '—'}`)
              )
            ),
            auditResult.summary ? h('p', { style: { margin: 0, fontSize: '12.5px', color: 'var(--gs-text-2)' } }, auditResult.summary) : null,
            h(
              'div',
              { className: 'gs-tlab-audit-grid' },
              auditVariants.map(v =>
                h(
                  'article',
                  { key: v.label, className: 'gs-tlab-audit-card', 'data-audit-variant': v.label },
                  h(
                    'div',
                    { className: 'gs-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
                    h('strong', { style: { fontSize: '15px' } }, `Variante ${v.label}${v.title ? ` — ${v.title}` : ''}`),
                    h(
                      'div',
                      { className: 'gs-row' },
                      h('span', { className: 'gs-gap-badge', 'data-tone': 'ambos' }, `Geral ${Math.round(v.overall_score || 0)}`),
                      h('span', { className: 'gs-gap-badge', 'data-tone': 'short' }, `Sugeridos ${Math.round(v.suggested_score || 0)}`),
                      h('span', { className: 'gs-gap-badge', 'data-tone': 'longo' }, `Home ${Math.round(v.home_score || 0)}`)
                    )
                  ),
                  h(
                    'div',
                    { className: 'gs-tlab-visual-pair' },
                    h(
                      'div',
                      { className: 'gs-tlab-visual-box' },
                      h('span', null, 'Heatmap de Saliência + Timestamp'),
                      v.heatmap_data_url ? h('img', { src: v.heatmap_data_url, alt: `Heatmap Variante ${v.label}` }) : null
                    ),
                    h(
                      'div',
                      { className: 'gs-tlab-visual-box' },
                      h('span', null, 'Sobrevivência Real (168×94)'),
                      v.preview_168_data_url ? h('img', { className: 'gs-tlab-168-frame', src: v.preview_168_data_url, alt: `Preview 168px Variante ${v.label}` }) : null
                    )
                  ),
                  h(
                    'div',
                    { className: 'gs-gap-subscores' },
                    TLAB_SUBSCORE_LABELS.map(([key, lbl]) => {
                      const val = Number(v.subscores?.[key] ?? 0)
                      return h(
                        'div',
                        { key, className: 'gs-gap-sub-item' },
                        h('div', { className: 'gs-gap-sub-top' }, h('span', null, lbl), h('strong', null, `${Math.round(val)}/100`)),
                        h(
                          'div',
                          { className: 'gs-gap-sub-track' },
                          h('div', { className: 'gs-gap-sub-fill', style: { width: `${Math.max(0, Math.min(100, val))}%` } })
                        )
                      )
                    })
                  ),
                  Array.isArray(v.strengths) && v.strengths.length > 0
                    ? h(
                        'div',
                        { className: 'gs-gap-box' },
                        h('span', { className: 'gs-gap-box-title' }, 'Pontos fortes'),
                        h('ul', { style: { margin: 0, paddingLeft: '16px', fontSize: '12px' } }, v.strengths.map((s, i) => h('li', { key: i }, s)))
                      )
                    : null,
                  Array.isArray(v.issues) && v.issues.length > 0
                    ? h(
                        'div',
                        { className: 'gs-gap-box gs-gap-box-warn' },
                        h('span', { className: 'gs-gap-box-title' }, 'Alertas para corrigir'),
                        h('ul', { style: { margin: 0, paddingLeft: '16px', fontSize: '12px' } }, v.issues.map((s, i) => h('li', { key: i }, s)))
                      )
                    : null
                )
              )
            )
          )
        : h('p', { className: 'gs-muted', style: { margin: 0, fontSize: '12.5px' } }, 'Envie 1 a 3 capas acima e clique em "Auditar Variantes A/B/C" para gerar heatmaps e pontuação comparativa.')
    )
      : null,

    h(ThumbLabAiPane, {
      active: labSubTab === 'auditor',
      audit: auditResult,
      stale: Boolean(auditRun && auditRun.key !== auditInputKey),
      auditing: auditing || Boolean(uploadingLabel) || scanning
    }),

    // ── MÓDULO 4: Autópsia Visual do Canal ───────────────────────────────────
    labSubTab === 'autopsia'
      ? h(
      'section',
      { className: 'gs-tlab-section', 'aria-label': 'Módulo 4 — Autópsia Visual do Canal' },
      h(
        'div',
        { className: 'gs-tlab-head' },
        h(
          'div',
          null,
          h('h2', null, '4. Autópsia Visual do Canal'),
          h('p', { className: 'gs-tlab-sub' }, 'Cruzamento real das capas publicadas em videos.jsonl com CTR ponderado de Navegação vs. Vídeos Sugeridos.')
        ),
        h(
          'div',
          { className: 'gs-row' },
          h(
            'div',
            { className: 'gs-pill-seg' },
            [
              ['nav', 'Por Navegação (Home)'],
              ['suggested', 'Por Vídeos Sugeridos']
            ].map(([mId, lbl]) =>
              h(
                'button',
                {
                  key: mId,
                  type: 'button',
                  className: 'gs-pill-seg-btn',
                  'data-active': String(autopsyMode === mId),
                  onClick: () => setAutopsyMode(mId)
                },
                lbl
              )
            )
          ),
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => void loadAutopsy(true) }, 'Recalcular')
        )
      ),
      autopsyLoading && !autopsy
        ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Analisando capas do canal…')
        : autopsy
          ? h(
              Fragment,
              null,
              h(
                'div',
                { className: 'gs-tlab-autopsy-headline' },
                autopsy.diagnosis_headline ||
                  `Navegação ${Number(autopsy.nav_weighted_ctr || 0).toFixed(2)}% vs Sugeridos ${Number(autopsy.suggested_weighted_ctr || 0).toFixed(2)}%`
              ),
              autopsyPattern
                ? h(
                    'div',
                    { className: 'gs-tlab-autopsy-cols' },
                    h(
                      'div',
                      { className: 'gs-gap-market-card' },
                      h('h3', null, 'Top Capas (Média)'),
                      h(
                        'div',
                        { className: 'gs-gap-kv-grid' },
                        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Luminância'), h('strong', null, Math.round(autopsyPattern.top?.avg_luma ?? autopsyPattern.top_avg_luma ?? 0))),
                        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Contraste'), h('strong', null, Math.round(autopsyPattern.top?.avg_contrast ?? autopsyPattern.top_avg_contrast ?? 0)))
                      )
                    ),
                    h(
                      'div',
                      { className: 'gs-gap-market-card' },
                      h('h3', null, 'Bottom Capas (Média)'),
                      h(
                        'div',
                        { className: 'gs-gap-kv-grid' },
                        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Luminância'), h('strong', null, Math.round(autopsyPattern.bottom?.avg_luma ?? autopsyPattern.bottom_avg_luma ?? 0))),
                        h('div', { className: 'gs-gap-kv' }, h('span', null, 'Contraste'), h('strong', null, Math.round(autopsyPattern.bottom?.avg_contrast ?? autopsyPattern.bottom_avg_contrast ?? 0)))
                      )
                    )
                  )
                : null,
              Array.isArray(autopsy.insights) && autopsy.insights.length > 0
                ? h(
                    'div',
                    { className: 'gs-gap-box' },
                    h('span', { className: 'gs-gap-box-title' }, 'Insights Empíricos do Canal'),
                    h('ul', { style: { margin: 0, paddingLeft: '16px', fontSize: '12.5px' } }, autopsy.insights.map((ins, i) => h('li', { key: i }, ins)))
                  )
                : null,
              h(
                'div',
                { className: 'gs-tlab-autopsy-cols' },
                renderAutopsyGallery('Melhores Capas', autopsyTop),
                renderAutopsyGallery('Piores Capas', autopsyBottom)
              )
            )
          : h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Autópsia visual indisponível no momento.')
    )
      : null
  )
}

// ── Aba: Niche Finder (Descoberta, Tracker, Analytics & Swipe File) ──────────

const NF_DEFAULT_PRESETS = [
  { id: 'jardinagem-urbana', label: 'Jardinagem Urbana', query: 'jardinagem em apartamentos horta urbana', category: 'Jardinagem' },
  { id: 'financas-faceless', label: 'Finanças Faceless', query: 'finanças pessoais investimentos faceless', category: 'Finanças' },
  { id: 'ia-automacao', label: 'IA & Automação', query: 'inteligência artificial ferramentas automação', category: 'IA/Tech' },
  { id: 'historia-oculta', label: 'História Oculta', query: 'história oculta civilizações documentário', category: 'História' },
  { id: 'fotografia-video', label: 'Fotografia & Vídeo', query: 'fotografia iluminação edição de vídeo', category: 'Fotografia' },
  { id: 'true-crime-misterios', label: 'True Crime & Mistérios', query: 'casos misteriosos documentário investigação', category: 'True Crime' },
  { id: 'geopolitica-mapas', label: 'Geopolítica & Mapas', query: 'geopolítica mapas conflitos economia global', category: 'Geopolítica' },
  { id: 'engenharia-ciencia', label: 'Engenharia & Ciência', query: 'engenharia impossível ciência explicada 3D', category: 'Engenharia/Ciência' },
  { id: 'negocios-biografias', label: 'Negócios & Biografias', query: 'como nasceu império negócios estudo de caso', category: 'Negócios' },
  { id: 'produtividade-sistemas', label: 'Produtividade & Sistemas', query: 'produtividade foco profundo minimalismo digital', category: 'Produtividade' },
  { id: 'gaming-essays', label: 'Video Essays & Lore', query: 'análise profunda lore jogos narrativa', category: 'Gaming Essays' },
  { id: 'curiosidades-shorts', label: 'Curiosidades Virais', query: 'curiosidades bizarras ciência fatos desconhecidos', category: 'Curiosidades' }
]

const NF_DEFAULT_FILTERS = {
  min_subs: '',
  max_subs: '',
  min_age_days: '',
  max_age_days: '',
  min_videos: '',
  max_videos: '',
  min_avg_views: '',
  max_avg_views: '',
  min_views_to_subs: '',
  min_outlier_ratio: '',
  min_48h_views: '',
  min_vph: '',
  min_rpm_usd: '',
  faceless_only: false,
  min_faceless_score: '',
  max_saturation: '',
  min_opportunity_score: '',
  min_duration_sec: '',
  min_uploads_per_month: '',
  monetization_safe_only: false,
  sort_by: 'opportunity_score'
}

function nfCompact(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  const v = Number(n)
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace('.', ',')}M`
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1).replace('.', ',')}K`
  return fmtNum(Math.round(v))
}

function nfDur(sec) {
  const s = Number(sec || 0)
  if (!Number.isFinite(s) || s <= 0) return '—'
  const m = Math.floor(s / 60)
  const r = Math.floor(s % 60)
  if (m >= 60) {
    const hr = Math.floor(m / 60)
    const mm = m % 60
    return `${hr}:${String(mm).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  }
  return `${m}:${String(r).padStart(2, '0')}`
}

function nfRpmLabel(usd, brl) {
  const u = Number(usd)
  const b = Number(brl)
  if (!Number.isFinite(u) && !Number.isFinite(b)) return '—'
  const uStr = Number.isFinite(u) ? `$${u.toFixed(2)}` : '—'
  const bStr = Number.isFinite(b) ? `R$ ${b.toFixed(2).replace('.', ',')}` : ''
  return bStr ? `${uStr} / ${bStr}` : uStr
}

function nfCleanFilters(raw) {
  const out = {}
  for (const [k, v] of Object.entries(raw || {})) {
    if (typeof v === 'boolean') {
      if (v) out[k] = true
    } else if (k === 'sort_by') {
      if (v) out[k] = String(v)
    } else if (v !== '' && v !== null && v !== undefined) {
      const num = Number(v)
      if (!Number.isNaN(num)) out[k] = num
    }
  }
  return out
}

function nfSparklineSvg(values) {
  const nums = (Array.isArray(values) ? values : [])
    .map(v => (typeof v === 'object' && v !== null ? Number(v.est_48h_views ?? v.views_48h ?? v.value ?? 0) : Number(v)))
    .filter(v => Number.isFinite(v))
  const pts = nums.length >= 2 ? nums : nums.length === 1 ? [nums[0], nums[0]] : [0, 0]
  const min = Math.min(...pts)
  const max = Math.max(...pts)
  const span = Math.max(max - min, 1)
  const w = 120
  const ht = 32
  const coords = pts.map((val, idx) => {
    const x = pts.length === 1 ? w : (idx / (pts.length - 1)) * (w - 8) + 4
    const y = ht - 4 - ((val - min) / span) * (ht - 8)
    return [x, y]
  })
  const poly = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const last = coords[coords.length - 1]
  return h(
    'svg',
    { className: 'gs-nf-sparkline', viewBox: `0 0 ${w} ${ht}`, role: 'img', 'aria-label': 'Tendência de views em 48h' },
    h('polyline', { fill: 'none', stroke: 'var(--gs-brand)', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', points: poly }),
    last ? h('circle', { cx: last[0].toFixed(1), cy: last[1].toFixed(1), r: '2.8', fill: 'var(--gs-brand)' }) : null
  )
}

function nfBuildBlueprintPrompt(kind, title, details, activeMolde) {
  const moldeLine = activeMolde ? `Molde ativo: ${activeMolde.emoji} ${activeMolde.name} (${activeMolde.format}, ${activeMolde.duration}).` : ''
  return [
    `[Niche Finder · Blueprint de ${kind}]`,
    moldeLine,
    `Alvo: ${title}`,
    details ? `Dados coletados:\n${details}` : '',
    'Gere um blueprint acionável contendo: (1) Posicionamento e ângulo autoral sem copiar canais, (2) 5 ideias de títulos de alta curiosidade, (3) Conceito de thumbnail complementar, (4) Estrutura de retenção para os primeiros 45s e (5) Plano de produção dos primeiros 3 vídeos.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

function NicheFinderTab({ activeMolde, onDispatchHermes, onOpenInGap, onOpenInThumbLab, initialSeoPrefill = null }) {
  const [subTab, setSubTab] = useState(initialSeoPrefill?.subTab || 'discover')
  const [apiStale, setApiStale] = useState(false)
  const [restartingGw, setRestartingGw] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false)

  // Overview & Discover
  const [presets, setPresets] = useState(NF_DEFAULT_PRESETS)
  const [scans, setScans] = useState([])
  const [selectedScanId, setSelectedScanId] = useState('')
  const [activeScan, setActiveScan] = useState(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [formatMode, setFormatMode] = useState('all')
  const [region, setRegion] = useState('BR')
  const [compareUs, setCompareUs] = useState(true)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [filters, setFilters] = useState(NF_DEFAULT_FILTERS)
  const [discovering, setDiscovering] = useState(false)

  // Tracker
  const [trackerChannels, setTrackerChannels] = useState([])
  const [trackerAlerts, setTrackerAlerts] = useState([])
  const [trackerSummary, setTrackerSummary] = useState({})
  const [trackerInput, setTrackerInput] = useState('')
  const [trackerNiche, setTrackerNiche] = useState('')
  const [trackerAutoMin, setTrackerAutoMin] = useState(0)
  const [trackerBusy, setTrackerBusy] = useState(false)
  const [refreshingId, setRefreshingId] = useState('')
  const [trackerCandidates, setTrackerCandidates] = useState([])
  const [trackerSearching, setTrackerSearching] = useState(false)
  const [trackerResolution, setTrackerResolution] = useState(null)

  // Analytics & Compare
  const [analyticsInput, setAnalyticsInput] = useState('')
  const [analyticsData, setAnalyticsData] = useState(null)
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsCandidates, setAnalyticsCandidates] = useState([])
  const [analyticsSearching, setAnalyticsSearching] = useState(false)
  const [videoSort, setVideoSort] = useState({ key: 'outlier_ratio', dir: 'desc' })
  const [transcriptState, setTranscriptState] = useState({ open: false, loading: false, videoId: '', title: '', text: '', error: '' })
  const [compareMode, setCompareMode] = useState(false)
  const [compareList, setCompareList] = useState([])
  const [compareAddInput, setCompareAddInput] = useState('')
  const [compareResult, setCompareResult] = useState(null)
  const [comparing, setComparing] = useState(false)

  // SEO Completo (3 em 1)
  const [seoSources, setSeoSources] = useState({ niche_scans: [], gap_runs: [], tracked_channels: [], recent_seo_packs: [] })
  const [seoPacks, setSeoPacks] = useState([])
  const [selectedSeoPackId, setSelectedSeoPackId] = useState('')
  const [activeSeoPack, setActiveSeoPack] = useState(null)
  const [seoTopic, setSeoTopic] = useState(initialSeoPrefill?.topic || '')
  const [seoFormat, setSeoFormat] = useState(initialSeoPrefill?.format_mode || 'longo')
  const [seoRegion, setSeoRegion] = useState(initialSeoPrefill?.region || 'BR')
  const [seoScanId, setSeoScanId] = useState(initialSeoPrefill?.scan_id || '')
  const [seoGapRunId, setSeoGapRunId] = useState(initialSeoPrefill?.gap_run_id || '')
  const [seoChannelRef, setSeoChannelRef] = useState(initialSeoPrefill?.channel_ref || '')
  const [seoGenerating, setSeoGenerating] = useState(false)

  // Swipe File
  const [swipeCollections, setSwipeCollections] = useState([])
  const [swipeItems, setSwipeItems] = useState([])
  const [swipeColFilter, setSwipeColFilter] = useState('')
  const [swipeTypeFilter, setSwipeTypeFilter] = useState('')
  const [swipeTagFilter, setSwipeTagFilter] = useState('')
  const [swipeSearch, setSwipeSearch] = useState('')
  const [newColOpen, setNewColOpen] = useState(false)
  const [newColName, setNewColName] = useState('')
  const [newColColor, setNewColColor] = useState('#22c55e')
  const [manualOpen, setManualOpen] = useState(false)
  const [manualForm, setManualForm] = useState({ title: '', url: '', item_type: 'video', collection_id: 'outliers', tags: '', notes: '' })
  const [editingItemId, setEditingItemId] = useState('')
  const [editDraft, setEditDraft] = useState({ notes: '', tags: '' })
  const [exportPreview, setExportPreview] = useState('')

  const mountedRef = useRef(true)

  const handleErr = useCallback(err => {
    if (!mountedRef.current) return
    const msg = err instanceof Error ? err.message : String(err || '')
    if (/404|not found/i.test(msg)) setApiStale(true)
    else setErrorMsg(msg || 'Não foi possível completar a operação no Niche Finder.')
  }, [])

  const loadOverview = useCallback(async () => {
    if (!pluginCtx?.rest) return false
    try {
      const res = await pluginCtx.rest('/niche-finder/overview')
      if (!mountedRef.current) return false
      setApiStale(false)
      setErrorMsg('')
      setApiKeyConfigured(Boolean(res?.has_api_key ?? res?.api_key_configured))
      if (Array.isArray(res?.presets) && res.presets.length > 0) setPresets(res.presets)
      const list = Array.isArray(res?.recent_scans) ? res.recent_scans : Array.isArray(res?.scans) ? res.scans : []
      setScans(list)
      if (res?.latest_scan && typeof res.latest_scan === 'object') {
        setActiveScan(res.latest_scan)
        setSelectedScanId(res.latest_scan.id || '')
      } else if (list.length > 0 && !selectedScanId) {
        const first = list[0]
        setSelectedScanId(first.id || '')
        if (first.micro_niches || first.niches || first.channels) {
          setActiveScan(first)
        } else if (first.id) {
          void pluginCtx
            .rest(`/niche-finder/scans/${encodeURIComponent(first.id)}`)
            .then(full => {
              if (!mountedRef.current) return
              const payload = full?.scan || full
              if (payload && typeof payload === 'object') setActiveScan(payload)
            })
            .catch(() => {})
        }
      }
      return true
    } catch (err) {
      handleErr(err)
      return false
    }
  }, [handleErr, selectedScanId])

  const loadScanById = useCallback(async scanId => {
    if (!pluginCtx?.rest || !scanId) return
    try {
      const res = await pluginCtx.rest(`/niche-finder/scans/${encodeURIComponent(scanId)}`)
      if (!mountedRef.current) return
      const payload = res?.scan || res
      if (payload && typeof payload === 'object') {
        setActiveScan(payload)
        setSelectedScanId(payload.id || scanId)
      }
    } catch (err) {
      handleErr(err)
    }
  }, [handleErr])

  const loadTracker = useCallback(async () => {
    if (!pluginCtx?.rest) return
    try {
      const res = await pluginCtx.rest('/niche-finder/tracker')
      if (!mountedRef.current) return
      setApiStale(false)
      setTrackerChannels(Array.isArray(res?.channels) ? res.channels : [])
      setTrackerAlerts(Array.isArray(res?.alerts) ? res.alerts : [])
      const kpiObj = res?.kpis && typeof res.kpis === 'object' ? res.kpis : res?.summary && typeof res.summary === 'object' ? res.summary : {}
      setTrackerSummary(kpiObj)
    } catch (err) {
      handleErr(err)
    }
  }, [handleErr])

  const loadSwipeFile = useCallback(async (opts = {}) => {
    if (!pluginCtx?.rest) return
    const col = opts.collection !== undefined ? opts.collection : swipeColFilter
    const typ = opts.item_type !== undefined ? opts.item_type : swipeTypeFilter
    const srch = opts.search !== undefined ? opts.search : swipeSearch
    const tg = opts.tag !== undefined ? opts.tag : swipeTagFilter
    const qs = new URLSearchParams()
    if (col) qs.set('collection', col)
    if (typ) qs.set('item_type', typ)
    if (srch.trim()) qs.set('search', srch.trim())
    if (tg.trim()) qs.set('tag', tg.trim())
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    try {
      const res = await pluginCtx.rest(`/niche-finder/swipe-file${suffix}`)
      if (!mountedRef.current) return
      setApiStale(false)
      if (Array.isArray(res?.collections)) setSwipeCollections(res.collections)
      setSwipeItems(Array.isArray(res?.items) ? res.items : [])
    } catch (err) {
      handleErr(err)
    }
  }, [handleErr, swipeColFilter, swipeTypeFilter, swipeSearch, swipeTagFilter])

  const loadSeoSources = useCallback(async () => {
    if (!pluginCtx?.rest) return
    try {
      const res = await pluginCtx.rest('/niche-finder/seo/sources')
      if (!mountedRef.current) return
      setSeoSources({
        niche_scans: Array.isArray(res?.niche_scans) ? res.niche_scans : [],
        gap_runs: Array.isArray(res?.gap_runs) ? res.gap_runs : [],
        tracked_channels: Array.isArray(res?.tracked_channels) ? res.tracked_channels : [],
        recent_seo_packs: Array.isArray(res?.recent_seo_packs) ? res.recent_seo_packs : []
      })
      if (Array.isArray(res?.recent_seo_packs) && res.recent_seo_packs.length > 0) {
        setSeoPacks(prev => (prev.length ? prev : res.recent_seo_packs))
      }
    } catch {
      /* rota opcional em gateways antigos; apiStale já é tratado pelo overview */
    }
  }, [])

  const loadSeoPacks = useCallback(async () => {
    if (!pluginCtx?.rest) return
    try {
      const res = await pluginCtx.rest('/niche-finder/seo/packs')
      if (!mountedRef.current) return
      const list = Array.isArray(res?.packs) ? res.packs : Array.isArray(res) ? res : []
      setSeoPacks(list)
    } catch {
      /* ignore */
    }
  }, [])

  const loadSeoPackById = useCallback(async packId => {
    if (!pluginCtx?.rest || !packId) return
    try {
      const res = await pluginCtx.rest(`/niche-finder/seo/packs/${encodeURIComponent(packId)}`)
      if (!mountedRef.current) return
      const pack = res?.pack || res
      if (pack && typeof pack === 'object') {
        setActiveSeoPack(pack)
        setSelectedSeoPackId(pack.id || packId)
      }
    } catch (err) {
      handleErr(err)
    }
  }, [handleErr])

  const openSeoTab = useCallback((opts = {}) => {
    if (opts.topic !== undefined) setSeoTopic(String(opts.topic || ''))
    if (opts.format_mode) setSeoFormat(opts.format_mode === 'short' ? 'short' : 'longo')
    if (opts.region) setSeoRegion(opts.region)
    if (opts.scan_id !== undefined) setSeoScanId(String(opts.scan_id || ''))
    if (opts.gap_run_id !== undefined) setSeoGapRunId(String(opts.gap_run_id || ''))
    if (opts.channel_ref !== undefined) setSeoChannelRef(String(opts.channel_ref || ''))
    setSubTab('seo')
    void loadSeoSources()
    void loadSeoPacks()
  }, [loadSeoSources, loadSeoPacks])

  useEffect(() => {
    if (!initialSeoPrefill) return
    openSeoTab(initialSeoPrefill)
  }, [initialSeoPrefill, openSeoTab])

  useEffect(() => {
    mountedRef.current = true
    void loadOverview()
    void loadTracker()
    void loadSwipeFile()
    void loadSeoSources()
    void loadSeoPacks()
    return () => {
      mountedRef.current = false
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-refresh do Tracker usando pluginCtx.setInterval
  useEffect(() => {
    if (!trackerAutoMin || trackerAutoMin <= 0 || !pluginCtx?.rest) return undefined
    const ms = Number(trackerAutoMin) * 60 * 1000
    const runRefresh = () => {
      void pluginCtx
        .rest('/niche-finder/tracker/refresh-all', { method: 'POST' })
        .then(() => loadTracker())
        .catch(() => {})
    }
    const dispose = pluginCtx.setInterval
      ? pluginCtx.setInterval(runRefresh, ms)
      : (() => {
          const id = window.setInterval(runRefresh, ms)
          return () => window.clearInterval(id)
        })()
    return () => {
      dispose?.()
    }
  }, [trackerAutoMin, loadTracker])

  const handleRestartGateway = async () => {
    if (!host.restartGateway || restartingGw) return
    setRestartingGw(true)
    try {
      await host.restartGateway()
      if (mountedRef.current) {
        const ok = await loadOverview()
        if (ok) {
          void loadTracker()
          void loadSwipeFile()
          host.notify?.({ kind: 'success', message: 'Gateway atualizado! Niche Finder pronto.' })
        }
      }
    } catch {
      host.notify?.({ kind: 'error', message: 'Não foi possível reiniciar o Gateway pelo Studio.' })
    } finally {
      if (mountedRef.current) setRestartingGw(false)
    }
  }

  // ── Ações Discover ──
  const handleDiscover = async (e, override = {}) => {
    e?.preventDefault?.()
    const q = (override.query !== undefined ? override.query : query).trim()
    const cat = (override.category !== undefined ? override.category : category).trim()
    if (!q && !cat) {
      setErrorMsg('Informe um tema ou clique em um dos presets para descobrir nichos.')
      return
    }
    if (!pluginCtx?.rest || discovering) return
    setDiscovering(true)
    setErrorMsg('')
    try {
      const res = await pluginCtx.rest('/niche-finder/discover', {
        method: 'POST',
        body: {
          query: q,
          category: cat,
          format_mode: formatMode,
          region,
          compare_us: compareUs,
          max_channels: 12,
          filters: nfCleanFilters(filters),
          force_refresh: Boolean(override.force_refresh)
        }
      })
      if (!mountedRef.current) return
      const scan = res?.scan || res
      setActiveScan(scan)
      if (scan?.id) {
        setSelectedScanId(scan.id)
        setScans(prev => [scan, ...prev.filter(s => s.id !== scan.id)].slice(0, 30))
      }
      host.notify?.({ kind: 'success', message: `Descoberta concluída para "${q || cat}".` })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setDiscovering(false)
    }
  }

  const handleDeleteScan = async scanId => {
    if (!scanId || !pluginCtx?.rest) return
    try {
      await pluginCtx.rest(`/niche-finder/scans/${encodeURIComponent(scanId)}`, { method: 'DELETE' })
      if (!mountedRef.current) return
      const next = scans.filter(s => s.id !== scanId)
      setScans(next)
      if (selectedScanId === scanId) {
        setSelectedScanId(next[0]?.id || '')
        setActiveScan(next[0] || null)
      }
      host.notify?.({ kind: 'success', message: 'Scan removido do histórico.' })
    } catch (err) {
      handleErr(err)
    }
  }

  const handleSearchChannels = async (rawQuery, target) => {
    const q = String(rawQuery || '').trim()
    if (!q || !pluginCtx?.rest) return
    if (target === 'tracker') setTrackerSearching(true)
    else setAnalyticsSearching(true)
    setErrorMsg('')
    try {
      const res = await pluginCtx.rest(`/niche-finder/channels/search?q=${encodeURIComponent(q)}&limit=6`)
      if (!mountedRef.current) return
      const list = Array.isArray(res?.candidates) ? res.candidates : Array.isArray(res?.channels) ? res.channels : []
      if (target === 'tracker') setTrackerCandidates(list)
      else setAnalyticsCandidates(list)
      if (list.length === 0) host.notify?.({ kind: 'info', message: `Nenhum canal encontrado para "${q}".` })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) {
        if (target === 'tracker') setTrackerSearching(false)
        else setAnalyticsSearching(false)
      }
    }
  }

  const handleGenerateSeo = async e => {
    e?.preventDefault?.()
    if (!seoTopic.trim() && !seoScanId && !seoGapRunId) {
      setErrorMsg('Informe um Tema/Ideia ou selecione um Scan/Gap Content para gerar o SEO 3-em-1.')
      return
    }
    if (!pluginCtx?.rest || seoGenerating) return
    setSeoGenerating(true)
    setErrorMsg('')
    try {
      const res = await pluginCtx.rest('/niche-finder/seo/generate', {
        method: 'POST',
        body: {
          topic: seoTopic.trim(),
          format_mode: seoFormat,
          region: seoRegion,
          scan_id: seoScanId,
          gap_run_id: seoGapRunId,
          channel_ref: seoChannelRef.trim(),
          use_ai: false
        }
      })
      if (!mountedRef.current) return
      const pack = res?.pack || res
      setActiveSeoPack(pack)
      if (pack?.id) {
        setSelectedSeoPackId(pack.id)
        setSeoPacks(prev => [pack, ...prev.filter(p => p.id !== pack.id)].slice(0, 25))
      }
      host.notify?.({ kind: 'success', message: 'Pacote SEO Completo (3 em 1) gerado!' })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setSeoGenerating(false)
    }
  }

  const handleDeleteSeoPack = async packId => {
    if (!packId || !pluginCtx?.rest) return
    try {
      await pluginCtx.rest(`/niche-finder/seo/packs/${encodeURIComponent(packId)}`, { method: 'DELETE' })
      if (!mountedRef.current) return
      const next = seoPacks.filter(p => p.id !== packId)
      setSeoPacks(next)
      if (selectedSeoPackId === packId) {
        setSelectedSeoPackId(next[0]?.id || '')
        setActiveSeoPack(null)
      }
      host.notify?.({ kind: 'success', message: 'Pacote SEO removido do histórico.' })
    } catch (err) {
      handleErr(err)
    }
  }

  // ── Ações Tracker ──
  const handleAddTrackerChannel = async (channelRef, nicheLbl = '') => {
    const ref = String(channelRef || '').trim()
    if (!ref || !pluginCtx?.rest) return
    setTrackerBusy(true)
    setErrorMsg('')
    try {
      const res = await pluginCtx.rest('/niche-finder/tracker/channels', {
        method: 'POST',
        body: { channel_ref: ref, niche_label: String(nicheLbl || '').trim(), tags: [] }
      })
      if (!mountedRef.current) return
      const resol = res?.channel?.resolution || res?.resolution || null
      setTrackerResolution(resol && (resol.matched_via === 'search_fallback' || resol.matched_via === 'video_owner') ? resol : null)
      setTrackerCandidates([])
      setTrackerInput('')
      setTrackerNiche('')
      await loadTracker()
      host.notify?.({ kind: 'success', message: `Canal "${resol?.resolved_name || ref}" adicionado ao Tracker.` })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setTrackerBusy(false)
    }
  }

  const handleRemoveTracker = async channelId => {
    if (!channelId || !pluginCtx?.rest) return
    try {
      await pluginCtx.rest(`/niche-finder/tracker/channels/${encodeURIComponent(channelId)}`, { method: 'DELETE' })
      if (!mountedRef.current) return
      setTrackerChannels(prev => prev.filter(c => c.channel_id !== channelId))
      host.notify?.({ kind: 'success', message: 'Canal removido do Tracker.' })
    } catch (err) {
      handleErr(err)
    }
  }

  const handleRefreshOne = async channelId => {
    if (!channelId || !pluginCtx?.rest) return
    setRefreshingId(channelId)
    try {
      await pluginCtx.rest(`/niche-finder/tracker/channels/${encodeURIComponent(channelId)}/refresh`, { method: 'POST' })
      if (!mountedRef.current) return
      await loadTracker()
      host.notify?.({ kind: 'success', message: 'Snapshot do canal atualizado.' })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setRefreshingId('')
    }
  }

  const handleRefreshAll = async () => {
    if (!pluginCtx?.rest || trackerBusy) return
    setTrackerBusy(true)
    try {
      await pluginCtx.rest('/niche-finder/tracker/refresh-all', { method: 'POST' })
      if (!mountedRef.current) return
      await loadTracker()
      host.notify?.({ kind: 'success', message: 'Todos os canais rastreados foram atualizados.' })
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setTrackerBusy(false)
    }
  }

  const handleMarkAlertsRead = async (alertIds = null) => {
    if (!pluginCtx?.rest) return
    try {
      await pluginCtx.rest('/niche-finder/tracker/alerts/read', { method: 'POST', body: { alert_ids: alertIds } })
      if (!mountedRef.current) return
      setTrackerAlerts(prev => prev.map(a => (!alertIds || alertIds.includes(a.id) ? { ...a, is_read: 1 } : a)))
      setTrackerSummary(prev => ({ ...prev, unread_alerts: 0 }))
    } catch (err) {
      handleErr(err)
    }
  }

  // ── Ações Analytics & Compare ──
  const handleAnalyzeChannel = async (channelRef, opts = {}) => {
    const ref = String(channelRef || analyticsInput || '').trim()
    if (!ref || !pluginCtx?.rest) return
    setAnalyticsInput(ref)
    setSubTab('analytics')
    setCompareMode(false)
    setAnalyticsLoading(true)
    setErrorMsg('')
    try {
      const res = await pluginCtx.rest('/niche-finder/analytics/channel', {
        method: 'POST',
        body: {
          channel_ref: ref,
          max_videos: 20,
          include_comments: true,
          include_similar: true,
          force_refresh: Boolean(opts.force_refresh)
        }
      })
      if (!mountedRef.current) return
      setAnalyticsData(res?.analytics || res)
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setAnalyticsLoading(false)
    }
  }

  const addToCompare = ref => {
    const clean = String(ref || '').trim()
    if (!clean) return
    setCompareList(prev => (prev.includes(clean) || prev.length >= 4 ? prev : [...prev, clean]))
    setCompareMode(true)
    setSubTab('analytics')
  }

  const handleCompareChannels = async () => {
    if (!pluginCtx?.rest || compareList.length < 2 || comparing) return
    setComparing(true)
    setErrorMsg('')
    try {
      const res = await pluginCtx.rest('/niche-finder/analytics/compare', {
        method: 'POST',
        body: { channel_refs: compareList, force_refresh: false }
      })
      if (!mountedRef.current) return
      setCompareResult(res)
    } catch (err) {
      handleErr(err)
    } finally {
      if (mountedRef.current) setComparing(false)
    }
  }

  const handleOpenTranscript = async video => {
    const vid = video?.video_id || video?.id
    if (!vid || !pluginCtx?.rest) return
    setTranscriptState({ open: true, loading: true, videoId: vid, title: video.title || vid, text: '', error: '' })
    try {
      const res = await pluginCtx.rest(`/niche-finder/analytics/transcript/${encodeURIComponent(vid)}`)
      if (!mountedRef.current) return
      const txt = res?.transcript || res?.text || (Array.isArray(res?.segments) ? res.segments.map(s => s.text).join(' ') : '')
      setTranscriptState({
        open: true,
        loading: false,
        videoId: vid,
        title: video.title || vid,
        text: txt || 'Transcrição indisponível para este vídeo.',
        error: res?.available === false ? res?.error || res?.note || 'Legenda não disponível.' : ''
      })
    } catch (err) {
      if (!mountedRef.current) return
      setTranscriptState(prev => ({ ...prev, loading: false, error: err instanceof Error ? err.message : String(err) }))
    }
  }

  // ── Ações Swipe File ──
  const handleSaveToSwipe = async payload => {
    if (!pluginCtx?.rest) return
    try {
      await pluginCtx.rest('/niche-finder/swipe-file/items', {
        method: 'POST',
        body: {
          item_type: payload.item_type || 'video',
          collection_id: payload.collection_id || 'outliers',
          title: payload.title || 'Referência salva',
          url: payload.url || '',
          thumb_url: payload.thumb_url || '',
          channel_name: payload.channel_name || '',
          channel_id: payload.channel_id || '',
          metrics: payload.metrics || {},
          tags: Array.isArray(payload.tags) ? payload.tags : [],
          notes: payload.notes || '',
          blueprint: payload.blueprint || {},
          pinned: Boolean(payload.pinned)
        }
      })
      if (!mountedRef.current) return
      await loadSwipeFile()
      host.notify?.({ kind: 'success', message: `Salvo no Swipe File: "${payload.title}".` })
    } catch (err) {
      handleErr(err)
    }
  }

  const handlePatchSwipeItem = async (itemId, patch) => {
    if (!itemId || !pluginCtx?.rest) return
    try {
      await pluginCtx.rest(`/niche-finder/swipe-file/items/${encodeURIComponent(itemId)}`, {
        method: 'PATCH',
        body: patch
      })
      if (!mountedRef.current) return
      setEditingItemId('')
      await loadSwipeFile()
    } catch (err) {
      handleErr(err)
    }
  }

  const handleDeleteSwipeItem = async itemId => {
    if (!itemId || !pluginCtx?.rest) return
    try {
      await pluginCtx.rest(`/niche-finder/swipe-file/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' })
      if (!mountedRef.current) return
      setSwipeItems(prev => prev.filter(i => i.id !== itemId))
      host.notify?.({ kind: 'success', message: 'Item removido do Swipe File.' })
    } catch (err) {
      handleErr(err)
    }
  }

  const handleCreateCollection = async e => {
    e?.preventDefault?.()
    const name = newColName.trim()
    if (!name || !pluginCtx?.rest) return
    try {
      await pluginCtx.rest('/niche-finder/swipe-file/collections', {
        method: 'POST',
        body: { name, color: newColColor, icon: 'bookmark' }
      })
      if (!mountedRef.current) return
      setNewColName('')
      setNewColOpen(false)
      await loadSwipeFile()
      host.notify?.({ kind: 'success', message: `Coleção "${name}" criada.` })
    } catch (err) {
      handleErr(err)
    }
  }

  const handleDeleteCollection = async colId => {
    if (!colId || !pluginCtx?.rest) return
    try {
      await pluginCtx.rest(`/niche-finder/swipe-file/collections/${encodeURIComponent(colId)}`, { method: 'DELETE' })
      if (!mountedRef.current) return
      if (swipeColFilter === colId) setSwipeColFilter('')
      await loadSwipeFile({ collection: swipeColFilter === colId ? '' : swipeColFilter })
      host.notify?.({ kind: 'success', message: 'Coleção excluída.' })
    } catch (err) {
      handleErr(err)
    }
  }

  const handleExportSwipe = async () => {
    if (!pluginCtx?.rest) return
    const qs = new URLSearchParams({ fmt: 'markdown' })
    if (swipeColFilter) qs.set('collection', swipeColFilter)
    try {
      const res = await pluginCtx.rest(`/niche-finder/swipe-file/export?${qs.toString()}`)
      if (!mountedRef.current) return
      const md = res?.content || res?.markdown || JSON.stringify(res, null, 2)
      setExportPreview(md)
      try {
        await writeClipboardText(md)
      } catch {
        /* ignore clipboard errors in headless tests */
      }
      host.notify?.({ kind: 'success', message: 'Swipe File exportado em Markdown e copiado para a área de transferência.' })
    } catch (err) {
      handleErr(err)
    }
  }

  const handleManualSwipeSubmit = async e => {
    e?.preventDefault?.()
    if (!manualForm.title.trim()) return
    const tags = manualForm.tags
      .split(',')
      .map(t => t.trim())
      .filter(Boolean)
    await handleSaveToSwipe({
      item_type: manualForm.item_type,
      collection_id: manualForm.collection_id || 'outliers',
      title: manualForm.title.trim(),
      url: manualForm.url.trim(),
      tags,
      notes: manualForm.notes.trim()
    })
    setManualForm({ title: '', url: '', item_type: 'video', collection_id: 'outliers', tags: '', notes: '' })
    setManualOpen(false)
  }

  // Derived data
  const unreadAlertsCount = trackerAlerts.filter(a => !a.is_read).length
  const total48hTracked = trackerSummary.total_48h_views ?? trackerChannels.reduce((acc, c) => acc + Number(c.est_48h_views || 0), 0)
  const activeBreakoutChannels =
    trackerSummary.active_breakout_channels ?? trackerChannels.filter(c => Number(c.breakout_count || 0) > 0).length

  const scanNiches = Array.isArray(activeScan?.micro_niches)
    ? activeScan.micro_niches
    : Array.isArray(activeScan?.niches)
      ? activeScan.niches
      : []
  const scanChannels = Array.isArray(activeScan?.channels) ? activeScan.channels : []
  const scanVideos = Array.isArray(activeScan?.outlier_videos)
    ? activeScan.outlier_videos
    : Array.isArray(activeScan?.videos)
      ? activeScan.videos
      : []

  const sortedAnalyticsVideos = useMemo(() => {
    const list = Array.isArray(analyticsData?.videos) ? [...analyticsData.videos] : []
    const { key, dir } = videoSort
    const mult = dir === 'asc' ? 1 : -1
    list.sort((a, b) => {
      if (key === 'published_at') return String(a.published_at || '').localeCompare(String(b.published_at || '')) * mult
      return (Number(a[key] || 0) - Number(b[key] || 0)) * mult
    })
    return list
  }, [analyticsData, videoSort])

  const toggleVideoSort = key => {
    setVideoSort(prev => (prev.key === key ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }))
  }

  const updateFilter = (k, v) => setFilters(prev => ({ ...prev, [k]: v }))

  const renderChannelCandidates = (list, onPick, onClose) =>
    Array.isArray(list) && list.length > 0
      ? h(
          'div',
          { style: { marginTop: '8px' } },
          h(
            'div',
            { className: 'gs-nf-section-head', style: { marginBottom: '4px' } },
            h('span', { className: 'gs-nf-sub' }, `Candidatos encontrados (${list.length}) — clique para selecionar:`),
            h('button', { type: 'button', className: 'gs-nf-btn', onClick: onClose }, 'Fechar')
          ),
          h(
            'div',
            { className: 'gs-nf-candidates', 'aria-label': 'Candidatos de canais encontrados' },
            list.map(c =>
              h(
                'button',
                {
                  key: c.channel_id || c.handle || c.name,
                  type: 'button',
                  className: 'gs-nf-candidate-btn',
                  onClick: () => onPick(c)
                },
                h(
                  'div',
                  { className: 'gs-nf-avatar', style: { width: '32px', height: '32px', fontSize: '12px' } },
                  c.avatar_url ? h('img', { src: c.avatar_url, alt: c.name || 'Canal' }) : String(c.name || '?').slice(0, 2).toUpperCase()
                ),
                h(
                  'div',
                  { style: { minWidth: 0, flex: 1 } },
                  h('strong', { style: { display: 'block', fontSize: '12.5px' } }, c.name || c.handle),
                  h(
                    'span',
                    { className: 'gs-nf-sub' },
                    `${c.handle ? `${c.handle} · ` : ''}${nfCompact(c.subscribers)} inscritos`
                  )
                )
              )
            )
          )
        )
      : null

  const renderResolutionBanner = (resolution, onPickAlt) => {
    if (!resolution || (resolution.matched_via !== 'search_fallback' && resolution.matched_via !== 'video_owner')) return null
    const alts = Array.isArray(resolution.alternatives) ? resolution.alternatives : []
    const viaLabel = resolution.matched_via === 'video_owner' ? 'dono do vídeo' : 'busca inteligente'
    return h(
      'div',
      { className: 'gs-nf-resolution-banner', role: 'status', 'aria-label': 'Canal resolvido automaticamente' },
      h(
        'div',
        null,
        `Resolvido via ${viaLabel}: `,
        h('strong', null, resolution.resolved_name || resolution.resolved_handle || resolution.resolved_channel_id),
        resolution.resolved_handle ? ` (${resolution.resolved_handle})` : '',
        resolution.input ? ` a partir de "${resolution.input}".` : '.'
      ),
      alts.length > 0
        ? h(
            'div',
            { className: 'gs-nf-alt-chips' },
            h('span', { className: 'gs-nf-sub' }, 'Não era este? Trocar para:'),
            alts.map(alt =>
              h(
                'button',
                {
                  key: alt.channel_id || alt.handle || alt.name,
                  type: 'button',
                  className: 'gs-nf-alt-chip',
                  onClick: () => onPickAlt(alt)
                },
                `${alt.name || alt.handle}${alt.subscribers ? ` (${nfCompact(alt.subscribers)})` : ''}`
              )
            )
          )
        : null
    )
  }

  // ── Renderização ──
  return h(
    'div',
    { className: 'gs-nf-root', 'aria-label': 'Niche Finder' },

    // Header
    h(
      'div',
      { className: 'gs-nf-header' },
      h(
        'div',
        null,
        h('h1', null, 'Niche Finder'),
        h('p', null, 'Descubra micro-nichos de alto RPM e baixa saturação, rastreie canais breakout em 48h, analise concorrência e monte seu Swipe File.')
      ),
      h(
        'div',
        { className: 'gs-row' },
        h(
          'span',
          { className: `gs-nf-badge ${apiKeyConfigured ? 'gs-nf-badge-low' : 'gs-nf-badge-info'}` },
          apiKeyConfigured ? 'YouTube Data API v3 ativa' : 'Modo Híbrido Zero-Quota'
        ),
        h('span', { className: 'gs-nf-badge' }, `${trackerChannels.length} rastreados`),
        h('span', { className: 'gs-nf-badge' }, `${swipeItems.length} no Swipe`)
      )
    ),

    // Banner Gateway Desatualizado (HTTP 404)
    apiStale
      ? h(
          'div',
          { className: 'gs-gap-banner', role: 'alert' },
          h(
            'div',
            null,
            h('strong', null, 'Gateway desatualizado (HTTP 404). '),
            'Reinicie o Gateway para ativar as rotas do Niche Finder (/niche-finder/*).'
          ),
          host.restartGateway
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'gs-nf-btn gs-nf-btn-primary',
                  disabled: restartingGw,
                  onClick: () => void handleRestartGateway()
                },
                restartingGw ? 'Atualizando Gateway…' : 'Atualizar Gateway agora'
              )
            : null
        )
      : null,

    errorMsg ? h('div', { className: 'gs-gap-banner', role: 'alert' }, errorMsg) : null,

    // 4 Sub-abas
    h(
      'div',
      { className: 'gs-ideas-subbar' },
      h(
        'div',
        { className: 'gs-subtabs', role: 'tablist', 'aria-label': 'Sub-abas do Niche Finder' },
        [
          ['discover', 'Descoberta de Nichos'],
          ['tracker', unreadAlertsCount > 0 ? `Tracker (${unreadAlertsCount})` : 'Tracker em Tempo Real'],
          ['analytics', 'Analytics de Canal'],
          ['swipe-file', swipeItems.length > 0 ? `Swipe File (${swipeItems.length})` : 'Swipe File'],
          ['seo', 'SEO Completo (3 em 1)']
        ].map(([id, lbl]) =>
          h(
            'button',
            {
              key: id,
              type: 'button',
              className: 'gs-subtab',
              'data-active': String(subTab === id),
              onClick: () => setSubTab(id)
            },
            lbl
          )
        )
      )
    ),

    // ── SUB-ABA 1: DESCOBERTA DE NICHOS ──────────────────────────────────────
    subTab === 'discover'
      ? h(
          'div',
          { className: 'gs-nf-root', 'data-subtab': 'discover' },
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Painel de busca de nichos' },
            h(
              'div',
              { className: 'gs-nf-section-head' },
              h(
                'div',
                null,
                h('h2', null, 'Descoberta de Micro-Nichos & Outliers'),
                h('p', { className: 'gs-nf-sub' }, 'Combine busca semântica, 21+ filtros NexLev e arbitragem US → BR para encontrar janelas abertas.')
              ),
              scans.length > 0
                ? h(
                    'div',
                    { className: 'gs-row' },
                    h(
                      'select',
                      {
                        className: 'gs-nf-select',
                        'aria-label': 'Histórico de scans do Niche Finder',
                        value: selectedScanId,
                        onChange: e => {
                          setSelectedScanId(e.target.value)
                          void loadScanById(e.target.value)
                        }
                      },
                      scans.map(s =>
                        h('option', { key: s.id, value: s.id }, `${s.query || s.category || s.id} · ${s.region || 'BR'}`)
                      )
                    ),
                    selectedScanId
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn gs-nf-btn-danger',
                            onClick: () => void handleDeleteScan(selectedScanId)
                          },
                          'Excluir scan'
                        )
                      : null
                  )
                : null
            ),

            // Barra de busca
            h(
              'form',
              { className: 'gs-nf-toolbar', onSubmit: handleDiscover },
              h('input', {
                type: 'text',
                className: 'gs-nf-input',
                style: { flex: '1 1 240px' },
                placeholder: 'Ex.: jardinagem urbana, fotografia, ciência…',
                'aria-label': 'Buscar nicho ou tema',
                value: query,
                onChange: e => setQuery(e.target.value)
              }),
              h(
                'select',
                {
                  className: 'gs-nf-select',
                  'aria-label': 'Formato dos canais',
                  value: formatMode,
                  onChange: e => setFormatMode(e.target.value)
                },
                h('option', { value: 'all' }, 'Todos os formatos'),
                h('option', { value: 'longos' }, 'Longos'),
                h('option', { value: 'shorts' }, 'Shorts'),
                h('option', { value: 'hybrid' }, 'Híbrido')
              ),
              h(
                'select',
                {
                  className: 'gs-nf-select',
                  'aria-label': 'Região alvo',
                  value: region,
                  onChange: e => setRegion(e.target.value)
                },
                ['BR', 'US', 'GB', 'ES', 'GLOBAL'].map(r => h('option', { key: r, value: r }, r))
              ),
              h(
                'label',
                { className: 'gs-nf-check' },
                h('input', { type: 'checkbox', checked: compareUs, onChange: e => setCompareUs(e.target.checked) }),
                'Arbitragem US → BR'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-nf-btn',
                  onClick: () => setFiltersOpen(v => !v)
                },
                filtersOpen ? 'Ocultar Filtros Avançados' : 'Filtros Avançados (21+)'
              ),
              h(
                'button',
                { type: 'submit', className: 'gs-nf-btn gs-nf-btn-primary', disabled: discovering },
                discovering ? 'Descobrindo…' : 'Descobrir Nichos'
              )
            ),

            // 12 Presets clicáveis
            h(
              'div',
              { className: 'gs-nf-presets', 'aria-label': 'Presets de nichos' },
              presets.map(p =>
                h(
                  'button',
                  {
                    key: p.id || p.label,
                    type: 'button',
                    className: 'gs-nf-preset-btn',
                    'data-active': String(category === (p.category || p.label)),
                    onClick: () => {
                      const q = p.query || p.label
                      const cat = p.category || p.label
                      setQuery(q)
                      setCategory(cat)
                      void handleDiscover(null, { query: q, category: cat })
                    }
                  },
                  p.label || p.name
                )
              )
            ),

            // Painel expansível de Filtros Avançados (21 controles)
            filtersOpen
              ? h(
                  'div',
                  { className: 'gs-nf-filters-panel', 'aria-label': 'Filtros avançados de nicho' },
                  h(
                    'div',
                    { className: 'gs-nf-filters-grid' },
                    [
                      ['min_subs', 'Inscritos mín.', 'number'],
                      ['max_subs', 'Inscritos máx.', 'number'],
                      ['min_age_days', 'Idade mín. (dias)', 'number'],
                      ['max_age_days', 'Idade máx. (dias)', 'number'],
                      ['min_videos', 'Vídeos mín.', 'number'],
                      ['max_videos', 'Vídeos máx.', 'number'],
                      ['min_avg_views', 'Views médias mín.', 'number'],
                      ['max_avg_views', 'Views médias máx.', 'number'],
                      ['min_views_to_subs', 'Views/Subs mín.', 'number'],
                      ['min_outlier_ratio', 'Outlier mín. (x)', 'number'],
                      ['min_48h_views', '48h Views mín.', 'number'],
                      ['min_vph', 'VPH mín.', 'number'],
                      ['min_rpm_usd', 'RPM mín. ($)', 'number'],
                      ['min_faceless_score', 'Faceless Score mín.', 'number'],
                      ['max_saturation', 'Saturação máx. (0-100)', 'number'],
                      ['min_opportunity_score', 'Oportunidade mín.', 'number'],
                      ['min_duration_sec', 'Duração mín. (seg)', 'number'],
                      ['min_uploads_per_month', 'Uploads/mês mín.', 'number']
                    ].map(([key, label, type]) =>
                      h(
                        'div',
                        { key, className: 'gs-nf-field' },
                        h('label', { htmlFor: `nf-f-${key}` }, label),
                        h('input', {
                          id: `nf-f-${key}`,
                          type,
                          className: 'gs-nf-input',
                          value: filters[key],
                          onChange: e => updateFilter(key, e.target.value)
                        })
                      )
                    ),
                    h(
                      'div',
                      { className: 'gs-nf-field' },
                      h('label', { htmlFor: 'nf-f-sort_by' }, 'Ordenar por'),
                      h(
                        'select',
                        {
                          id: 'nf-f-sort_by',
                          className: 'gs-nf-select',
                          value: filters.sort_by,
                          onChange: e => updateFilter('sort_by', e.target.value)
                        },
                        h('option', { value: 'opportunity_score' }, 'Oportunidade'),
                        h('option', { value: 'views_to_subs' }, 'Views / Inscritos'),
                        h('option', { value: 'est_48h_views' }, 'Views 48h'),
                        h('option', { value: 'max_outlier_ratio' }, 'Outlier Ratio'),
                        h('option', { value: 'vph' }, 'VPH'),
                        h('option', { value: 'rpm_mid_usd' }, 'RPM Estimado'),
                        h('option', { value: 'faceless_score' }, 'Faceless Score'),
                        h('option', { value: 'subscribers_asc' }, 'Menos Inscritos'),
                        h('option', { value: 'age_days_asc' }, 'Canais Mais Novos')
                      )
                    )
                  ),
                  h(
                    'div',
                    { className: 'gs-nf-toolbar' },
                    h(
                      'label',
                      { className: 'gs-nf-check' },
                      h('input', {
                        type: 'checkbox',
                        checked: filters.faceless_only,
                        onChange: e => updateFilter('faceless_only', e.target.checked)
                      }),
                      'Apenas Faceless'
                    ),
                    h(
                      'label',
                      { className: 'gs-nf-check' },
                      h('input', {
                        type: 'checkbox',
                        checked: filters.monetization_safe_only,
                        onChange: e => updateFilter('monetization_safe_only', e.target.checked)
                      }),
                      'Monetização segura'
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'gs-nf-btn', onClick: () => setFilters(NF_DEFAULT_FILTERS) },
                      'Limpar filtros'
                    )
                  )
                )
              : null
          ),

          // Seção 1: Micro-Nichos Ranqueados
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Micro-Nichos Ranqueados' },
            h(
              'div',
              { className: 'gs-nf-section-head' },
              h('h2', null, `1. Micro-Nichos Ranqueados (${scanNiches.length})`),
              activeScan?.query ? h('span', { className: 'gs-nf-sub' }, `Scan: "${activeScan.query}"`) : null
            ),
            scanNiches.length === 0
              ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Execute uma busca ou escolha um preset para ranquear micro-nichos.')
              : h(
                  'div',
                  { className: 'gs-nf-niche-grid' },
                  scanNiches.map(n =>
                    h(
                      'article',
                      { key: n.id || n.name, className: 'gs-nf-niche-card' },
                      h(
                        'div',
                        { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
                        h('div', { className: 'gs-nf-score-ring', title: 'Opportunity Score' }, Math.round(Number(n.opportunity_score || 0))),
                        h(
                          'div',
                          { style: { minWidth: 0, flex: 1 } },
                          h('strong', { style: { fontSize: '14px', color: 'var(--gs-text)' } }, n.name),
                          n.why_now ? h('p', { className: 'gs-nf-sub', style: { margin: '2px 0 0' } }, n.why_now) : null
                        )
                      ),
                      h(
                        'div',
                        { className: 'gs-nf-metrigs-row' },
                        h('span', { className: `gs-nf-badge ${Number(n.saturation_score) <= 45 ? 'gs-nf-badge-low' : Number(n.saturation_score) <= 70 ? 'gs-nf-badge-mid' : 'gs-nf-badge-high'}` }, `Saturação ${Math.round(Number(n.saturation_score || 0))}`),
                        h('span', { className: 'gs-nf-badge' }, `Barreira: ${n.entry_barrier || 'Média'}`),
                        h('span', { className: 'gs-nf-badge gs-nf-badge-brand' }, `RPM ${nfRpmLabel(n.rpm_mid_usd, n.rpm_mid_brl)}`),
                        h('span', { className: 'gs-nf-badge gs-nf-badge-purple' }, `Faceless ${Math.round(Number(n.avg_faceless_score || 0))}%`),
                        h('span', { className: 'gs-nf-badge gs-nf-badge-info' }, `48h: ${nfCompact(n.est_48h_views_total)}`),
                        n.us_to_br_arbitrage
                          ? h(
                              'span',
                              { className: 'gs-nf-badge gs-nf-badge-mid' },
                              typeof n.us_to_br_arbitrage === 'object' && n.us_to_br_arbitrage.arbitrage_label
                                ? `Arbitragem US → BR · ${n.us_to_br_arbitrage.arbitrage_label}`
                                : typeof n.us_to_br_arbitrage === 'object' && n.us_to_br_arbitrage.gap_score !== undefined
                                  ? `Arbitragem US → BR (${Math.round(Number(n.us_to_br_arbitrage.gap_score))})`
                                  : typeof n.us_to_br_arbitrage === 'object' && n.us_to_br_arbitrage.gap_ratio
                                    ? `Arbitragem US → BR (${Number(n.us_to_br_arbitrage.gap_ratio).toFixed(1)}x)`
                                    : 'Arbitragem US → BR'
                            )
                          : null
                      ),
                      h(
                        'div',
                        { className: 'gs-nf-actions' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () =>
                              void handleSaveToSwipe({
                                item_type: 'niche',
                                collection_id: 'nichos',
                                title: n.name,
                                metrics: {
                                  opportunity_score: n.opportunity_score,
                                  saturation_score: n.saturation_score,
                                  rpm_mid_usd: n.rpm_mid_usd,
                                  est_48h_views_total: n.est_48h_views_total
                                },
                                notes: n.why_now || ''
                              })
                          },
                          'Salvar Nicho no Swipe'
                        ),
                        onOpenInGap
                          ? h(
                              'button',
                              { type: 'button', className: 'gs-nf-btn', onClick: () => onOpenInGap(n.name) },
                              'Abrir no Gap Content'
                            )
                          : null,
                        onOpenInThumbLab
                          ? h(
                              'button',
                              { type: 'button', className: 'gs-nf-btn', onClick: () => onOpenInThumbLab(n.name) },
                              'Abrir no Thumb Lab'
                            )
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () => openSeoTab({ topic: n.name, scan_id: activeScan?.id || '', region })
                          },
                          'Gerar SEO 3-em-1'
                        ),
                        onDispatchHermes
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'gs-nf-btn gs-nf-btn-primary',
                                onClick: () =>
                                  onDispatchHermes(
                                    nfBuildBlueprintPrompt(
                                      'Micro-Nicho',
                                      n.name,
                                      `Score: ${n.opportunity_score} | Saturação: ${n.saturation_score} | RPM: ${nfRpmLabel(n.rpm_mid_usd, n.rpm_mid_brl)} | Faceless: ${n.avg_faceless_score}% | Motivo: ${n.why_now || ''}`,
                                      activeMolde
                                    )
                                  )
                              },
                              'Gerar Blueprint no Hermes'
                            )
                          : null
                      )
                    )
                  )
                )
          ),

          // Seção 2: Canais Breakout & Faceless Outliers
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Canais Breakout e Faceless Outliers' },
            h('div', { className: 'gs-nf-section-head' }, h('h2', null, `2. Canais Breakout & Faceless Outliers (${scanChannels.length})`)),
            scanChannels.length === 0
              ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Nenhum canal breakout carregado ainda.')
              : h(
                  'div',
                  { className: 'gs-nf-channel-grid' },
                  scanChannels.map(ch =>
                    h(
                      'article',
                      { key: ch.channel_id || ch.name, className: 'gs-nf-channel-card' },
                      h(
                        'div',
                        { className: 'gs-nf-channel-head' },
                        h(
                          'div',
                          { className: 'gs-nf-avatar' },
                          ch.avatar_url ? h('img', { src: ch.avatar_url, alt: ch.name || 'Canal' }) : String(ch.name || '?').slice(0, 2).toUpperCase()
                        ),
                        h(
                          'div',
                          { style: { minWidth: 0, flex: 1 } },
                          h('strong', { style: { display: 'block', fontSize: '13.5px', color: 'var(--gs-text)' } }, ch.name || ch.handle),
                          h(
                            'span',
                            { className: 'gs-nf-sub' },
                            `${nfCompact(ch.subscribers)} inscritos${ch.age_days ? ` · ${ch.age_days}d` : ''}`
                          )
                        ),
                        ch.is_faceless || Number(ch.faceless_score || 0) >= 58
                          ? h('span', { className: 'gs-nf-badge gs-nf-badge-purple' }, `Faceless ${Math.round(Number(ch.faceless_score || 0))}`)
                          : null
                      ),
                      h(
                        'div',
                        { className: 'gs-nf-metrigs-row' },
                        h('span', { className: 'gs-nf-badge gs-nf-badge-low' }, `Views/Subs ${Number(ch.views_to_subs || 0).toFixed(1)}x`),
                        h('span', { className: 'gs-nf-badge gs-nf-badge-info' }, `48h: ${nfCompact(ch.est_48h_views)}`),
                        h('span', { className: 'gs-nf-badge gs-nf-badge-brand' }, `RPM ${nfRpmLabel(ch.rpm_mid_usd, ch.rpm_mid_brl)}`)
                      ),
                      h(
                        'div',
                        { className: 'gs-nf-actions' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () => void handleAddTrackerChannel(ch.channel_id || ch.handle || ch.channel_url, activeScan?.query || '')
                          },
                          'Rastrear'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () => void handleAnalyzeChannel(ch.channel_id || ch.handle || ch.channel_url)
                          },
                          'Analisar Canal'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () =>
                              void handleSaveToSwipe({
                                item_type: 'channel',
                                collection_id: 'faceless',
                                title: ch.name || ch.handle,
                                url: ch.channel_url || `https://youtube.com/channel/${ch.channel_id}`,
                                thumb_url: ch.avatar_url || '',
                                channel_name: ch.name || '',
                                channel_id: ch.channel_id || '',
                                metrics: { subscribers: ch.subscribers, est_48h_views: ch.est_48h_views, faceless_score: ch.faceless_score }
                              })
                          },
                          'Salvar no Swipe'
                        ),
                        ch.channel_url
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'gs-nf-btn',
                                onClick: () => void pluginCtx?.os?.openExternal?.(ch.channel_url)
                              },
                              'Abrir no YouTube'
                            )
                          : null
                      )
                    )
                  )
                )
          ),

          // Seção 3: Feed de Vídeos Outliers
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Feed de Vídeos Outliers' },
            h('div', { className: 'gs-nf-section-head' }, h('h2', null, `3. Feed de Vídeos Outliers (${scanVideos.length})`)),
            scanVideos.length === 0
              ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Nenhum vídeo outlier encontrado neste scan.')
              : h(
                  'div',
                  { className: 'gs-nf-video-grid' },
                  scanVideos.map(v =>
                    h(
                      'article',
                      { key: v.video_id || v.id || v.title, className: 'gs-nf-video-card' },
                      h(
                        'div',
                        { className: 'gs-nf-thumb-wrap' },
                        v.thumb_url ? h('img', { src: v.thumb_url, alt: v.title || 'Thumb' }) : null,
                        h('span', { className: 'gs-nf-thumb-badge' }, `${Number(v.outlier_ratio || 1).toFixed(1)}x`),
                        v.duration_sec ? h('span', { className: 'gs-nf-thumb-dur' }, nfDur(v.duration_sec)) : null
                      ),
                      h(
                        'div',
                        { className: 'gs-nf-video-body' },
                        h('h3', { className: 'gs-nf-video-title' }, v.title),
                        h(
                          'div',
                          { className: 'gs-nf-metrigs-row' },
                          h('span', { className: 'gs-nf-badge' }, `${nfCompact(v.views)} views`),
                          h('span', { className: 'gs-nf-badge gs-nf-badge-info' }, `${nfCompact(v.vph)} VPH`)
                        ),
                        h(
                          'div',
                          { className: 'gs-nf-actions' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'gs-nf-btn',
                              onClick: () =>
                                void handleSaveToSwipe({
                                  item_type: 'video',
                                  collection_id: 'outliers',
                                  title: v.title,
                                  url: v.url || `https://youtube.com/watch?v=${v.video_id}`,
                                  thumb_url: v.thumb_url || '',
                                  channel_name: v.channel_name || '',
                                  channel_id: v.channel_id || '',
                                  metrics: { views: v.views, outlier_ratio: v.outlier_ratio, vph: v.vph }
                                })
                            },
                            'Salvar no Swipe'
                          ),
                          v.channel_id || v.channel_name
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'gs-nf-btn',
                                  onClick: () => void handleAnalyzeChannel(v.channel_id || v.channel_name)
                                },
                                'Analisar Canal'
                              )
                            : null,
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'gs-nf-btn',
                              onClick: () =>
                                openSeoTab({
                                  topic: v.title,
                                  scan_id: activeScan?.id || '',
                                  channel_ref: v.channel_id || '',
                                  format_mode: Number(v.duration_sec || 0) > 0 && Number(v.duration_sec) <= 65 ? 'short' : 'longo'
                                })
                            },
                            'Gerar SEO 3-em-1'
                          )
                        )
                      )
                    )
                  )
                )
          )
        )
      : null,

    // ── SUB-ABA 2: TRACKER EM TEMPO REAL ─────────────────────────────────────
    subTab === 'tracker'
      ? h(
          'div',
          { className: 'gs-nf-root', 'data-subtab': 'tracker' },
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Controles do Tracker' },
            h(
              'form',
              {
                className: 'gs-nf-toolbar',
                onSubmit: e => {
                  e.preventDefault()
                  void handleAddTrackerChannel(trackerInput, trackerNiche)
                }
              },
              h('input', {
                type: 'text',
                className: 'gs-nf-input',
                style: { flex: '1 1 220px' },
                placeholder: 'Nome, @handle, ID ou link do YouTube',
                'aria-label': 'Canal para rastrear',
                value: trackerInput,
                onChange: e => setTrackerInput(e.target.value)
              }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-nf-btn',
                  disabled: trackerSearching || !trackerInput.trim(),
                  onClick: () => void handleSearchChannels(trackerInput, 'tracker')
                },
                trackerSearching ? 'Buscando…' : 'Buscar'
              ),
              h('input', {
                type: 'text',
                className: 'gs-nf-input',
                style: { flex: '0 1 180px' },
                placeholder: 'Rótulo do nicho (opcional)',
                'aria-label': 'Nicho do canal',
                value: trackerNiche,
                onChange: e => setTrackerNiche(e.target.value)
              }),
              h(
                'button',
                { type: 'submit', className: 'gs-nf-btn gs-nf-btn-primary', disabled: trackerBusy },
                'Adicionar Canal'
              ),
              h(
                'select',
                {
                  className: 'gs-nf-select',
                  'aria-label': 'Auto-atualização do Tracker',
                  value: String(trackerAutoMin),
                  onChange: e => setTrackerAutoMin(Number(e.target.value))
                },
                h('option', { value: '0' }, 'Auto: Manual'),
                h('option', { value: '5' }, 'Auto: 5 min'),
                h('option', { value: '15' }, 'Auto: 15 min'),
                h('option', { value: '30' }, 'Auto: 30 min')
              ),
              h(
                'button',
                { type: 'button', className: 'gs-nf-btn', disabled: trackerBusy, onClick: () => void handleRefreshAll() },
                trackerBusy ? 'Atualizando…' : 'Atualizar Todos Agora'
              )
            ),

            renderChannelCandidates(
              trackerCandidates,
              cand => {
                setTrackerInput(cand.channel_id || cand.handle || cand.name)
                setTrackerCandidates([])
              },
              () => setTrackerCandidates([])
            ),

            renderResolutionBanner(trackerResolution, alt => {
              void handleAddTrackerChannel(alt.channel_id || alt.handle || alt.name, trackerNiche)
            }),

            // KPI Strip
            h(
              'div',
              { className: 'gs-nf-kpi-strip' },
              h('div', { className: 'gs-nf-kpi-card' }, h('span', { className: 'gs-nf-kpi-label' }, 'Canais Rastreados'), h('span', { className: 'gs-nf-kpi-val' }, trackerChannels.length)),
              h('div', { className: 'gs-nf-kpi-card' }, h('span', { className: 'gs-nf-kpi-label' }, 'Views 48h Totais'), h('span', { className: 'gs-nf-kpi-val' }, nfCompact(total48hTracked))),
              h('div', { className: 'gs-nf-kpi-card' }, h('span', { className: 'gs-nf-kpi-label' }, 'Alertas Não Lidos'), h('span', { className: 'gs-nf-kpi-val' }, unreadAlertsCount)),
              h('div', { className: 'gs-nf-kpi-card' }, h('span', { className: 'gs-nf-kpi-label' }, 'Breakout Ativo'), h('span', { className: 'gs-nf-kpi-val' }, activeBreakoutChannels))
            )
          ),

          // Feed de Alertas de Breakout
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Alertas de Breakout' },
            h(
              'div',
              { className: 'gs-nf-section-head' },
              h('h2', null, `Alertas de Breakout (${trackerAlerts.length})`),
              unreadAlertsCount > 0
                ? h(
                    'button',
                    { type: 'button', className: 'gs-nf-btn', onClick: () => void handleMarkAlertsRead(null) },
                    'Marcar como lidos'
                  )
                : null
            ),
            trackerAlerts.length === 0
              ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Nenhum alerta de breakout registrado ainda.')
              : h(
                  'div',
                  { className: 'gs-nf-alert-list' },
                  trackerAlerts.map(a =>
                    h(
                      'div',
                      { key: a.id, className: 'gs-nf-alert-item', 'data-unread': String(!a.is_read) },
                      h(
                        'div',
                        null,
                        h('strong', { style: { color: 'var(--gs-text)' } }, `${a.channel_name || 'Canal'} · ${a.title}`),
                        a.detail ? h('div', { className: 'gs-nf-sub' }, a.detail) : null
                      ),
                      h(
                        'div',
                        { className: 'gs-row' },
                        h('span', { className: `gs-nf-badge ${a.severity === 'high' ? 'gs-nf-badge-high' : 'gs-nf-badge-mid'}` }, a.alert_type || 'breakout'),
                        a.video_url
                          ? h(
                              'button',
                              { type: 'button', className: 'gs-nf-btn', onClick: () => void pluginCtx?.os?.openExternal?.(a.video_url) },
                              'Abrir vídeo'
                            )
                          : null
                      )
                    )
                  )
                )
          ),

          // Grade de Canais Rastreados
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Canais Rastreados' },
            h('div', { className: 'gs-nf-section-head' }, h('h2', null, `Grade de Canais Rastreados (${trackerChannels.length})`)),
            trackerChannels.length === 0
              ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Adicione canais acima ou clique em "Rastrear" na aba Descoberta.')
              : h(
                  'div',
                  { className: 'gs-nf-channel-grid' },
                  trackerChannels.map(ch => {
                    const isMeasured = ch.views_48h_source === 'measured'
                    const latestVideo = ch.latest_video || (Array.isArray(ch.recent_videos) ? ch.recent_videos[0] : null)
                    return h(
                      'article',
                      { key: ch.channel_id, className: 'gs-nf-channel-card' },
                      h(
                        'div',
                        { className: 'gs-nf-channel-head' },
                        h(
                          'div',
                          { className: 'gs-nf-avatar' },
                          ch.avatar_url ? h('img', { src: ch.avatar_url, alt: ch.name || 'Canal' }) : String(ch.name || '?').slice(0, 2).toUpperCase()
                        ),
                        h(
                          'div',
                          { style: { minWidth: 0, flex: 1 } },
                          h('strong', { style: { display: 'block', color: 'var(--gs-text)' } }, ch.name || ch.handle),
                          h('span', { className: 'gs-nf-sub' }, ch.niche_label || 'Sem nicho')
                        ),
                        h(
                          'span',
                          { className: `gs-nf-badge ${isMeasured ? 'gs-nf-badge-low' : 'gs-nf-badge-info'}` },
                          isMeasured ? 'Medido' : 'Estimado'
                        )
                      ),
                      h(
                        'div',
                        { className: 'gs-nf-metrigs-row' },
                        h(
                          'span',
                          { className: 'gs-nf-badge' },
                          `${nfCompact(ch.subscribers)} subs${ch.delta_subs_48h ? ` (+${nfCompact(ch.delta_subs_48h)} 48h)` : ''}`
                        ),
                        h('span', { className: 'gs-nf-badge gs-nf-badge-brand' }, `48h: ${nfCompact(ch.est_48h_views)}`),
                        h('span', { className: 'gs-nf-badge gs-nf-badge-info' }, `${nfCompact(ch.vph)} VPH`)
                      ),
                      nfSparklineSvg(ch.sparkline || ch.history || [ch.est_48h_views || 0]),
                      latestVideo
                        ? h(
                            'div',
                            { className: 'gs-nf-sub' },
                            `Último: ${latestVideo.title} (${Number(latestVideo.outlier_ratio || 1).toFixed(1)}x)`
                          )
                        : null,
                      h(
                        'div',
                        { className: 'gs-nf-actions' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            disabled: refreshingId === ch.channel_id,
                            onClick: () => void handleRefreshOne(ch.channel_id)
                          },
                          refreshingId === ch.channel_id ? 'Atualizando…' : 'Atualizar'
                        ),
                        h(
                          'button',
                          { type: 'button', className: 'gs-nf-btn', onClick: () => void handleAnalyzeChannel(ch.channel_id) },
                          'Analisar'
                        ),
                        h(
                          'button',
                          { type: 'button', className: 'gs-nf-btn', onClick: () => addToCompare(ch.channel_id) },
                          'Comparar'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () =>
                              void handleSaveToSwipe({
                                item_type: 'channel',
                                collection_id: 'faceless',
                                title: ch.name || ch.handle,
                                url: ch.channel_url || '',
                                thumb_url: ch.avatar_url || '',
                                channel_name: ch.name || '',
                                channel_id: ch.channel_id || '',
                                metrics: { subscribers: ch.subscribers, est_48h_views: ch.est_48h_views, vph: ch.vph }
                              })
                          },
                          'Salvar no Swipe'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn gs-nf-btn-danger',
                            onClick: () => void handleRemoveTracker(ch.channel_id)
                          },
                          'Remover'
                        )
                      )
                    )
                  })
                )
          )
        )
      : null,

    // ── SUB-ABA 3: ANALYTICS DE CANAL ────────────────────────────────────────
    subTab === 'analytics'
      ? h(
          'div',
          { className: 'gs-nf-root', 'data-subtab': 'analytics' },
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Busca e comparação de canais' },
            h(
              'div',
              { className: 'gs-nf-toolbar' },
              h('input', {
                type: 'text',
                className: 'gs-nf-input',
                style: { flex: '1 1 240px' },
                placeholder: 'Nome, @handle, ID ou link do YouTube',
                'aria-label': 'Canal para analisar',
                value: analyticsInput,
                onChange: e => setAnalyticsInput(e.target.value)
              }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-nf-btn',
                  disabled: analyticsSearching || !analyticsInput.trim(),
                  onClick: () => void handleSearchChannels(analyticsInput, 'analytics')
                },
                analyticsSearching ? 'Buscando…' : 'Buscar'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-nf-btn gs-nf-btn-primary',
                  disabled: analyticsLoading,
                  onClick: () => void handleAnalyzeChannel(analyticsInput)
                },
                analyticsLoading ? 'Analisando…' : 'Analisar Canal'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-nf-btn',
                  onClick: () => setCompareMode(v => !v)
                },
                compareMode ? 'Voltar para Canal Único' : 'Comparar Canais (2–4)'
              )
            ),

            renderChannelCandidates(
              analyticsCandidates,
              cand => {
                setAnalyticsCandidates([])
                void handleAnalyzeChannel(cand.channel_id || cand.handle || cand.name)
              },
              () => setAnalyticsCandidates([])
            ),

            // Modo Comparar Canais (2-4)
            compareMode
              ? h(
                  'div',
                  { className: 'gs-nf-filters-panel', 'aria-label': 'Comparador de canais' },
                  h(
                    'div',
                    { className: 'gs-nf-toolbar' },
                    h('input', {
                      type: 'text',
                      className: 'gs-nf-input',
                      style: { flex: '1 1 200px' },
                      placeholder: 'Adicionar @handle ou UC… à comparação (2 a 4)',
                      'aria-label': 'Adicionar canal à comparação',
                      value: compareAddInput,
                      onChange: e => setCompareAddInput(e.target.value)
                    }),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-nf-btn',
                        onClick: () => {
                          if (!compareAddInput.trim()) return
                          addToCompare(compareAddInput.trim())
                          setCompareAddInput('')
                        }
                      },
                      '+ Adicionar'
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-nf-btn gs-nf-btn-primary',
                        disabled: compareList.length < 2 || comparing,
                        onClick: () => void handleCompareChannels()
                      },
                      comparing ? 'Comparando…' : `Comparar (${compareList.length})`
                    )
                  ),
                  h(
                    'div',
                    { className: 'gs-nf-compare-chips' },
                    compareList.map(ref =>
                      h(
                        'span',
                        { key: ref, className: 'gs-nf-chip' },
                        ref,
                        h(
                          'button',
                          {
                            type: 'button',
                            style: { background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0 },
                            onClick: () => setCompareList(prev => prev.filter(x => x !== ref))
                          },
                          '×'
                        )
                      )
                    )
                  ),
                  compareResult?.channels?.length
                    ? h(
                        'div',
                        { className: 'gs-nf-table-wrap' },
                        h(
                          'table',
                          { className: 'gs-nf-table' },
                          h(
                            'thead',
                            null,
                            h(
                              'tr',
                              null,
                              h('th', null, 'Métrica'),
                              compareResult.channels.map(c => {
                                const prof = c.profile || c
                                return h('th', { key: prof.channel_id || prof.name }, prof.name || prof.handle)
                              })
                            )
                          ),
                          h(
                            'tbody',
                            null,
                            [
                              ['Inscritos', c => nfCompact(c.kpis?.subscribers ?? c.subscribers), null],
                              ['Views 48h', c => nfCompact(c.kpis?.est_48h_views ?? c.est_48h_views), 'best_velocity'],
                              [
                                'RPM Estimado',
                                c => {
                                  const rpm = c.kpis?.rpm || c.rpm || c
                                  return nfRpmLabel(rpm.rpm_mid_usd, rpm.rpm_mid_brl)
                                },
                                'best_rpm'
                              ],
                              [
                                'Outlier Máx/Méd',
                                c => `${Number(c.kpis?.max_outlier_ratio ?? c.kpis?.avg_outlier_ratio ?? c.avg_outlier_ratio ?? 0).toFixed(1)}x`,
                                'best_outlier_rate'
                              ],
                              [
                                'Faceless Score',
                                c => `${Math.round(Number(c.kpis?.faceless?.faceless_score ?? c.faceless?.faceless_score ?? c.faceless_score ?? 0))}/100`,
                                'best_faceless'
                              ]
                            ].map(([label, fn, winKey]) =>
                              h(
                                'tr',
                                { key: label },
                                h('td', null, h('strong', null, label)),
                                compareResult.channels.map(c => {
                                  const prof = c.profile || c
                                  const winVal = winKey ? compareResult.winners?.[winKey] : null
                                  const winId = typeof winVal === 'object' && winVal !== null ? winVal.channel_id || winVal.name : winVal
                                  const isWin = Boolean(winId && (winId === prof.channel_id || winId === prof.name || winId === prof.handle))
                                  return h('td', { key: prof.channel_id || prof.name, className: isWin ? 'gs-nf-winner-cell' : undefined }, fn(c))
                                })
                              )
                            )
                          )
                        )
                      )
                    : null
                )
              : null
          ),

          // Raio-X do Canal Único
          !compareMode && analyticsData
            ? (() => {
                const prof = analyticsData.profile || analyticsData.channel || analyticsData
                const kpis = analyticsData.kpis || analyticsData
                const rpmObj = kpis.rpm || analyticsData.rpm || {}
                const faceObj = kpis.faceless || analyticsData.faceless || {}
                const monObj = kpis.monetization || analyticsData.monetization || {}
                const monStatus = monObj.status || analyticsData.monetization_status || 'review_needed'
                return h(
                'div',
                { className: 'gs-nf-root' },
                renderResolutionBanner(analyticsData.resolution, alt => {
                  void handleAnalyzeChannel(alt.channel_id || alt.handle || alt.name)
                }),
                // Hero + KPI Cards
                h(
                  'section',
                  { className: 'gs-nf-section', 'aria-label': 'Hero e KPIs do canal' },
                  h(
                    'div',
                    { className: 'gs-nf-channel-head' },
                    h(
                      'div',
                      { className: 'gs-nf-avatar', style: { width: '52px', height: '52px' } },
                      prof.avatar_url
                        ? h('img', { src: prof.avatar_url, alt: prof.name || 'Canal' })
                        : String(prof.name || '?').slice(0, 2).toUpperCase()
                    ),
                    h(
                      'div',
                      { style: { flex: 1 } },
                      h('h2', { style: { margin: 0 } }, prof.name || analyticsInput),
                      h('p', { className: 'gs-nf-sub' }, `${prof.handle || ''} · ${rpmObj.category_detected || analyticsData.category_detected || 'Geral'}`)
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-nf-btn gs-nf-btn-primary',
                        onClick: () =>
                          openSeoTab({
                            topic: prof.name || analyticsInput,
                            channel_ref: prof.channel_id || prof.handle || analyticsInput
                          })
                      },
                      'Gerar SEO 3-em-1'
                    ),
                    h(
                      'span',
                      {
                        className: `gs-nf-badge ${
                          monStatus === 'likely_monetized'
                            ? 'gs-nf-badge-low'
                            : monStatus === 'high_risk'
                              ? 'gs-nf-badge-high'
                              : 'gs-nf-badge-mid'
                        }`
                      },
                      `Monetização: ${monStatus}`
                    )
                  ),
                  h(
                    'div',
                    { className: 'gs-nf-kpi-strip' },
                    [
                      ['Inscritos', nfCompact(kpis.subscribers)],
                      ['Views Médias / Mediana', `${nfCompact(kpis.avg_views)} / ${nfCompact(kpis.median_views)}`],
                      ['Views 48h', nfCompact(kpis.est_48h_views)],
                      ['VPH Médio', nfCompact(kpis.avg_vph ?? kpis.vph)],
                      ['Views / Subs', `${Number(kpis.views_to_subs ?? 0).toFixed(1)}x`],
                      ['Cadência Semanal', `${Number(kpis.uploads_per_week ?? 0).toFixed(1)}/sem`],
                      ['RPM Estimado', nfRpmLabel(rpmObj.rpm_mid_usd ?? analyticsData.rpm_mid_usd, rpmObj.rpm_mid_brl ?? analyticsData.rpm_mid_brl)],
                      [
                        'Receita Mensal Est.',
                        `$${nfCompact(rpmObj.monthly_rev_low_usd ?? 0)}–$${nfCompact(rpmObj.monthly_rev_high_usd ?? 0)}`
                      ],
                      [
                        'Faceless & Formato',
                        `${Math.round(Number(faceObj.faceless_score ?? analyticsData.faceless_score ?? 0))}/100 · ${faceObj.format_type || 'Híbrido'}`
                      ]
                    ].map(([lbl, val]) =>
                      h('div', { key: lbl, className: 'gs-nf-kpi-card' }, h('span', { className: 'gs-nf-kpi-label' }, lbl), h('span', { className: 'gs-nf-kpi-val', style: { fontSize: '15px' } }, val))
                    )
                  )
                ),

                // Inteligência Editorial
                h(
                  'section',
                  { className: 'gs-nf-section', 'aria-label': 'Inteligência editorial do canal' },
                  h('div', { className: 'gs-nf-section-head' }, h('h2', null, 'Inteligência Editorial')),
                  // Sweet Spot de Duração (CSS Bars)
                  Array.isArray(analyticsData.duration_sweet_spots) && analyticsData.duration_sweet_spots.length > 0
                    ? h(
                        'div',
                        null,
                        h('h3', { style: { margin: '0 0 8px', fontSize: '13.5px' } }, 'Sweet Spot de Duração'),
                        h(
                          'div',
                          { className: 'gs-nf-bars' },
                          (() => {
                            const maxAvg = Math.max(...analyticsData.duration_sweet_spots.map(d => Number(d.avg_views || 0)), 1)
                            return analyticsData.duration_sweet_spots.map(d =>
                              h(
                                'div',
                                { key: d.bucket, className: 'gs-nf-bar-row' },
                                h('strong', null, d.bucket),
                                h(
                                  'div',
                                  { className: 'gs-nf-bar-track' },
                                  h('div', { className: 'gs-nf-bar-fill', style: { width: `${Math.min(100, Math.round((Number(d.avg_views || 0) / maxAvg) * 100))}%` } })
                                ),
                                h('span', { className: 'gs-nf-sub' }, `${nfCompact(d.avg_views)} (${d.count || 0})`)
                              )
                            )
                          })()
                        )
                      )
                    : null,

                  // Padrões de Título
                  Array.isArray(analyticsData.title_patterns) && analyticsData.title_patterns.length > 0
                    ? h(
                        'div',
                        null,
                        h('h3', { style: { margin: '8px 0 6px', fontSize: '13.5px' } }, 'Padrões de Título'),
                        h(
                          'div',
                          { className: 'gs-nf-metrigs-row' },
                          analyticsData.title_patterns.map((tp, idx) =>
                            h(
                              'span',
                              { key: idx, className: 'gs-nf-badge gs-nf-badge-info' },
                              typeof tp === 'string' ? tp : `${tp.pattern || tp.label}: ${tp.count || tp.pct || ''}`
                            )
                          )
                        )
                      )
                    : null,

                  // Sentimento & Pedidos da Audiência (4 buckets + top_requests)
                  analyticsData.comment_sentiment
                    ? h(
                        'div',
                        null,
                        h('h3', { style: { margin: '8px 0 6px', fontSize: '13.5px' } }, 'Sentimento & Pedidos da Audiência'),
                        h(
                          'div',
                          { className: 'gs-nf-sentiment-grid' },
                          [
                            ['positivo', 'Positivo'],
                            ['curioso', 'Curioso'],
                            ['critico', 'Crítico'],
                            ['pedido_tema', 'Pedido de Tema']
                          ].map(([k, lbl]) => {
                            const cs = analyticsData.comment_sentiment
                            const raw = cs.buckets?.[k] ?? cs[k]
                            const cnt = raw && typeof raw === 'object' ? (raw.count ?? 0) : (raw ?? 0)
                            const pctStr =
                              raw && typeof raw === 'object' && raw.pct !== undefined && raw.pct !== null
                                ? ` (${Number(raw.pct).toFixed(0)}%)`
                                : ''
                            return h(
                              'div',
                              { key: k, className: 'gs-nf-sentiment-card' },
                              h('span', { className: 'gs-nf-kpi-label' }, lbl),
                              h('div', { style: { fontSize: '16px', fontWeight: 750 } }, `${cnt}${pctStr}`)
                            )
                          })
                        ),
                        Array.isArray(analyticsData.comment_sentiment.top_requests) && analyticsData.comment_sentiment.top_requests.length > 0
                          ? h(
                              'ul',
                              { style: { margin: '8px 0 0', paddingLeft: '18px', fontSize: '12.5px', color: 'var(--gs-text-2)' } },
                              analyticsData.comment_sentiment.top_requests.map((req, i) =>
                                h('li', { key: i }, typeof req === 'string' ? req : req.text || req.comment)
                              )
                            )
                          : null
                      )
                    : null
                ),

                // Drawer inline de Transcrição
                transcriptState.open
                  ? h(
                      'section',
                      { className: 'gs-nf-transcript-drawer', 'aria-label': 'Transcrição do vídeo' },
                      h(
                        'div',
                        { className: 'gs-nf-section-head' },
                        h('strong', null, `Transcrição: ${transcriptState.title}`),
                        h(
                          'div',
                          { className: 'gs-row' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'gs-nf-btn',
                              disabled: !transcriptState.text,
                              onClick: () => {
                                void writeClipboardText(transcriptState.text)
                                host.notify?.({ kind: 'success', message: 'Transcrição copiada.' })
                              }
                            },
                            'Copiar transcrição'
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'gs-nf-btn',
                              onClick: () => setTranscriptState(prev => ({ ...prev, open: false }))
                            },
                            'Fechar'
                          )
                        )
                      ),
                      transcriptState.loading
                        ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Carregando transcrição…')
                        : transcriptState.error
                          ? h('p', { className: 'gs-nf-sub', style: { margin: 0, color: 'var(--gs-mid)' } }, transcriptState.error)
                          : h('div', { className: 'gs-nf-transcript-box' }, transcriptState.text)
                    )
                  : null,

                // Tabela de Vídeos & Outliers ordenável
                h(
                  'section',
                  { className: 'gs-nf-section', 'aria-label': 'Tabela de vídeos e outliers' },
                  h('div', { className: 'gs-nf-section-head' }, h('h2', null, `Vídeos & Outliers (${sortedAnalyticsVideos.length})`)),
                  h(
                    'div',
                    { className: 'gs-nf-table-wrap' },
                    h(
                      'table',
                      { className: 'gs-nf-table' },
                      h(
                        'thead',
                        null,
                        h(
                          'tr',
                          null,
                          h('th', null, 'Vídeo'),
                          h('th', { onClick: () => toggleVideoSort('views') }, 'Views'),
                          h('th', { onClick: () => toggleVideoSort('outlier_ratio') }, 'Outlier'),
                          h('th', { onClick: () => toggleVideoSort('vph') }, 'VPH'),
                          h('th', null, 'Duração'),
                          h('th', null, 'Ações')
                        )
                      ),
                      h(
                        'tbody',
                        null,
                        sortedAnalyticsVideos.map(v =>
                          h(
                            'tr',
                            { key: v.video_id || v.id || v.title },
                            h('td', null, v.title),
                            h('td', null, nfCompact(v.views)),
                            h('td', null, h('span', { className: `gs-nf-badge ${Number(v.outlier_ratio) >= 3 ? 'gs-nf-badge-low' : ''}` }, `${Number(v.outlier_ratio || 1).toFixed(1)}x`)),
                            h('td', null, nfCompact(v.vph)),
                            h('td', null, nfDur(v.duration_sec)),
                            h(
                              'td',
                              null,
                              h(
                                'div',
                                { className: 'gs-nf-actions' },
                                h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => void handleOpenTranscript(v) }, 'Transcrição'),
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'gs-nf-btn',
                                    onClick: () =>
                                      void handleSaveToSwipe({
                                        item_type: 'video',
                                        collection_id: 'outliers',
                                        title: v.title,
                                        url: v.url || `https://youtube.com/watch?v=${v.video_id}`,
                                        thumb_url: v.thumb_url || '',
                                        channel_name: prof.name || '',
                                        metrics: { views: v.views, outlier_ratio: v.outlier_ratio, vph: v.vph }
                                      })
                                  },
                                  'Salvar no Swipe'
                                ),
                                v.url
                                  ? h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => void pluginCtx?.os?.openExternal?.(v.url) }, 'Abrir')
                                  : null
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                ),

                // Canais Similares
                Array.isArray(analyticsData.similar_channels) && analyticsData.similar_channels.length > 0
                  ? h(
                      'section',
                      { className: 'gs-nf-section', 'aria-label': 'Canais similares' },
                      h('div', { className: 'gs-nf-section-head' }, h('h2', null, `Canais Similares (${analyticsData.similar_channels.length})`)),
                      h(
                        'div',
                        { className: 'gs-nf-channel-grid' },
                        analyticsData.similar_channels.map(sim =>
                          h(
                            'div',
                            { key: sim.channel_id || sim.name, className: 'gs-nf-channel-card' },
                            h('strong', null, sim.name || sim.handle),
                            h('span', { className: 'gs-nf-sub' }, `${nfCompact(sim.subscribers)} inscritos`),
                            h(
                              'div',
                              { className: 'gs-nf-actions' },
                              h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => void handleAnalyzeChannel(sim.channel_id || sim.handle) }, 'Analisar'),
                              h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => void handleAddTrackerChannel(sim.channel_id || sim.handle) }, 'Rastrear')
                            )
                          )
                        )
                      )
                    )
                  : null
              )
              })()
            : !compareMode
              ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Informe um canal acima ou clique em "Analisar Canal" na aba Descoberta/Tracker.')
              : null
        )
      : null,

    // ── SUB-ABA 4: SWIPE FILE ────────────────────────────────────────────────
    subTab === 'swipe-file'
      ? h(
          'div',
          { className: 'gs-nf-root', 'data-subtab': 'swipe-file' },
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Coleções e filtros do Swipe File' },
            // Pills de Coleções + Nova Coleção
            h(
              'div',
              { className: 'gs-nf-swipe-pills' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-nf-swipe-pill',
                  'data-active': String(swipeColFilter === ''),
                  onClick: () => {
                    setSwipeColFilter('')
                    void loadSwipeFile({ collection: '' })
                  }
                },
                'Todas'
              ),
              swipeCollections.map(col =>
                h(
                  'span',
                  { key: col.id, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'gs-nf-swipe-pill',
                      'data-active': String(swipeColFilter === col.id),
                      onClick: () => {
                        setSwipeColFilter(col.id)
                        void loadSwipeFile({ collection: col.id })
                      }
                    },
                    h('span', { className: 'gs-nf-swipe-dot', style: { background: col.color || 'var(--gs-brand)' } }),
                    col.name
                  ),
                  !col.is_default
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'gs-nf-btn gs-nf-btn-danger',
                          title: `Excluir coleção ${col.name}`,
                          'aria-label': `Excluir coleção ${col.name}`,
                          onClick: () => void handleDeleteCollection(col.id)
                        },
                        '×'
                      )
                    : null
                )
              ),
              h(
                'button',
                { type: 'button', className: 'gs-nf-btn', onClick: () => setNewColOpen(v => !v) },
                '+ Nova Coleção'
              )
            ),

            newColOpen
              ? h(
                  'form',
                  { className: 'gs-nf-toolbar', onSubmit: handleCreateCollection },
                  h('input', {
                    type: 'text',
                    className: 'gs-nf-input',
                    placeholder: 'Nome da coleção…',
                    'aria-label': 'Nome da nova coleção',
                    value: newColName,
                    onChange: e => setNewColName(e.target.value)
                  }),
                  h('input', {
                    type: 'color',
                    value: newColColor,
                    onChange: e => setNewColColor(e.target.value),
                    'aria-label': 'Cor da coleção'
                  }),
                  h('button', { type: 'submit', className: 'gs-nf-btn gs-nf-btn-primary' }, 'Criar Coleção')
                )
              : null,

            // Busca, filtros, Exportar Markdown e Adicionar URL Manual
            h(
              'div',
              { className: 'gs-nf-toolbar' },
              h('input', {
                type: 'text',
                className: 'gs-nf-input',
                style: { flex: '1 1 200px' },
                placeholder: 'Buscar título ou notas…',
                'aria-label': 'Buscar no Swipe File',
                value: swipeSearch,
                onChange: e => {
                  setSwipeSearch(e.target.value)
                  void loadSwipeFile({ search: e.target.value })
                }
              }),
              h(
                'select',
                {
                  className: 'gs-nf-select',
                  'aria-label': 'Filtrar por tipo',
                  value: swipeTypeFilter,
                  onChange: e => {
                    setSwipeTypeFilter(e.target.value)
                    void loadSwipeFile({ item_type: e.target.value })
                  }
                },
                h('option', { value: '' }, 'Todos os tipos'),
                h('option', { value: 'niche' }, 'Nicho'),
                h('option', { value: 'channel' }, 'Canal'),
                h('option', { value: 'video' }, 'Vídeo'),
                h('option', { value: 'thumbnail' }, 'Thumbnail'),
                h('option', { value: 'hook' }, 'Hook')
              ),
              h('input', {
                type: 'text',
                className: 'gs-nf-input',
                style: { width: '140px' },
                placeholder: 'Filtrar tag…',
                'aria-label': 'Filtrar por tag',
                value: swipeTagFilter,
                onChange: e => {
                  setSwipeTagFilter(e.target.value)
                  void loadSwipeFile({ tag: e.target.value })
                }
              }),
              h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => void handleExportSwipe() }, 'Exportar Markdown'),
              h('button', { type: 'button', className: 'gs-nf-btn gs-nf-btn-primary', onClick: () => setManualOpen(v => !v) }, '+ Adicionar URL Manual')
            ),

            manualOpen
              ? h(
                  'form',
                  { className: 'gs-nf-filters-panel', onSubmit: handleManualSwipeSubmit },
                  h(
                    'div',
                    { className: 'gs-nf-toolbar' },
                    h('input', {
                      type: 'text',
                      className: 'gs-nf-input',
                      style: { flex: '1 1 200px' },
                      placeholder: 'Título da referência',
                      'aria-label': 'Título manual',
                      value: manualForm.title,
                      onChange: e => setManualForm(p => ({ ...p, title: e.target.value }))
                    }),
                    h('input', {
                      type: 'url',
                      className: 'gs-nf-input',
                      style: { flex: '1 1 220px' },
                      placeholder: 'https://youtube.com/…',
                      'aria-label': 'URL manual',
                      value: manualForm.url,
                      onChange: e => setManualForm(p => ({ ...p, url: e.target.value }))
                    }),
                    h(
                      'select',
                      {
                        className: 'gs-nf-select',
                        value: manualForm.item_type,
                        onChange: e => setManualForm(p => ({ ...p, item_type: e.target.value }))
                      },
                      ['video', 'channel', 'niche', 'thumbnail', 'hook'].map(t => h('option', { key: t, value: t }, t))
                    ),
                    h(
                      'select',
                      {
                        className: 'gs-nf-select',
                        value: manualForm.collection_id,
                        onChange: e => setManualForm(p => ({ ...p, collection_id: e.target.value }))
                      },
                      (swipeCollections.length ? swipeCollections : [{ id: 'outliers', name: 'Outliers' }]).map(c =>
                        h('option', { key: c.id, value: c.id }, c.name)
                      )
                    )
                  ),
                  h('input', {
                    type: 'text',
                    className: 'gs-nf-input',
                    placeholder: 'Tags separadas por vírgula (ex.: faceless, alto-rpm)',
                    value: manualForm.tags,
                    onChange: e => setManualForm(p => ({ ...p, tags: e.target.value }))
                  }),
                  h('textarea', {
                    className: 'gs-nf-textarea',
                    placeholder: 'Notas editoriais…',
                    value: manualForm.notes,
                    onChange: e => setManualForm(p => ({ ...p, notes: e.target.value }))
                  }),
                  h('button', { type: 'submit', className: 'gs-nf-btn gs-nf-btn-primary', style: { alignSelf: 'flex-start' } }, 'Salvar no Swipe File')
                )
              : null,

            exportPreview
              ? h(
                  'div',
                  null,
                  h(
                    'div',
                    { className: 'gs-nf-section-head', style: { marginBottom: '6px' } },
                    h('strong', null, 'Preview da Exportação Markdown'),
                    h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => setExportPreview('') }, 'Fechar preview')
                  ),
                  h('pre', { className: 'gs-nf-export-preview' }, exportPreview)
                )
              : null
          ),

          // Grid de itens do Swipe File
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Itens salvos no Swipe File' },
            swipeItems.length === 0
              ? h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Nenhum item no Swipe File com os filtros atuais.')
              : h(
                  'div',
                  { className: 'gs-nf-swipe-grid' },
                  swipeItems.map(item => {
                    const isEditing = editingItemId === item.id
                    const tags = Array.isArray(item.tags) ? item.tags : []
                    return h(
                      'article',
                      { key: item.id, className: 'gs-nf-swipe-card', 'data-pinned': String(Boolean(item.pinned)) },
                      item.thumb_url
                        ? h('div', { className: 'gs-nf-thumb-wrap' }, h('img', { src: item.thumb_url, alt: item.title || 'Preview' }))
                        : null,
                      h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'flex-start' } },
                        h('strong', { style: { fontSize: '13.5px', color: 'var(--gs-text)' } }, item.title),
                        h('span', { className: 'gs-nf-badge' }, item.item_type || 'item')
                      ),
                      item.channel_name ? h('span', { className: 'gs-nf-sub' }, item.channel_name) : null,
                      tags.length > 0
                        ? h('div', { className: 'gs-nf-metrigs-row' }, tags.map(t => h('span', { key: t, className: 'gs-nf-badge gs-nf-badge-info' }, `#${t}`)))
                        : null,
                      isEditing
                        ? h(
                            'div',
                            { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                            h('textarea', {
                              className: 'gs-nf-textarea',
                              'aria-label': 'Editar notas do item',
                              value: editDraft.notes,
                              onChange: e => setEditDraft(p => ({ ...p, notes: e.target.value }))
                            }),
                            h('input', {
                              type: 'text',
                              className: 'gs-nf-input',
                              'aria-label': 'Editar tags do item',
                              placeholder: 'tag1, tag2',
                              value: editDraft.tags,
                              onChange: e => setEditDraft(p => ({ ...p, tags: e.target.value }))
                            }),
                            h(
                              'div',
                              { className: 'gs-nf-actions' },
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'gs-nf-btn gs-nf-btn-primary',
                                  onClick: () =>
                                    void handlePatchSwipeItem(item.id, {
                                      notes: editDraft.notes,
                                      tags: editDraft.tags
                                        .split(',')
                                        .map(s => s.trim())
                                        .filter(Boolean)
                                    })
                                },
                                'Salvar notas'
                              ),
                              h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => setEditingItemId('') }, 'Cancelar')
                            )
                          )
                        : item.notes
                          ? h('p', { className: 'gs-nf-sub', style: { margin: 0 } }, item.notes)
                          : null,
                      h(
                        'div',
                        { className: 'gs-nf-actions' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () => {
                              setEditingItemId(item.id)
                              setEditDraft({ notes: item.notes || '', tags: tags.join(', ') })
                            }
                          },
                          'Notas & Tags'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () => void handlePatchSwipeItem(item.id, { pinned: !item.pinned })
                          },
                          item.pinned ? 'Desafixar' : 'Pin'
                        ),
                        swipeCollections.length > 0
                          ? h(
                              'select',
                              {
                                className: 'gs-nf-select',
                                style: { minHeight: '28px', padding: '2px 6px', fontSize: '11.5px' },
                                'aria-label': 'Mover coleção',
                                value: item.collection_id || '',
                                onChange: e => void handlePatchSwipeItem(item.id, { collection_id: e.target.value })
                              },
                              swipeCollections.map(c => h('option', { key: c.id, value: c.id }, c.name))
                            )
                          : null,
                        onDispatchHermes
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'gs-nf-btn gs-nf-btn-primary',
                                onClick: () =>
                                  onDispatchHermes(
                                    nfBuildBlueprintPrompt('Swipe File', item.title, `URL: ${item.url || ''}\nNotas: ${item.notes || ''}`, activeMolde)
                                  )
                              },
                              'Gerar Blueprint no Hermes'
                            )
                          : null,
                        onOpenInGap
                          ? h('button', { type: 'button', className: 'gs-nf-btn', onClick: () => onOpenInGap(item.title) }, 'Enviar ao Gap Content')
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn gs-nf-btn-danger',
                            onClick: () => void handleDeleteSwipeItem(item.id)
                          },
                          'Excluir'
                        )
                      )
                    )
                  })
                )
          )
        )
      : null,

    // ── SUB-ABA 5: SEO COMPLETO (3 EM 1) ─────────────────────────────────────
    subTab === 'seo'
      ? h(
          'div',
          { className: 'gs-nf-root', 'data-subtab': 'seo' },
          h(
            'section',
            { className: 'gs-nf-section', 'aria-label': 'Configuração do SEO Completo 3 em 1' },
            h(
              'div',
              { className: 'gs-nf-section-head' },
              h(
                'div',
                null,
                h('h2', null, 'SEO Completo (3 em 1) · Título + Descrição + Tags'),
                h('p', { className: 'gs-nf-sub' }, 'Cruza evidências reais do Niche Finder, Gap Content e canal de referência para gerar e justificar o melhor pacote de SEO.')
              ),
              seoPacks.length > 0
                ? h(
                    'div',
                    { className: 'gs-row' },
                    h(
                      'select',
                      {
                        className: 'gs-nf-select',
                        'aria-label': 'Histórico de pacotes SEO',
                        value: selectedSeoPackId,
                        onChange: e => {
                          setSelectedSeoPackId(e.target.value)
                          void loadSeoPackById(e.target.value)
                        }
                      },
                      h('option', { value: '' }, `Histórico SEO (${seoPacks.length})`),
                      seoPacks.map(p =>
                        h(
                          'option',
                          { key: p.id, value: p.id },
                          `${p.topic || p.id} · ${p.format_mode || 'longo'} (${p.overall_seo_score ?? p.overall_score ?? '—'})`
                        )
                      )
                    ),
                    selectedSeoPackId
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn gs-nf-btn-danger',
                            onClick: () => void handleDeleteSeoPack(selectedSeoPackId)
                          },
                          'Excluir pacote'
                        )
                      : null
                  )
                : null
            ),

            h(
              'form',
              { onSubmit: handleGenerateSeo, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h(
                'div',
                { className: 'gs-nf-toolbar' },
                h('input', {
                  type: 'text',
                  className: 'gs-nf-input',
                  style: { flex: '1 1 260px' },
                  placeholder: 'Tema ou ideia do vídeo',
                  'aria-label': 'Tema ou ideia para SEO',
                  value: seoTopic,
                  onChange: e => setSeoTopic(e.target.value)
                }),
                h(
                  'select',
                  {
                    className: 'gs-nf-select',
                    'aria-label': 'Formato do SEO',
                    value: seoFormat,
                    onChange: e => setSeoFormat(e.target.value)
                  },
                  h('option', { value: 'longo' }, 'Vídeo Longo'),
                  h('option', { value: 'short' }, 'Short')
                ),
                h(
                  'select',
                  {
                    className: 'gs-nf-select',
                    'aria-label': 'Região do SEO',
                    value: seoRegion,
                    onChange: e => setSeoRegion(e.target.value)
                  },
                  ['BR', 'US', 'GLOBAL'].map(r => h('option', { key: r, value: r }, r))
                )
              ),
              h(
                'div',
                { className: 'gs-nf-toolbar' },
                h(
                  'select',
                  {
                    className: 'gs-nf-select',
                    style: { flex: '1 1 180px' },
                    'aria-label': 'Fonte Niche Finder',
                    value: seoScanId,
                    onChange: e => setSeoScanId(e.target.value)
                  },
                  h('option', { value: '' }, 'Fonte Niche Finder (auto / opcional)'),
                  seoSources.niche_scans.map(s =>
                    h('option', { key: s.id, value: s.id }, `Niche: ${s.query || s.category || s.id}`)
                  )
                ),
                h(
                  'select',
                  {
                    className: 'gs-nf-select',
                    style: { flex: '1 1 180px' },
                    'aria-label': 'Fonte Gap Content',
                    value: seoGapRunId,
                    onChange: e => setSeoGapRunId(e.target.value)
                  },
                  h('option', { value: '' }, 'Fonte Gap Content (auto / opcional)'),
                  seoSources.gap_runs.map(g =>
                    h('option', { key: g.id, value: g.id }, `Gap: ${g.query || g.id}`)
                  )
                ),
                h('input', {
                  type: 'text',
                  className: 'gs-nf-input',
                  style: { flex: '1 1 180px' },
                  placeholder: 'Nome, @handle ou ID do canal (opcional)',
                  'aria-label': 'Canal referência para SEO',
                  value: seoChannelRef,
                  onChange: e => setSeoChannelRef(e.target.value)
                }),
                h(
                  'button',
                  { type: 'submit', className: 'gs-nf-btn gs-nf-btn-primary', disabled: seoGenerating },
                  seoGenerating ? 'Gerando SEO 3-em-1…' : 'Gerar SEO Completo (3 em 1)'
                )
              )
            )
          ),

          // Resultado 3-em-1
          activeSeoPack
            ? (() => {
                const bt = activeSeoPack.best_title || {}
                const bd = activeSeoPack.best_description || {}
                const btags = activeSeoPack.best_tags || {}
                const sub = activeSeoPack.subscores || {}
                const sourcesUsed = Array.isArray(activeSeoPack.sources_used) ? activeSeoPack.sources_used : []
                const maxTagChars = Number(btags.max_chars || 500)
                const totalTagChars = Number(btags.total_chars ?? (btags.csv_ready || '').length)
                const tagPct = Math.min(100, Math.round((totalTagChars / Math.max(maxTagChars, 1)) * 100))
                const fullSeoText = [
                  `TÍTULO:\n${bt.title || ''}`,
                  `\nDESCRIÇÃO:\n${bd.text || ''}`,
                  `\nTAGS (YouTube):\n${btags.csv_ready || ''}`
                ].join('\n')

                const tierBadgeClass = tier =>
                  tier === 'core'
                    ? 'gs-nf-badge gs-nf-badge-brand'
                    : tier === 'long_tail'
                      ? 'gs-nf-badge gs-nf-badge-info'
                      : tier === 'semantic_outlier'
                        ? 'gs-nf-badge gs-nf-badge-purple'
                        : 'gs-nf-badge gs-nf-badge-mid'

                return h(
                  'div',
                  { className: 'gs-nf-seo-grid' },
                  // Header Score Geral + Ações Rápidas
                  h(
                    'section',
                    { className: 'gs-nf-section', 'aria-label': 'Score Geral e ações do SEO 3 em 1' },
                    h(
                      'div',
                      { className: 'gs-nf-section-head' },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
                        h(
                          'div',
                          { className: 'gs-nf-score-ring', title: 'Score Geral SEO' },
                          Math.round(Number(activeSeoPack.overall_seo_score ?? activeSeoPack.overall_score ?? 0))
                        ),
                        h(
                          'div',
                          null,
                          h('strong', { style: { fontSize: '15px', color: 'var(--gs-text)' } }, `Score Geral: ${Math.round(Number(activeSeoPack.overall_seo_score ?? activeSeoPack.overall_score ?? 0))}/100`),
                          h(
                            'div',
                            { className: 'gs-nf-metrigs-row', style: { marginTop: '4px' } },
                            sub.title_score !== undefined ? h('span', { className: 'gs-nf-badge' }, `Título ${sub.title_score}`) : null,
                            sub.description_score !== undefined ? h('span', { className: 'gs-nf-badge' }, `Descrição ${sub.description_score}`) : null,
                            sub.tags_score !== undefined ? h('span', { className: 'gs-nf-badge' }, `Tags ${sub.tags_score}`) : null,
                            sourcesUsed.map((s, idx) => h('span', { key: idx, className: 'gs-nf-badge gs-nf-badge-info' }, typeof s === 'string' ? s : s.label || s.source || JSON.stringify(s)))
                          )
                        )
                      ),
                      h(
                        'div',
                        { className: 'gs-nf-actions' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn gs-nf-btn-primary',
                            onClick: () => {
                              void writeClipboardText(fullSeoText)
                              host.notify?.({ kind: 'success', message: 'SEO Completo copiado para a área de transferência.' })
                            }
                          },
                          'Copiar SEO Completo'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () =>
                              void handleSaveToSwipe({
                                item_type: 'hook',
                                collection_id: 'hooks',
                                title: bt.title || activeSeoPack.topic || 'Pacote SEO',
                                tags: (Array.isArray(btags.tags) ? btags.tags.slice(0, 6).map(t => t.tag) : []),
                                notes: `${bt.why_best || ''}\n\nTags: ${btags.csv_ready || ''}`.trim(),
                                metrics: { overall_seo_score: activeSeoPack.overall_seo_score }
                              })
                          },
                          'Salvar no Swipe File'
                        ),
                        onDispatchHermes
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'gs-nf-btn',
                                onClick: () =>
                                  onDispatchHermes(
                                    nfBuildBlueprintPrompt(
                                      'SEO 3-em-1',
                                      bt.title || activeSeoPack.topic || 'Vídeo',
                                      fullSeoText,
                                      activeMolde
                                    )
                                  )
                              },
                              'Enviar SEO ao Hermes'
                            )
                          : null
                      )
                    )
                  ),

                  // Card 1 — Melhor Título + Por Que É o Melhor
                  h(
                    'article',
                    { className: 'gs-nf-seo-card', 'aria-label': 'Card 1 — Melhor Título' },
                    h(
                      'div',
                      { className: 'gs-nf-section-head' },
                      h('h3', null, '1. Melhor Título'),
                      h(
                        'div',
                        { className: 'gs-row' },
                        h('span', { className: 'gs-nf-badge gs-nf-badge-brand' }, `Score ${bt.seo_score ?? '—'}/100`),
                        h('span', { className: 'gs-nf-badge' }, `${bt.char_count ?? (bt.title || '').length} chars`),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () => {
                              void writeClipboardText(bt.title || '')
                              host.notify?.({ kind: 'success', message: 'Título copiado.' })
                            }
                          },
                          'Copiar Título'
                        )
                      )
                    ),
                    h('div', { className: 'gs-nf-seo-hero-title' }, bt.title || '—'),
                    Array.isArray(bt.ctr_triggers) && bt.ctr_triggers.length > 0
                      ? h(
                          'div',
                          { className: 'gs-nf-metrigs-row' },
                          bt.ctr_triggers.map((tr, i) => h('span', { key: i, className: 'gs-nf-badge gs-nf-badge-purple' }, tr))
                        )
                      : null,
                    h(
                      'div',
                      { className: 'gs-nf-why-box' },
                      h('strong', null, 'Por que este é o melhor título'),
                      h('span', null, bt.why_best || ''),
                      Array.isArray(bt.evidence_citations) && bt.evidence_citations.length > 0
                        ? h(
                            'ul',
                            { style: { margin: '4px 0 0', paddingLeft: '18px' } },
                            bt.evidence_citations.map((ev, i) =>
                              h('li', { key: i }, `${ev.source}: ${ev.signal}${ev.impact ? ` → ${ev.impact}` : ''}`)
                            )
                          )
                        : null,
                      Array.isArray(bt.avoided_cliches) && bt.avoided_cliches.length > 0
                        ? h(
                            'div',
                            { className: 'gs-nf-metrigs-row', style: { marginTop: '4px' } },
                            h('span', { className: 'gs-nf-sub' }, 'Clichês evitados:'),
                            bt.avoided_cliches.map((cl, i) => h('span', { key: i, className: 'gs-nf-badge gs-nf-badge-high' }, cl))
                          )
                        : null
                    ),
                    Array.isArray(bt.alternatives) && bt.alternatives.length > 0
                      ? h(
                          'div',
                          null,
                          h('strong', { style: { fontSize: '12.5px', display: 'block', marginBottom: '6px' } }, 'Alternativas A/B/C'),
                          h(
                            'div',
                            { className: 'gs-nf-alt-list' },
                            bt.alternatives.map((alt, i) =>
                              h(
                                'div',
                                { key: i, className: 'gs-nf-alt-card' },
                                h('span', { className: 'gs-nf-badge gs-nf-badge-info', style: { alignSelf: 'flex-start' } }, `${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i] || i + 1} · ${alt.angle_type || 'Alternativa'}`),
                                h('strong', { style: { color: 'var(--gs-text)' } }, alt.title),
                                alt.why ? h('span', { className: 'gs-nf-sub' }, alt.why) : null
                              )
                            )
                          )
                        )
                      : null
                  ),

                  // Card 2 — Melhor Descrição + Por Que É a Melhor
                  h(
                    'article',
                    { className: 'gs-nf-seo-card', 'aria-label': 'Card 2 — Melhor Descrição' },
                    h(
                      'div',
                      { className: 'gs-nf-section-head' },
                      h('h3', null, '2. Melhor Descrição'),
                      h(
                        'div',
                        { className: 'gs-row' },
                        h('span', { className: 'gs-nf-badge' }, `${bd.char_count ?? (bd.text || '').length} chars`),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-nf-btn',
                            onClick: () => {
                              void writeClipboardText(bd.text || '')
                              host.notify?.({ kind: 'success', message: 'Descrição copiada.' })
                            }
                          },
                          'Copiar Descrição'
                        )
                      )
                    ),
                    bd.above_the_fold_preview
                      ? h(
                          'div',
                          { className: 'gs-nf-seo-atf' },
                          h('strong', { style: { display: 'block', fontSize: '11px', textTransform: 'uppercase', color: 'var(--gs-text-3)', marginBottom: '3px' } }, `Preview Above the Fold (${bd.above_the_fold_preview.length} / 155 chars)`),
                          bd.above_the_fold_preview
                        )
                      : null,
                    h('div', { className: 'gs-nf-seo-desc' }, bd.text || '—'),
                    h(
                      'div',
                      { className: 'gs-nf-metrigs-row' },
                      (Array.isArray(bd.keywords_embedded) ? bd.keywords_embedded : []).map((kw, i) =>
                        h('span', { key: `kw-${i}`, className: 'gs-nf-badge gs-nf-badge-info' }, kw)
                      ),
                      (Array.isArray(bd.hashtags) ? bd.hashtags : []).map((ht, i) =>
                        h('span', { key: `ht-${i}`, className: 'gs-nf-badge gs-nf-badge-purple' }, ht)
                      )
                    ),
                    h(
                      'div',
                      { className: 'gs-nf-why-box' },
                      h('strong', null, 'Por que esta é a melhor descrição'),
                      h('span', null, bd.why_best || ''),
                      Array.isArray(bd.sections) && bd.sections.length > 0
                        ? h(
                            'ul',
                            { style: { margin: '4px 0 0', paddingLeft: '18px' } },
                            bd.sections.map((sec, i) =>
                              h('li', { key: i }, `${sec.name}: ${sec.purpose}`)
                            )
                          )
                        : null
                    )
                  ),

                  // Card 3 — Melhores Tags (<= 500 chars)
                  h(
                    'article',
                    { className: 'gs-nf-seo-card', 'aria-label': 'Card 3 — Melhores Tags' },
                    h(
                      'div',
                      { className: 'gs-nf-section-head' },
                      h('h3', null, `3. Melhores Tags (${btags.count ?? (Array.isArray(btags.tags) ? btags.tags.length : 0)} tags)`),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'gs-nf-btn gs-nf-btn-primary',
                          onClick: () => {
                            void writeClipboardText(btags.csv_ready || '')
                            host.notify?.({ kind: 'success', message: 'Tags prontas para YouTube copiadas.' })
                          }
                        },
                        'Copiar Tags (YouTube)'
                      )
                    ),
                    h(
                      'div',
                      { className: 'gs-nf-tag-meter' },
                      h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: 'var(--gs-text-2)' } },
                        h('span', null, 'Ocupação do limite do YouTube'),
                        h('strong', null, `${totalTagChars} / ${maxTagChars} caracteres`)
                      ),
                      h('div', { className: 'gs-nf-tag-meter-track' }, h('div', { className: 'gs-nf-tag-meter-fill', style: { width: `${tagPct}%` } }))
                    ),
                    Array.isArray(btags.tags) && btags.tags.length > 0
                      ? h(
                          'div',
                          { className: 'gs-nf-metrigs-row' },
                          btags.tags.map((t, i) =>
                            h(
                              'span',
                              { key: i, className: tierBadgeClass(t.tier), title: `${t.tier || 'tag'} · ${t.reason || ''}` },
                              `${t.tag}${t.tier ? ` · ${t.tier}` : ''}`
                            )
                          )
                        )
                      : null,
                    h(
                      'div',
                      { className: 'gs-nf-why-box' },
                      h('strong', null, 'Por que estas são as melhores tags'),
                      h('span', null, btags.why_best || '')
                    ),
                    h('textarea', {
                      className: 'gs-nf-textarea',
                      readOnly: true,
                      'aria-label': 'Tags prontas CSV para YouTube',
                      value: btags.csv_ready || ''
                    })
                  )
                )
              })()
            : h('p', { className: 'gs-muted', style: { margin: 0 } }, 'Informe um tema ou selecione um scan/Gap Content acima e clique em "Gerar SEO Completo (3 em 1)".')
        )
      : null
  )
}

// ── Página Principal: Genie Studio ─────────────────────────────────────────

// === Keyword Companion (vidIQ sem extensão) + Previsor de Títulos IA ===
const KW_EFFORT_LABELS = {
  none: 'Desativado',
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  xhigh: 'Muito alto',
  max: 'Máximo'
}
const KW_MANUAL = '__manual__'

function kwFmtCompact(n) {
  const num = Number(n || 0)
  if (!Number.isFinite(num) || num <= 0) return '0'
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(Math.round(num))
}

function kwScoreColor(score, invert = false) {
  const s = invert ? 100 - Number(score || 0) : Number(score || 0)
  if (s >= 65) return '#22c55e'
  if (s >= 42) return '#f59e0b'
  return '#f43f5e'
}

function kwScoreTierKey(score) {
  const s = Number(score || 0)
  if (s >= 85) return 'top'
  if (s >= 70) return 'good'
  if (s >= 50) return 'mid'
  return 'low'
}

function KeywordScoreGauge({ score, tier }) {
  const pct = Math.max(0, Math.min(100, Number(score || 0)))
  const r = 64
  const cx = 88
  const cy = 84
  const startX = cx - r
  const startY = cy
  const endX = cx + r
  const endY = cy
  const arcLen = Math.PI * r
  const dashOffset = arcLen * (1 - pct / 100)
  const color = kwScoreColor(pct)
  return h(
    'div',
    { className: 'gs-kw-gauge-wrap', 'data-overall-score': String(pct) },
    h(
      'svg',
      { className: 'gs-kw-gauge-svg', viewBox: '0 0 176 96', role: 'img', 'aria-label': `Keyword Score ${pct} de 100` },
      h('path', {
        d: `M ${startX} ${startY} A ${r} ${r} 0 0 1 ${endX} ${endY}`,
        fill: 'none',
        stroke: 'rgba(255,255,255,0.09)',
        strokeWidth: 11,
        strokeLinecap: 'round'
      }),
      h('path', {
        d: `M ${startX} ${startY} A ${r} ${r} 0 0 1 ${endX} ${endY}`,
        fill: 'none',
        stroke: color,
        strokeWidth: 11,
        strokeLinecap: 'round',
        strokeDasharray: arcLen.toFixed(1),
        strokeDashoffset: dashOffset.toFixed(1)
      })
    ),
    h('div', { className: 'gs-kw-gauge-num' }, String(pct)),
    h('div', { className: 'gs-kw-gauge-sub' }, 'Overall Score'),
    h('div', { className: 'gs-kw-gauge-tier', style: { color } }, String(tier || 'MEDIUM'))
  )
}

function KeywordVphChart({ series }) {
  const pts = Array.isArray(series) && series.length >= 2 ? series : []
  if (!pts.length) {
    return h('p', { className: 'gs-muted', style: { margin: 0, fontSize: '11px' } }, 'Sem pontos de VPH suficientes.')
  }
  const w = 290
  const hh = 74
  const padY = 8
  const vals = pts.map(p => Number(p.vph || 0))
  const maxV = Math.max(...vals, 1)
  const minV = Math.min(...vals, 0)
  const span = Math.max(maxV - minV, maxV * 0.25, 1)
  const coords = pts.map((p, idx) => {
    const x = (idx / Math.max(1, pts.length - 1)) * (w - 8) + 4
    const y = hh - padY - ((Number(p.vph || 0) - minV) / span) * (hh - padY * 2)
    return [x, y]
  })
  const lineD = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  const areaD = `${lineD} L ${coords[coords.length - 1][0].toFixed(1)} ${hh} L ${coords[0][0].toFixed(1)} ${hh} Z`
  const last = coords[coords.length - 1]
  return h(
    'div',
    null,
    h(
      'svg',
      { className: 'gs-kw-vph-svg', viewBox: `0 0 ${w} ${hh}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Gráfico VPH nos últimos 30 dias' },
      h(
        'defs',
        null,
        h(
          'linearGradient',
          { id: 'csKwVphGrad', x1: '0', y1: '0', x2: '0', y2: '1' },
          h('stop', { offset: '0%', stopColor: '#4a84fe', stopOpacity: '0.38' }),
          h('stop', { offset: '100%', stopColor: '#4a84fe', stopOpacity: '0.02' })
        )
      ),
      h('path', { d: areaD, fill: 'url(#csKwVphGrad)' }),
      h('path', { d: lineD, fill: 'none', stroke: '#4a84fe', strokeWidth: 2, strokeLinejoin: 'round' }),
      h('circle', { cx: last[0].toFixed(1), cy: last[1].toFixed(1), r: 3.4, fill: '#0e0f12', stroke: '#4a84fe', strokeWidth: 2 })
    ),
    h('div', { className: 'gs-kw-vph-axis' }, h('span', null, '1 Month Ago'), h('span', null, 'Today'))
  )
}

function KeywordCompanionTab({ activeMolde, onDispatchHermes, onOpenInThumbLab, initialQuery = '' }) {
  const [query, setQuery] = useState(initialQuery || '')
  useEffect(() => {
    if (initialQuery) setQuery(initialQuery)
  }, [initialQuery])
  const [region, setRegion] = useState('BR')
  const [lang, setLang] = useState('pt')
  const [formatMode, setFormatMode] = useState('all')
  const [analyzing, setAnalyzing] = useState(false)
  const [apiStale, setApiStale] = useState(false)
  const [restartingGw, setRestartingGw] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [snapshot, setSnapshot] = useState(null)
  const [signature, setSignature] = useState('')
  const [history, setHistory] = useState([])
  const [highlightRefId, setHighlightRefId] = useState('')
  const [copiedTitle, setCopiedTitle] = useState('')

  // Catálogo de IA + nível de thinking (Hermes)
  const [aiCatalog, setAiCatalog] = useState(null)
  const [catalogErr, setCatalogErr] = useState('')
  const [provider, setProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [manualModel, setManualModel] = useState('')
  const [thinking, setThinking] = useState('high')
  const [channelContext, setChannelContext] = useState(() =>
    activeMolde ? `Canal/Molde: ${activeMolde.name}${activeMolde.niche ? ` · Nicho: ${activeMolde.niche}` : ''}` : ''
  )
  const [draftsText, setDraftsText] = useState('')
  const [titleCount, setTitleCount] = useState(8)
  const [predicting, setPredicting] = useState(false)
  const [predElapsed, setPredElapsed] = useState(0)
  const [predError, setPredError] = useState('')
  const [prediction, setPrediction] = useState(null)
  const serpRef = useRef(null)
  const pollCancelRef = useRef(null)

  useEffect(() => () => {
    pollCancelRef.current?.()
  }, [])

  const loadBootstrap = useCallback(async () => {
    setCatalogErr('')
    try {
      const opts = await pluginCtx.rest('/keyword-companion/options')
      setApiStale(false)
      setAiCatalog(opts)
      const provs = opts?.providers || []
      const defProv = opts?.default_provider || provs[0]?.id || ''
      const defModels = provs.find(p => p.id === defProv)?.models || []
      const defModel = opts?.default_model || defModels[0] || ''
      setProvider(prev => prev || defProv)
      setSelectedModel(prev => prev || (defModels.includes(defModel) ? defModel : defModel ? KW_MANUAL : ''))
      if (defModel && !defModels.includes(defModel)) setManualModel(prev => prev || defModel)
    } catch (err) {
      const msg = String(err?.message || err)
      if (/404|not found/i.test(msg)) setApiStale(true)
      else setCatalogErr(msg)
    }
    try {
      const hRes = await pluginCtx.rest('/keyword-companion/history')
      if (Array.isArray(hRes?.items)) setHistory(hRes.items)
    } catch {
      /* histórico opcional */
    }
  }, [])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

  const handleRestartGateway = async () => {
    setRestartingGw(true)
    try {
      await host?.restartGateway?.()
      setApiStale(false)
      await loadBootstrap()
    } catch (err) {
      setErrorMsg(`Não foi possível reiniciar o Gateway: ${err?.message || err}`)
    } finally {
      setRestartingGw(false)
    }
  }

  const runAnalyze = async (overrideQuery) => {
    const targetQ = String(overrideQuery !== undefined ? overrideQuery : query).trim()
    if (!targetQ || analyzing) return
    if (overrideQuery !== undefined) setQuery(targetQ)
    pollCancelRef.current?.()
    pollCancelRef.current = null
    setPredicting(false)
    setPredElapsed(0)
    setAnalyzing(true)
    setErrorMsg('')
    setPredError('')
    setPrediction(null)
    setHighlightRefId('')
    try {
      const res = await pluginCtx.rest('/keyword-companion/analyze', {
        method: 'POST',
        body: { query: targetQ, region, lang, format_mode: formatMode, max_results: 15 }
      })
      setApiStale(false)
      setSnapshot(res)
      setSignature(res.snapshot_signature || '')
      try {
        const hRes = await pluginCtx.rest('/keyword-companion/history')
        if (Array.isArray(hRes?.items)) setHistory(hRes.items)
      } catch {
        /* ok */
      }
    } catch (err) {
      const msg = String(err?.message || err)
      if (/404|not found/i.test(msg)) setApiStale(true)
      else setErrorMsg(msg)
    } finally {
      setAnalyzing(false)
    }
  }

  const providers = aiCatalog?.providers || []
  const providerModels = providers.find(p => p.id === provider)?.models || []
  const resolvedModel = selectedModel === KW_MANUAL ? manualModel.trim() : selectedModel
  const thinkingOptions = useMemo(() => {
    if (provider === 'openai-codex' && aiCatalog?.codex_reasoning) {
      return Object.hasOwn(aiCatalog.codex_reasoning, resolvedModel)
        ? aiCatalog.codex_reasoning[resolvedModel]
        : ['low', 'medium', 'high', 'xhigh']
    }
    return aiCatalog?.thinking_levels || ['none', 'low', 'medium', 'high', 'xhigh', 'max']
  }, [aiCatalog, provider, resolvedModel])
  const effectiveThinking = thinkingOptions.includes(thinking) ? thinking : ''

  const runPredictTitles = async () => {
    if (!snapshot || !signature || !provider || !resolvedModel || predicting) return
    pollCancelRef.current?.()
    pollCancelRef.current = null
    setPredicting(true)
    setPredElapsed(0)
    setPredError('')
    try {
      const userDrafts = draftsText
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean)
        .slice(0, 6)
      const body = {
        provider,
        model: resolvedModel,
        reasoning_effort: effectiveThinking || null,
        snapshot,
        snapshot_signature: signature,
        channel_context: channelContext.trim(),
        user_drafts: userDrafts,
        count: Number(titleCount) || 8
      }
      const started = await pluginCtx.rest('/keyword-companion/predict-titles/jobs', {
        method: 'POST',
        body
      })
      const jobId = started?.job_id
      if (!jobId) throw new Error('O servidor não retornou o identificador da análise.')

      let cancelled = false
      let timerHandle = null
      pollCancelRef.current = () => {
        cancelled = true
        if (timerHandle) clearTimeout(timerHandle)
      }

      const schedulePoll = (delayMs) => {
        if (cancelled) return
        timerHandle = setTimeout(() => { void poll() }, delayMs)
      }

      const poll = async () => {
        if (cancelled) return
        try {
          const stJob = await pluginCtx.rest(`/keyword-companion/predict-titles/jobs/${encodeURIComponent(jobId)}`)
          if (cancelled) return
          if (typeof stJob?.elapsed_sec === 'number') setPredElapsed(Math.round(stJob.elapsed_sec))
          if (stJob?.status === 'done' && stJob?.prediction) {
            setPrediction({
              prediction: stJob.prediction,
              provider: stJob.provider || provider,
              model: stJob.model || resolvedModel,
              reasoning_effort: stJob.reasoning_effort ?? (effectiveThinking || null),
              reasoning_applied: Boolean(stJob.reasoning_applied)
            })
            setPredicting(false)
            pollCancelRef.current = null
            try {
              const hRes = await pluginCtx.rest('/keyword-companion/history')
              if (Array.isArray(hRes?.items)) setHistory(hRes.items)
            } catch {
              /* ok */
            }
            return
          }
          if (stJob?.status === 'error') {
            setPredError(stJob.error || 'O modelo falhou ao ranquear os títulos.')
            setPredicting(false)
            pollCancelRef.current = null
            return
          }
          schedulePoll(1500)
        } catch (pollErr) {
          if (cancelled) return
          setPredError(String(pollErr?.message || pollErr))
          setPredicting(false)
          pollCancelRef.current = null
        }
      }

      schedulePoll(900)
    } catch (err) {
      const msg = String(err?.message || err)
      if (/404|not found/i.test(msg)) {
        setApiStale(true)
        setPredError('Reinicie o Gateway do Hermes (clique em "Atualizar Gateway agora" no topo) para ativar o modo assíncrono sem timeout de 30s.')
      } else {
        setPredError(msg)
      }
      setPredicting(false)
    }
  }

  const copyText = (txt) => {
    try {
      writeClipboardText?.(txt)
    } catch {
      navigator.clipboard?.writeText?.(txt)
    }
    setCopiedTitle(txt)
    setTimeout(() => setCopiedTitle(cur => (cur === txt ? '' : cur)), 1600)
  }

  const jumpToCitation = (sourceId) => {
    if (/^V\d+$/i.test(String(sourceId || ''))) {
      setHighlightRefId(String(sourceId).toUpperCase())
      serpRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }
  }

  const ks = snapshot?.keyword_score || null
  const st = snapshot?.search_term_statistics || null
  const vph = snapshot?.vph_over_time || null
  const ti = snapshot?.title_intelligence || null
  const videos = snapshot?.videos || []
  const acList = snapshot?.autocomplete || []
  const predData = prediction?.prediction || null
  const winner = predData?.ranked_titles?.[0] || null

  return h(
    'div',
    { className: 'gs-kw-root' },
    apiStale
      ? h(
          'div',
          { className: 'gs-gap-banner', role: 'alert' },
          h('span', null, 'O Gateway do Hermes ainda não carregou o módulo Keyword & Títulos. Reinicie o Gateway para ativar os novos endpoints.'),
          h(
            'button',
            { type: 'button', className: 'gs-btn gs-btn-primary gs-btn-sm', disabled: restartingGw, onClick: () => void handleRestartGateway() },
            restartingGw ? 'Atualizando Gateway…' : 'Atualizar Gateway agora'
          )
        )
      : null,

    // Barra de pesquisa da Keyword
    h(
      'form',
      {
        className: 'gs-kw-searchbar',
        onSubmit: e => {
          e.preventDefault()
          void runAnalyze()
        }
      },
      h('input', {
        type: 'text',
        className: 'gs-input',
        'aria-label': 'Palavra-chave para analisar no YouTube',
        placeholder: 'Pesquise uma palavra-chave do YouTube',
        value: query,
        onChange: e => setQuery(e.target.value),
        disabled: analyzing
      }),
      h(
        'select',
        {
          className: 'gs-select',
          'aria-label': 'Região da busca',
          value: region,
          onChange: e => {
            const nextReg = e.target.value
            setRegion(nextReg)
            if (nextReg === 'US') setLang('en')
            else if (nextReg === 'ES') setLang('es')
            else setLang('pt')
          }
        },
        h('option', { value: 'BR' }, 'Brasil (BR)'),
        h('option', { value: 'US' }, 'EUA (US)'),
        h('option', { value: 'PT' }, 'Portugal (PT)'),
        h('option', { value: 'ES' }, 'Espanha (ES)'),
        h('option', { value: 'GLOBAL' }, 'Global')
      ),
      h(
        'select',
        {
          className: 'gs-select',
          'aria-label': 'Formato dos vídeos',
          value: formatMode,
          onChange: e => setFormatMode(e.target.value)
        },
        h('option', { value: 'all' }, 'Todos os formatos'),
        h('option', { value: 'longos' }, 'Vídeos Longos'),
        h('option', { value: 'shorts' }, 'Shorts')
      ),
      h(
        'button',
        { type: 'submit', className: 'gs-white-cta', disabled: analyzing || !query.trim() },
        analyzing ? 'Analisando YouTube…' : 'Analisar Keyword'
      ),
      history.length > 0
        ? h(
            'select',
            {
              className: 'gs-select',
              'aria-label': 'Histórico de pesquisas de keyword',
              style: { maxWidth: '185px' },
              value: snapshot?.scan_id || '',
              onChange: e => {
                const found = history.find(x => x.scan_id === e.target.value)
                if (found?.snapshot) {
                  setQuery(found.query || '')
                  setSnapshot(found.snapshot)
                  setSignature(found.snapshot_signature || '')
                  setPrediction(found.prediction ? { ...found.prediction, prediction: found.prediction.result } : null)
                }
              }
            },
            h('option', { value: '' }, `Histórico (${history.length})`),
            history.map(item =>
              h('option', { key: item.scan_id, value: item.scan_id }, `${item.query} · ${item.overall_score}/100`)
            )
          )
        : null
    ),

    errorMsg ? h('div', { className: 'gs-gap-box gs-gap-box-warn', role: 'alert' }, errorMsg) : null,

    !snapshot
      ? h(
          'div',
          { className: 'gs-card', style: { padding: '26px 18px', alignItems: 'center', textAlign: 'center', gap: '8px' } },
          h('strong', { style: { fontSize: '14px' } }, 'Search Companion + Previsor de Melhor Título (sem extensão)'),
          h(
            'p',
            { className: 'gs-muted', style: { margin: 0, maxWidth: '560px' } },
            'Digite qualquer palavra-chave acima para puxar Score (0–100), Volume, Competição, VPH nos últimos 30 dias, Estatísticas reais do Top 15 da SERP e rodar a IA no modelo e nível de thinking escolhidos para ranquear os melhores títulos de 100 a 0 com embasamento rastreável.'
          )
        )
      : h(
          'div',
          { className: 'gs-kw-workbench' },

          // ── COLUNA ESQUERDA: Search Companion (estilo vidIQ) ────────────────
          h(
            'aside',
            { className: 'gs-kw-companion', 'aria-label': 'Search Companion da palavra-chave' },
            h(
              'div',
              { className: 'gs-kw-comp-head' },
              h('span', { className: 'gs-kw-comp-brand' }, h('span', { className: 'gs-kw-comp-badge' }, 'IQ'), 'Search Companion'),
              h(
                'span',
                { className: 'gs-badge' },
                snapshot.data_sources?.serp === 'youtube_api_v3' ? 'YouTube API v3' : 'YouTube SERP'
              )
            ),

            // 1. Keyword Score
            h(
              'div',
              { className: 'gs-kw-block' },
              h('div', { className: 'gs-kw-block-title' }, h('span', null, 'Keyword Score'), h('span', { className: 'gs-dim' }, `${st?.sample_size || 0} vídeos`)),
              h(KeywordScoreGauge, { score: ks?.overall_score, tier: ks?.overall_tier }),
              h(
                'div',
                { className: 'gs-kw-meter' },
                h(
                  'div',
                  { className: 'gs-kw-meter-row' },
                  h('span', { className: 'gs-kw-meter-lbl' }, 'Volume'),
                  h('span', { className: 'gs-kw-meter-val', style: { color: kwScoreColor(ks?.volume_score) } }, `${ks?.volume_label || '—'} (${ks?.volume_score ?? 0})`)
                ),
                h(
                  'div',
                  { className: 'gs-kw-meter-track' },
                  h('div', { className: 'gs-kw-meter-fill', style: { width: `${ks?.volume_score || 0}%`, background: kwScoreColor(ks?.volume_score) } })
                )
              ),
              h(
                'div',
                { className: 'gs-kw-meter' },
                h(
                  'div',
                  { className: 'gs-kw-meter-row' },
                  h('span', { className: 'gs-kw-meter-lbl' }, 'Competition'),
                  h('span', { className: 'gs-kw-meter-val', style: { color: kwScoreColor(ks?.competition_score, true) } }, `${ks?.competition_label || '—'} (${ks?.competition_score ?? 0})`)
                ),
                h(
                  'div',
                  { className: 'gs-kw-meter-track' },
                  h('div', { className: 'gs-kw-meter-fill', style: { width: `${ks?.competition_score || 0}%`, background: kwScoreColor(ks?.competition_score, true) } })
                )
              )
            ),

            // 2. VPH over time
            h(
              'div',
              { className: 'gs-kw-block' },
              h(
                'div',
                { className: 'gs-kw-block-title' },
                h('span', null, 'VPH over time'),
                h('span', { className: 'gs-mono gs-muted' }, `${kwFmtCompact(vph?.total_vph)} VPH`)
              ),
              h(KeywordVphChart, { series: vph?.series || [] }),
              h(
                'div',
                { className: 'gs-dim', style: { fontSize: '10.5px', display: 'flex', justifyContent: 'space-between' } },
                h('span', null, `Pico: ${kwFmtCompact(vph?.peak_vph)}/h · Média: ${kwFmtCompact(vph?.avg_vph)}/h`),
                h('span', null, vph?.source === 'google_trends_youtube' ? 'Trends YT' : 'Velocidade SERP')
              )
            ),

            // 3. Search Term Statistics
            h(
              'div',
              { className: 'gs-kw-block' },
              h('div', { className: 'gs-kw-block-title' }, h('span', null, 'Search Term Statistics')),
              h(
                'div',
                { className: 'gs-kw-statbox' },
                h('div', { className: 'gs-kw-term-line' }, 'SEARCH TERM: ', h('strong', null, `"${st?.search_term || snapshot.query}"`)),
                h(
                  'div',
                  { className: 'gs-kw-stat-grid' },
                  h(
                    'div',
                    { className: 'gs-kw-stat-item' },
                    h('span', { className: 'gs-kw-stat-ico' }, h(Codicon, { name: 'eye', size: '0.8rem' })),
                    h('div', null, h('div', { className: 'gs-kw-stat-k' }, 'Highest Views'), h('div', { className: 'gs-kw-stat-v' }, kwFmtCompact(st?.highest_views)))
                  ),
                  h(
                    'div',
                    { className: 'gs-kw-stat-item' },
                    h('span', { className: 'gs-kw-stat-ico' }, h(Codicon, { name: 'graph-line', size: '0.8rem' })),
                    h('div', null, h('div', { className: 'gs-kw-stat-k' }, 'Avg Views'), h('div', { className: 'gs-kw-stat-v' }, kwFmtCompact(st?.avg_views)))
                  ),
                  h(
                    'div',
                    { className: 'gs-kw-stat-item' },
                    h('span', { className: 'gs-kw-stat-ico' }, h(Codicon, { name: 'organization', size: '0.8rem' })),
                    h('div', null, h('div', { className: 'gs-kw-stat-k' }, 'Avg Subscribers'), h('div', { className: 'gs-kw-stat-v' }, kwFmtCompact(st?.avg_subscribers)))
                  ),
                  h(
                    'div',
                    { className: 'gs-kw-stat-item' },
                    h('span', { className: 'gs-kw-stat-ico' }, h(Codicon, { name: 'history', size: '0.8rem' })),
                    h('div', null, h('div', { className: 'gs-kw-stat-k' }, 'Avg Age'), h('div', { className: 'gs-kw-stat-v' }, st?.avg_age_label || '—'))
                  )
                ),
                h(
                  'div',
                  { className: 'gs-kw-ratio-grid' },
                  h('div', { className: 'gs-kw-ratio-row' }, h('span', null, 'In Title'), h('strong', null, `${st?.in_title_count ?? 0}/${st?.sample_size ?? 0}`)),
                  h('div', { className: 'gs-kw-ratio-row' }, h('span', null, 'In Desc'), h('strong', null, `${st?.in_desc_count ?? 0}/${st?.sample_size ?? 0}`)),
                  h('div', { className: 'gs-kw-ratio-row' }, h('span', null, 'Last 7 Days'), h('strong', null, `${st?.last_7_days_count ?? 0}/${st?.sample_size ?? 0}`)),
                  h('div', { className: 'gs-kw-ratio-row' }, h('span', null, 'Captions'), h('strong', null, `${st?.captions_count ?? 0}/${st?.sample_size ?? 0}`))
                )
              )
            ),

            // 4. Autocomplete & Lacunas
            acList.length > 0
              ? h(
                  'div',
                  { className: 'gs-kw-block' },
                  h(
                    'div',
                    { className: 'gs-kw-block-title' },
                    h('span', null, 'Autocomplete YouTube'),
                    h('span', { className: 'gs-badge gs-badge-green' }, `${ti?.uncovered_autocomplete?.length || 0} lacunas`)
                  ),
                  h(
                    'div',
                    { className: 'gs-kw-ac-list' },
                    acList.slice(0, 14).map(ac =>
                      h(
                        'button',
                        {
                          key: ac.ref_id,
                          type: 'button',
                          className: 'gs-kw-ac-pill',
                          'data-gap': String(Boolean(ac.uncovered)),
                          title: ac.uncovered ? 'Lacuna: 0 vídeos do Top 15 usam este ângulo no título. Clique para analisar.' : 'Clique para analisar esta sub-busca',
                          onClick: () => void runAnalyze(ac.term)
                        },
                        h('span', { className: 'gs-mono', style: { opacity: 0.7, fontSize: '9.5px' } }, ac.ref_id),
                        ac.term
                      )
                    )
                  )
                )
              : null
          ),

          // ── COLUNA DIREITA: Previsor de Melhor Título (IA) + Evidências ─────
          h(
            'div',
            { className: 'gs-kw-right' },

            // Painel do Modelo de IA + Thinking Level
            h(
              'section',
              { className: 'gs-kw-panel', 'aria-label': 'Previsor de Melhor Título com IA' },
              h(
                'div',
                { className: 'gs-sec-head' },
                h(
                  'div',
                  null,
                  h('h2', { className: 'gs-sec-title', style: { fontSize: '14.5px' } }, 'Previsor de Melhor Título (Ranking 100 → 0)'),
                  h('p', { className: 'gs-sec-sub', style: { margin: '2px 0 0' } }, 'Cruza SERP Top 15 + VPH/Outliers + YouTube Autocomplete + Trends e envia ao modelo do Hermes para ranquear com embasamento real.')
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gs-white-cta',
                    disabled: predicting || !provider || !resolvedModel || !signature,
                    onClick: () => void runPredictTitles()
                  },
                  predicting
                    ? `Pensando${effectiveThinking ? ` (${KW_EFFORT_LABELS[effectiveThinking] || effectiveThinking})` : ''}… ${predElapsed}s`
                    : '✦ Prever & Ranquear Títulos (100→0)'
                )
              ),
              catalogErr ? h('p', { className: 'gs-lab-err', role: 'alert', style: { margin: 0 } }, catalogErr) : null,
              h(
                'div',
                { className: 'gs-kw-ai-grid' },
                h(
                  'label',
                  null,
                  h('span', { className: 'gs-label' }, 'Provedor de IA (Hermes)'),
                  h(
                    'select',
                    {
                      className: 'gs-select',
                      'aria-label': 'Provedor de IA para prever títulos',
                      value: provider,
                      disabled: predicting || !providers.length,
                      onChange: e => {
                        const nextP = e.target.value
                        setProvider(nextP)
                        const list = providers.find(p => p.id === nextP)?.models || []
                        setSelectedModel(list[0] || KW_MANUAL)
                        setManualModel('')
                      }
                    },
                    providers.length
                      ? providers.map(p => h('option', { key: p.id, value: p.id }, p.id))
                      : h('option', { value: '' }, 'Nenhum provedor configurado')
                  )
                ),
                h(
                  'label',
                  null,
                  h('span', { className: 'gs-label' }, 'Modelo'),
                  h(
                    'select',
                    {
                      className: 'gs-select',
                      'aria-label': 'Modelo de IA para prever títulos',
                      value: selectedModel,
                      disabled: predicting || !provider,
                      onChange: e => setSelectedModel(e.target.value)
                    },
                    providerModels.map(m => h('option', { key: m, value: m }, m)),
                    h('option', { value: KW_MANUAL }, 'Informar outro ID…')
                  )
                ),
                h(
                  'label',
                  null,
                  h('span', { className: 'gs-label' }, 'Nível de Thinking'),
                  h(
                    'select',
                    {
                      className: 'gs-select',
                      'aria-label': 'Nível de thinking do modelo',
                      value: effectiveThinking,
                      disabled: predicting,
                      onChange: e => setThinking(e.target.value)
                    },
                    h('option', { value: '' }, 'Padrão do modelo'),
                    thinkingOptions.map(lv => h('option', { key: lv, value: lv }, KW_EFFORT_LABELS[lv] || lv))
                  )
                )
              ),
              selectedModel === KW_MANUAL
                ? h(
                    'label',
                    null,
                    h('span', { className: 'gs-label' }, 'ID exato do modelo'),
                    h('input', {
                      type: 'text',
                      className: 'gs-input',
                      placeholder: 'Ex.: google/gemini-2.5-pro ou gpt-5',
                      value: manualModel,
                      onChange: e => setManualModel(e.target.value)
                    })
                  )
                : null,
              h(
                'div',
                { className: 'gs-form-grid' },
                h(
                  'label',
                  null,
                  h('span', { className: 'gs-label' }, 'Contexto / Tom do Canal (opcional)'),
                  h('input', {
                    type: 'text',
                    className: 'gs-input',
                    placeholder: 'Descreva o público, o formato e a abordagem do canal',
                    value: channelContext,
                    onChange: e => setChannelContext(e.target.value),
                    disabled: predicting
                  })
                ),
                h(
                  'label',
                  null,
                  h('span', { className: 'gs-label' }, 'Quantidade de títulos no ranking'),
                  h(
                    'select',
                    {
                      className: 'gs-select',
                      value: String(titleCount),
                      onChange: e => setTitleCount(Number(e.target.value)),
                      disabled: predicting
                    },
                    h('option', { value: '6' }, '6 títulos (100 → 0)'),
                    h('option', { value: '8' }, '8 títulos (100 → 0)'),
                    h('option', { value: '10' }, '10 títulos (100 → 0)')
                  )
                )
              ),
              h(
                'label',
                null,
                h('span', { className: 'gs-label' }, 'Seus rascunhos de título para testar no mesmo ranking (opcional, 1 por linha)'),
                h('textarea', {
                  className: 'gs-textarea',
                  style: { minHeight: '48px' },
                  placeholder: 'Cole 1 ou mais títulos que você pensou para a IA dar nota de 0 a 100 e comparar com as novas propostas…',
                  value: draftsText,
                  onChange: e => setDraftsText(e.target.value),
                  disabled: predicting
                })
              ),
              predError ? h('div', { className: 'gs-gap-box gs-gap-box-warn', role: 'alert' }, predError) : null
            ),

            // Resultado da IA: Campeão #1 + Ranking 100 -> 0 com Embasamento
            predData && winner
              ? h(
                  'section',
                  { className: 'gs-kw-panel', 'aria-label': 'Ranking previsto de títulos pela IA' },
                  h(
                    'div',
                    { className: 'gs-sec-head' },
                    h('h2', { className: 'gs-sec-title', style: { fontSize: '14.5px' } }, 'Veredito & Ranking de Títulos (100 → 0)'),
                    h(
                      'div',
                      { className: 'gs-row' },
                      h('span', { className: 'gs-badge gs-badge-blue' }, `${prediction.provider} · ${prediction.model}`),
                      prediction.reasoning_effort
                        ? h('span', { className: 'gs-badge' }, `Thinking: ${KW_EFFORT_LABELS[prediction.reasoning_effort] || prediction.reasoning_effort}`)
                        : null
                    )
                  ),

                  // Card Campeão #1
                  h(
                    'div',
                    { className: 'gs-kw-winner', 'data-winner-title': winner.title },
                    h(
                      'div',
                      { className: 'gs-kw-winner-top' },
                      h(
                        'div',
                        { style: { flex: 1, minWidth: 0 } },
                        h('div', { className: 'gs-gap-hero-eyebrow' }, `#1 MELHOR TÍTULO PREVISTO · ${winner.angle_formula}`),
                        h('h3', { style: { margin: 0, fontSize: '16px', fontWeight: 780, lineHeight: 1.3 } }, winner.title),
                        h(
                          'div',
                          { className: 'gs-row', style: { marginTop: '6px' } },
                          h('span', { className: 'gs-badge' }, `${winner.char_count || winner.title.length} chars`),
                          h('span', { className: winner.origin === 'user_draft' ? 'gs-badge gs-badge-amber' : 'gs-badge gs-badge-green' }, winner.origin === 'user_draft' ? 'Seu Rascunho' : 'Gerado pela IA'),
                          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => copyText(winner.title) }, copiedTitle === winner.title ? '✓ Copiado' : 'Copiar título'),
                          onOpenInThumbLab
                            ? h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => onOpenInThumbLab(snapshot.query) }, 'Testar no Thumb Lab')
                            : null,
                          onDispatchHermes
                            ? h('button', {
                                type: 'button',
                                className: 'gs-btn gs-btn-sm gs-btn-accent-soft',
                                onClick: () => onDispatchHermes(`Use este título campeão (${winner.score}/100) da keyword "${snapshot.query}": "${winner.title}". Justificativa: ${predData.winner_summary}`)
                              }, 'Enviar pro Hermes')
                            : null
                        )
                      ),
                      h(
                        'div',
                        { className: 'gs-kw-score-badge', 'data-tier': kwScoreTierKey(winner.score) },
                        h('strong', null, String(winner.score)),
                        h('span', null, '/ 100')
                      )
                    ),
                    h(
                      'div',
                      { className: 'gs-nf-why-box' },
                      h('div', null, h('strong', null, 'Por que este é o melhor título: '), predData.winner_summary),
                      h('div', null, h('strong', null, 'Por que escolher este e não os outros: '), predData.winner_vs_others),
                      h('div', null, h('strong', null, 'Cruzamento de fontes do YouTube: '), predData.data_cross_summary)
                    )
                  ),

                  // Lista completa 100 -> 0
                  h(
                    'div',
                    { className: 'gs-kw-rank-list' },
                    predData.ranked_titles.map(item =>
                      h(
                        'article',
                        { key: `${item.rank}-${item.title}`, className: 'gs-kw-rank-card', 'data-rank': String(item.rank) },
                        h(
                          'div',
                          { className: 'gs-kw-winner-top' },
                          h(
                            'div',
                            { style: { flex: 1, minWidth: 0 } },
                            h(
                              'div',
                              { className: 'gs-row', style: { marginBottom: '4px' } },
                              h('span', { className: 'gs-badge' }, `#${item.rank}`),
                              h('span', { className: item.origin === 'user_draft' ? 'gs-badge gs-badge-amber' : 'gs-badge gs-badge-blue' }, item.origin === 'user_draft' ? 'Seu Rascunho' : 'IA'),
                              h('span', { className: 'gs-badge' }, item.angle_formula),
                              h('span', { className: 'gs-dim', style: { fontSize: '10.5px' } }, `${item.char_count || item.title.length} chars`)
                            ),
                            h('strong', { style: { fontSize: '13.5px', display: 'block', lineHeight: 1.3 } }, item.title)
                          ),
                          h(
                            'div',
                            { className: 'gs-row' },
                            h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => copyText(item.title) }, copiedTitle === item.title ? '✓' : 'Copiar'),
                            h(
                              'div',
                              { className: 'gs-kw-score-badge', 'data-tier': kwScoreTierKey(item.score), style: { minWidth: '46px', height: '40px' } },
                              h('strong', { style: { fontSize: '16px' } }, String(item.score)),
                              h('span', null, '/100')
                            )
                          )
                        ),
                        // Sub-scores
                        item.subscores
                          ? h(
                              'div',
                              { className: 'gs-kw-subscores' },
                              [
                                ['CTR / Curiosidade', item.subscores.ctr_curiosity],
                                ['Demanda', item.subscores.search_demand],
                                ['Brecha SERP', item.subscores.competition_gap],
                                ['Tensão', item.subscores.emotional_tension],
                                ['Clareza Mobile', item.subscores.mobile_clarity]
                              ].map(([lbl, val]) =>
                                h(
                                  'div',
                                  { key: lbl, className: 'gs-kw-sub-cell' },
                                  h('div', { className: 'gs-kw-sub-cell-top' }, h('span', null, lbl), h('strong', null, String(val))),
                                  h(
                                    'div',
                                    { className: 'gs-gap-sub-track' },
                                    h('div', { className: 'gs-gap-sub-fill', style: { width: `${val}%`, background: kwScoreColor(val) } })
                                  )
                                )
                              )
                            )
                          : null,
                        h('div', { style: { fontSize: '11.5px', color: 'var(--gs-text-2)' } }, h('strong', { style: { color: 'var(--gs-text)' } }, 'Por que funciona: '), item.why_best),
                        item.why_not_higher
                          ? h('div', { style: { fontSize: '11px', color: 'var(--gs-text-3)' } }, h('strong', { style: { color: 'var(--gs-text-2)' } }, item.rank === 1 ? 'Condição nos 30s / Risco: ' : 'Por que não ficou em #1: '), item.why_not_higher)
                          : null,
                        // Embasamento rastreável
                        Array.isArray(item.evidence_citations) && item.evidence_citations.length
                          ? h(
                              'div',
                              { className: 'gs-kw-cite-list' },
                              item.evidence_citations.map((c, idx) =>
                                h(
                                  'div',
                                  { key: `${c.source_id}-${idx}`, className: 'gs-kw-cite-row' },
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'gs-kw-cite-id',
                                      title: 'Destacar fonte na tabela de evidências abaixo',
                                      onClick: () => jumpToCitation(c.source_id)
                                    },
                                    c.source_id
                                  ),
                                  h(
                                    'div',
                                    null,
                                    h('strong', { style: { color: 'var(--gs-text)' } }, c.source_label),
                                    ' · ',
                                    h('span', { className: 'gs-mono', style: { color: 'var(--gs-info)' } }, c.data_point),
                                    h('div', { className: 'gs-muted', style: { marginTop: '2px' } }, c.insight)
                                  )
                                )
                              )
                            )
                          : null
                      )
                    )
                  ),

                  Array.isArray(predData.cliches_to_avoid) && predData.cliches_to_avoid.length
                    ? h(
                        'div',
                        { className: 'gs-gap-box gs-gap-box-warn' },
                        h('span', { className: 'gs-gap-box-title' }, 'Clichês saturados na SERP (evite)'),
                        h(
                          'div',
                          { className: 'gs-row' },
                          predData.cliches_to_avoid.map((c, i) => h('span', { key: i, className: 'gs-badge gs-badge-rose' }, c))
                        )
                      )
                    : null
                )
              : null,

            // Padrões estatísticos + Tabela de Evidências SERP [V1..V15]
            h(
              'section',
              { ref: serpRef, className: 'gs-kw-panel', 'aria-label': 'Evidências reais da SERP do YouTube' },
              h(
                'div',
                { className: 'gs-sec-head' },
                h(
                  'div',
                  null,
                  h('h2', { className: 'gs-sec-title', style: { fontSize: '14px' } }, `Evidências Reais da SERP (${videos.length} vídeos)`),
                  h('p', { className: 'gs-sec-sub', style: { margin: '2px 0 0' } }, `Tamanho médio dos títulos: ${ti?.char_length_avg || 0} chars · Top 5 VPH: ${ti?.top_vph_char_length_avg || 0} chars`)
                )
              ),
              Array.isArray(ti?.patterns) && ti.patterns.length > 0
                ? h(
                    'div',
                    { className: 'gs-row' },
                    ti.patterns.slice(0, 5).map(p =>
                      h(
                        'span',
                        { key: p.id, className: 'gs-badge', title: `${p.count} vídeos (${p.share_pct}%) · Média ${kwFmtCompact(p.avg_views)} views` },
                        `${p.label}: ${kwFmtCompact(p.avg_vph)} VPH (${p.count}/${videos.length})`
                      )
                    )
                  )
                : null,
              h(
                'div',
                { className: 'gs-nf-table-wrap' },
                h(
                  'table',
                  { className: 'gs-nf-table' },
                  h(
                    'thead',
                    null,
                    h(
                      'tr',
                      null,
                      h('th', null, 'ID'),
                      h('th', null, 'Título & Canal'),
                      h('th', null, 'Views'),
                      h('th', null, 'VPH'),
                      h('th', null, 'Inscritos'),
                      h('th', null, 'V/Subs'),
                      h('th', null, 'Idade')
                    )
                  ),
                  h(
                    'tbody',
                    null,
                    videos.map(v =>
                      h(
                        'tr',
                        {
                          key: v.video_id || v.ref_id,
                          className: 'gs-kw-serp-row',
                          'data-ref-id': v.ref_id,
                          'data-highlight': String(highlightRefId === v.ref_id)
                        },
                        h('td', { className: 'gs-mono' }, h('strong', null, v.ref_id)),
                        h(
                          'td',
                          null,
                          h('div', { style: { fontWeight: 620, color: 'var(--gs-text)', lineHeight: 1.3 } }, v.title),
                          h(
                            'div',
                            { className: 'gs-dim', style: { fontSize: '10.5px', marginTop: '2px' } },
                            `${v.channel || 'Canal'}${v.in_title ? ' · No título' : ''}${v.is_last_7_days ? ' · Últimos 7d' : ''}`
                          )
                        ),
                        h('td', { className: 'gs-mono' }, kwFmtCompact(v.views)),
                        h('td', { className: 'gs-mono' }, kwFmtCompact(v.vph)),
                        h('td', { className: 'gs-mono' }, v.subscribers ? kwFmtCompact(v.subscribers) : '—'),
                        h(
                          'td',
                          { className: v.views_per_sub >= 2 ? 'gs-nf-winner-cell gs-mono' : 'gs-mono' },
                          v.views_per_sub ? `${v.views_per_sub}x` : '—'
                        ),
                        h('td', { className: 'gs-mono' }, v.age_label || '—')
                      )
                    )
                  )
                )
              )
            )
          )
        )
  )
}
// === Keyword Companion: fim ===

// === Outliers & Gap BR/US: início ===
const OG_MANUAL = '__manual__'
const OG_THINKING_LABELS = {
  none: 'Sem thinking (mais rápido)',
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto (recomendado)',
  xhigh: 'Muito alto',
  max: 'Máximo'
}

function ogFmtCompact(n) {
  const v = Number(n || 0)
  if (!Number.isFinite(v) || v <= 0) return '0'
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace('.', ',').replace(',0', '')} mi`
  if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 100_000 ? 0 : 1).replace('.', ',').replace(',0', '')} mil`
  return String(Math.round(v))
}

function ogFmtMult(x) {
  const v = Number(x || 0)
  if (!Number.isFinite(v) || v <= 0) return '—'
  if (v >= 100) return `${Math.round(v)}x`
  return `${v.toFixed(1).replace('.', ',').replace(',0', '')}x`
}

function OutlierGapTab({
  activeMolde,
  onDispatchHermes,
  onOpenInGap,
  onOpenInKeyword,
  onOpenInThumbLab
}) {
  const [query, setQuery] = useState('')
  const [queryEn, setQueryEn] = useState('')
  const [includeUs, setIncludeUs] = useState(true)
  const [formatMode, setFormatMode] = useState('longos')
  const [timeframeDays, setTimeframeDays] = useState(180)
  const [minMultiplier, setMinMultiplier] = useState(2.0)

  const [options, setOptions] = useState(null)
  const [apiStale, setApiStale] = useState(false)
  const [restartingGw, setRestartingGw] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState({ phase: '', detail: '', pct: 0, elapsed: 0 })
  const [errorMsg, setErrorMsg] = useState('')
  const [snapshot, setSnapshot] = useState(null)
  const [signature, setSignature] = useState('')
  const [history, setHistory] = useState([])
  const [viewMode, setViewMode] = useState('gaps')
  const [expandedEvidence, setExpandedEvidence] = useState({})
  const [copiedTitle, setCopiedTitle] = useState('')

  // Curadoria IA (provedor + modelo + thinking pinado do Hermes)
  const [provider, setProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [manualModel, setManualModel] = useState('')
  const [thinking, setThinking] = useState('high')
  const [channelContext, setChannelContext] = useState(() =>
    activeMolde ? `Canal/Molde: ${activeMolde.name}${activeMolde.niche ? ` · Nicho: ${activeMolde.niche}` : ''}` : ''
  )
  const [curating, setCurating] = useState(false)
  const [curElapsed, setCurElapsed] = useState(0)
  const [curError, setCurError] = useState('')
  const [curation, setCuration] = useState(null)

  const scanPollCancelRef = useRef(null)
  const curPollCancelRef = useRef(null)

  useEffect(() => () => {
    scanPollCancelRef.current?.()
    curPollCancelRef.current?.()
  }, [])

  const loadBootstrap = useCallback(async () => {
    try {
      const opts = await pluginCtx.rest('/outlier-gap/options')
      setApiStale(false)
      setOptions(opts)
      const provs = opts?.providers || []
      const defProv = opts?.default_provider || provs[0]?.id || ''
      const defModels = provs.find(p => p.id === defProv)?.models || []
      const defModel = opts?.default_model || defModels[0] || ''
      setProvider(prev => prev || defProv)
      setSelectedModel(prev => prev || (defModels.includes(defModel) ? defModel : defModel ? OG_MANUAL : ''))
      if (defModel && !defModels.includes(defModel)) setManualModel(prev => prev || defModel)
    } catch (err) {
      const msg = String(err?.message || err)
      if (/404|not found/i.test(msg)) setApiStale(true)
      else setErrorMsg(msg)
    }
    try {
      const hRes = await pluginCtx.rest('/outlier-gap/history')
      if (Array.isArray(hRes?.items)) setHistory(hRes.items)
    } catch {
      /* histórico opcional */
    }
  }, [])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

  const handleRestartGateway = async () => {
    setRestartingGw(true)
    try {
      await host?.restartGateway?.()
      setApiStale(false)
      await loadBootstrap()
    } catch (err) {
      setErrorMsg(`Não foi possível reiniciar o Gateway: ${err?.message || err}`)
    } finally {
      setRestartingGw(false)
    }
  }

  const refreshHistory = async () => {
    try {
      const hRes = await pluginCtx.rest('/outlier-gap/history')
      if (Array.isArray(hRes?.items)) setHistory(hRes.items)
    } catch {
      /* ok */
    }
  }

  const runScan = async (overridePt, overrideEn) => {
    const targetQ = String(overridePt !== undefined ? overridePt : query).trim()
    const targetEn = String(overrideEn !== undefined ? overrideEn : queryEn).trim()
    if (!targetQ || scanning) return
    if (overridePt !== undefined) setQuery(targetQ)
    if (overrideEn !== undefined) setQueryEn(targetEn)
    scanPollCancelRef.current?.()
    curPollCancelRef.current?.()
    setCurating(false)
    setCuration(null)
    setCurError('')
    setErrorMsg('')
    setScanning(true)
    setScanProgress({ phase: 'Iniciando busca de outliers (BR + US)…', detail: targetQ, pct: 6, elapsed: 0 })

    try {
      const started = await pluginCtx.rest('/outlier-gap/scan/jobs', {
        method: 'POST',
        body: {
          query: targetQ,
          query_en: targetEn,
          include_us: includeUs,
          format_mode: formatMode,
          timeframe_days: Number(timeframeDays) || 0,
          min_multiplier: Number(minMultiplier) || 2.0,
          max_gap_checks: 8
        }
      })
      setApiStale(false)
      const jobId = started?.job_id
      if (!jobId) throw new Error('O servidor não retornou o identificador da busca.')

      let cancelled = false
      let timerHandle = null
      scanPollCancelRef.current = () => {
        cancelled = true
        if (timerHandle) {
          if (typeof timerHandle === 'function') timerHandle()
          else clearTimeout(timerHandle)
        }
      }

      const poll = async () => {
        if (cancelled) return
        try {
          const st = await pluginCtx.rest(`/outlier-gap/scan/jobs/${encodeURIComponent(jobId)}`)
          if (cancelled) return
          setScanProgress({
            phase: st?.phase || 'Analisando YouTube BR e US…',
            detail: st?.detail || '',
            pct: Number(st?.progress_pct || 15),
            elapsed: Number(st?.elapsed_sec || 0)
          })
          if (st?.status === 'done' && st?.result) {
            setSnapshot(st.result)
            setSignature(st.result.snapshot_signature || '')
            setViewMode('gaps')
            setScanning(false)
            scanPollCancelRef.current = null
            void refreshHistory()
            return
          }
          if (st?.status === 'error') {
            setErrorMsg(st?.error || 'A busca de outliers falhou.')
            setScanning(false)
            scanPollCancelRef.current = null
            return
          }
          timerHandle = pluginCtx.setTimeout
            ? pluginCtx.setTimeout(() => void poll(), 1100)
            : setTimeout(() => void poll(), 1100)
        } catch (err) {
          if (cancelled) return
          setErrorMsg(String(err?.message || err))
          setScanning(false)
          scanPollCancelRef.current = null
        }
      }
      timerHandle = pluginCtx.setTimeout
        ? pluginCtx.setTimeout(() => void poll(), 900)
        : setTimeout(() => void poll(), 900)
    } catch (err) {
      const msg = String(err?.message || err)
      if (/404|not found/i.test(msg)) setApiStale(true)
      else setErrorMsg(msg)
      setScanning(false)
    }
  }

  const providers = options?.providers || []
  const providerModels = providers.find(p => p.id === provider)?.models || []
  const resolvedModel = selectedModel === OG_MANUAL ? manualModel.trim() : selectedModel
  const thinkingOptions = useMemo(() => {
    if (provider === 'openai-codex' && options?.codex_reasoning) {
      return Object.hasOwn(options.codex_reasoning, resolvedModel)
        ? options.codex_reasoning[resolvedModel]
        : ['low', 'medium', 'high', 'xhigh']
    }
    return options?.thinking_levels || ['none', 'low', 'medium', 'high', 'xhigh', 'max']
  }, [options, provider, resolvedModel])
  const effectiveThinking = thinkingOptions.includes(thinking) ? thinking : ''

  const runCurateAi = async () => {
    if (!snapshot || !signature || !provider || !resolvedModel || curating) return
    curPollCancelRef.current?.()
    setCurating(true)
    setCurElapsed(0)
    setCurError('')
    try {
      const started = await pluginCtx.rest('/outlier-gap/curate/jobs', {
        method: 'POST',
        body: {
          provider,
          model: resolvedModel,
          reasoning_effort: effectiveThinking || null,
          snapshot,
          snapshot_signature: signature,
          channel_context: channelContext.trim(),
          count: 5
        }
      })
      const jobId = started?.job_id
      if (!jobId) throw new Error('Identificador de curadoria não retornado.')
      let cancelled = false
      let timerHandle = null
      curPollCancelRef.current = () => {
        cancelled = true
        if (timerHandle) {
          if (typeof timerHandle === 'function') timerHandle()
          else clearTimeout(timerHandle)
        }
      }
      const poll = async () => {
        if (cancelled) return
        try {
          const st = await pluginCtx.rest(`/outlier-gap/curate/jobs/${encodeURIComponent(jobId)}`)
          if (cancelled) return
          if (typeof st?.elapsed_sec === 'number') setCurElapsed(st.elapsed_sec)
          if (st?.status === 'done' && st?.curation) {
            setCuration({
              provider: st.provider,
              model: st.model,
              reasoning_effort: st.reasoning_effort,
              result: st.curation
            })
            setCurating(false)
            curPollCancelRef.current = null
            void refreshHistory()
            return
          }
          if (st?.status === 'error') {
            setCurError(st?.error || 'Falha na curadoria IA.')
            setCurating(false)
            curPollCancelRef.current = null
            return
          }
          timerHandle = pluginCtx.setTimeout
            ? pluginCtx.setTimeout(() => void poll(), 1500)
            : setTimeout(() => void poll(), 1500)
        } catch (err) {
          if (cancelled) return
          setCurError(String(err?.message || err))
          setCurating(false)
          curPollCancelRef.current = null
        }
      }
      timerHandle = pluginCtx.setTimeout
        ? pluginCtx.setTimeout(() => void poll(), 1200)
        : setTimeout(() => void poll(), 1200)
    } catch (err) {
      setCurError(String(err?.message || err))
      setCurating(false)
    }
  }

  const restoreHistory = entry => {
    if (!entry?.snapshot) return
    setQuery(entry.query_pt || '')
    setQueryEn(entry.query_en || '')
    setSnapshot(entry.snapshot)
    setSignature(entry.snapshot_signature || '')
    setCuration(entry.curation || null)
    setErrorMsg('')
    setCurError('')
    setViewMode('gaps')
  }

  const deleteHistoryItem = async scanId => {
    try {
      await pluginCtx.rest(`/outlier-gap/history/${encodeURIComponent(scanId)}`, { method: 'DELETE' })
      setHistory(prev => prev.filter(x => x.scan_id !== scanId))
    } catch {
      /* ignore */
    }
  }

  const dispatchOutlierToHermes = item => {
    if (!onDispatchHermes) return
    const cov = item.br_coverage || {}
    const topicPt = item.title_pt || item.title
    const prompt = [
      `Quero produzir um vídeo explorando este Content Gap detectado no Outliers & Gap BR/US:`,
      `- Origem: ${item.origin === 'US' ? 'Outlier no YouTube US -> Gap verificado no BR' : 'Outlier Breakout no YouTube BR'}`,
      `- Nicho: ${snapshot?.query_pt || query}`,
      `- Vídeo referência (${item.ref_id || ''}): "${item.title}" (${item.channel}) — ${item.url}`,
      item.origin === 'US' ? `- Tema traduzido PT-BR: "${topicPt}"` : null,
      `- Performance Outlier: ${ogFmtMult(item.outlier_multiplier)} (${item.multiplier_source_label}) · ${ogFmtCompact(item.views)} views · ${ogFmtCompact(item.subscribers)} inscritos · ${Math.round(item.vph || 0)} VPH`,
      `- Gap Score no BR: ${item.gap_score}/100 (${item.gap_verdict_label}) — ${item.gap_reason_pt}`,
      cov.probe_query ? `- Evidência no YouTube BR ("${cov.probe_query}"): ${cov.direct_matches ?? 0} vídeo(s) direto(s) (${cov.recent_90d ?? 0} nos últimos 90d, teto BR: ${ogFmtCompact(cov.br_top_views || 0)} views).` : null,
      `Me entregue: (1) 3 ângulos fortes adaptados ao público brasileiro sem cópia literal, (2) 3 pares de Título (40-50 chars) + Conceito de Thumbnail, e (3) Hook de 0-30s.`
    ]
      .filter(Boolean)
      .join('\n')
    onDispatchHermes(prompt)
  }

  const presets = options?.presets || [
    { label: 'Jardinagem', query_pt: 'jardinagem', query_en: 'gardening' },
    { label: 'Fotografia', query_pt: 'fotografia', query_en: 'photography' },
    { label: 'Ciência', query_pt: 'ciência', query_en: 'science' },
    { label: 'Neurociência', query_pt: 'neurociência', query_en: 'neuroscience' },
    { label: 'História', query_pt: 'história', query_en: 'history documentary' },
    { label: 'Finanças', query_pt: 'finanças pessoais', query_en: 'personal finance' },
    { label: 'IA & Tech', query_pt: 'inteligência artificial', query_en: 'artificial intelligence' }
  ]

  const renderOutlierCard = item => {
    const cov = item.br_coverage || null
    const evKey = `${item.origin}-${item.video_id}`
    const showEv = Boolean(expandedEvidence[evKey])
    const topicForTools = item.probe_query_pt || item.title_pt || item.title
    const isMega = Number(item.outlier_multiplier || 0) >= 8

    return h(
      'article',
      {
        key: evKey,
        className: 'gs-og-card',
        'data-verdict': item.gap_verdict || ''
      },
      h(
        'div',
        { className: 'gs-og-card-top' },
        h(
          'div',
          { className: 'gs-og-thumb-wrap' },
          h('img', {
            src: item.thumbnail || `https://i.ytimg.com/vi/${item.video_id}/mqdefault.jpg`,
            alt: item.title,
            loading: 'lazy'
          }),
          h('span', { className: 'gs-og-origin' }, item.origin === 'US' ? '🇺🇸 US' : '🇧🇷 BR'),
          item.duration_label ? h('span', { className: 'gs-og-dur' }, item.duration_label) : null
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 } },
          h(
            'div',
            { className: 'gs-og-badges' },
            item.ref_id ? h('span', { className: 'gs-kw-cite-id' }, item.ref_id) : null,
            h(
              'span',
              { className: 'gs-og-mult', 'data-lvl': isMega ? 'mega' : 'high', title: item.multiplier_source_label || '' },
              `${ogFmtMult(item.outlier_multiplier)} outlier`
            ),
            h(
              'span',
              { className: 'gs-og-verdict', 'data-tier': item.gap_tier || 'MEDIO' },
              `${item.gap_verdict_label} · ${item.gap_score}/100`
            )
          ),
          h(
            'div',
            { style: { fontWeight: 720, fontSize: '13px', color: 'var(--gs-text)', lineHeight: 1.3 } },
            item.title
          ),
          item.origin === 'US' && item.title_pt && item.title_pt !== item.title
            ? h(
                'div',
                { style: { fontSize: '11.5px', color: 'var(--gs-info)', lineHeight: 1.3 } },
                `PT-BR: ${item.title_pt}`
              )
            : null,
          h(
            'div',
            { style: { fontSize: '11px', color: 'var(--gs-text-3)' } },
            `${item.channel || 'Canal'} · ${item.age_label || '—'} · ${item.is_short ? 'Short' : 'Vídeo Longo'}`
          )
        )
      ),
      // Métricas reais do outlier
      h(
        'div',
        { className: 'gs-og-metrics' },
        h('span', null, h('strong', { style: { color: 'var(--gs-text)' } }, ogFmtCompact(item.views)), ' views'),
        item.channel_median_views > 0
          ? h('span', null, 'Mediana canal: ', h('strong', { style: { color: 'var(--gs-text)' } }, ogFmtCompact(item.channel_median_views)))
          : null,
        item.subscribers > 0
          ? h('span', null, 'Inscritos: ', h('strong', { style: { color: 'var(--gs-text)' } }, ogFmtCompact(item.subscribers)))
          : null,
        h('span', null, 'VPH: ', h('strong', { style: { color: 'var(--gs-text)' } }, ogFmtCompact(item.vph))),
        h('span', { className: 'gs-muted' }, item.multiplier_source_label || '')
      ),
      // Veredito + Evidência Real no YouTube BR
      h(
        'div',
        { className: 'gs-og-br-box' },
        h('div', { style: { color: 'var(--gs-text)', lineHeight: 1.35 } }, item.gap_reason_pt),
        cov
          ? h(
              Fragment,
              null,
              h(
                'div',
                { className: 'gs-row', style: { justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px', marginTop: '2px' } },
                h(
                  'span',
                  { style: { fontSize: '11px', color: 'var(--gs-text-2)' } },
                  `Busca BR "${cov.probe_query}": `,
                  h('strong', { style: { color: cov.direct_matches <= 1 ? '#4ade80' : 'var(--gs-text)' } }, `${cov.direct_matches} direto(s)`),
                  ` · ${cov.recent_90d} nos últimos 90d`,
                  cov.br_top_views > 0 ? ` · Teto BR: ${ogFmtCompact(cov.br_top_views)}` : ' · Sem teto BR'
                ),
                Array.isArray(cov.evidence_videos) && cov.evidence_videos.length
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-btn gs-btn-sm',
                        onClick: () => setExpandedEvidence(prev => ({ ...prev, [evKey]: !prev[evKey] }))
                      },
                      showEv ? 'Ocultar vídeos BR' : `Ver ${cov.evidence_videos.length} vídeo(s) BR`
                    )
                  : null
              ),
              showEv && Array.isArray(cov.evidence_videos) && cov.evidence_videos.length
                ? h(
                    'div',
                    { className: 'gs-og-ev-list' },
                    cov.evidence_videos.map((ev, idx) =>
                      h(
                        'div',
                        { key: `${ev.video_id}-${idx}`, className: 'gs-og-ev-item' },
                        h(
                          'a',
                          {
                            href: ev.url || `https://www.youtube.com/watch?v=${ev.video_id}`,
                            target: '_blank',
                            rel: 'noreferrer',
                            style: { color: 'var(--gs-text)', textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
                          },
                          `${ev.is_direct_match ? '●' : '○'} ${ev.title}`
                        ),
                        h(
                          'span',
                          { style: { whiteSpace: 'nowrap', color: 'var(--gs-text-3)' } },
                          `${ogFmtCompact(ev.views)} · ${ev.age_label}`
                        )
                      )
                    )
                  )
                : null
            )
          : null
      ),
      // Ações integradas com o Genie Studio
      h(
        'div',
        { className: 'gs-og-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'gs-btn gs-btn-sm gs-btn-primary',
            onClick: () => dispatchOutlierToHermes(item)
          },
          'Roteirizar no Hermes →'
        ),
        onOpenInKeyword
          ? h(
              'button',
              {
                type: 'button',
                className: 'gs-btn gs-btn-sm',
                onClick: () => onOpenInKeyword(topicForTools)
              },
              'Testar Título'
            )
          : null,
        onOpenInGap
          ? h(
              'button',
              {
                type: 'button',
                className: 'gs-btn gs-btn-sm',
                onClick: () => onOpenInGap(topicForTools)
              },
              'Gap Completo'
            )
          : null,
        onOpenInThumbLab
          ? h(
              'button',
              {
                type: 'button',
                className: 'gs-btn gs-btn-sm',
                onClick: () => onOpenInThumbLab(topicForTools)
              },
              'Thumb Lab'
            )
          : null,
        h(
          'a',
          {
            href: item.url,
            target: '_blank',
            rel: 'noreferrer',
            className: 'gs-btn gs-btn-sm',
            style: { textDecoration: 'none' }
          },
          'YouTube ↗'
        )
      )
    )
  }

  const summary = snapshot?.summary || null
  const bestGap = summary?.best_gap || null
  const activeList =
    viewMode === 'gaps'
      ? snapshot?.top_gaps || []
      : viewMode === 'us'
        ? snapshot?.us_outliers || []
        : snapshot?.br_outliers || []

  return h(
    'section',
    { className: 'gs-og-root', 'aria-label': 'Outliers e Gap Content BR e US' },
    // Banner de Gateway desatualizado (404)
    apiStale
      ? h(
          'div',
          { className: 'gs-gap-box gs-gap-box-warn', role: 'alert' },
          h('strong', null, 'Gateway do Hermes precisa reiniciar para ativar Outliers & Gap BR/US.'),
          h(
            'div',
            { className: 'gs-row', style: { marginTop: '6px' } },
            h(
              'button',
              { type: 'button', className: 'gs-btn gs-btn-sm gs-btn-primary', disabled: restartingGw, onClick: handleRestartGateway },
              restartingGw ? 'Reiniciando Gateway…' : 'Reiniciar Gateway agora'
            )
          )
        )
      : null,

    // Barra de Busca e Filtros
    h(
      'div',
      { className: 'gs-og-searchcard' },
      h(
        'div',
        { className: 'gs-row', style: { justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' } },
        h(
          'div',
          null,
          h('h2', { style: { margin: 0, fontSize: '15px', fontWeight: 780 } }, 'Outliers & Gap Content (BR + US)'),
          h(
            'div',
            { className: 'gs-muted', style: { fontSize: '11.5px', marginTop: '2px' } },
            'Digite seu nicho para descobrir os maiores vídeos outliers (views ÷ mediana do canal) no BR e nos EUA e verificar automaticamente quais assuntos têm Content Gap real no YouTube brasileiro.'
          )
        ),
        options
          ? h(
              'span',
              { className: 'gs-badge' },
              options.youtube_api_configured ? 'YouTube API v3 + Mediana Real' : 'Modo Zero-Quota (YouTube Público)'
            )
          : null
      ),
      h(
        'form',
        {
          onSubmit: e => {
            e.preventDefault()
            void runScan()
          },
          className: 'gs-og-controls'
        },
        h('input', {
          type: 'text',
          className: 'gs-input',
          'aria-label': 'Nicho para buscar outliers',
          placeholder: 'Digite seu nicho ou tema',
          value: query,
          onChange: e => setQuery(e.target.value),
          style: { flex: '2 1 240px' }
        }),
        includeUs
          ? h('input', {
              type: 'text',
              className: 'gs-input',
              'aria-label': 'Termo em inglês para YouTube US (opcional)',
              placeholder: 'Termo US (automático se vazio)',
              value: queryEn,
              onChange: e => setQueryEn(e.target.value),
              style: { flex: '1 1 170px' }
            })
          : null,
        h(
          'select',
          {
            className: 'gs-select',
            'aria-label': 'Formato dos vídeos',
            value: formatMode,
            onChange: e => setFormatMode(e.target.value)
          },
          h('option', { value: 'longos' }, 'Vídeos longos'),
          h('option', { value: 'shorts' }, 'Shorts'),
          h('option', { value: 'all' }, 'Todos os formatos')
        ),
        h(
          'select',
          {
            className: 'gs-select',
            'aria-label': 'Janela temporal',
            value: String(timeframeDays),
            onChange: e => setTimeframeDays(Number(e.target.value))
          },
          h('option', { value: '30' }, 'Últimos 30 dias'),
          h('option', { value: '90' }, 'Últimos 90 dias'),
          h('option', { value: '180' }, 'Últimos 6 meses'),
          h('option', { value: '365' }, 'Últimos 12 meses'),
          h('option', { value: '0' }, 'Todo período')
        ),
        h(
          'select',
          {
            className: 'gs-select',
            'aria-label': 'Multiplicador mínimo de outlier',
            value: String(minMultiplier),
            onChange: e => setMinMultiplier(Number(e.target.value))
          },
          h('option', { value: '1.5' }, 'Mín. 1.5x'),
          h('option', { value: '2' }, 'Mín. 2x'),
          h('option', { value: '3' }, 'Mín. 3x'),
          h('option', { value: '5' }, 'Mín. 5x')
        ),
        h(
          'label',
          { className: 'gs-row', style: { gap: '5px', fontSize: '11.5px', cursor: 'pointer', whiteSpace: 'nowrap' } },
          h('input', {
            type: 'checkbox',
            checked: includeUs,
            onChange: e => setIncludeUs(e.target.checked)
          }),
          'Incluir YouTube US + Gap BR'
        ),
        h(
          'button',
          {
            type: 'submit',
            className: 'gs-btn gs-btn-primary',
            disabled: scanning || !query.trim()
          },
          scanning ? 'Buscando Outliers…' : 'Buscar Outliers & Gaps'
        )
      ),
      // Presets rápidos de nicho
      h(
        'div',
        { className: 'gs-og-presets' },
        h('span', { className: 'gs-muted', style: { fontSize: '11px' } }, 'Nichos rápidos:'),
        presets.map(p =>
          h(
            'button',
            {
              key: p.query_pt,
              type: 'button',
              className: 'gs-og-preset',
              disabled: scanning,
              onClick: () => void runScan(p.query_pt, p.query_en)
            },
            p.label
          )
        )
      )
    ),

    // Barra de progresso ao vivo durante o scan
    scanning
      ? h(
          'div',
          { className: 'gs-og-progress', role: 'status' },
          h(
            'div',
            { className: 'gs-row', style: { justifyContent: 'space-between' } },
            h('strong', { style: { fontSize: '12px' } }, scanProgress.phase || 'Buscando outliers…'),
            h('span', { className: 'gs-muted', style: { fontSize: '11px' } }, `${scanProgress.pct}% · ${scanProgress.elapsed.toFixed(0)}s`)
          ),
          h('div', { className: 'gs-og-progress-track' }, h('div', { className: 'gs-og-progress-fill', style: { width: `${scanProgress.pct}%` } })),
          scanProgress.detail ? h('div', { className: 'gs-muted', style: { fontSize: '11px' } }, scanProgress.detail) : null
        )
      : null,

    errorMsg ? h('div', { className: 'gs-gap-box gs-gap-box-warn', role: 'alert' }, errorMsg) : null,

    // Resultados do Scan
    snapshot
      ? h(
          Fragment,
          null,
          // KPIs principais
          h(
            'div',
            { className: 'gs-og-kpis' },
            h(
              'div',
              { className: 'gs-og-kpi' },
              h('span', { className: 'gs-og-kpi-lbl' }, 'Gaps Oceano Azul (US → BR)'),
              h('span', { className: 'gs-og-kpi-val', style: { color: '#4ade80' } }, String(summary?.blue_ocean_us_to_br ?? 0)),
              h('span', { className: 'gs-og-kpi-sub' }, `${summary?.high_potential_gaps ?? 0} gaps de alto potencial (≥ 60)`)
            ),
            h(
              'div',
              { className: 'gs-og-kpi' },
              h('span', { className: 'gs-og-kpi-lbl' }, 'Outliers Analisados'),
              h('span', { className: 'gs-og-kpi-val' }, `${summary?.total_br_outliers ?? 0} BR · ${summary?.total_us_outliers ?? 0} US`),
              h('span', { className: 'gs-og-kpi-sub' }, `${snapshot.data_sources?.channel_median_measured ?? 0} com mediana real medida`)
            ),
            h(
              'div',
              { className: 'gs-og-kpi' },
              h('span', { className: 'gs-og-kpi-lbl' }, 'Maior Multiplicador'),
              h('span', { className: 'gs-og-kpi-val', style: { color: '#fbbf24' } }, ogFmtMult(summary?.max_multiplier)),
              h('span', { className: 'gs-og-kpi-sub' }, `Média dos outliers: ${ogFmtMult(summary?.avg_multiplier)}`)
            ),
            h(
              'div',
              { className: 'gs-og-kpi' },
              h('span', { className: 'gs-og-kpi-lbl' }, 'Radar Bilíngue'),
              h('span', { className: 'gs-og-kpi-val', style: { fontSize: '14px', lineHeight: 1.35 } }, `🇧🇷 ${snapshot.query_pt}`),
              h('span', { className: 'gs-og-kpi-sub' }, snapshot.include_us ? `🇺🇸 ${snapshot.query_en} (${snapshot.translation_source})` : 'Somente BR')
            )
          ),

          // Hero Card: Maior Gap Content Detectado
          bestGap
            ? h(
                'div',
                { className: 'gs-gap-hero' },
                h(
                  'div',
                  { className: 'gs-gap-hero-top' },
                  h(
                    'div',
                    { style: { flex: '1 1 320px', minWidth: 0 } },
                    h(
                      'div',
                      { className: 'gs-gap-hero-eyebrow' },
                      `★ MAIOR POTENCIAL GAP CONTENT · ${bestGap.origin === 'US' ? '🇺🇸 US → 🇧🇷 BR' : '🇧🇷 BR BREAKOUT'} · SCORE ${bestGap.gap_score}/100`
                    ),
                    h('h3', { className: 'gs-gap-hero-title', style: { marginTop: '4px' } }, bestGap.title_pt || bestGap.title),
                    bestGap.origin === 'US' && bestGap.title_pt !== bestGap.title
                      ? h('div', { className: 'gs-muted', style: { fontSize: '11.5px', marginTop: '2px' } }, `Original US: "${bestGap.title}" (${bestGap.channel})`)
                      : null,
                    h('p', { style: { margin: '7px 0 0', fontSize: '12px', color: 'var(--gs-text-2)' } }, bestGap.gap_reason_pt)
                  ),
                  h(
                    'div',
                    { className: 'gs-row', style: { flexWrap: 'wrap', gap: '6px' } },
                    h('span', { className: 'gs-og-mult', 'data-lvl': 'mega' }, `${ogFmtMult(bestGap.outlier_multiplier)} outlier`),
                    h(
                      'button',
                      { type: 'button', className: 'gs-btn gs-btn-sm gs-btn-primary', onClick: () => dispatchOutlierToHermes(bestGap) },
                      'Produzir no Hermes →'
                    ),
                    onOpenInKeyword
                      ? h(
                          'button',
                          { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => onOpenInKeyword(bestGap.probe_query_pt || bestGap.title_pt || bestGap.title) },
                          'Prever Título'
                        )
                      : null
                  )
                )
              )
            : null,

          Array.isArray(snapshot.warnings) && snapshot.warnings.length
            ? h(
                'div',
                { className: 'gs-muted', style: { fontSize: '11px' } },
                `Notas da coleta: ${snapshot.warnings.join(' · ')}`
              )
            : null,

          // Sub-abas dos resultados
          h(
            'div',
            { className: 'gs-subtabs', role: 'tablist', 'aria-label': 'Visualizações de Outliers e Gaps' },
            [
              ['gaps', `Melhores Gaps (${(snapshot.top_gaps || []).length})`],
              ['us', `🇺🇸 Outliers US → Gap BR (${(snapshot.us_outliers || []).length})`],
              ['br', `🇧🇷 Outliers BR (${(snapshot.br_outliers || []).length})`],
              ['ai', `✨ Curadoria IA (${curation?.result?.opportunities?.length || 0})`]
            ].map(([id, lbl]) =>
              h(
                'button',
                {
                  key: id,
                  type: 'button',
                  className: 'gs-subtab',
                  'data-active': String(viewMode === id),
                  onClick: () => setViewMode(id)
                },
                lbl
              )
            )
          ),

          // Lista de cards (Gaps / US / BR)
          viewMode !== 'ai'
            ? activeList.length
              ? h('div', { className: 'gs-og-grid' }, activeList.map(renderOutlierCard))
              : h('div', { className: 'gs-card', style: { padding: '18px' } }, 'Nenhum outlier encontrado nesta aba com os filtros atuais. Tente reduzir o multiplicador mínimo ou ampliar a janela temporal.')
            : // Aba Curadoria IA
              h(
                'div',
                { className: 'gs-card', style: { padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px' } },
                h(
                  'div',
                  null,
                  h('h3', { style: { margin: 0, fontSize: '14px' } }, 'Curadoria IA: Melhores Gaps US → BR com Ângulos e Títulos PT-BR'),
                  h('div', { className: 'gs-muted', style: { fontSize: '11.5px', marginTop: '2px' } }, 'Envia o dossiê real de outliers BR + US e cobertura verificada no YouTube BR ao modelo escolhido no Hermes.')
                ),
                h(
                  'div',
                  { className: 'gs-og-controls' },
                  h(
                    'select',
                    {
                      className: 'gs-select',
                      'aria-label': 'Provedor IA',
                      value: provider,
                      onChange: e => {
                        const nextP = e.target.value
                        setProvider(nextP)
                        const list = providers.find(p => p.id === nextP)?.models || []
                        setSelectedModel(list[0] || OG_MANUAL)
                      }
                    },
                    providers.length
                      ? providers.map(p => h('option', { key: p.id, value: p.id }, p.id))
                      : h('option', { value: '' }, 'Nenhum provedor')
                  ),
                  h(
                    'select',
                    {
                      className: 'gs-select',
                      'aria-label': 'Modelo IA',
                      value: selectedModel,
                      onChange: e => setSelectedModel(e.target.value)
                    },
                    providerModels.map(m => h('option', { key: m, value: m }, m)),
                    h('option', { value: OG_MANUAL }, 'Informar outro modelo…')
                  ),
                  selectedModel === OG_MANUAL
                    ? h('input', {
                        type: 'text',
                        className: 'gs-input',
                        placeholder: 'ID exato do modelo',
                        value: manualModel,
                        onChange: e => setManualModel(e.target.value)
                      })
                    : null,
                  h(
                    'select',
                    {
                      className: 'gs-select',
                      'aria-label': 'Nível de thinking',
                      value: effectiveThinking,
                      onChange: e => setThinking(e.target.value)
                    },
                    thinkingOptions.map(lvl => h('option', { key: lvl, value: lvl }, OG_THINKING_LABELS[lvl] || lvl))
                  ),
                  h('input', {
                    type: 'text',
                    className: 'gs-input',
                    placeholder: 'Contexto do canal (público, formato e duração)',
                    value: channelContext,
                    onChange: e => setChannelContext(e.target.value),
                    style: { flex: '1 1 220px' }
                  }),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'gs-btn gs-btn-primary',
                      disabled: curating || !provider || !resolvedModel || !signature,
                      onClick: () => void runCurateAi()
                    },
                    curating ? `Analisando Gaps com IA (${curElapsed.toFixed(0)}s)…` : 'Gerar Plano de Gaps com IA'
                  )
                ),
                curError ? h('div', { className: 'gs-gap-box gs-gap-box-warn', role: 'alert' }, curError) : null,
                curation?.result
                  ? h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      h(
                        'div',
                        { className: 'gs-gap-box' },
                        h('strong', null, 'Resumo Executivo: '),
                        curation.result.executive_summary,
                        h('div', { style: { marginTop: '6px', color: 'var(--gs-info)' } }, h('strong', null, 'Diferença US vs BR: '), curation.result.us_vs_br_insight)
                      ),
                      h(
                        'div',
                        { className: 'gs-kw-rank-list' },
                        (curation.result.opportunities || []).map(op =>
                          h(
                            'div',
                            { key: `${op.rank}-${op.source_ref_id}`, className: 'gs-kw-rank-card', 'data-rank': String(op.rank) },
                            h(
                              'div',
                              { className: 'gs-row', style: { justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' } },
                              h(
                                'div',
                                { className: 'gs-row', style: { gap: '7px', flexWrap: 'wrap' } },
                                h('span', { className: 'gs-kw-cite-id' }, `#${op.rank} · ${op.source_ref_id}`),
                                h('span', { className: 'gs-og-verdict', 'data-tier': op.score >= 80 ? 'ALTO' : 'BOM' }, `${op.score}/100 · ${op.origin === 'US_TO_BR' ? '🇺🇸→🇧🇷' : '🇧🇷 Breakout'}`),
                                h('span', { className: 'gs-badge' }, op.format_recommendation)
                              ),
                              h(
                                'div',
                                { className: 'gs-row', style: { gap: '6px' } },
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'gs-btn gs-btn-sm',
                                    onClick: () => {
                                      void writeClipboardText(op.suggested_title_pt)
                                      setCopiedTitle(op.suggested_title_pt)
                                      setTimeout(() => setCopiedTitle(''), 1800)
                                    }
                                  },
                                  copiedTitle === op.suggested_title_pt ? 'Copiado ✓' : 'Copiar título'
                                ),
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'gs-btn gs-btn-sm gs-btn-primary',
                                    onClick: () =>
                                      onDispatchHermes?.(
                                        `Vamos produzir este Content Gap curado:\n- Título PT-BR: ${op.suggested_title_pt}\n- Tema: ${op.topic_pt}\n- Origem: ${op.source_ref_id} (${op.origin})\n- Gatilho do Outlier: ${op.why_outlier_worked}\n- Prova de Gap no BR: ${op.why_gap_in_br}\n- Ângulo de diferenciação: ${op.differentiation_angle}\n- Hook 0-30s inicial: ${op.hook_idea_30s}`
                                      )
                                  },
                                  'Produzir no Hermes →'
                                )
                              )
                            ),
                            h('div', { style: { fontSize: '14px', fontWeight: 760, color: 'var(--gs-text)' } }, `${op.suggested_title_pt} (${op.char_count || op.suggested_title_pt.length} chars)`),
                            h('div', { style: { fontSize: '11.5px', color: 'var(--gs-text-2)' } }, h('strong', { style: { color: 'var(--gs-text)' } }, 'Por que explodiu: '), op.why_outlier_worked),
                            h('div', { style: { fontSize: '11.5px', color: 'var(--gs-text-2)' } }, h('strong', { style: { color: 'var(--gs-text)' } }, 'Prova do Gap no BR: '), op.why_gap_in_br),
                            h('div', { style: { fontSize: '11.5px', color: 'var(--gs-text-2)' } }, h('strong', { style: { color: 'var(--gs-text)' } }, 'Ângulo BR: '), op.differentiation_angle),
                            h('div', { style: { fontSize: '11.5px', color: 'var(--gs-info)' } }, h('strong', null, 'Hook 0–30s: '), op.hook_idea_30s)
                          )
                        )
                      )
                    )
                  : null
              )
        )
      : null,

    // Histórico recente
    history.length
      ? h(
          'div',
          { className: 'gs-card', style: { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' } },
          h('strong', { style: { fontSize: '12px', color: 'var(--gs-text-2)' } }, `Histórico recente (${history.length})`),
          h(
            'div',
            { className: 'gs-row', style: { flexWrap: 'wrap', gap: '6px' } },
            history.slice(0, 10).map(entry =>
              h(
                'div',
                { key: entry.scan_id, className: 'gs-row', style: { gap: '3px' } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gs-og-preset',
                    onClick: () => restoreHistory(entry),
                    title: entry.best_gap_title || ''
                  },
                  `${entry.query_pt}${entry.include_us && entry.query_en ? ` / ${entry.query_en}` : ''} · ${entry.blue_ocean_us_to_br || 0} gaps`
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gs-btn gs-btn-sm',
                    'aria-label': `Remover ${entry.query_pt} do histórico`,
                    onClick: () => void deleteHistoryItem(entry.scan_id)
                  },
                  '×'
                )
              )
            )
          )
        )
      : null
  )
}
// === Outliers & Gap BR/US: fim ===

function GenieStudioRoute() {
  const profile = useValue(host.state.profile)
  const connectionId = useValue(host.state.connectionId ?? host.state.profile)
  const profileName = typeof profile === 'string' ? profile : profile?.name || 'default'
  const scope = JSON.stringify([typeof connectionId === 'string' ? connectionId : null, profileName])
  return h(GenieStudioPage, { key: scope, profileName, storageKey: `${STORAGE_KEY}:${scope}` })
}

const EMPTY_DISK_DATA = { loading: false, lastSync: null, historyIdeas: [], videos: [], baseline: null, error: '' }
const SYNC_SETUP_MESSAGE = 'A sincronização do YouTube Studio vem desativada. Para usar, configure o sincronizador e habilite a integração no backend do Genie Studio.'

function GenieStudioPage({ profileName, storageKey }) {
  const [state, setState] = useState(() => loadInitialState(storageKey))
  const [diskFolder, setDiskFolder] = useState(null)
  const [backendData, setBackendData] = useState(EMPTY_DISK_DATA)
  const [folderData, setFolderData] = useState(EMPTY_DISK_DATA)
  const [choosingFolder, setChoosingFolder] = useState(false)
  const fileSession = useRef(null)
  const folderRead = useRef(0)
  const diskData = diskFolder ? folderData : backendData
  useEffect(() => {
    fileSession.current = {}
    return () => { fileSession.current = null }
  }, [])

  // Controles de Moldes & Estilos
  const [launchMode, setLaunchMode] = useState('radar')
  const [launchEntry, setLaunchEntry] = useState('')
  const [tierFilter, setTierFilter] = useState('all')
  const [styleSearch, setStyleSearch] = useState('')
  const [moldeModal, setMoldeModal] = useState({ open: false, editing: null })
  const [inspectStyle, setInspectStyle] = useState(null)
  const [createStyleOpen, setCreateStyleOpen] = useState(false)

  // Controles de Ideias (estilo Genie), Upload e Engajamento
  const [ideasSubTab, setIdeasSubTab] = useState('canais')
  const [gapPrefillQuery, setGapPrefillQuery] = useState('')
  const [kwPrefillQuery, setKwPrefillQuery] = useState('')
  const [thumbLabPrefill, setThumbLabPrefill] = useState({ subTab: '', query: '' })
  const [nfPrefill, setNfPrefill] = useState(null)
  const [ideasMode, setIdeasMode] = useState('longos')
  const [huntsData, setHuntsData] = useState([])
  const [savedOutliers, setSavedOutliers] = useState([])
  const [selectedHuntId, setSelectedHuntId] = useState('')
  const [huntStatus, setHuntStatus] = useState({ state: 'idle', phase: 'Pronto', videos_found: 0, channels_found: 0 })
  const [ideasApiStale, setIdeasApiStale] = useState(false)
  const [restartingGw, setRestartingGw] = useState(false)
  const [huntModalOpen, setHuntModalOpen] = useState(false)
  const [openVideoMenu, setOpenVideoMenu] = useState(null)
  const [minMultFilter, setMinMultFilter] = useState(0)
  const [ideaFilter, setIdeaFilter] = useState('all')
  const [ideaSearch, setIdeaSearch] = useState('')
  const [ideaModalOpen, setIdeaModalOpen] = useState(false)
  const [videoSort, setVideoSort] = useState('date')
  const [expandedVideos, setExpandedVideos] = useState({})
  const [backendAvailable, setBackendAvailable] = useState(false)
  const [syncModalOpen, setSyncModalOpen] = useState(false)
  const [syncReady, setSyncReady] = useState(false)
  const syncStartPending = useRef(false)
  const [ytSync, setYtSync] = useState({
    state: 'idle',
    phase: 'Pronto',
    waiting_login: false,
    current: 0,
    total: 0,
    added: 0,
    updated: 0,
    skipped: 0,
    errors: 0,
    current_video: '',
    last_error: null,
    has_profile: false,
    logs: []
  })

  const gatewayState = useValue(host.state.gateway)

  const importInputRef = useRef(null)
  const toolsRef = useRef(null)
  const studioScroll = useRef(null)

  const updateState = useCallback(updater => {
    setState(prev => {
      const next = typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }
      try {
        pluginCtx?.storage?.set?.(storageKey, next)
      } catch {
        /* ignore */
      }
      return next
    })
  }, [storageKey])

  const allStyles = useMemo(() => [...DEFAULT_STYLES, ...(state.customStyles || [])], [state.customStyles])
  const activeMolde = useMemo(
    () => state.moldes.find(m => m.id === state.activeMoldeId) || state.moldes[0],
    [state.moldes, state.activeMoldeId]
  )
  const activeStyle = useMemo(
    () => allStyles.find(s => s.id === activeMolde?.defaultStyleId) || null,
    [allStyles, activeMolde]
  )

  // Local import is previewed only in the page scope that requested this grant.
  const syncFromFolder = useCallback(async folder => {
    const session = fileSession.current
    if (!session || !folder || !pluginCtx?.files?.readText) return
    const revision = ++folderRead.current
    const current = () => fileSession.current === session && folderRead.current === revision
    setFolderData({ ...EMPTY_DISK_DATA, loading: true })
    try {
      const [histRes, baseRes, vidRes] = await Promise.all([
        pluginCtx.files.readText(folder.id, '_channel/content-history.yaml'),
        pluginCtx.files.readText(folder.id, '_analytics/baseline_canal.json'),
        pluginCtx.files.readText(folder.id, '_analytics/videos.jsonl')
      ])
      if (!current()) return
      let baseline = null
      if (baseRes?.ok) {
        try { baseline = JSON.parse(baseRes.text) } catch { /* sem baseline válida */ }
      }
      setFolderData({
        loading: false,
        lastSync: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        historyIdeas: histRes?.ok ? parseContentHistoryYaml(histRes.text) : [],
        videos: vidRes?.ok ? parseVideosJsonl(vidRes.text) : [],
        baseline,
        error: !histRes?.ok && !baseRes?.ok && !vidRes?.ok
          ? 'Não encontrei arquivos legíveis em _channel/ nem em _analytics/ na pasta selecionada.' : ''
      })
    } catch {
      if (current()) setFolderData({ ...EMPTY_DISK_DATA, error: 'Não foi possível ler a pasta selecionada.' })
    }
  }, [])

  const syncFromBackend = useCallback(async () => {
    const session = fileSession.current
    if (!session || !pluginCtx?.rest) return false
    try {
      const res = await pluginCtx.rest('/data')
      if (fileSession.current !== session) return false
      if (!res?.ok) throw new Error('Base indisponível')
      setBackendAvailable(true)
      setBackendData({
        ...EMPTY_DISK_DATA,
        lastSync: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        historyIdeas: res.history_yaml ? parseContentHistoryYaml(res.history_yaml) : [],
        videos: Array.isArray(res.videos) ? res.videos : [],
        baseline: res.baseline || null
      })
      return true
    } catch {
      if (fileSession.current === session) setBackendAvailable(false)
      return false
    }
  }, [])

  const checkSyncStatus = useCallback(async () => {
    const session = fileSession.current
    if (!session || !pluginCtx?.rest) return null
    try {
      const status = await pluginCtx.rest('/status')
      if (fileSession.current !== session) return null
      setSyncReady(status?.script_ready === true)
      if (status && typeof status === 'object') setYtSync(prev => ({ ...prev, ...status }))
      return status
    } catch {
      if (fileSession.current === session) setSyncReady(false)
      return null
    }
  }, [])

  const startYouTubeSync = async opts => {
    if (!syncReady || syncStartPending.current || !pluginCtx?.rest) return
    const session = fileSession.current
    syncStartPending.current = true
    try {
      const status = await checkSyncStatus()
      if (fileSession.current !== session) return
      setSyncModalOpen(false)
      if (status?.script_ready !== true) {
        host.notify({ kind: 'warning', message: SYNC_SETUP_MESSAGE })
        return
      }
      const res = await pluginCtx.rest('/sync', { method: 'POST', body: { ...opts, headless: opts.headless && status.has_profile === true } })
      if (fileSession.current !== session) return
      if (!res?.ok) {
        host.notify({ kind: 'error', message: res?.error || 'Não foi possível iniciar a sincronização.' })
        return
      }
      if (res.status) setYtSync(prev => ({ ...prev, ...res.status, state: 'running' }))
      else setYtSync(prev => ({ ...prev, state: 'running', phase: 'Iniciando navegador...' }))
      host.notify({ kind: 'info', message: 'Sincronização iniciada. Acompanhe o progresso em Engajamento.' })
    } catch (err) {
      if (fileSession.current === session) host.notify({ kind: 'error', message: `Não foi possível sincronizar: ${err instanceof Error ? err.message : String(err)}` })
    } finally {
      syncStartPending.current = false
    }
  }

  const stopYouTubeSync = async () => {
    try {
      await pluginCtx?.rest?.('/stop', { method: 'POST', body: {} })
      setYtSync(prev => ({ ...prev, state: 'idle', phase: 'Cancelado pelo usuário' }))
      host.notify({ kind: 'info', message: 'Sincronização interrompida.' })
    } catch {
      /* ignore */
    }
  }

  const loadIdeasFromBackend = useCallback(async () => {
    if (!pluginCtx?.rest) return false
    try {
      const res = await pluginCtx.rest('/ideas/data')
      if (!res?.ok) return false
      setIdeasApiStale(false)
      const hunts = Array.isArray(res.hunts) ? res.hunts : []
      setHuntsData(hunts)
      setSavedOutliers(Array.isArray(res.saved) ? res.saved : [])
      if (res.status) setHuntStatus(prev => ({ ...prev, ...res.status }))
      setSelectedHuntId(prev => (prev && hunts.some(h => h.id === prev) ? prev : hunts[0]?.id || ''))
      return true
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '')
      if (/404|not found/i.test(msg)) setIdeasApiStale(true)
      return false
    }
  }, [])

  const reloadBackendAndIdeas = useCallback(async () => {
    if (!host.restartGateway) {
      host.notify({ kind: 'warning', message: 'Reinicie o Hermes Desktop para ativar as novas rotas do Genie Studio.' })
      return false
    }
    setRestartingGw(true)
    host.notify({ kind: 'info', message: 'Reiniciando o Gateway do Hermes para carregar o caçador de ideias…' })
    try {
      await host.restartGateway()
      // Aguarda o web_server remontar o plugin_api.py atualizado (até ~10s)
      for (let i = 0; i < 10; i++) {
        await new Promise(resolve => setTimeout(resolve, 1000))
        const ok = await loadIdeasFromBackend()
        if (ok) {
          setRestartingGw(false)
          setIdeasApiStale(false)
          host.notify({ kind: 'success', message: 'Gateway atualizado! Caçador de ideias pronto.' })
          return true
        }
      }
    } catch {
      /* ignore */
    }
    setRestartingGw(false)
    return false
  }, [loadIdeasFromBackend])

  const runIdeasHunt = async opts => {
    setHuntModalOpen(false)
    if (!pluginCtx?.rest) {
      host.notify({ kind: 'error', message: 'Backend REST do Genie Studio indisponível.' })
      return
    }
    try {
      setIdeasMode(opts.mode || 'longos')
      setHuntStatus(prev => ({ ...prev, state: 'running', mode: opts.mode || 'longos', phase: 'Caçando outliers no YouTube...' }))
      const res = await pluginCtx.rest('/ideas/hunt', { method: 'POST', body: opts })
      if (!res?.ok) {
        setHuntStatus(prev => ({ ...prev, state: 'error', last_error: res?.error }))
        host.notify({ kind: 'error', message: res?.error || 'Não foi possível iniciar a caçada.' })
        return
      }
      setIdeasApiStale(false)
      if (res.status) setHuntStatus(prev => ({ ...prev, ...res.status, state: 'running' }))
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err || 'erro desconhecido')
      setHuntStatus(prev => ({ ...prev, state: 'error', last_error: detail }))
      if (/404|not found/i.test(detail)) setIdeasApiStale(true)
      host.notify({
        kind: 'error',
        message: /404|not found/i.test(detail)
          ? 'O Gateway do Hermes ainda está com a versão antiga do plugin em memória. Clique em "Atualizar Gateway" ou reinicie o Hermes.'
          : `Erro ao iniciar caçada: ${detail}`
      })
    }
  }

  const toggleSaveOutlier = async video => {
    setOpenVideoMenu(null)
    if (!pluginCtx?.rest) return
    try {
      const res = await pluginCtx.rest('/ideas/save', { method: 'POST', body: { video } })
      if (res?.ok) {
        setSavedOutliers(Array.isArray(res.items) ? res.items : [])
        host.notify({
          kind: res.saved ? 'success' : 'info',
          message: res.saved ? `"${video.title}" salvo em Ideias → Salvos.` : 'Removido dos salvos.'
        })
      }
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    let alive = true
    void checkSyncStatus()
    void syncFromBackend().then(ok => {
      if (alive && ok) void loadIdeasFromBackend()
    })
    return () => { alive = false }
  }, [syncFromBackend, checkSyncStatus, loadIdeasFromBackend])

  // Polling enquanto a caçada de Ideias estiver rodando
  useEffect(() => {
    if (huntStatus.state !== 'running' || !pluginCtx?.rest) return undefined
    const dispose = pluginCtx.setInterval(() => {
      pluginCtx
        .rest('/ideas/status')
        .then(st => {
          if (!st || typeof st !== 'object') return
          setHuntStatus(prev => ({ ...prev, ...st }))
          if (st.state !== 'running') {
            void loadIdeasFromBackend().then(() => {
              if (st.last_hunt_id) setSelectedHuntId(st.last_hunt_id)
            })
            if (st.state === 'done') {
              host.notify({
                kind: 'success',
                message: `Caçada concluída: ${st.channels_found || 0} canais e ${st.videos_found || 0} vídeos analisados.`
              })
            } else if (st.state === 'error' && st.last_error) {
              host.notify({ kind: 'error', message: `Caçada falhou: ${st.last_error}` })
            }
          }
        })
        .catch(() => undefined)
    }, 1500)
    return dispose
  }, [huntStatus.state, loadIdeasFromBackend])

  // Polling leve enquanto a varredura do YouTube Studio estiver rodando
  useEffect(() => {
    if (ytSync.state !== 'running' || !pluginCtx?.rest) return undefined
    let prevCount = (ytSync.added || 0) + (ytSync.updated || 0)
    const dispose = pluginCtx.setInterval(() => {
      void checkSyncStatus()
        .then(st => {
          if (!st || typeof st !== 'object') return
          const curCount = (st.added || 0) + (st.updated || 0)
          if (curCount !== prevCount || st.state !== 'running') {
            prevCount = curCount
            void syncFromBackend()
          }
          if (st.state === 'done') {
            host.notify({
              kind: 'success',
              message: `YouTube Studio sincronizado: +${st.added || 0} novo(s), ${st.skipped || 0} pulado(s).`
            })
          } else if (st.state === 'error' && st.last_error) {
            host.notify({ kind: 'error', message: `Sync YouTube Studio: ${st.last_error}` })
          }
        })
        .catch(() => undefined)
    }, 2000)
    return dispose
  }, [ytSync.state, ytSync.added, ytSync.updated, syncFromBackend, checkSyncStatus])

  const connectFolder = async () => {
    if (!pluginCtx?.files?.requestFolder || !pluginCtx.files.readText) {
      host.notify({ kind: 'warning', message: 'Acesso a pastas não disponível nesta versão do Hermes Desktop.' })
      return
    }
    const session = fileSession.current
    if (!session || choosingFolder) return
    setChoosingFolder(true)
    try {
      const res = await pluginCtx.files.requestFolder()
      if (fileSession.current !== session) return
      if (res?.ok && res.folder?.id && res.folder.id !== 'data') {
        setDiskFolder(res.folder)
        await syncFromFolder(res.folder)
      } else if (res?.message) {
        host.notify({ kind: 'warning', message: res.message })
      }
    } catch {
      if (fileSession.current === session) host.notify({ kind: 'error', message: 'Não foi possível abrir o seletor de pastas.' })
    } finally {
      if (fileSession.current === session) setChoosingFolder(false)
    }
  }

  const disconnectFolder = () => {
    ++folderRead.current
    setDiskFolder(null)
    setFolderData(EMPTY_DISK_DATA)
    setExpandedVideos({})
  }

  const saveBackupToFolder = async () => {
    if (!diskFolder || !pluginCtx?.files?.writeText) return
    const relativePath = '_moldes/genie-studio-state.json'
    const payload = JSON.stringify(
      { exported_at: new Date().toISOString(), moldes: state.moldes, customStyles: state.customStyles, localIdeas: state.localIdeas, uploads: state.uploads },
      null, 2
    )
    try {
      const res = await pluginCtx.files.writeText(diskFolder.id, relativePath, payload)
      if (!res?.ok) throw new Error()
      host.notify({ kind: 'success', message: `Backup salvo em ${relativePath}.` })
    } catch {
      host.notify({ kind: 'error', message: `Não foi possível salvar ${relativePath} na pasta escolhida.` })
    }
  }

  // ── Ações CRUD de Moldes, Estilos, Ideias e Uploads ────────────────────────

  const saveMolde = molde => {
    updateState(prev => {
      const exists = prev.moldes.some(m => m.id === molde.id)
      const moldes = exists ? prev.moldes.map(m => (m.id === molde.id ? molde : m)) : [...prev.moldes, molde]
      return { ...prev, moldes, activeMoldeId: molde.id }
    })
    setMoldeModal({ open: false, editing: null })
    host.notify({ kind: 'success', message: `Molde "${molde.name}" salvo.` })
  }

  const duplicateMolde = molde => {
    const copy = {
      ...molde,
      id: `${makeSlug(molde.name)}-copy-${Date.now().toString(36).slice(-4)}`,
      name: `${molde.name} (cópia)`
    }
    updateState(prev => ({ ...prev, moldes: [...prev.moldes, copy], activeMoldeId: copy.id }))
    host.notify({ kind: 'info', message: `Molde duplicado como "${copy.name}".` })
  }

  const deleteMolde = id => {
    updateState(prev => {
      const moldes = prev.moldes.filter(m => m.id !== id)
      return {
        ...prev,
        moldes,
        activeMoldeId: prev.activeMoldeId === id ? (moldes[0]?.id || '') : prev.activeMoldeId
      }
    })
    setMoldeModal({ open: false, editing: null })
    host.notify({ kind: 'info', message: 'Molde removido.' })
  }

  const applyStyleToActiveMolde = style => {
    if (!activeMolde) return
    updateState(prev => ({
      ...prev,
      moldes: prev.moldes.map(m => (m.id === activeMolde.id ? { ...m, defaultStyleId: style.id } : m))
    }))
    setInspectStyle(null)
    host.notify({ kind: 'success', message: `Estilo "${style.name}" aplicado em ${activeMolde.name}.` })
  }

  const saveCustomStyle = style => {
    updateState(prev => ({ ...prev, customStyles: [...prev.customStyles, style] }))
    setCreateStyleOpen(false)
    host.notify({ kind: 'success', message: `Estilo "${style.name}" adicionado ao catálogo.` })
  }

  const deleteCustomStyle = id => {
    updateState(prev => ({
      ...prev,
      customStyles: prev.customStyles.filter(s => s.id !== id),
      moldes: prev.moldes.map(m => (m.defaultStyleId === id ? { ...m, defaultStyleId: '' } : m))
    }))
    setInspectStyle(null)
    host.notify({ kind: 'info', message: 'Estilo customizado removido.' })
  }

  const addLocalIdea = idea => {
    updateState(prev => ({ ...prev, localIdeas: [idea, ...prev.localIdeas] }))
    setIdeaModalOpen(false)
    host.notify({ kind: 'success', message: 'Ideia adicionada ao banco.' })
  }

  const saveGapIdea = (gap, run) => {
    if (!gap) return
    const idea = {
      id: `gap-${makeSlug(gap.title || 'ideia')}-${Date.now().toString(36).slice(-4)}`,
      title: gap.title || 'Gap Content',
      topic: run?.query || gap.gap_type_label || 'Gap Content',
      angle: `Gap Score ${Math.round(Number(gap.gap_score || 0))}/100 (${gapFormatBadge(gap.format).text}) · ${Array.isArray(gap.why_it_is_a_gap) ? gap.why_it_is_a_gap.join(' | ') : gap.why_it_is_a_gap || ''}`,
      central_question: gap.execution?.hook_idea || gap.execution?.long_angle || gap.execution?.short_angle || '',
      status: 'radar',
      created_at: new Date().toISOString().slice(0, 10)
    }
    updateState(prev => ({ ...prev, localIdeas: [idea, ...(prev.localIdeas || [])] }))
    host.notify?.({ kind: 'success', message: `"${idea.title}" salvo em Ideias → Salvos.` })
  }

  const promoteIdeaToUpload = idea => {
    const newUpload = {
      id: `up-${makeSlug(idea.title)}-${Date.now().toString(36).slice(-4)}`,
      title: idea.title,
      moldeId: activeMolde?.id || state.moldes[0]?.id || '',
      styleId: activeMolde?.defaultStyleId || '',
      stage: idea.status === 'script_approved' ? 'editing' : idea.status === 'published' ? 'published' : 'packaging',
      dueDate: new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10),
      notes: idea.script ? `Roteiro: ${idea.script}` : idea.angle || idea.topic || '',
      checklist: DEFAULT_CHECKLIST.map(c => ({ ...c }))
    }
    updateState(prev => ({ ...prev, uploads: [newUpload, ...prev.uploads], activeTab: 'upload' }))
    host.notify({ kind: 'success', message: `"${idea.title}" enviado para a fila de Upload.` })
  }

  const saveUploadItem = item => {
    updateState(prev => ({ ...prev, uploads: prev.uploads.some(u => u?.id === item.id)
      ? prev.uploads.map(u => u?.id === item.id ? item : u)
      : [item, ...prev.uploads] }))
    host.notify?.({ kind: 'success', message: 'Vídeo salvo na fila local.' })
  }

  const moveUploadStage = (id, stage) => {
    updateState(prev => ({
      ...prev,
      uploads: prev.uploads.map(u => u?.id === id ? { ...u, stage } : u)
    }))
  }

  const toggleUploadCheck = (uploadId, checkId) => {
    updateState(prev => ({
      ...prev,
      uploads: prev.uploads.map(u =>
        u?.id !== uploadId
          ? u
          : {
              ...u,
              checklist: u.checklist.map(c => (c?.id === checkId ? { ...c, done: !c.done } : c))
            }
      )
    }))
  }

  const deleteUploadItem = id => {
    updateState(prev => ({ ...prev, uploads: prev.uploads.filter(u => u?.id !== id) }))
  }

  const exportJson = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            version: 1,
            exported_at: new Date().toISOString(),
            moldes: state.moldes,
            customStyles: state.customStyles,
            localIdeas: state.localIdeas,
            uploads: state.uploads
          },
          null,
          2
        )
      ],
      { type: 'application/json' }
    )
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `genie-studio-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    host.notify({ kind: 'success', message: 'Backup JSON exportado.' })
  }

  const importJson = e => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'))
        updateState(prev => ({
          ...prev,
          moldes: Array.isArray(parsed.moldes) ? parsed.moldes : prev.moldes,
          customStyles: Array.isArray(parsed.customStyles) ? parsed.customStyles : prev.customStyles,
          localIdeas: Array.isArray(parsed.localIdeas) ? parsed.localIdeas : prev.localIdeas,
          uploads: Array.isArray(parsed.uploads) ? parsed.uploads : prev.uploads
        }))
        host.notify({ kind: 'success', message: 'Backup importado com sucesso.' })
      } catch {
        host.notify({ kind: 'error', message: 'Arquivo JSON inválido.' })
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  // ── Dados derivados para as abas ───────────────────────────────────────────

  const allIdeas = useMemo(() => [...(state.localIdeas || []), ...(diskData.historyIdeas || [])], [
    state.localIdeas,
    diskData.historyIdeas
  ])

  const filteredIdeas = useMemo(() => {
    const q = ideaSearch.trim().toLowerCase()
    return allIdeas.filter(it => {
      if (ideaFilter !== 'all' && (it.status || 'radar') !== ideaFilter) return false
      if (!q) return true
      return `${it.title || ''} ${it.topic || ''} ${it.angle || ''} ${(it.concepts || []).join(' ')}`
        .toLowerCase()
        .includes(q)
    })
  }, [allIdeas, ideaFilter, ideaSearch])

  const filteredStyles = useMemo(() => {
    const q = styleSearch.trim().toLowerCase()
    return allStyles.filter(st => {
      if (tierFilter !== 'all' && st.tier !== tierFilter) return false
      if (!q) return true
      return `${st.name} ${st.tag || ''} ${st.use || ''}`.toLowerCase().includes(q)
    })
  }, [allStyles, tierFilter, styleSearch])

  const sortedVideos = useMemo(() => {
    const arr = [...(diskData.videos || [])]
    arr.sort((a, b) => {
      if (videoSort === 'views') return (b.metricas?.views || 0) - (a.metricas?.views || 0)
      if (videoSort === 'ctr') return (b.metricas?.ctr || 0) - (a.metricas?.ctr || 0)
      if (videoSort === 'ret') return (b.metricas?.retencao_media || 0) - (a.metricas?.retencao_media || 0)
      return String(b.data_publicacao || '').localeCompare(String(a.data_publicacao || ''))
    })
    return arr
  }, [diskData.videos, videoSort])

  // ── Renderização das 5 Abas ────────────────────────────────────────────────

  const renderSyncBanner = () => {
    if (!diskData.error && (diskFolder || backendAvailable)) return null
    return h('div', { className: 'gs-sync-banner' },
      h('div', { className: 'gs-sync-banner-copy' }, h('span', { className: 'gs-dot gs-dot-amber' }),
        h('span', null, diskData.error || 'Base do servidor indisponível. Se quiser, importe dados de uma pasta escolhida no Desktop.')),
      h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: connectFolder, disabled: choosingFolder },
        diskFolder ? 'Escolher outra pasta' : 'Escolher pasta para importar'))
  }

  // ABA: MOLDES
  const renderMoldesTab = () => {
    const tiers = [
      { id: 'low', label: 'Consumo baixo', dot: 'gs-dot gs-dot-green' },
      { id: 'mid', label: 'Consumo médio', dot: 'gs-dot gs-dot-amber' },
      { id: 'high', label: 'Consumo alto', dot: 'gs-dot gs-dot-rose' }
    ]

    const launchPrompt = activeMolde
      ? buildMoldePrompt({
          molde: activeMolde,
          style: activeStyle,
          mode: launchMode,
          entry: launchEntry.trim()
        })
      : ''

    return h(
      Fragment,
      null,
      // Seção 1: Moldes
      h(
        'section',
        { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
        h(
          'div',
          { className: 'gs-sec-head' },
          h(
            'div',
            { className: 'gs-sec-title-wrap' },
            h('h1', { className: 'gs-sec-title' }, 'Moldes'),
            h('span', { className: 'gs-sec-sub' }, `${state.moldes.length} ${state.moldes.length === 1 ? 'canal' : 'canais'}`)
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'gs-btn gs-btn-sm',
              onClick: () => setMoldeModal({ open: true, editing: null })
            },
            '+ Novo molde'
          )
        ),
        h(
          'div',
          { className: 'gs-moldes-grid' },
          state.moldes.map(m => {
            const isSel = m.id === activeMolde?.id
            const st = allStyles.find(s => s.id === m.defaultStyleId)
            return h(
              'div',
              {
                key: m.id,
                className: 'gs-molde-card',
                'data-active': String(isSel),
                role: 'button',
                tabIndex: 0,
                onClick: () => updateState({ activeMoldeId: m.id }),
                onKeyDown: e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    updateState({ activeMoldeId: m.id })
                  }
                }
              },
              h(
                'div',
                { className: 'gs-molde-top' },
                h('div', { className: 'gs-molde-emoji' }, m.emoji || '🎬'),
                h(
                  'div',
                  { className: 'gs-molde-actions', onClick: e => e.stopPropagation() },
                  h(
                    Tip,
                    { label: 'Editar molde' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-btn gs-btn-icon',
                        onClick: () => setMoldeModal({ open: true, editing: m })
                      },
                      h(Codicon, { name: 'edit', size: '0.75rem' })
                    )
                  ),
                  h(
                    Tip,
                    { label: 'Duplicar molde' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-btn gs-btn-icon',
                        onClick: () => duplicateMolde(m)
                      },
                      h(Codicon, { name: 'copy', size: '0.75rem' })
                    )
                  )
                )
              ),
              h(
                'div',
                null,
                h('h3', { className: 'gs-molde-name' }, m.name),
                h(
                  'div',
                  { className: 'gs-molde-meta' },
                  h('span', null, m.format),
                  h('span', null, '·'),
                  h('span', null, m.duration),
                  st ? h('span', { style: { color: 'var(--gs-text-2)' } }, `· ${st.name}`) : null
                )
              )
            )
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'gs-molde-add',
              onClick: () => setMoldeModal({ open: true, editing: null })
            },
            '+ Novo molde'
          )
        )
      ),

      // Painel de Disparo Rápido para o Molde Ativo
      activeMolde
        ? h(
            'section',
            { className: 'gs-launcher' },
            h(
              'div',
              null,
              h(
                'div',
                { className: 'gs-launcher-head' },
                h(
                  'div',
                  { className: 'gs-row' },
                  h('span', { style: { fontSize: '18px' } }, activeMolde.emoji),
                  h('strong', { style: { fontSize: '14.5px' } }, activeMolde.name),
                  h('span', { className: 'gs-launcher-badge' }, activeStyle ? `Estilo: ${activeStyle.name}` : 'Sem estilo definido')
                ),
                h(
                  'div',
                  { className: 'gs-seg' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'gs-seg-btn',
                      'data-active': String(launchMode === 'radar'),
                      onClick: () => setLaunchMode('radar')
                    },
                    'Radar do zero'
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'gs-seg-btn',
                      'data-active': String(launchMode === 'input'),
                      onClick: () => setLaunchMode('input')
                    },
                    'Tenho ideia / link'
                  )
                )
              ),
              h('textarea', {
                className: 'gs-textarea',
                style: { minHeight: '72px' },
                value: launchEntry,
                onChange: e => setLaunchEntry(e.target.value),
                placeholder:
                  launchMode === 'radar'
                    ? 'Recorte opcional para o radar (ex: IA no trabalho, eleições, ansiedade digital). Deixe vazio para busca aberta.'
                    : 'Cole aqui sua ideia, tese inicial ou link de referência do YouTube...'
              }),
              h(
                'div',
                { className: 'gs-row', style: { marginTop: '10px' } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gs-btn gs-btn-primary',
                    onClick: () => {
                      if (launchMode === 'input' && !launchEntry.trim()) {
                        host.notify({ kind: 'warning', message: 'Digite sua ideia ou cole um link antes de disparar.' })
                        return
                      }
                      void dispatchToHermes(launchPrompt, { submit: true, label: `Molde ${activeMolde.name}` })
                    }
                  },
                  h(Codicon, { name: 'play', size: '0.8rem' }),
                  'Disparar no Hermes'
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gs-btn',
                    onClick: () => {
                      void dispatchToHermes(launchPrompt, { submit: false, label: `Rascunho ${activeMolde.name}` })
                    }
                  },
                  'Abrir no rascunho'
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gs-btn',
                    onClick: () => {
                      void writeClipboardText(launchPrompt)
                      host.notify({ kind: 'success', message: 'Briefing completo copiado.' })
                    }
                  },
                  'Copiar briefing'
                )
              )
            ),
            h(
              'div',
              { style: { borderLeft: '1px solid var(--gs-border)', paddingLeft: '16px', display: 'flex', flexDirection: 'column', gap: '8px' } },
              h('div', { className: 'gs-label', style: { marginBottom: 0 } }, 'Configuração ativa do molde'),
              h('div', { style: { fontSize: '12.5px', color: 'var(--gs-text-2)' } }, activeMolde.niche || 'Sem nicho informado.'),
              h('div', { style: { fontSize: '12px', color: 'var(--gs-text-3)' } }, activeMolde.instructions || 'Sem diretrizes extras.'),
              activeMolde.skills?.length
                ? h(
                    'div',
                    { className: 'gs-skill-chips' },
                    activeMolde.skills.map(sk => h('span', { key: sk, className: 'gs-chip' }, sk))
                  )
                : null
            )
          )
        : null,

      // Seção 2: Estilos de edição (idêntico ao layout inferior do print)
      h(
        'section',
        { style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
        h(
          'div',
          { className: 'gs-sec-head' },
          h(
            'div',
            { className: 'gs-sec-title-wrap' },
            h('h2', { className: 'gs-sec-title' }, 'Estilos de edição'),
            h('span', { className: 'gs-sec-sub' }, `${filteredStyles.length} de ${allStyles.length} estilos`)
          ),
          h(
            'div',
            { className: 'gs-row' },
            h('input', {
              className: 'gs-input',
              style: { width: '190px', height: '30px', padding: '4px 10px', fontSize: '12px' },
              value: styleSearch,
              onChange: e => setStyleSearch(e.target.value),
              placeholder: 'Buscar estilo...'
            }),
            ['all', 'low', 'mid', 'high'].map(f =>
              h(
                'button',
                {
                  key: f,
                  type: 'button',
                  className: 'gs-chip gs-chip-btn',
                  'data-active': String(tierFilter === f),
                  onClick: () => setTierFilter(f)
                },
                f === 'all' ? 'Todos' : f === 'low' ? 'Baixo' : f === 'mid' ? 'Médio' : 'Alto'
              )
            ),
            h(
              'button',
              { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => setCreateStyleOpen(true) },
              '+ Novo estilo'
            )
          )
        ),
        tiers.map(t => {
          const items = filteredStyles.filter(s => s.tier === t.id)
          if (!items.length) return null
          return h(
            'div',
            { key: t.id, className: 'gs-tier-group' },
            h(
              'div',
              { className: 'gs-tier-label' },
              h('span', { className: t.dot }),
              h('span', null, t.label),
              h('span', { className: 'gs-tier-count' }, items.length)
            ),
            h(
              'div',
              { className: 'gs-styles-grid' },
              items.map(style => {
                const isActive = activeMolde?.defaultStyleId === style.id
                return h(
                  'button',
                  {
                    key: style.id,
                    type: 'button',
                    className: 'gs-style-card',
                    'data-active': String(isActive),
                    onClick: () => setInspectStyle(style)
                  },
                  h(StylePoster, { style, active: isActive, playing: false }),
                  h(
                    'div',
                    { className: 'gs-style-foot' },
                    h('span', { className: 'gs-style-name' }, style.name),
                    h('span', { className: 'gs-style-tag' }, style.tag || 'Estilo de edição')
                  )
                )
              })
            )
          )
        })
      )
    )
  }

  // ABA: IDEIAS (Layout Genie: Vídeos longos | Shorts | Canais em alta | Salvos)
  const renderIdeiasTab = () => {
    const longHunts = huntsData.filter(x => x.mode === 'longos' && (x.channels || []).length > 0)
    const shortHunts = huntsData.filter(x => x.mode === 'shorts' && (x.channels || []).length > 0)
    const effectiveMode = ideasSubTab === 'shorts' ? 'shorts' : ideasSubTab === 'longos' ? 'longos' : ideasMode
    const modeHunts = effectiveMode === 'shorts' ? shortHunts : longHunts
    const activeHunt =
      modeHunts.find(x => x.id === selectedHuntId) ||
      modeHunts[0] ||
      null

    const longVideosPool = longHunts.flatMap(hu => (hu.channels || []).flatMap(ch => ch.videos || []))
    const shortVideosPool = shortHunts.flatMap(hu => (hu.channels || []).flatMap(ch => ch.videos || []))
    const dedupeById = list => {
      const map = new Map()
      for (const v of list) {
        if (v?.video_id && !map.has(v.video_id)) map.set(v.video_id, v)
      }
      return Array.from(map.values()).sort((a, b) => (b.multiplier || 0) - (a.multiplier || 0) || (b.views || 0) - (a.views || 0))
    }

    const savedIds = new Set(savedOutliers.map(x => x.video_id))
    const isHunting = huntStatus.state === 'running'

    const renderOutlierCard = (video, keyPrefix = 'v') => {
      const menuKey = `${keyPrefix}:${video.video_id}`
      const isMenuOpen = openVideoMenu === menuKey
      const isSaved = savedIds.has(video.video_id)
      const isHot = Number(video.multiplier || 0) >= 8

      return h(
        'article',
        { key: menuKey, className: 'gs-v-card', 'data-short': String(Boolean(video.is_short)) },
        h(
          'div',
          { className: 'gs-v-card-top' },
          h(
            'div',
            { className: 'gs-v-card-metrics' },
            h('span', { className: 'gs-mult-pill', 'data-hot': String(isHot) }, video.multiplier_text || `${video.multiplier || 1}x`),
            h('span', null, '·'),
            h('span', null, video.views_text || `${fmtNum(video.views)} views`)
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'gs-v-menu-btn',
              title: 'Ações do vídeo',
              onClick: e => {
                e.stopPropagation()
                setOpenVideoMenu(prev => (prev === menuKey ? null : menuKey))
              }
            },
            h(Codicon, { name: 'chevron-down', size: '0.85rem' })
          )
        ),
        isMenuOpen
          ? h(
              'div',
              { className: 'gs-v-menu', onClick: e => e.stopPropagation() },
              h(
                'button',
                { type: 'button', className: 'gs-v-menu-item', onClick: () => void toggleSaveOutlier(video) },
                isSaved ? '★ Remover dos salvos' : '☆ Salvar ideia'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-v-menu-item',
                  onClick: () => {
                    setOpenVideoMenu(null)
                    void pluginCtx?.os?.openExternal?.(video.url)
                  }
                },
                '↗ Abrir no YouTube'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-v-menu-item',
                  onClick: () => {
                    setOpenVideoMenu(null)
                    const prompt = `Analise este vídeo outlier (${video.multiplier_text}, ${video.views_text}) do canal ${video.channel_name} e proponha um ângulo 100% original em PT-BR para o molde "${activeMolde?.name || 'Meu Canal'}" sem copiar o criador:\nTítulo referência: ${video.title}\nLink: ${video.url}`
                    void dispatchToHermes(prompt, { submit: true, label: 'Ângulo original' })
                  }
                },
                '⚡ Gerar ângulo no Hermes'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-v-menu-item',
                  onClick: () => {
                    setOpenVideoMenu(null)
                    const prompt = `Use este outlier (${video.multiplier_text} · ${video.views_text}) apenas como referência de tensão e crie 3 pares A/B/C originais de Título + Capa para o canal:\nReferência: ${video.title}\nLink: ${video.url}`
                    void dispatchToHermes(prompt, { submit: true, label: 'Embalagem A/B/C' })
                  }
                },
                '🎨 Embalagem A/B/C'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-v-menu-item',
                  onClick: () => {
                    setOpenVideoMenu(null)
                    promoteIdeaToUpload({
                      title: video.title,
                      status: 'radar',
                      angle: `Outlier ${video.multiplier_text} (${video.views_text}) de ${video.channel_name} — ${video.url}`
                    })
                  }
                },
                '→ Enviar p/ Upload'
              )
            )
          : null,
        h(
          'div',
          {
            className: 'gs-v-thumb-wrap',
            'data-short': String(Boolean(video.is_short)),
            onClick: () => void pluginCtx?.os?.openExternal?.(video.url)
          },
          h('img', { src: video.thumbnail, alt: video.title, loading: 'lazy' }),
          video.duration ? h('span', { className: 'gs-v-dur' }, video.duration) : null
        ),
        h(
          'div',
          {
            className: 'gs-v-title',
            title: video.title,
            onClick: () => void pluginCtx?.os?.openExternal?.(video.url)
          },
          video.title
        ),
        h(
          'div',
          { className: 'gs-v-foot' },
          `${video.channel_name || 'Canal'} · ${video.published_ago || 'recente'}`
        )
      )
    }

    const totalHuntedVideos = longVideosPool.length + shortVideosPool.length
    const statusLabel = s =>
      s === 'published'
        ? { text: 'Publicado', cls: 'gs-badge gs-badge-green' }
        : s === 'script_approved'
          ? { text: 'Roteiro aprovado', cls: 'gs-badge gs-badge-blue' }
          : { text: 'Radar / Ideia', cls: 'gs-badge gs-badge-amber' }

    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '20px' }, onClick: () => openVideoMenu && setOpenVideoMenu(null) },
      ideasApiStale
        ? h(
            'div',
            { className: 'gs-sync-banner', style: { borderColor: 'rgba(245,158,11,0.45)' } },
            h(
              'div',
              { className: 'gs-sync-banner-copy' },
              h('span', { className: 'gs-dot gs-dot-amber' }),
              h(
                'span',
                null,
                'As rotas novas do Caçador de Ideias já estão instaladas, mas o Gateway do Hermes ainda está rodando a versão anterior em memória.'
              )
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'gs-white-cta',
                disabled: restartingGw,
                onClick: () => void reloadBackendAndIdeas()
              },
              restartingGw ? 'Atualizando Gateway…' : 'Atualizar Gateway agora'
            )
          )
        : null,
      // Linha 1: Sub-abas estilo Genie (Vídeos longos | Shorts | Canais em alta | Gap Content | Salvos) + barra de radar
      h(
        'div',
        { className: 'gs-ideas-subbar' },
        h(
          'div',
          { className: 'gs-subtabs', role: 'tablist' },
          [
            ['outlier-gap', 'Outliers & Gap BR/US'],
            ['longos', 'Vídeos longos'],
            ['shorts', 'Shorts'],
            ['canais', 'Canais em alta'],
            ['gap', 'Gap Content'],
            ['salvos', `Salvos${savedOutliers.length + allIdeas.length ? ` (${savedOutliers.length + allIdeas.length})` : ''}`]
          ].map(([id, lbl]) =>
            h(
              'button',
              {
                key: id,
                type: 'button',
                className: 'gs-subtab',
                'data-active': String(ideasSubTab === id),
                onClick: () => {
                  setIdeasSubTab(id)
                  if (id === 'longos') setIdeasMode('longos')
                  if (id === 'shorts') setIdeasMode('shorts')
                }
              },
              lbl
            )
          )
        ),
        ideasSubTab !== 'gap' && ideasSubTab !== 'outlier-gap'
          ? h(
              'div',
              { className: 'gs-credit-pill' },
              h('strong', { style: { color: 'var(--gs-text)' } }, isHunting ? 'Caçando agora' : `${totalHuntedVideos} vídeos caçados`),
              h('div', { className: 'gs-credit-bar' }, h('div', { className: 'gs-credit-fill', style: { width: isHunting ? '55%' : '100%' } })),
              h('span', null, isHunting ? huntStatus.phase : 'YouTube ao vivo · grátis')
            )
          : null
      ),

      // CONTEÚDO: OUTLIERS & GAP BR/US
      ideasSubTab === 'outlier-gap'
        ? h(OutlierGapTab, {
            activeMolde,
            onDispatchHermes: prompt => void dispatchToHermes(prompt, { submit: true, label: 'Outliers & Gap BR/US' }),
            onOpenInGap: q => {
              setGapPrefillQuery(String(q || ''))
              setIdeasSubTab('gap')
            },
            onOpenInKeyword: q => {
              setKwPrefillQuery(String(q || ''))
              updateState({ activeTab: 'keyword-companion' })
            },
            onOpenInThumbLab: q => {
              setThumbLabPrefill({ subTab: 'visual-gap', query: String(q || '') })
              updateState({ activeTab: 'thumb-lab' })
            }
          })
        : null,

      // CONTEÚDO: GAP CONTENT
      ideasSubTab === 'gap'
        ? h(GapContentTab, {
            activeMolde,
            initialQuery: gapPrefillQuery,
            onDispatchHermes: dispatchToHermes,
            onPromoteUpload: promoteIdeaToUpload,
            onSaveGapIdea: saveGapIdea,
            onOpenSeo: payload => {
              setNfPrefill({ subTab: 'seo', ...(payload || {}), nonce: Date.now() })
              updateState({ activeTab: 'niche-finder' })
            }
          })
        : null,

      // Linha 2: Barra contextual (Vídeos longos (N) / Shorts (N) + Botão branco Caçar + Dropdown de sessões)
      ideasSubTab !== 'salvos' && ideasSubTab !== 'gap' && ideasSubTab !== 'outlier-gap'
        ? h(
            'div',
            { className: 'gs-hunt-toolbar' },
            h(
              'div',
              { className: 'gs-row' },
              ideasSubTab === 'canais'
                ? h(
                    'div',
                    { className: 'gs-pill-seg' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-pill-seg-btn',
                        'data-active': String(ideasMode === 'longos'),
                        onClick: () => {
                          setIdeasMode('longos')
                          setSelectedHuntId(longHunts[0]?.id || '')
                        }
                      },
                      `Vídeos longos (${longHunts.length})`
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-pill-seg-btn',
                        'data-active': String(ideasMode === 'shorts'),
                        onClick: () => {
                          setIdeasMode('shorts')
                          setSelectedHuntId(shortHunts[0]?.id || '')
                        }
                      },
                      `Shorts (${shortHunts.length})`
                    )
                  )
                : h(
                    'div',
                    { className: 'gs-row' },
                    [
                      [0, 'Todos'],
                      [2, '>= 2x'],
                      [5, '>= 5x'],
                      [10, '>= 10x']
                    ].map(([val, lbl]) =>
                      h(
                        'button',
                        {
                          key: val,
                          type: 'button',
                          className: 'gs-chip gs-chip-btn',
                          'data-active': String(minMultFilter === val),
                          onClick: () => setMinMultFilter(val)
                        },
                        lbl
                      )
                    )
                  ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-white-cta',
                  disabled: isHunting,
                  onClick: () => setHuntModalOpen(true)
                },
                isHunting
                  ? 'Caçando no YouTube…'
                  : ideasMode === 'shorts' || ideasSubTab === 'shorts'
                    ? 'Caçar Shorts em alta'
                    : 'Caçar vídeos longos em alta'
              )
            ),
            modeHunts.length > 0
              ? h(
                  'select',
                  {
                    className: 'gs-snapshot-select',
                    value:
                      ideasSubTab !== 'canais' && selectedHuntId === '__all__'
                        ? '__all__'
                        : activeHunt?.id || '',
                    onChange: e => setSelectedHuntId(e.target.value),
                    title: 'Histórico de caçadas salvas'
                  },
                  ideasSubTab !== 'canais' && modeHunts.length > 1
                    ? h('option', { value: '__all__' }, `Todas as caçadas (${modeHunts.length})`)
                    : null,
                  modeHunts.map(hu => h('option', { key: hu.id, value: hu.id }, hu.label))
                )
              : null
          )
        : null,

      // CONTEÚDO: CANAIS EM ALTA (exatamente como o print!)
      ideasSubTab === 'canais'
        ? activeHunt && (activeHunt.channels || []).length > 0
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '28px' } },
              activeHunt.channels.map(ch =>
                h(
                  'section',
                  { key: ch.id, className: 'gs-channel-block' },
                  h(
                    'div',
                    { className: 'gs-channel-head' },
                    h(
                      'div',
                      { className: 'gs-ch-avatar' },
                      ch.avatar
                        ? h('img', { src: ch.avatar, alt: ch.name, loading: 'lazy' })
                        : (ch.name || '?').slice(0, 1).toUpperCase()
                    ),
                    h(
                      'div',
                      null,
                      h(
                        'div',
                        { className: 'gs-ch-title-row' },
                        h(
                          'a',
                          {
                            href: '#',
                            className: 'gs-ch-name',
                            onClick: e => {
                              e.preventDefault()
                              void pluginCtx?.os?.openExternal?.(ch.url)
                            }
                          },
                          ch.name
                        ),
                        h(
                          'span',
                          { className: 'gs-mult-pill', 'data-hot': String(Number(ch.multiplier || 0) >= 5) },
                          ch.multiplier_text || `${ch.multiplier}x`
                        )
                      ),
                      h('div', { className: 'gs-ch-meta' }, ch.meta_line || `${ch.subscribers_text || ''} · ${ch.video_count_text || ''}`)
                    )
                  ),
                  h(
                    'div',
                    { className: 'gs-carousel' },
                    (ch.videos || []).map(v => renderOutlierCard(v, ch.id))
                  )
                )
              )
            )
          : h(
              'div',
              { className: 'gs-card', style: { alignItems: 'center', padding: '44px 24px', textAlign: 'center', gap: '12px' } },
              h('strong', { style: { fontSize: '16px' } }, isHunting ? 'Varrendo canais em alta no YouTube…' : 'Nenhuma caçada realizada neste modo ainda'),
              h(
                'p',
                { className: 'gs-muted', style: { margin: 0, maxWidth: '520px' } },
                effectiveMode === 'shorts'
                  ? 'Clique em "Caçar Shorts em alta" para buscar canais de Shorts reais no YouTube agora, calcular os multiplicadores de outlier e montar seus carrosséis de referência.'
                  : 'Clique em "Caçar vídeos longos em alta" para buscar canais reais no YouTube agora, calcular os multiplicadores de outlier (ex: 44,5x, 5,4x) e montar seus carrosséis de referência.'
              ),
              !isHunting
                ? h(
                    'button',
                    { type: 'button', className: 'gs-white-cta', onClick: () => setHuntModalOpen(true) },
                    effectiveMode === 'shorts' ? 'Caçar Shorts em alta' : 'Caçar vídeos longos em alta'
                  )
                : null
            )
        : null,

      // CONTEÚDO: VÍDEOS LONGOS ou SHORTS (grade filtrável por multiplicador)
      ideasSubTab === 'longos' || ideasSubTab === 'shorts'
        ? (() => {
            const isShortView = ideasSubTab === 'shorts'
            const basePool =
              selectedHuntId && selectedHuntId !== '__all__' && activeHunt
                ? (activeHunt.channels || []).flatMap(ch => ch.videos || [])
                : isShortView
                  ? shortVideosPool
                  : longVideosPool
            const pool = dedupeById(basePool).filter(
              v => Number(v.multiplier || 0) >= minMultFilter
            )
            return pool.length === 0
              ? h(
                  'div',
                  { className: 'gs-card', style: { alignItems: 'center', padding: '44px 24px', textAlign: 'center', gap: '12px' } },
                  h(
                    'strong',
                    { style: { fontSize: '15px' } },
                    isHunting
                      ? isShortView
                        ? 'Caçando Shorts em alta no YouTube…'
                        : 'Caçando vídeos longos no YouTube…'
                      : isShortView
                        ? 'Nenhum Short encontrado neste filtro ainda'
                        : 'Nenhum vídeo caçado nesta categoria ainda'
                  ),
                  h(
                    'p',
                    { className: 'gs-muted', style: { margin: 0 } },
                    minMultFilter > 0 && basePool.length > 0
                      ? 'Tente reduzir o filtro de multiplicador acima (ex: Todos ou >= 2x).'
                      : 'Clique no botão branco acima para iniciar uma caçada real no YouTube.'
                  ),
                  !isHunting
                    ? h(
                        'button',
                        { type: 'button', className: 'gs-white-cta', onClick: () => setHuntModalOpen(true) },
                        isShortView ? 'Caçar Shorts em alta' : 'Iniciar caçada'
                      )
                    : null
                )
              : h(
                  'div',
                  { className: 'gs-outlier-grid', 'data-short': String(isShortView) },
                  pool.map(v => renderOutlierCard(v, ideasSubTab))
                )
          })()
        : null,

      // CONTEÚDO: SALVOS (Vídeos outliers salvos + Banco de Pautas do content-history.yaml)
      ideasSubTab === 'salvos'
        ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '24px' } },
            savedOutliers.length > 0
              ? h(
                  'section',
                  { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
                  h(
                    'div',
                    { className: 'gs-sec-head' },
                    h('h2', { className: 'gs-sec-title', style: { fontSize: '17px' } }, `Outliers salvos (${savedOutliers.length})`)
                  ),
                  h('div', { className: 'gs-outlier-grid' }, savedOutliers.map(v => renderOutlierCard(v, 'saved')))
                )
              : null,
            h(
              'section',
              { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
              h(
                'div',
                { className: 'gs-sec-head' },
                h(
                  'div',
                  { className: 'gs-sec-title-wrap' },
                  h('h2', { className: 'gs-sec-title', style: { fontSize: '17px' } }, 'Pautas do Canal (content-history.yaml)'),
                  h('span', { className: 'gs-sec-sub' }, `${filteredIdeas.length} pautas`)
                ),
                h(
                  'div',
                  { className: 'gs-row' },
                  h('input', {
                    className: 'gs-input',
                    style: { width: '220px', height: '30px', padding: '4px 10px', fontSize: '12px' },
                    value: ideaSearch,
                    onChange: e => setIdeaSearch(e.target.value),
                    placeholder: 'Filtrar pautas...'
                  }),
                  h('button', { type: 'button', className: 'gs-btn gs-btn-sm gs-btn-primary', onClick: () => setIdeaModalOpen(true) }, '+ Nova pauta')
                )
              ),
              filteredIdeas.length === 0
                ? h('div', { className: 'gs-card', style: { padding: '24px', color: 'var(--gs-text-2)' } }, 'Nenhuma pauta salva ainda.')
                : h(
                    'div',
                    { className: 'gs-ideas-grid' },
                    filteredIdeas.map(idea => {
                      const st = statusLabel(idea.status)
                      return h(
                        'article',
                        { key: idea.id, className: 'gs-card' },
                        h(
                          'div',
                          { className: 'gs-sec-head' },
                          h('span', { className: st.cls }, st.text),
                          h('span', { className: 'gs-dim gs-mono' }, idea.published_at || idea.completed_at || 'local')
                        ),
                        h('h3', { style: { margin: 0, fontSize: '14.5px', fontWeight: 750 } }, idea.title || idea.id),
                        idea.topic ? h('div', { style: { fontSize: '12px', color: 'var(--gs-text-2)' } }, idea.topic) : null,
                        idea.central_question
                          ? h('div', { style: { fontSize: '12px', color: 'var(--gs-text)', padding: '7px 9px', borderRadius: '8px', background: 'var(--gs-bg)', border: '1px solid var(--gs-border)' } }, idea.central_question)
                          : null,
                        h(
                          'div',
                          { className: 'gs-row' },
                          h('button', { type: 'button', className: 'gs-btn gs-btn-sm gs-btn-primary', onClick: () => promoteIdeaToUpload(idea) }, 'Enviar p/ Upload'),
                          !diskFolder && idea.script
                            ? h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => void pluginCtx?.os?.revealPath?.(idea.script) }, 'Abrir roteiro')
                            : null
                        )
                      )
                    })
                  )
            )
          )
        : null
    )
  }


  // ABA: ENGAJAMENTO
  const renderEngajamentoTab = () => {
    const base = diskData.baseline
    const longCtr = typeof base?.longo?.ctr === 'number' ? base.longo.ctr : null
    const isRunning = ytSync.state === 'running'
    const showSyncPanel = isRunning || ytSync.state === 'error' || (ytSync.logs && ytSync.logs.length > 0 && ytSync.state === 'done')
    const progressPct = ytSync.total > 0 ? Math.min(100, Math.round((ytSync.current / ytSync.total) * 100)) : isRunning ? 15 : 100

    const SOURCE_LABELS = {
      navegacao: 'Recursos de navegação',
      videos_sugeridos: 'Vídeos sugeridos',
      paginas_do_canal: 'Páginas do canal',
      pesquisa_do_youtube: 'Pesquisa do YouTube',
      playlists: 'Playlists',
      shorts_relacionados: 'Shorts relacionados',
      notificacoes: 'Notificações',
      direta_ou_desconhecida: 'Direta ou desconhecida',
      externa: 'Externa',
      origem_externa: 'Externa',
      outros: 'Outros recursos YT'
    }

    const toggleExpand = id => setExpandedVideos(prev => ({ ...prev, [id]: !prev[id] }))

    return h(
      Fragment,
      null,
      renderSyncBanner(),
      h(
        'div',
        { className: 'gs-sec-head' },
        h(
          'div',
          { className: 'gs-sec-title-wrap' },
          h('h1', { className: 'gs-sec-title' }, 'Engajamento & Analytics Real'),
          h(
            'span',
            { className: 'gs-sec-sub' },
            base?.periodo ? `Baseline ${base.periodo.inicio} → ${base.periodo.fim}` : `${sortedVideos.length} vídeos na base`
          )
        ),
        h(
          'div',
          { className: 'gs-row' },
          h(
            'select',
            {
              className: 'gs-select',
              style: { width: '165px', height: '32px', padding: '4px 9px', fontSize: '12px' },
              value: videoSort,
              onChange: e => setVideoSort(e.target.value)
            },
            h('option', { value: 'date' }, 'Mais recentes'),
            h('option', { value: 'views' }, 'Mais views'),
            h('option', { value: 'ctr' }, 'Maior CTR'),
            h('option', { value: 'ret' }, 'Maior retenção')
          ),
          isRunning
            ? h(
                'button',
                { type: 'button', className: 'gs-btn gs-btn-danger', onClick: () => void stopYouTubeSync() },
                'Parar varredura'
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'gs-btn gs-btn-primary',
                  disabled: !syncReady,
                  'aria-describedby': !syncReady ? 'genie-studio-sync-setup' : undefined,
                  onClick: () => setSyncModalOpen(true)
                },
                h(Codicon, { name: 'sync', size: '0.8rem' }),
                'Sincronizar YouTube Studio'
              )
        )
      ),
      !syncReady ? h('div', { className: 'gs-row' },
        h('p', { id: 'genie-studio-sync-setup', role: 'status', className: 'gs-muted' }, SYNC_SETUP_MESSAGE),
        h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => void checkSyncStatus() }, 'Verificar integração')) : null,
      // Painel de progresso ao vivo do sincronizador Python
      showSyncPanel
        ? h(
            'section',
            { className: 'gs-sync-panel', 'data-state': ytSync.state },
            h(
              'div',
              { className: 'gs-sec-head' },
              h(
                'div',
                { className: 'gs-row' },
                h('span', {
                  className:
                    ytSync.state === 'error'
                      ? 'gs-badge gs-badge-rose'
                      : ytSync.waiting_login
                        ? 'gs-badge gs-badge-amber'
                        : isRunning
                          ? 'gs-badge gs-badge-blue'
                          : 'gs-badge gs-badge-green'
                }, ytSync.waiting_login ? 'Aguardando login no Chrome' : ytSync.phase || ytSync.state),
                ytSync.current_video && isRunning
                  ? h('span', { style: { fontSize: '12.5px', color: 'var(--gs-text)' } }, `${ytSync.current}/${ytSync.total || '?'} · ${ytSync.current_video}`)
                  : null
              ),
              h(
                'div',
                { className: 'gs-row' },
                h('span', { className: 'gs-chip' }, `+${ytSync.added || 0} novos`),
                ytSync.updated ? h('span', { className: 'gs-chip' }, `${ytSync.updated} atualizados`) : null,
                h('span', { className: 'gs-chip' }, `${ytSync.skipped || 0} pulados`),
                ytSync.errors ? h('span', { className: 'gs-badge gs-badge-rose' }, `${ytSync.errors} erros`) : null,
                !isRunning
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'gs-btn gs-btn-sm',
                        onClick: () => setYtSync(prev => ({ ...prev, state: 'idle', logs: [] }))
                      },
                      'Ocultar'
                    )
                  : null
              )
            ),
            h('div', { className: 'gs-progress' }, h('div', { className: 'gs-progress-fill', style: { width: `${progressPct}%` } })),
            ytSync.logs?.length
              ? h('div', { className: 'gs-sync-log' }, ytSync.logs.slice(-14).join('\n'))
              : null
          )
        : null,
      // KPIs da Baseline
      h(
        'div',
        { className: 'gs-kpi-grid' },
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'Views do Canal (28d)'),
          h('span', { className: 'gs-kpi-val' }, base ? fmtNum(base.geral?.visualizacoes) : '—'),
          h('span', { className: 'gs-kpi-sub' }, base ? `${fmtNum(base.geral?.media_diaria_visualizacoes)}/dia` : 'Conecte a pasta')
        ),
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'CTR Baseline · Longos'),
          h('span', { className: 'gs-kpi-val' }, base ? fmtPct(base.longo?.ctr, 2) : '—'),
          h('span', { className: 'gs-kpi-sub' }, base ? `Média ${fmtNum(base.longo?.media_por_video)} views/vídeo` : 'Aguardando baseline')
        ),
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'CTR Baseline · Shorts'),
          h('span', { className: 'gs-kpi-val' }, base ? fmtPct(base.short?.ctr, 2) : '—'),
          h('span', { className: 'gs-kpi-sub' }, base ? `Stayed to watch: ${fmtPct(base.short?.stayed_to_watch, 1)}` : 'Aguardando baseline')
        ),
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'Vídeos Longos na Base'),
          h('span', { className: 'gs-kpi-val' }, sortedVideos.length),
          h('span', { className: 'gs-kpi-sub' }, 'Fonte: _analytics/videos.jsonl')
        )
      ),
      sortedVideos.length === 0
        ? h(
            'div',
            { className: 'gs-card', style: { alignItems: 'center', padding: '36px', textAlign: 'center' } },
            h('strong', null, 'Nenhum vídeo carregado ainda'),
            h(
              'p',
              { className: 'gs-muted', style: { margin: 0 } },
              'Clique em "Sincronizar YouTube Studio" acima para importar todos os seus vídeos longos e baixar as thumbnails automaticamente.'
            )
          )
        : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
            sortedVideos.map(v => {
              const m = v.metricas || {}
              const ctrDelta = typeof m.ctr === 'number' && longCtr != null ? m.ctr - longCtr : null
              const above = v.classificacao === 'acima'
              const ctrSources = v.ctr_por_origem || {}
              const impSources = v.impressoes_por_origem || {}
              const impPctSources = v.impressoes_pct_por_origem || {}
              const viewSources = v.views_por_origem || {}
              const viewPctSources = v.views_pct_por_origem || {}
              const durSources = v.duracao_media_por_origem || {}
              const wtSources = v.watch_time_horas_por_origem || {}
              const wtPctSources = v.watch_time_pct_por_origem || {}
              const abVariants = v.thumbnail_ab_test?.variantes || []
              const isExpanded = Boolean(expandedVideos[v.id])

              const allOriginKeys = Array.from(
                new Set([
                  ...Object.keys(viewSources),
                  ...Object.keys(impSources),
                  ...Object.keys(ctrSources),
                  ...Object.keys(durSources),
                  ...Object.keys(wtSources)
                ])
              )
                .filter(k => k !== 'total')
                .sort((a, b) => (viewSources[b] || impSources[b] || 0) - (viewSources[a] || impSources[a] || 0))

              return h(
                'article',
                { key: v.id, className: 'gs-card' },
                h(
                  'div',
                  { className: 'gs-vid-head' },
                  h(VideoThumb, { key: `${diskFolder?.id || "backend"}:${v.id}`, video: v, backendAvailable: backendAvailable && !diskFolder, localImport: Boolean(diskFolder) }),
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
                    h(
                      'div',
                      { className: 'gs-sec-head' },
                      h(
                        'div',
                        { className: 'gs-row' },
                        h(
                          'span',
                          { className: above ? 'gs-badge gs-badge-green' : 'gs-badge gs-badge-rose' },
                          above ? '▲ Acima da baseline' : '▼ Abaixo da baseline'
                        ),
                        h('span', { className: 'gs-chip' }, v.formato || 'longo'),
                        v.data_publicacao ? h('span', { className: 'gs-dim gs-mono' }, v.data_publicacao) : null,
                        v.duracao ? h('span', { className: 'gs-dim gs-mono' }, `· ${v.duracao}`) : null
                      ),
                      h(
                        'div',
                        { className: 'gs-row' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-btn gs-btn-sm',
                            onClick: () => toggleExpand(v.id)
                          },
                          isExpanded ? 'Recolher detalhes' : 'Ver origens, tags & desc.'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gs-btn gs-btn-sm',
                            onClick: () => {
                              const prompt = `Audite o vídeo "${v.titulo}" (id=${v.id}). Dados reais: ${fmtNum(m.views)} views, ${fmtNum(m.impressoes)} impressões, CTR ${fmtPct(m.ctr, 1)} (baseline ${fmtPct(longCtr, 2)}), retenção média ${fmtPct(m.retencao_media, 1)} (${m.duracao_media || '—'}), watch time ${m.watch_time_horas ?? '—'}h, espectadores únicos ${fmtNum(m.espectadores_unicos)}. Aponte o gargalo principal do funil e 2 hipóteses testáveis para o próximo vídeo.`
                              void dispatchToHermes(prompt, { submit: true, label: `Auditoria: ${v.titulo}` })
                            }
                          },
                          'Auditar no Hermes'
                        )
                      )
                    ),
                    h('h3', { style: { margin: 0, fontSize: '16px', fontWeight: 750 } }, v.titulo || v.id),
                    v.angulo ? h('div', { style: { fontSize: '12.5px', color: 'var(--gs-text-2)' } }, v.angulo) : null,
                    h(
                      'div',
                      { className: 'gs-kpi-grid' },
                      h(
                        'div',
                        { className: 'gs-kpi', style: { background: 'var(--gs-bg)', padding: '9px 11px' } },
                        h('span', { className: 'gs-kpi-label' }, 'Views · Únicos'),
                        h('span', { className: 'gs-kpi-val', style: { fontSize: '18px' } }, fmtNum(m.views)),
                        h('span', { className: 'gs-kpi-sub' }, `Únicos: ${fmtNum(m.espectadores_unicos)}`)
                      ),
                      h(
                        'div',
                        { className: 'gs-kpi', style: { background: 'var(--gs-bg)', padding: '9px 11px' } },
                        h('span', { className: 'gs-kpi-label' }, 'Impressões · CTR'),
                        h('span', { className: 'gs-kpi-val', style: { fontSize: '18px' } }, fmtPct(m.ctr, 1)),
                        h(
                          'span',
                          { className: 'gs-kpi-sub', style: { color: ctrDelta >= 0 ? 'var(--gs-low)' : 'var(--gs-high)' } },
                          `${fmtNum(m.impressoes)} imp · ${ctrDelta !== null ? `${ctrDelta >= 0 ? '+' : ''}${ctrDelta.toFixed(2)} p.p.` : ''}`
                        )
                      ),
                      h(
                        'div',
                        { className: 'gs-kpi', style: { background: 'var(--gs-bg)', padding: '9px 11px' } },
                        h('span', { className: 'gs-kpi-label' }, 'Retenção · Watch Time'),
                        h('span', { className: 'gs-kpi-val', style: { fontSize: '18px' } }, fmtPct(m.retencao_media, 1)),
                        h('span', { className: 'gs-kpi-sub' }, `${m.duracao_media || '—'} · ${m.watch_time_horas ?? '—'}h`)
                      ),
                      h(
                        'div',
                        { className: 'gs-kpi', style: { background: 'var(--gs-bg)', padding: '9px 11px' } },
                        h('span', { className: 'gs-kpi-label' }, 'Likes · Inscritos'),
                        h('span', { className: 'gs-kpi-val', style: { fontSize: '18px' } }, m.pct_gostei != null ? fmtPct(m.pct_gostei, 1) : fmtNum(m.likes)),
                        h('span', { className: 'gs-kpi-sub' }, `${fmtNum(m.likes)} 👍 / ${fmtNum(m.deslikes ?? 0)} 👎 · +${fmtNum(m.inscritos_ganhos)} sub`)
                      )
                    )
                  )
                ),
                // Detalhes expandidos: tabela completa por origem + Teste A/B + Demografia + Descrição + Tags
                isExpanded
                  ? h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: '14px', borderTop: '1px solid var(--gs-border)', paddingTop: '12px' } },
                      allOriginKeys.length
                        ? h(
                            'div',
                            { style: { overflowX: 'auto' } },
                            h('div', { className: 'gs-label' }, 'Como os espectadores encontraram este vídeo (por origem)'),
                            h(
                              'table',
                              { className: 'gs-traffic-table' },
                              h(
                                'thead',
                                null,
                                h(
                                  'tr',
                                  null,
                                  h('th', null, 'Origem de tráfego'),
                                  h('th', null, 'Impressões'),
                                  h('th', null, 'CTR'),
                                  h('th', null, 'Views'),
                                  h('th', null, 'Duração média'),
                                  h('th', null, 'Watch time (h)')
                                )
                              ),
                              h(
                                'tbody',
                                null,
                                allOriginKeys.map(k =>
                                  h(
                                    'tr',
                                    { key: k },
                                    h('td', null, SOURCE_LABELS[k] || k),
                                    h(
                                      'td',
                                      null,
                                      impSources[k] != null
                                        ? `${fmtNum(impSources[k])}${impPctSources[k] != null ? ` (${fmtPct(impPctSources[k], 1)})` : ''}`
                                        : '—'
                                    ),
                                    h('td', null, ctrSources[k] != null ? fmtPct(ctrSources[k], 2) : '—'),
                                    h(
                                      'td',
                                      null,
                                      viewSources[k] != null
                                        ? `${fmtNum(viewSources[k])}${viewPctSources[k] != null ? ` (${fmtPct(viewPctSources[k], 1)})` : ''}`
                                        : '—'
                                    ),
                                    h('td', null, durSources[k] || '—'),
                                    h(
                                      'td',
                                      null,
                                      wtSources[k] != null
                                        ? `${String(wtSources[k]).replace('.', ',')}h${wtPctSources[k] != null ? ` (${fmtPct(wtPctSources[k], 1)})` : ''}`
                                        : '—'
                                    )
                                  )
                                )
                              )
                            )
                          )
                        : null,
                      abVariants.length
                        ? h(
                            'div',
                            { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
                            h('div', { className: 'gs-label', style: { marginBottom: 0 } }, 'Teste A/B de Thumbnail'),
                            abVariants.map(vr =>
                              h(
                                'div',
                                { key: vr.numero, className: 'gs-bar-row' },
                                h(
                                  'span',
                                  { style: { fontWeight: vr.vencedora ? 700 : 500, color: vr.vencedora ? 'var(--gs-low)' : 'var(--gs-text-2)' } },
                                  `${vr.vencedora ? '★ ' : ''}${vr.texto_na_imagem || `Variante ${vr.numero}`}`
                                ),
                                h(
                                  'div',
                                  { className: 'gs-bar-track' },
                                  h('div', {
                                    className: `gs-bar-fill ${vr.vencedora ? 'gs-bar-fill-green' : 'gs-bar-fill-amber'}`,
                                    style: { width: `${Math.min(100, (vr.porcentagem_tempo_de_exibicao || 0) * 2)}%` }
                                  })
                                ),
                                h('span', { className: 'gs-mono', style: { textAlign: 'right' } }, fmtPct(vr.porcentagem_tempo_de_exibicao, 1))
                              )
                            )
                          )
                        : null,
                      m.publico_principal
                        ? h('div', { style: { fontSize: '12px', color: 'var(--gs-text-2)' } }, h('strong', null, 'Demografia principal: '), m.publico_principal)
                        : null,
                      v.descricao
                        ? h(
                            'div',
                            null,
                            h('div', { className: 'gs-label' }, 'Descrição'),
                            h('div', { className: 'gs-desc-box' }, v.descricao)
                          )
                        : null,
                      Array.isArray(v.tags) && v.tags.length
                        ? h(
                            'div',
                            null,
                            h('div', { className: 'gs-label' }, `Tags (${v.tags.length})`),
                            h(
                              'div',
                              { className: 'gs-skill-chips' },
                              v.tags.map((t, i) => h('span', { key: i, className: 'gs-chip' }, t))
                            )
                          )
                        : null,
                      !diskFolder && v._has_local_thumb && v.thumbnail?.arquivo
                        ? h(
                            'div',
                            { className: 'gs-row' },
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'gs-btn gs-btn-sm',
                                onClick: () => void pluginCtx?.os?.revealPath?.(v.thumbnail.arquivo)
                              },
                              'Abrir thumbnail na pasta'
                            )
                          )
                        : null
                    )
                  : null
              )
            })
          )
    )
  }

  // ABA: PAINEL
  const renderPainelTab = () => {
    const base = diskData.baseline
    const longCtr = typeof base?.longo?.ctr === 'number' ? base.longo.ctr : null
    const maxCtr = Math.max((longCtr ?? 0) * 1.4, ...sortedVideos.map(v => Number(v.metricas?.ctr) || 0), 1)

    const quickActions = [
      {
        title: 'Minerar Outliers (BR/US)',
        desc: 'Pesquisa outliers e propõe ângulos originais com foco no molde ativo.',
        prompt: activeMolde
          ? buildMoldePrompt({ molde: activeMolde, style: activeStyle, mode: 'radar', entry: '' })
          : 'Pesquise 5 pautas outliers recentes e proponha ângulos originais para o canal.'
      },
      {
        title: 'Embalagem A/B/C (Título + Capa)',
        desc: 'Cria 3 pares de título + conceito visual complementar sem redundância.',
        prompt: `Para o molde ${activeMolde?.name || 'Meu Canal'}, pergunte qual pauta vamos embalar e gere 3 pares A/B/C de título + thumbnail.`
      },
      {
        title: 'Hook 0–30s de Alta Retenção',
        desc: 'Estrutura abertura cirúrgica confirmando o Contrato do Clique.',
        prompt: 'Vou te mandar o título e a thumbnail escolhidos para fecharmos o hook de 0–30 segundos antes do roteiro.'
      },
      {
        title: 'Sincronizar YouTube Studio',
        desc: syncReady ? 'Varre vídeos longos novos e registra as métricas na base do servidor.' : SYNC_SETUP_MESSAGE,
        disabled: !syncReady,
        action: () => {
          updateState({ activeTab: 'engajamento' })
          setSyncModalOpen(true)
        }
      }
    ]

    return h(
      Fragment,
      null,
      h(
        'div',
        { className: 'gs-sec-head' },
        h(
          'div',
          { className: 'gs-sec-title-wrap' },
          h('h1', { className: 'gs-sec-title' }, 'Painel de Controle'),
          h('span', { className: 'gs-sec-sub' }, `Perfil Hermes: ${profileName} · Gateway: ${gatewayState || 'idle'}`)
        ),
        h(
          'div',
          { className: 'gs-row' },
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: exportJson }, 'Exportar JSON'),
          h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => importInputRef.current?.click() }, 'Importar JSON'),
          h('input', {
            ref: importInputRef,
            type: 'file',
            accept: 'application/json',
            style: { display: 'none' },
            onChange: importJson
          }),
          diskFolder
            ? h('button', { type: 'button', className: 'gs-btn gs-btn-green gs-btn-sm', onClick: saveBackupToFolder }, 'Salvar em _moldes/')
            : null
        )
      ),
      h(
        'div',
        { className: 'gs-kpi-grid' },
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'Moldes configurados'),
          h('span', { className: 'gs-kpi-val' }, state.moldes.length),
          h('span', { className: 'gs-kpi-sub' }, `Ativo: ${activeMolde?.emoji || ''} ${activeMolde?.name || '—'}`)
        ),
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'Estilos de edição'),
          h('span', { className: 'gs-kpi-val' }, allStyles.length),
          h('span', { className: 'gs-kpi-sub' }, `${state.customStyles.length} customizados por você`)
        ),
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'Banco de Ideias'),
          h('span', { className: 'gs-kpi-val' }, allIdeas.length),
          h('span', { className: 'gs-kpi-sub' }, `${diskData.historyIdeas.length} sincronizadas do YAML`)
        ),
        h(
          'div',
          { className: 'gs-kpi' },
          h('span', { className: 'gs-kpi-label' }, 'Vídeos na fila Upload'),
          h('span', { className: 'gs-kpi-val' }, state.uploads.filter(u => u.stage !== 'published').length),
          h('span', { className: 'gs-kpi-sub' }, `${state.uploads.filter(u => u.stage === 'published').length} publicados`)
        )
      ),
      // Bloco de Conexão + Gráfico de CTR
      h(
        'div',
        { className: 'gs-form-grid' },
        h(
          'div',
          { className: 'gs-card' },
          h('div', { className: 'gs-label', style: { marginBottom: 0 } }, 'Importar dados de uma pasta local (opcional)'),
          diskFolder
            ? h(
                Fragment,
                null,
                h('strong', { style: { fontSize: '14px' } }, diskFolder.name),
                h(
                  'div',
                  { style: { fontSize: '12px', color: 'var(--gs-text-2)' } },
                  `Última sincronização: ${diskData.lastSync || '—'} · ${diskData.historyIdeas.length} pautas · ${diskData.videos.length} vídeos`
                ),
                h(
                  'div',
                  { className: 'gs-row' },
                  h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: () => void syncFromFolder(diskFolder) }, 'Recarregar dados'),
                  h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: connectFolder, disabled: choosingFolder }, 'Trocar pasta'),
                  h('button', { type: 'button', className: 'gs-btn gs-btn-sm', onClick: disconnectFolder, disabled: choosingFolder }, 'Voltar à base do servidor')
                )
              )
            : h(
                Fragment,
                null,
                h('p', { className: 'gs-muted', style: { margin: 0 } }, 'O Genie Studio usa a base do servidor por padrão. Se escolher uma pasta, suas pautas e métricas serão lidas localmente nesta visita; a seleção não será reaberta automaticamente.'),
                h('button', { type: 'button', className: 'gs-btn gs-btn-green', onClick: connectFolder, disabled: choosingFolder }, 'Escolher pasta para importar')
              )
        ),
        h(
          'div',
          { className: 'gs-card' },
          h(
            'div',
            { className: 'gs-sec-head' },
            h('div', { className: 'gs-label', style: { marginBottom: 0 } }, longCtr == null ? 'CTR por vídeo (sem baseline)' : `CTR por vídeo vs Baseline (${fmtPct(longCtr, 2)})`),
            h('span', { className: 'gs-dim gs-mono' }, `${sortedVideos.length} vídeos`)
          ),
          sortedVideos.length === 0
            ? h('div', { className: 'gs-dim', style: { fontSize: '12.5px' } }, 'Nenhuma métrica disponível na base selecionada.')
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                sortedVideos.slice(0, 6).map(v => {
                  const ctr = typeof v.metricas?.ctr === 'number' ? v.metricas.ctr : null
                  const pct = Math.min(100, ((ctr ?? 0) / maxCtr) * 100)
                  return h(
                    'div',
                    { key: v.id, className: 'gs-bar-row' },
                    h(
                      'span',
                      { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--gs-text-2)' }, title: v.titulo },
                      v.titulo
                    ),
                    h(
                      'div',
                      { className: 'gs-bar-track' },
                      h('div', {
                        className: `gs-bar-fill ${ctr == null || longCtr == null ? '' : ctr >= longCtr ? 'gs-bar-fill-green' : 'gs-bar-fill-rose'}`,
                        style: { width: `${pct}%` }
                      })
                    ),
                    h('span', { className: 'gs-mono', style: { textAlign: 'right' } }, fmtPct(ctr, 1))
                  )
                })
              )
        )
      ),
      // Atalhos rápidos de 1 clique
      h(
        'section',
        { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('h2', { className: 'gs-sec-title', style: { fontSize: '17px' } }, 'Ações rápidas no Hermes'),
        h(
          'div',
          { className: 'gs-kpi-grid' },
          quickActions.map(act =>
            h(
              'div',
              { key: act.title, className: 'gs-card', style: { justifyContent: 'space-between' } },
              h(
                'div',
                null,
                h('strong', { style: { fontSize: '13.5px', display: 'block', marginBottom: '4px' } }, act.title),
                h('div', { style: { fontSize: '12px', color: 'var(--gs-text-2)' } }, act.desc)
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'gs-btn gs-btn-sm',
                  disabled: act.disabled,
                  style: { alignSelf: 'flex-start' },
                  onClick: () =>
                    act.action
                      ? act.action()
                      : void dispatchToHermes(act.prompt, { submit: false, label: act.title })
                },
                act.action ? 'Sincronizar agora →' : 'Abrir no Hermes →'
              )
            )
          )
        )
      )
    )
  }

  // Navegação principal: operação primeiro, especialidades no menu Ferramentas.
  const navItems = [
    { id: 'ideias', label: 'Ideias' }, { id: 'moldes', label: 'Moldes' },
    { id: 'upload', label: 'Upload' }, { id: 'painel', label: 'Painel' }
  ]
  const tools = [
    { id: 'outlier-gap', label: 'Outliers & Gap BR/US', icon: 'flame' },
    { id: 'keyword-companion', label: 'Keyword & Títulos', icon: 'pulse' },
    { id: 'niche-finder', label: 'Niche Finder', icon: 'telescope' },
    { id: 'niche-research', label: 'Niche Finder • Pesquisa', icon: 'search' },
    { id: 'thumb-lab', label: 'Thumb Lab', icon: 'file-media' },
    { id: 'engajamento', label: 'Engajamento', icon: 'graph' },
    { id: 'editorial', label: 'Laboratório', icon: 'beaker' }
  ]
  const activeNav = navItems.find(item => item.id === state.activeTab)
  const activeTool = tools.find(item => item.id === state.activeTab)
  const activeSectionLabel = activeTool?.label || activeNav?.label || 'Genie Studio'
  const activeSectionIcon = activeTool?.icon || 'layers'
  const connected = Boolean(backendAvailable || diskFolder)
  const connectionLabel = diskData.loading ? 'Lendo…' : diskFolder?.name || (backendAvailable ? 'Base do servidor' : 'Base indisponível')
  const connectionHint = diskFolder ? `Recarregar dados de ${diskFolder.name}` : 'Atualizar base do servidor'
  const selectSection = id => {
    if (toolsRef.current) toolsRef.current.open = false
    updateState({ activeTab: id })
    studioScroll.current?.scrollTo?.({ top: 0 })
  }
  return h(
    'div',
    { className: 'gs-root', 'data-theme': state.theme },
    h('header', { className: 'gs-topbar' },
      h('div', { className: 'gs-topbar-inner' },
        h('div', { className: 'gs-wordmark' },
          h('span', { className: 'gs-wordmark-mark', 'aria-hidden': true }, h(Codicon, { name: 'layers', size: '0.82rem' })), 'Genie Studio'),
        h('nav', { className: 'gs-nav', 'aria-label': 'Seções do Genie Studio' },
          navItems.map(item => h('button', {
            key: item.id, type: 'button', className: 'gs-nav-btn',
            'data-active': String(state.activeTab === item.id), 'aria-current': state.activeTab === item.id ? 'page' : undefined,
            onClick: () => selectSection(item.id)
          }, item.label)),
          h('details', {
            ref: toolsRef, className: 'gs-tools',
            onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false },
            onKeyDown: e => {
              if (e.key !== 'Escape' || !e.currentTarget.open) return
              e.preventDefault()
              e.stopPropagation()
              e.currentTarget.open = false
              e.currentTarget.firstElementChild.focus()
            }
          },
            h('summary', { className: 'gs-nav-btn', 'data-active': String(Boolean(activeTool)), 'aria-label': activeTool ? `Ferramentas — ${activeTool.label}` : undefined },
              activeTool ? activeTool.label : 'Ferramentas',
              h('span', { className: 'gs-tools-caret', 'aria-hidden': true }, h(Codicon, { name: 'chevron-down', size: '.68rem' }))),
            h('div', { className: 'gs-tools-menu' }, tools.map(item => h('button', {
              key: item.id, type: 'button', className: 'gs-tool-option', 'aria-current': state.activeTab === item.id ? 'page' : undefined,
              onClick: () => { selectSection(item.id); toolsRef.current?.firstElementChild?.focus() }
            }, h(Codicon, { name: item.icon }), item.label))))))),
    h('div', { className: 'gs-subbar' },
      h('div', { className: 'gs-subbar-left' },
        h('span', { className: 'gs-subbar-title' },
          h(Codicon, { name: activeSectionIcon, size: '0.85rem' }),
          activeSectionLabel),
        activeMolde ? h('span', { className: 'gs-subbar-molde', title: `Molde ativo: ${activeMolde.name}` }, `${activeMolde.emoji || '🎬'} ${activeMolde.name}`) : null),
      h('div', { className: 'gs-topbar-right' },
        h('button', {
          type: 'button', className: 'gs-pill-btn gs-connect', 'data-connected': String(connected), 'aria-label': connectionHint, title: connectionHint,
          onClick: diskFolder ? () => void syncFromFolder(diskFolder) : () => { void syncFromBackend(); void checkSyncStatus() }
        }, h('span', { 'aria-hidden': true, className: connected ? 'gs-dot gs-dot-green' : 'gs-dot gs-dot-muted' }), h('span', { className: 'gs-connect-copy' }, connectionLabel)),
        h('label', { className: 'gs-theme-picker' },
          h('span', { 'aria-hidden': true }, h(Codicon, { name: 'color-mode', size: '0.72rem' })),
          h('select', { 'aria-label': 'Tema do Studio', value: state.theme, onChange: e => updateState({ theme: e.target.value }) },
            h('option', { value: 'dark' }, 'Escuro'), h('option', { value: 'light' }, 'Claro'), h('option', { value: 'hermes' }, 'Hermes'))))),
    h(
      'main',
      { ref: studioScroll, className: 'gs-scroll', 'data-section': state.activeTab },
      h(
        'div',
        { className: 'gs-container' },
        state.activeTab === 'moldes' ? renderMoldesTab() : null,
        state.activeTab === 'ideias' ? renderIdeiasTab() : null,
        state.activeTab === 'outlier-gap'
          ? h(OutlierGapTab, {
              activeMolde,
              onDispatchHermes: prompt => void dispatchToHermes(prompt, { submit: true, label: 'Outliers & Gap BR/US' }),
              onOpenInGap: q => {
                setGapPrefillQuery(String(q || ''))
                setIdeasSubTab('gap')
                updateState({ activeTab: 'ideias' })
              },
              onOpenInKeyword: q => {
                setKwPrefillQuery(String(q || ''))
                updateState({ activeTab: 'keyword-companion' })
              },
              onOpenInThumbLab: q => {
                setThumbLabPrefill({ subTab: 'visual-gap', query: String(q || '') })
                updateState({ activeTab: 'thumb-lab' })
              }
            })
          : null,
        state.activeTab === 'keyword-companion'
          ? h(KeywordCompanionTab, {
              activeMolde,
              initialQuery: kwPrefillQuery,
              onDispatchHermes: prompt => void dispatchToHermes(prompt, { submit: true, label: 'Keyword & Títulos' }),
              onOpenInThumbLab: q => {
                setThumbLabPrefill({ subTab: 'visual-gap', query: String(q || '') })
                updateState({ activeTab: 'thumb-lab' })
              }
            })
          : null,
        state.activeTab === 'niche-research' ? h(NicheResearchPane) : null,
        state.activeTab === 'niche-finder'
          ? h(NicheFinderTab, {
              activeMolde,
              initialSeoPrefill: nfPrefill,
              onDispatchHermes: prompt => void dispatchToHermes(prompt, { submit: true, label: 'Niche Finder' }),
              onOpenInGap: q => {
                setGapPrefillQuery(String(q || ''))
                setIdeasSubTab('gap')
                updateState({ activeTab: 'ideias' })
              },
              onOpenInThumbLab: q => {
                setThumbLabPrefill({ subTab: 'visual-gap', query: String(q || '') })
                updateState({ activeTab: 'thumb-lab' })
              }
            })
          : null,
        state.activeTab === 'thumb-lab'
          ? h(ThumbLabTab, {
              activeMolde,
              initialSubTab: thumbLabPrefill.subTab,
              initialQuery: thumbLabPrefill.query,
              onDispatchHermes: prompt => void dispatchToHermes(prompt, { submit: true, label: 'Thumb Lab' })
            })
          : null,
        state.activeTab === 'upload' ? h(UploadQueue, {
          uploads: state.uploads, moldes: state.moldes, styles: allStyles, activeMolde,
          onSave: saveUploadItem, onMove: moveUploadStage, onToggle: toggleUploadCheck, onRemove: deleteUploadItem
        }) : null,
        state.activeTab === 'engajamento' ? renderEngajamentoTab() : null,
        state.activeTab === 'painel' ? renderPainelTab() : null,
        state.activeTab === 'editorial' ? h(EditorialLab) : null
      )
    ),
    h(MoldeModal, {
      open: moldeModal.open,
      initial: moldeModal.editing,
      allStyles,
      onClose: () => setMoldeModal({ open: false, editing: null }),
      onSave: saveMolde,
      onDelete: deleteMolde
    }),
    h(StyleInspectorModal, {
      style: inspectStyle,
      activeMolde,
      isApplied: Boolean(inspectStyle && activeMolde?.defaultStyleId === inspectStyle.id),
      onClose: () => setInspectStyle(null),
      onApply: applyStyleToActiveMolde,
      onDelete: deleteCustomStyle
    }),
    h(CreateStyleModal, {
      open: createStyleOpen,
      onClose: () => setCreateStyleOpen(false),
      onSave: saveCustomStyle
    }),
    h(IdeaModal, {
      open: ideaModalOpen,
      onClose: () => setIdeaModalOpen(false),
      onSave: addLocalIdea
    }),

    h(SyncYouTubeModal, {
      open: syncModalOpen,
      syncStatus: ytSync,
      syncReady,
      onClose: () => setSyncModalOpen(false),
      onStart: opts => void startYouTubeSync(opts)
    }),
    h(HuntModal, {
      open: huntModalOpen,
      defaultMode: ideasSubTab === 'shorts' || ideasMode === 'shorts' ? 'shorts' : 'longos',
      onClose: () => setHuntModalOpen(false),
      onRun: opts => void runIdeasHunt(opts)
    })
  )
}

// ── Statusbar Quick Pill ─────────────────────────────────────────────────────

function StudioStatusPill() {
  return h(
    Tip,
    { label: 'Abrir Genie Studio' },
    h(
      'button',
      {
        type: 'button',
        className: 'gs-sb-pill',
        onClick: () => host.navigate(ROUTE_PATH)
      },
      h(Codicon, { name: 'layers', size: '0.75rem' }),
      h('span', null, 'Genie Studio')
    )
  )
}

// ── Registro do Plugin Nativo Hermes Desktop ─────────────────────────────────

export default {
  id: ID,
  name: 'Genie Studio',
  description:
    'Central de produção audiovisual integrada ao Hermes: Ideias, Moldes, Upload, Engajamento, Painel e Laboratório Editorial.',
  defaultEnabled: true,

  register(ctx) {
    pluginCtx = ctx

    if (!document.getElementById(STYLE_EL_ID)) {
      const styleEl = document.createElement('style')
      styleEl.id = STYLE_EL_ID
      styleEl.textContent = STUDIO_CSS
      document.head.appendChild(styleEl)
    }

    ctx.onDispose(() => {
      document.getElementById(STYLE_EL_ID)?.remove()
    })

    ctx.registerMany([
      {
        id: 'page',
        area: ROUTES_AREA,
        title: 'Genie Studio',
        data: { path: ROUTE_PATH },
        render: () => h(GenieStudioRoute)
      },
      {
        id: 'nav',
        area: SIDEBAR_NAV_AREA,
        order: 45,
        data: { codicon: 'layers', label: 'Genie Studio', path: ROUTE_PATH }
      },
      {
        id: 'status',
        area: STATUSBAR_AREAS.right,
        order: 75,
        render: () => h(StudioStatusPill)
      },
      {
        id: 'open',
        area: PALETTE_AREA,
        data: {
          id: `${ID}.open`,
          action: `${ID}.open`,
          label: 'Abrir Genie Studio',
          keywords: ['studio', 'genie', 'moldes', 'estilos', 'youtube', 'upload', 'ideias', 'engajamento'],
          run: () => host.navigate(ROUTE_PATH)
        }
      },
      {
        id: 'open-keybind',
        area: KEYBINDS_AREA,
        data: {
          id: `${ID}.open`,
          category: 'view',
          defaults: ['mod+alt+g'],
          label: 'Abrir Genie Studio',
          run: () => host.navigate(ROUTE_PATH)
        }
      }
    ])
  }
}
