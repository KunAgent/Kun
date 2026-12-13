#!/usr/bin/env python3
"""Whole-tree passage replay; model-visible queries and labels are separate. Prints aggregates only."""
import argparse
import collections
import functools
import hashlib
import json
from pathlib import Path
import runpy
import sqlite3
import statistics
import subprocess
import tempfile
import time

from fast_context_passages import Passages
from fast_context_prior_lines import sources, parent_candidate
D = runpy.run_path(str(Path(__file__).with_name('fast-context-directed-replay.py')))
R = D['REPLAY']
ARCHIVE_START = '2026-09-01T00:00:00.000Z'
REVS = dict(D['REVS'], archive='e645391880a413cbb0eb98fc3a9303704e72fbc6')
# Frozen history tip, not the mutable working tree. Nearest first-parent commit by
# time is an approximation, never evidence of the actual checkout or its dirty files.
TIP = D['REVS']['fresh']


def cohort(db, workspace, fold):
    if fold != 'archive': return D['cohort'](db, workspace, fold)
    rows = db.execute("SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL AND created_at>=? AND created_at<? ORDER BY created_at,id", (str(workspace),ARCHIVE_START,D['FRESH_END'])).fetchall()
    used = {p for _,p,d in rows if d >= D['START']}
    return [(c,p) for c,p,d in rows if d<D['START'] and p not in used and hashlib.sha256(p.encode()).hexdigest()!=D['STUDY_PARENT_HASH']]


def archived_step_events(items, recorded):
    """Recover only well-formed, closed call batches. Never order by timestamps.

    Older logs compacted most events but kept ordered items, model_context
    step markers and call/result IDs. Reject inconsistent or partial batches.
    """
    step, pending, mapping, recovered, new = -1, set(), {}, [], True
    for it in items:
        kind = it['kind']
        if kind == 'model_context':
            marker = it.get('stepIndex')
            if type(marker) is not int or pending or (step >= 0 and marker != step + int(new)):
                return None
            step, new = marker, False
        elif kind == 'tool_call':
            if step < 0 or it['callId'] in mapping: return None
            if new: step += 1; new = False
            mapping[it['callId']] = step; pending.add(it['callId'])
            recovered.extend([dict(turnId=it['turnId'],kind='context_snapshot',stepIndex=step),
                              dict(turnId=it['turnId'],kind='tool_call_ready',callId=it['callId'])])
        elif kind == 'tool_result':
            if it['callId'] not in pending: return None
            pending.remove(it['callId']); new = not pending
    actual = None
    for e in recorded:
        if e['kind']=='context_snapshot': actual = e.get('stepIndex')
        elif e['kind']=='tool_call_ready' and (actual is None or mapping.get(e['callId']) != actual): return None
    return None if pending else recovered


class Availability:
    def __init__(self, root): self.root = root

    @functools.lru_cache(maxsize=128)
    def before(self, date):
        out = subprocess.check_output(['git','--no-lazy-fetch','-C',str(self.root),'rev-list','-1','--first-parent','--before='+date,TIP])
        return out.decode().strip()

    @functools.lru_cache(maxsize=512)
    def lines(self, rev, path):
        if not rev or '\0' in path or any(c in ('','.','..') for c in path.split('/')): return []
        git=['git','--no-lazy-fetch','--literal-pathspecs','-C',str(self.root)]
        record = subprocess.check_output(git+['ls-tree','-z',rev,'--',path]).rstrip(b'\0')
        if not record: return []
        header,name = record.split(b'\t',1); mode,kind,sha=header.split()
        if name!=path.encode() or kind!=b'blob' or mode not in (b'100644',b'100755'):return []
        return subprocess.check_output(git+['cat-file','blob',sha.decode()]).decode('utf8','replace').split('\n')

    def covers(self, rev, labels):
        for path,lo,hi,content in labels:
            lines=self.lines(rev,path)
            # Optimistic ceiling: count even a blank line, never a missing line.
            if any(lines[n-1].strip()==content[n-lo].strip() for n in range(lo,min(hi,len(lines),lo+len(content)-1)+1)):
                return True
        return False


def diverse(task,pattern,rows,peers,index,global_rows):
    """A batch-level evidence list, not a forged match for the focal grep.

    Prioritize agreement between distinct calls. Emit one actual anchor per
    file before allowing second hits; inspect at most three path-only files.
    """
    files=list(dict.fromkeys(p for p,n in rows)); votes=collections.Counter(); lines={}
    calls=[('grep',files,rows),*peers]; terms=D['words'](task+' '+pattern)
    for i,(kind,paths,matched) in enumerate(calls):
        for rank,path in enumerate(paths,1):
            votes[path]+=(1 if i==0 else (.85 if kind=='grep' else .65))/(2+rank)
        for path,n in matched:
            if type(n) is int and n>0:lines.setdefault(path,{}).setdefault(n,None)
    for path in votes:
        votes[path]+=.22*(path in task)+.025*min(4,len(terms & D['words'](Path(path).stem)))
    out=[]; inspected=0
    for p in sorted(votes,key=lambda p:-votes[p]):
        if p in lines:out.append((p,next(iter(lines[p])),None))
        elif inspected<3:
            inspected+=1; anchor=index.path_anchor(p,task,pattern)
            if anchor:out.append(anchor)
        if len(out)==5: return out
    seen={p for p,_,_ in out}
    for candidate in global_rows:
        if candidate[0] not in seen:
            out.append(candidate);seen.add(candidate[0])
            if len(out)==5:return out
    keys={(p,n) for p,n,_ in out}
    for p,ns in lines.items():
        for n in ns:
            if (p,n) not in keys:out.append((p,n,None))
            if len(out)==5:return out
    return out


