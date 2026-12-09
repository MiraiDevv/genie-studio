"""Deterministic public YouTube Data API v3 market-research collector (stdlib only)."""
import argparse
import json
from pathlib import Path
import sys

REGIONS = {'en':'US', 'pt':'BR', 'es':'MX', 'de':'DE', 'fr':'FR'}
CATEGORIES = ('27','28','24','22','25','26','19','20')
DURATIONS = {'shorts':('short',), 'longos':('medium','long'), 'ambos':('short','medium','long')}


def priority_group(request,keywords,t):
    priority=request.get('priority')
    if priority=='Menos categorias':
        terms=[str(x) for x in (request.get('categories') or CATEGORIES)] if t['category'] else keywords[t['language']]
        return terms.index(t['category'] or t['query'])
    if priority in ('Shorts primeiro','Longos primeiro'):
        return (t['duration']=='short') != (priority=='Shorts primeiro')
    return request['languages'].index(t['language'])


def plan(request, keywords):
    mode = request['mode']
    langs = request['languages']
    if mode not in ('A','B') or not isinstance(langs,list) or not langs or len(set(langs)) != len(langs) or any(x not in REGIONS for x in langs):
        raise ValueError('Expected mode A/B and ordered, unique languages en/pt/es/de/fr')
    if request['format'] not in DURATIONS:
        raise ValueError('Expected format shorts/longos/ambos')
    cats = [str(x) for x in (request.get('categories') or CATEGORIES)]
    if any(x not in CATEGORIES for x in cats) or len(set(cats)) != len(cats):
        raise ValueError('Invalid categories')
    tasks = []
    for lang in langs:
        terms = keywords.get(lang,[]) if mode == 'B' else cats
        if mode == 'B' and (not isinstance(terms,list) or any(not isinstance(t,str) or not t.strip() or len(t)>500 for t in terms) or not 5 <= len(set(terms)) == len(terms) <= 7):
            raise ValueError('Provide 5 to 7 distinct native keywords per language')
        for term in terms:
            for duration in DURATIONS[request['format']]:
                tasks.append(dict(language=lang,region=REGIONS[lang],duration=duration,window=21 if mode=='A' else 30,category=term if mode=='A' else None,query=term if mode=='B' else None,order='viewCount'))
    n=sum(x['language']==langs[0] for x in tasks)
    rank=lambda t:priority_group(request,keywords,t)
    return dict(searches=len(tasks),pilot_searches=n,tasks=sorted(tasks[:n],key=rank)+sorted(tasks[n:],key=rank))


import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
import os
import sqlite3
import urllib.error
import urllib.parse
import urllib.request

UTC = timezone.utc


def now():
    return datetime.now(UTC)


def pacific_day(t):
    # Current US DST rules, including Windows installations without IANA tzdata.
    def sunday(month, n):
        first = datetime(t.year,month,1,tzinfo=UTC)
        return first + timedelta(days=(6-first.weekday())%7 + 7*(n-1))
    daylight = sunday(3,2).replace(hour=10) <= t < sunday(11,1).replace(hour=9)
    return (t-timedelta(hours=7 if daylight else 8)).date().isoformat()


class Failure(Exception):
    """Only sanitized reason codes may cross the transport boundary."""


def key_for(_root):
    from hermes_cli.config import get_env_value_prefer_dotenv
    key = (get_env_value_prefer_dotenv('GENIE_STUDIO_YOUTUBE_API_KEY') or '').strip()
    if key:
        return key
    raise Failure('missingYouTubeKey')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None  # Never forward the secret header, including to another host.


