"""Offline ablation: optional earlier parent source results, never assistant prose or future reads."""
import functools
from fast_context_passages import tokens


@functools.lru_cache(maxsize=2)
def sources(file, loader):
    if not file.is_file(): return []
    history=[]
    for it in loader(file):
        if it['kind']!='tool_result' or it.get('status')!='completed' or it.get('isError') or it.get('toolName') not in ('grep','read'): continue
        out=it.get('output'); stamp=it.get('finishedAt') or it.get('createdAt')
        if not isinstance(out,dict) or not stamp:continue
        rows=[]
        if it['toolName']=='grep':
            rows=[(m.get('relative_path'),m.get('line'),m.get('text')) for m in out.get('matches',[]) if isinstance(m,dict)]
        else:
            first=out.get('start_line'); text=out.get('content')
            if type(first) is int and isinstance(text,str): rows=[(out.get('relative_path'),n,t) for n,t in enumerate(text.split('\n'),first)]
        rows=[(p,n,t.strip()) for p,n,t in rows if isinstance(p,str) and not p.startswith('/') and '..' not in p.split('/') and type(n) is int and n>0 and isinstance(t,str) and 8<=len(t.strip())<=360]
        if rows:history.append((stamp,rows))
    return sorted(history,key=lambda x:x[0])


def parent_candidate(history,cutoff,task,pattern,predictions):
    known={p for p,_,_ in predictions}; query=set(tokens(task+' '+pattern)); best=None
    past=[rows for stamp,rows in history if stamp<cutoff][-16:]
    for rank,rows in enumerate(reversed(past)):
        for p,n,t in rows:
            if p in known:continue
            path=query.intersection(tokens(p)); line=query.intersection(tokens(t))
            if not line or (not path and p not in task):continue
            score=6*(p in task)+min(len(path),5)+min(len(line),5)+1/(1+rank)
            key=(score,-rank,-n,p)
            if best is None or key>best[0]:best=(key,(p,n,t))
    return best[1] if best else None