def strategies(task,pattern,rows,peers,index):
    base=D['front'](rows); peer=base.copy(); slot=D['spare_slot'](peer)
    if slot is not None:
        path,line=D['choose_path'](peers,rows,task,pattern)
        if line is not None: peer[slot]=(path,line,None)
    global_rows=index.search(task,pattern)
    hybrid=peer.copy(); slot=D['spare_slot'](peer)
    if slot is not None:
        seen={p for p,_,_ in peer}; new=next((row for row in global_rows if row[0] not in seen),None)
        if new: hybrid[slot]=new
    return (base,peer,global_rows[:5],hybrid,diverse(task,pattern,rows,peers,index,global_rows)),global_rows


def run(workspace, data, fold, index, prior=False):
    available=Availability(workspace); samples=[]; counts=collections.Counter(); times=[]
    with sqlite3.connect((data/'index.sqlite3').as_uri()+'?mode=ro',uri=True) as db:
        children=cohort(db,workspace,fold)
        for child,parent in children:
            date=db.execute('SELECT created_at FROM threads WHERE id=?',(child,)).fetchone()[0]
            directory=data/'threads'/child
            if not all((directory/f).is_file() for f in ('messages.jsonl','events.jsonl')):counts['missing_logs']+=1;continue
            items=list({i['id']:i for i in R['logs'](directory/'messages.jsonl')}.values())
            events=list(R['logs'](directory/'events.jsonl'))
            if fold=='archive':
                events=archived_step_events(items,events)
                if events is None:
                    counts['ambiguous_step_history']+=1; continue
                # Schema adapter in memory only. Admit only unranked first pages in
                # this separate cohort, not other ranked modes. Keep original order.
                for it in items:
                    if it['kind']=='tool_result' and it.get('toolName')=='grep' and isinstance(it.get('output'),dict):
                        out=it['output']; out['ranking']='relevance' if 'ranking' not in out else 'skip'
            def evaluate(task,pattern,rows,peers,targets,labels):
                start=time.monotonic(); predictions,global_rows=strategies(task,pattern,rows,peers,index); times.append(time.monotonic()-start)
                hits=[D['hit'](v,targets,labels) for v in predictions]
                if prior:
                    actual=predictions[4]; candidate=parent_candidate(sources(data/'threads'/parent/'messages.jsonl',R['logs']),date,task,pattern,actual)
                    staged=(actual[:4]+[candidate]) if candidate else actual
                    h=D['hit'](staged,targets,labels)
                    counts['parent_offers']+=bool(candidate); counts['with_parent']+=h
                    counts['parent_gained_vs_diverse']+=h and not hits[4]; counts['parent_lost_vs_diverse']+=hits[4] and not h
                for key,v in zip(('current','peer','global','hybrid','diverse'),hits): counts[key]+=v
                seen=set(); head=[]; tail=[]
                for p,n in rows:
                    (tail if p in seen else head).append((p,n,None)); seen.add(p)
                first=D['hit']((head+tail)[:5],targets,labels)
                counts['one_per_file']+=first
                counts['one_per_file_gained']+=first and not hits[0]
                counts['one_per_file_lost']+=hits[0] and not first
                counts['hybrid_gained_vs_peer']+=hits[3] and not hits[1];counts['hybrid_lost_vs_peer']+=hits[1] and not hits[3]
                counts['union_visible_global_candidates']+=D['hit'](global_rows,targets,labels) or D['hit']([(p,n,None) for p,n in rows]+[(p,n,None) for _,_,lines in peers for p,n in lines],targets,labels)
                counts['diverse_gained_vs_peer']+=hits[4] and not hits[1]; counts['diverse_lost_vs_peer']+=hits[1] and not hits[4]
                visible=D['hit']([(p,n,None) for p,n in rows]+[(p,n,None) for _,_,lines in peers for p,n in lines],targets,labels)
                fixed=available.covers(REVS[fold],labels); near=available.covers(available.before(date),labels)
                counts['visible_rows']+=visible; counts['pinned_or_visible']+=visible or fixed;counts['nearest_or_visible']+=visible or near
                counts['either_snapshot_or_visible']+=visible or fixed or near
                samples.append((parent,*hits))
            for _ in R['extract'](items,events,collections.Counter(),directed_case=evaluate): pass
    parents=len({s[0] for s in samples}); interval=R['cluster_deltas'](samples,[s[4]-s[2] for s in samples]) if parents>1 else None
    return dict(fold=fold,pages=len(samples),parents=parents,children_considered=len(children),counts=counts,hybrid_minus_peer_ci95=interval,diverse_minus_peer_ci95=R['cluster_deltas'](samples,[s[5]-s[2] for s in samples]) if parents>1 else None,query_ms_median=round(statistics.median(times)*1000,2) if times else None)


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__);cli.add_argument('fold',choices=REVS);cli.add_argument('--prior-lines',action='store_true',help='test prior parent read/grep evidence offline only');cli.add_argument('--workspace',type=Path,default=Path.cwd());cli.add_argument('--data-dir',type=Path,default=Path.home()/'.kun/data');args=cli.parse_args()
    with tempfile.TemporaryDirectory(prefix='fc-passages-') as tmp:
        file=Path(tmp)/'passages.db'; db=sqlite3.connect(str(file)); db.execute('PRAGMA journal_mode=OFF'); db.execute('PRAGMA synchronous=OFF')
        try:
            index=Passages(db); sec=index.load(args.workspace.resolve(),REVS[args.fold]); metrics=run(args.workspace.resolve(),args.data_dir.resolve(),args.fold,index,args.prior_lines)
            print(json.dumps(dict(**metrics,index_files=index.files,chunks=index.chunks,source_bytes=index.bytes,index_bytes=file.stat().st_size,build_seconds=sec),indent=2))
        finally: db.close()