def send(endpoint,params,key):
    url='https://www.googleapis.com/youtube/v3/'+endpoint+'?'+urllib.parse.urlencode(params)
    req=urllib.request.Request(url,headers={'X-goog-api-key':key,'Accept':'application/json'})
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=25) as r:
            return json.load(r)
    except urllib.error.HTTPError as exc:
        reason='http'+str(exc.code)
        try:
            error=json.load(exc)['error']
            raw=(error.get('errors') or [{}])[0].get('reason')
            if raw in ('quotaExceeded','dailyLimitExceeded','rateLimitExceeded','userRateLimitExceeded','commentsDisabled','playlistNotFound','videoNotFound','keyInvalid','accessNotConfigured','forbidden'):
                reason=raw
            elif 'quota' in str(error.get('message','')).lower(): reason='quotaExceeded'
        except (KeyError,ValueError,AttributeError,TypeError): pass
        finally: exc.close()
        raise Failure(reason) from None
    except (OSError,ValueError):
        raise Failure('networkOrInvalidResponse') from None


class Session:
    def __init__(self,request):
        if not request.get('folder'): raise ValueError('Explicit output folder required')
        self.root=Path(request['folder']).resolve()
        self.root.mkdir(parents=True,exist_ok=True)
        self.key=key_for(self.root)
        home=profile_home(); home.mkdir(parents=True,exist_ok=True)
        self.ledger=home/'niche-finder-quota.sqlite3'
        with closing(self.db()) as db:
            db.execute('CREATE TABLE IF NOT EXISTS spend(day TEXT, lane TEXT, endpoint TEXT)')
            db.execute('CREATE INDEX IF NOT EXISTS spend_day ON spend(day,lane)')
            db.execute('CREATE TABLE IF NOT EXISTS exhausted(day TEXT, bucket TEXT, reason TEXT, PRIMARY KEY(day,bucket))')

    def db(self):
        return sqlite3.connect(self.ledger,timeout=20,isolation_level=None)

    def quota(self,db=None):
        if db is None:
            with closing(self.db()) as db: return self.quota(db)
        day=pacific_day(now())
        counts=dict(db.execute('SELECT lane,count(*) FROM spend WHERE day=? GROUP BY lane',(day,)))
        d,a,o=(counts.get(k,0) for k in ('discovery','auxiliary','other'))
        blocked=dict(db.execute('SELECT bucket,reason FROM exhausted WHERE day=?',(day,)))
        tomorrow=datetime.fromisoformat(day).replace(tzinfo=UTC)+timedelta(days=1)
        reset=tomorrow+timedelta(hours=7)
        if pacific_day(reset)==day: reset+=timedelta(hours=1)
        remaining=0 if 'search' in blocked else max(0,100-d-a)
        return dict(day_pacific=day,reset_at_utc=iso(reset),discovery=d,auxiliary=a,other_units=o,searches=d+a,
                    remaining_searches=remaining,remaining_discovery=min(remaining,max(0,70-d)),
                    remaining_auxiliary=min(remaining,max(0,30-a)),server_exhausted=blocked,
                    accounting='profile-local attempts; other clients not visible')

    def call(self,endpoint,params,lane='other'):
        if (endpoint=='search' and lane not in ('discovery','auxiliary')) or (endpoint!='search' and lane!='other'):
            raise ValueError('Invalid quota lane for endpoint')
        bucket='search' if endpoint=='search' else 'other'
        for attempt in range(3):
            day=self.reserve(endpoint,lane,bucket)
            try: return send(endpoint,params,self.key)
            except Failure as exc:
                reason=str(exc)
                if reason in ('quotaExceeded','dailyLimitExceeded'):
                    with closing(self.db()) as db:
                        db.execute('INSERT OR REPLACE INTO exhausted VALUES(?,?,?)',(day,bucket,reason))
                if attempt==2 or reason not in ('http429','rateLimitExceeded','userRateLimitExceeded'): raise
                time.sleep(2**attempt)

    def reserve(self,endpoint,lane,bucket):
        with closing(self.db()) as db:
            db.execute('BEGIN IMMEDIATE')
            q=self.quota(db)
            if bucket in q['server_exhausted']: raise Failure(q['server_exhausted'][bucket])
            if (lane=='other' and q['other_units']>=10000) or (lane!='other' and (not q['remaining_searches'] or q[lane]>=(70 if lane=='discovery' else 30))):
                raise Failure('localQuotaLimit')
            db.execute('INSERT INTO spend VALUES(?,?,?)',(q['day_pacific'],lane,endpoint)); db.commit()
        return q['day_pacific']


def preflight(request):
    s=Session(request)
    s.call('videos',dict(part='id',id='jNQXAC9IVRw',fields='items(id)'))
    return dict(ok=True,quota=s.quota(),note='Key accepted; remaining server quota not verified.')


import hashlib
import re
import statistics
import tempfile
from contextlib import contextmanager


def iso(t):
    return t.astimezone(UTC).isoformat(timespec='seconds').replace('+00:00','Z')


def date(s):
    return datetime.fromisoformat(s.replace('Z','+00:00'))


def save(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf8',dir=path.parent,delete=False) as f:
        try:
            json.dump(data,f,ensure_ascii=False,allow_nan=False); f.flush(); os.fsync(f.fileno())
        except BaseException:
            f.close(); os.unlink(f.name); raise
    os.replace(f.name,path)


def load(path,default):
    return json.loads(path.read_text(encoding='utf8')) if path.exists() else default


def digest(obj):
    return hashlib.sha256(json.dumps(obj,sort_keys=True,ensure_ascii=True).encode()).hexdigest()


class Research(Session):
    def __init__(self,request,progress):
        super().__init__(request)
        self.run_dir=Path(request.get('run_dir') or self.root/('PESQUISA_NICHO_'+now().strftime('%Y-%m-%d_%H%M%S_%f'))).resolve()
        if self.root not in self.run_dir.parents:
            raise ValueError('run_dir must be inside output root')
        self.progress=progress or (lambda msg:None)
        self.memo={'videos':{},'channels':{}}
        self.measured={}

    @contextmanager
    def locked(self,stage,signature):
        # OS releases the SQLite write lock after crashes; never remove stale PID files.
        with closing(sqlite3.connect(self.root/'collector-lock.sqlite3',timeout=3)) as lock:
            try: lock.execute('BEGIN IMMEDIATE')
            except sqlite3.OperationalError: raise Failure('researchRootBusy') from None
            self.state=load(self.root/'estado.json',{'days':{},'searches':{}})
            day=pacific_day(now()); stamp=self.state['days'].setdefault(day,iso(now()))
            manifest=self.run_dir/'collector-snapshot.json'
            doc=load(manifest,{}); stages=doc.setdefault('stages',{})
            self.job_key=digest([stage,signature]); active=self.state.setdefault('unfinished',{})
            if stage in stages and stages[stage]['key']!=self.job_key:
                raise ValueError('This output directory belongs to a different research request')
            checkpoint=stages.get(stage) or active.get(self.job_key) or {
                'key':self.job_key,'as_of':doc.get('as_of',stamp),'cache':digest([self.job_key,str(self.run_dir)])}
            self.snapshot=checkpoint['as_of']; self.cache=self.root/'bruto'/'checkpoints'/checkpoint['cache']
            stages[stage]=active[self.job_key]=checkpoint
            doc.setdefault('as_of',self.snapshot); save(manifest,doc); self.flush()
            yield self

    def finish(self,result,filename):
        result['quota']=self.quota()
        self.state.setdefault('quota_by_day',{})[result['quota']['day_pacific']]=result['quota']
        save(self.run_dir/filename,result)
        if not result['partial']: self.state['unfinished'].pop(self.job_key,None)
        self.flush()

    def cached_details(self,ep,params):
        path=self.cache/(digest([ep,params])+'.json'); record=load(path,None)
        if record is None:
            try: response=self.call(ep,params)
            except Failure as exc:
                if ep!='playlistItems' or str(exc)!='playlistNotFound': raise
                response={'items':[]}
            record={'measured_at':iso(now()),'response':response}; save(path,record)
        return record

    def flush(self):
        save(self.root/'estado.json',self.state)

    def search_request(self,t):
        p=dict(type='video',part='id',fields='nextPageToken,items(id/videoId)',maxResults=50,order=t['order'],relevanceLanguage=t['language'],regionCode=t['region'])
        for field,param in [('category','videoCategoryId'),('query','q'),('duration','videoDuration'),('page','pageToken')]:
            if t.get(field): p[param]=t[field]
        if t.get('window'):
            p['publishedAfter']=iso(date(self.snapshot)-timedelta(days=t['window']))
            p['publishedBefore']=self.snapshot
        h=digest([self.snapshot,p]); return p,h,self.root/'bruto'/(h+'.json')

    def search(self,t,lane):
        p,h,path=self.search_request(t)
        if path.is_file(): raw=load(path,None)
        else:
            raw=self.call('search',p,lane); save(path,raw)
        self.state['searches'].setdefault(h,dict(task=t,raw='bruto/'+h+'.json',day_pacific=pacific_day(now())))
        self.flush()
        return raw,h

    def details(self,ep,ids):
        ids=list(dict.fromkeys(ids)); store=self.memo[ep]; missing=[i for i in ids if i not in store]
        for offset in range(0,len(missing),50):
            batch=missing[offset:offset+50]
            record=self.cached_details(ep,dict(part='snippet,contentDetails,statistics',fields=FIELDS[ep],id=','.join(batch)))
            response=record['response']
            if ep=='videos': self.measured.update(dict.fromkeys(batch,date(record['measured_at'])))
            store.update(dict.fromkeys(batch)); store.update({x['id']:x for x in response['items'] if x['id'] in batch})
        return [store[i] for i in ids if store.get(i)]


FIELDS={'videos':'items(id,snippet(title,channelId,channelTitle,publishedAt,defaultAudioLanguage,defaultLanguage,tags,thumbnails),contentDetails/duration,statistics/viewCount)',
        'channels':'items(id,snippet(title,country,defaultLanguage,thumbnails),statistics(subscriberCount,hiddenSubscriberCount,videoCount,viewCount),contentDetails/relatedPlaylists/uploads)'}


def integer(value):
    return int(value) if str(value).isdigit() else None


def thumb(snippet):
    images=snippet.get('thumbnails',{})
    return next((images[x]['url'] for x in ('high','medium','default') if images.get(x,{}).get('url')),None)


def video_row(v,lang,fmt,at):
    sn=v['snippet']; vid=v['id']; published=sn['publishedAt']; raw=v['contentDetails'].get('duration','')
    match=re.fullmatch(r'P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?',raw)
    seconds=sum(int(x or 0)*factor for x,factor in zip(match.groups(),(86400,3600,60,1))) if match else None
    views=integer(v.get('statistics',{}).get('viewCount')); hours=(at-date(published)).total_seconds()/3600
    audio=(sn.get('defaultAudioLanguage') or '').lower().split('-')[0]
    return dict(channel_id=sn['channelId'],channel=sn.get('channelTitle',''),video_id=vid,title=sn['title'],language=lang,audio_language=audio or None,language_status=('verified' if audio==lang else 'mismatch' if audio else 'unverified'),format=fmt,duration_seconds=seconds,views=views,views_per_hour=views/hours if views is not None and hours>0 else None,published=published,measured_at=iso(at),thumbnail=thumb(sn),tags=sn.get('tags',[]),link='https://www.youtube.com/watch?v='+vid)


def fits(row):
    sec=row['duration_seconds']
    return sec is not None and (0<sec<=180 if row['format']=='shorts' else sec>=480)


def public_subs(ch):
    st=ch.get('statistics',{})
    return integer(st.get('subscriberCount')) if st.get('hiddenSubscriberCount') is False else None


def observed(s,t,lane):
    raw,h=s.search(t,lane)
    ids=[x['id']['videoId'] for x in raw['items'] if x.get('id',{}).get('videoId')]
    vs=s.details('videos',ids); channels={c['id']:c for c in s.details('channels',[v['snippet']['channelId'] for v in vs])}
    fmt=t.get('format') or ('shorts' if t.get('duration')=='short' else 'longos')
    rows=[]
    for v in vs:
        r=video_row(v,t['language'],fmt,s.measured[v['id']]); ch=channels.get(r['channel_id'],{}); subs=public_subs(ch)
        r.update(subscribers=subs,views_per_sub=r['views']/subs if subs and r['views'] is not None else None,format_source='duration_estimate')
        if r['language_status']=='mismatch' or not fits(r): continue
        if lane=='discovery' and (subs is None or subs>500000 or r['views'] is None or r['views']<20000): continue
        rows.append(r)
    trace=dict(task=t,returned=len(ids),eligible_videos=len(rows),eligible_channels=len({r['channel_id'] for r in rows}),next_page=raw.get('nextPageToken'))
    s.state['searches'][h]['yield']=trace; s.flush()
    return rows,trace


def playlist(s,pid):
    if not pid: return [],False
    memo=s.memo.setdefault('playlists',{})
    if pid not in memo:
        raw=s.cached_details('playlistItems',dict(part='contentDetails',fields='nextPageToken,items(contentDetails(videoId,videoPublishedAt))',playlistId=pid,maxResults=50))['response']
        items=[x['contentDetails'] for x in raw['items'] if x.get('contentDetails',{}).get('videoId')]
        memo[pid]=items,not raw.get('nextPageToken')
    return memo[pid]


def history(s,ch):
    count=integer(ch['statistics'].get('videoCount'))
    if count is None: return 'unverified',None,[]
    if count>50: return 'old_or_over_50',None,[]
    pid=ch.get('contentDetails',{}).get('relatedPlaylists',{}).get('uploads')
    uploads,complete=playlist(s,pid)
    stamps=[x['videoPublishedAt'] for x in uploads if x.get('videoPublishedAt')]
    if not stamps: return 'unverified',None,uploads
    first=min(stamps,key=date); age=now()-date(first)
    if age>timedelta(days=21): return 'old_or_over_50',first,uploads
    if not complete or len(stamps)!=count or age<timedelta(0): return 'unverified',None,uploads
    return 'new',first,uploads


def format_rows(s,ch,lang,fmt,uploads):
    cid=ch['id']; route='UUSH' if fmt=='shorts' else 'UULF'
    subset,complete=playlist(s,route+cid[2:]) if cid.startswith('UC') else ([],False)
    source='playlist' if subset else 'duration_estimate'
    if not subset:
        subset=uploads or playlist(s,ch['contentDetails']['relatedPlaylists']['uploads'])[0]
    vs=s.details('videos',[x['videoId'] for x in subset]); rows=[]
    for v in vs:
        if v['snippet']['channelId']!=cid: continue
        r=video_row(v,lang,fmt,s.measured[v['id']]); r['format_source']=source
        if fits(r): rows.append(r)
    return rows,source,complete


def new_channel(s,ch,lang,fmt,first,uploads,theme):
    rows,source,_=format_rows(s,ch,lang,fmt,uploads)
    matches=[r for r in rows if r['language_status']!='mismatch' and r['views'] is not None]
    ranked=sorted(matches,key=lambda r:(-r['views'],r['video_id']))
    views=[r['views'] for r in ranked]; best=ranked[0] if ranked else {}; subs=public_subs(ch)
    hits=sum(v>=10000 for v in views); best_views=best.get('views'); count=int(ch['statistics']['videoCount'])
    metrics_pass=bool(views and best_views>=20000 and hits>=3)
    verified=[r['views'] for r in ranked if r['language_status']=='verified']
    validated=source=='playlist' and max(verified,default=0)>=20000 and sum(v>=10000 for v in verified)>=3
    return dict(channel_id=ch['id'],name=ch['snippet']['title'],avatar=thumb(ch['snippet']),language=lang,theme=theme,country=ch['snippet'].get('country'),subscribers=subs,first_video=first,video_count=count,format_share=(100*len(rows)/count if count else None),format_source=source,median_views=statistics.median(views) if views else None,mean_views=statistics.mean(views) if views else None,over_10k=hits,best_views=best_views,best_link=best.get('link'),views_per_sub=best_views/subs if subs and views else None,views_per_hour=best.get('views_per_hour'),channel_views=integer(ch['statistics'].get('viewCount')),format=fmt,validated=validated,performance_pass=metrics_pass,format_estimated=source!='playlist',top_videos=ranked[:3])


def validate(s,result,request):
    seen=set(); old_channels=set()
    for r in sorted(result['videos'],key=lambda x:-(x['views_per_sub'] if x['views_per_sub'] is not None else -1)):
        cid,lang,fmt=r['channel_id'],r['language'],r['format']
        if (cid,lang,fmt) in seen: continue
        ch=s.memo['channels'][cid]
        status,first,uploads=history(s,ch)
        if status=='old_or_over_50' and (cid in old_channels or len(old_channels)<30):
            old_channels.add(cid); recent,source,complete=format_rows(s,ch,lang,fmt,uploads)
            if source=='playlist' and not any(v['video_id']==r['video_id'] for v in recent):
                if complete: continue  # Try the next discovery hit for this channel and format.
                source='duration_estimate'  # The highlight could be on a later page.
            others=[v['views'] for v in recent if v['video_id']!=r['video_id'] and v['views'] is not None][:30]
            median=statistics.median(others) if len(others)>=5 else None
            multiple=r['views']/median if median else None
            status='insufficient_base' if median is None else 'zero_median' if not median else 'outlier' if multiple>=3 else 'below_threshold'
            if status!='below_threshold':
                result['ideas'].append(dict(channel_id=cid,language=lang,format=fmt,origin='old_channel',title=r['title'],video_id=r['video_id'],link=r['link'],views=r['views'],baseline_median=median,baseline_n=len(others),multiple=multiple,status=status,format_source=source))
        elif status=='new':
            result['channels'].append(new_channel(s,ch,lang,fmt,first,uploads,request.get('topic') or ''))
            save(s.run_dir/'collection.json',result)
        seen.add((cid,lang,fmt))


FORMAT_TERMS={'pt':'curiosidades explicadas','en':'facts explained','es':'curiosidades explicadas',
              'de':'einfach erklärt','fr':'histoires expliquées'}


def adapt_slot(slot,traces,productive):
    task=dict(slot,window=7)
    if (slot['category'],slot['duration']) in productive: return task,None
    local=[t for t in traces if t['task']['language']==slot['language'] and t['task']['duration']==slot['duration']]
    if not local: return task,None  # no productive pilot categories: try the shorter window first
    for hit in sorted(local,key=lambda h:-h['eligible_channels']):
        if not hit['eligible_channels'] or not hit['next_page'] or hit['task'].get('page'): continue
        followup=dict(hit['task'],page=hit['next_page'])
        if not any(t['task']==followup for t in local):
            return followup,f"{slot['language']}/{slot['duration']}: categoria {slot['category']} cedeu a busca à página 2 de {followup['category']}."
    task['query']=FORMAT_TERMS[slot['language']]
    return task,f"{slot['language']}/{slot['duration']}: busca de categoria {slot['category']} refinada com '{task['query']}'."


def collect(request,keywords,progress=None):
    p=plan(request,keywords); s=Research(request,progress)
    with s.locked('collect',[p['tasks'],request.get('topic'),request.get('priority')]):
        rows={}; result=dict(videos=[],channels=[],ideas=[],traces=[],adjustments=[],partial=False,run_dir=str(s.run_dir))
        n=p['pilot_searches']; slots=list(p['tasks']); weak=False; productive=set(); previous_group=None
        rank=lambda t:priority_group(request,keywords,t)
        try:
            for i in range(len(slots)):
                if i==n and request['mode']=='A':
                    pilot=result['traces'][:n]; weak=statistics.mean(h['eligible_channels'] for h in pilot)<3
                    if weak:
                        productive={(h['task']['category'],h['task']['duration']) for h in pilot if h['eligible_channels']}
                        slots[n:]=sorted(slots[n:],key=lambda t:(rank(t),request['languages'].index(t['language']),
                                           (t['category'],t['duration']) not in productive))
                        result['adjustments'].append('Piloto abaixo de 3 canais por busca: janela de 7 dias nos demais idiomas.')
                t=slots[i]
                if i>=n and request.get('priority') in ('Menos idiomas','Menos categorias') and rank(t)!=previous_group:
                    previous_group=rank(t); group=[slot for slot in slots[i:] if rank(slot)==previous_group]
                    if len(group)>s.quota()['remaining_discovery']:
                        # Simulate the group from saved yields, so cached pages cost no additional search.
                        known=list(result['traces']); uncached=0
                        for slot in group:
                            check=adapt_slot(slot,known,productive)[0] if weak else slot
                            _,h,path=s.search_request(check)
                            if not path.is_file(): uncached+=1
                            else:
                                trace=s.state['searches'].get(h,{}).get('yield')
                                if trace: known.append(trace)
                        if uncached>s.quota()['remaining_discovery']: raise Failure('insufficientDiscoveryBudget')
                if weak:
                    t,note=adapt_slot(t,result['traces'],productive)
                    if note: result['adjustments'].append(note)
                s.progress('Discovery: '+t['language']+' / '+t['duration'])
                records,trace=observed(s,t,'discovery'); result['traces'].append(trace)
                for r in records: rows[(r['language'],r['format'],r['video_id'])]=r
                result['videos']=list(rows.values()); save(s.run_dir/'collection.json',result)
        except Failure as e:
            result.update(partial=True,reason=str(e),failed_stage='discovery')
        result['pending_tasks']=slots[len(result['traces']):]
        q=s.quota(); search_limited=result.get('reason') in ('insufficientDiscoveryBudget','localQuotaLimit','quotaExceeded','dailyLimitExceeded')
        if not result['partial'] or (search_limited and q['other_units']<10000 and 'other' not in q['server_exhausted']):
            try: validate(s,result,request)
            except Failure as exc: result.update(partial=True,reason=str(exc),failed_stage='validation')
        pilot=[t for t in result['traces'] if t['task']['language']==request['languages'][0]]
        result.update(quota=s.quota(),pilot=dict(average_channels=statistics.mean(t['eligible_channels'] for t in pilot) if pilot else None,searches=len(pilot)))
        s.finish(result,'collection.json')
        return result

def date_sample(s,rows,theme):
    counts=dict(recent_passing=0,recent_not_passing=0,unverified=0,not_recent_or_large=0)
    groups={}; compared=[]; seen=set()
    for r in sorted(rows,key=lambda v:date(v['published']),reverse=True):
        cid=r['channel_id']
        if cid in seen: continue
        seen.add(cid); ch=s.memo['channels'].get(cid); subs=r['subscribers']
        if subs is None or not ch:
            counts['unverified']+=1; continue
        if subs>500000:
            counts['not_recent_or_large']+=1; continue
        status,first,uploads=history(s,ch)
        if status!='new':
            counts['unverified' if status=='unverified' else 'not_recent_or_large']+=1; continue
        detail=new_channel(s,ch,r['language'],r['format'],first,uploads,theme)
        if detail['median_views'] is None or (detail['performance_pass'] and not detail['validated']): outcome='unverified'
        else: outcome='recent_passing' if detail['validated'] else 'recent_not_passing'
        counts[outcome]+=1
        hours=(now()-date(r['published'])).total_seconds()/3600
        bucket='<24h' if hours<24 else '1–6d' if hours<168 else '7–13d' if hours<336 else '14–30d'
        group=groups.setdefault(bucket,{}); group[outcome]=group.get(outcome,0)+1
        compared.append(dict(channel_id=cid,video_id=r['video_id'],age_bucket=bucket,outcome=outcome,channel=detail))
    return dict(**counts,by_age_of_newest_sample_video=groups,channels=compared,videos=rows,note='Observed recent public channels, not a niche success rate. Newly published videos have less exposure.')


def comments(s,vid):
    path=s.cache/(digest(['anonymous_comments',vid])+'.json')
    if path.is_file(): return load(path,None)
    p=dict(part='snippet',fields='items(snippet/topLevelComment/snippet/textDisplay)',maxResults=50,order='relevance',textFormat='plainText',videoId=vid)
    try: raw=s.call('commentThreads',p)
    except Failure as e:
        if str(e) not in ('commentsDisabled','videoNotFound'): raise
        result=dict(video_id=vid,status=str(e),untrusted_text=[]); save(path,result); return result
    texts=[x['snippet']['topLevelComment']['snippet']['textDisplay'] for x in raw['items']]
    result=dict(video_id=vid,status='ok',untrusted_text=texts); save(path,result); return result


def deepen(request,themes,progress=None):
    if not isinstance(themes,list) or len(themes)>30 or len({t['theme'] for t in themes})>3:
        raise ValueError('Select at most three themes; list strongest theme/language pairs first')
    for t in themes:
        if t['language'] not in request['languages'] or t['format'] not in ('shorts','longos') or not isinstance(t['query'],str) or not 0<len(t['query'].strip())<=500:
            raise ValueError('Invalid theme language, format or native query')
        if not isinstance(t.get('video_ids',[]),list) or any(not isinstance(i,str) or not re.fullmatch(r'[A-Za-z0-9_-]{11}',i) for i in t.get('video_ids',[])):
            raise ValueError('Invalid YouTube video ID')
    # One date/relevance pair per theme and language, even when both formats are requested.
    pairs={}
    for t in themes:
        group=pairs.setdefault((t['theme'],t['language']),dict(query=t['query'],formats=set()))
        group['formats'].add(t['format'])
    s=Research(request,progress); out=dict(themes=[],partial=False,traces=[],run_dir=str(s.run_dir))
    with s.locked('deepen',themes):
        try:
            for t in themes:
                item={k:t[k] for k in ('theme','language','format','query')}; item['comments']=[]; out['themes'].append(item)
                group=pairs[(t['theme'],t['language'])]; item['query']=group['query']
                base=dict(language=t['language'],format=t['format'],region=REGIONS[t['language']],query=group['query'])
                if group['formats']=={'shorts'}: base['duration']='short'
                for order in ('date','relevance'):
                    s.progress('Deepening: '+t['language']+' / '+order)
                    rows,trace=observed(s,dict(base,order=order,window=30 if order=='date' else None),'auxiliary')
                    out['traces'].append(trace)
                    if order=='date': item['date']=date_sample(s,rows,t['theme'])
                    else:
                        for r in rows:
                            r['older_than_two_years']=(now()-date(r['published'])).days>=731
                            r['large_channel']=r['subscribers']>500000 if r['subscribers'] is not None else None
                        item['relevance']=rows
                    save(s.run_dir/'deepening.json',out)
                for vid in dict.fromkeys(t.get('video_ids',[])[:3]):
                    item['comments'].append(comments(s,vid)); save(s.run_dir/'deepening.json',out)
        except Failure as e:
            out.update(partial=True,reason=str(e))
        s.finish(out,'deepening.json')
    return out

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['plan'])
    parser.add_argument('--output',required=True,help='User-selected research root (required)')
    parser.add_argument('--input',required=True,help='UTF-8 JSON file or - for stdin: {request, keywords?, themes?}')
    args = parser.parse_args()
    data = json.loads(sys.stdin.read() if args.input=='-' else Path(args.input).read_text(encoding='utf-8-sig'))
    request = dict(data['request'], folder=str(Path(args.output).resolve()))
    result = plan(request,data.get('keywords',{}))
    print(json.dumps(result,ensure_ascii=True,allow_nan=False))


if __name__=='__main__':
    main()
