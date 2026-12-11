#!/usr/bin/env python3
"""Fit a file ranker only on old parent-disjoint observations; never learn paths or IDs."""
import argparse
import collections
import hashlib
import re
import json
import math
from pathlib import Path
import runpy
import sqlite3
import tempfile

from fast_context_imports import ImportGraph
from fast_context_multi_anchor import expand, sibling_anchors

P=runpy.run_path(str(Path(__file__).with_name('fast-context-passage-replay.py')))
D,R=P['D'],P['R']


def features(task,pattern,rows,peers,index=None,graph=None):
    primary=list(dict.fromkeys(p for p,_ in rows)); entries={}
    for c,(kind,paths,matches) in enumerate([('grep',primary,rows),*peers]):
        for j,path in enumerate(paths,1):
            f=entries.setdefault(path,dict(ranks=[],grep=[],glob=[],line=None,first=0,hits=0))
            f['ranks'].append(j);f[kind].append(j)
            if c==0:f['first']=1/j
        for path,n in matches:
            if type(n) is int and n>0:
                f=entries[path];f['hits']+=1
                if f['line'] is None:f['line']=n
    synthetic={}; global_rank={}
    if index is not None:
        # Only generate anchors for paths exposed by glob; no hidden target paths.
        missing=sorted((p for p,f in entries.items() if f['line'] is None),key=lambda p:(min(entries[p]['ranks']),p))
        for p in missing[:8]:
            anchor=index.path_anchor(p,task,pattern)
            if anchor:
                _,entries[p]['line'],synthetic[p]=anchor
        for rank,(p,n,text) in enumerate(index.search(task,pattern)[:12],1):
            global_rank[p]=1/rank
            if p not in entries:
                entries[p]=dict(ranks=[rank+12],grep=[],glob=[],line=n,first=0,hits=0)
                synthetic[p]=text
            elif entries[p]['line'] is None:entries[p]['line']=n;synthetic[p]=text
    neighbor_rank = {}
    if graph is not None:
        seeds = sorted(entries, key=lambda p: (-entries[p]['first'], min(entries[p]['ranks']), p))
        for rank, p in enumerate(graph.neighbors(seeds, task, pattern), 1):
            neighbor_rank[p] = 1 / rank
            if p in entries and entries[p]['line'] is not None:
                continue
            anchor = index.path_anchor(p, task, pattern)
            if anchor:
                f = entries.setdefault(p, dict(ranks=[rank+24], grep=[], glob=[], first=0, hits=0))
                _, f['line'], synthetic[p] = anchor
    q=D['words'](task);pat=D['words'](pattern)
    for p,f in entries.items():
        stem=D['words'](Path(p).stem);ranks=f['ranks'];test=bool(set(['test','tests','spec'])&D['words'](p)); n=f['line']
        if n is None:continue
        x=[1.,f['first'],1/min(ranks),min(3,sum(1/r for r in ranks)),min(3,len(f['grep'])),min(3,len(f['glob'])),
           min(4,len(q&stem)),min(4,len(pat&stem)),float(p in task),min(4,math.log2(1+f['hits'])),
           float(test),float(test and ('test' in q or '测试' in task)),1/math.sqrt(1+n/50),min(4,len(D['words'](p)&q))]
        if index is not None:x.extend((float(p in synthetic),global_rank.get(p,0.)))
        if graph is not None:x.append(neighbor_rank.get(p,0.))
        yield p,n,synthetic.get(p),x


# Keep workspace paths out of the learned parameters: hints are query inputs only.
EXPLICIT_PATH = re.compile(r'(?<![\w/.-])((?:[\w.-]+/)+[\w.-]+\.[A-Za-z0-9]{1,6})(?![\w/.-])')


def contextual_features(task, pattern, rows, peers, index, prior, hints, seen):
    named = list(dict.fromkeys([*hints, *EXPLICIT_PATH.findall(task)]))[:24]
    before = {p for _, paths, _ in prior for p in paths}
    current = {p for _, paths, _ in peers for p in paths} | {p for p, _ in rows}
    scoped = [p for p in named if p and not p.startswith('/') and '..' not in p.split('/')]
    calls = [*peers, *reversed(prior)]
    known_rows = {}
    for path, line in [*rows, *(row for _, _, matches in calls for row in matches)]:
        if type(line) is int and line > 0:
            known_rows.setdefault(path, {}).setdefault(line, None)
    for p, n, text, x in features(task, pattern, rows, calls + [('glob', scoped, [])], index):
        if p in seen:
            continue
        line_features = [float(p in scoped), float(p in before), float(p in current),
                         float(any(p.startswith(h.rstrip('/')+'/') for h in scoped))]
        yield p, n, text, x + line_features + [1., 0.]
        # A second observed source line can rescue a correct file with a wrong first anchor.
        alt = next((j for j in known_rows.get(p, ()) if abs(j-n) >= 32), None)
        if alt is not None:
            yield p, alt, None, x + line_features + [0., min(2., abs(alt-n)/150)]


LATER_END = '2026-12-10T16:13:00.000Z'


def dataset(db,workspace,data,fold,index=None,graph=None,contextual=False,multi=False,sibling=False):
    if fold=='train':
        rows=db.execute("SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL AND created_at<? ORDER BY created_at,id",(str(workspace),D['FRESH_END'])).fetchall()
        excluded={p for _,p,d in rows if d>=P['ARCHIVE_START']}; children=[(c,p) for c,p,d in rows if d<P['ARCHIVE_START'] and p not in excluded]
    elif fold=='later':
        rows=db.execute("SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL AND created_at<? ORDER BY created_at,id",(str(workspace),LATER_END)).fetchall()
        old={p for _,p,d in rows if d<D['FRESH_END']}
        children=[(c,p) for c,p,d in rows if d>=D['FRESH_END'] and p not in old and hashlib.sha256(p.encode()).hexdigest()!=D['STUDY_PARENT_HASH']]
    else:children=P['cohort'](db,workspace,fold)
    out=[]
    for child,parent in children:
        dr=data/'threads'/child
        if not all((dr/name).is_file() for name in ('events.jsonl','messages.jsonl')):continue
        items=list({i['id']:i for i in R['logs'](dr/'messages.jsonl')}.values());events=list(R['logs'](dr/'events.jsonl'))
        if fold in ('archive','train'):
            events=P['archived_step_events'](items,events)
            if events is None:continue
            for i in items:
                if i['kind']=='tool_result' and i.get('toolName')=='grep' and isinstance(i.get('output'),dict):
                    o=i['output'];o['ranking']='relevance' if 'ranking' not in o else 'skip'
        def case(task,pattern,rows,peers,targets,labels,*context):
            candidates=list(contextual_features(task, pattern, rows, peers, index, *context)
                            if contextual else features(task,pattern,rows,peers,index,graph))
            if multi:
                prior, _, seen = context
                candidates=list(expand(candidates,task,pattern,rows,[*peers,*reversed(prior)],index,seen))
            if sibling:
                old = candidates
                q, pat = D['words'](task), D['words'](pattern)
                candidates = [(p,n,t,x+[0.]) for p,n,t,x in old]
                for rank, (p,n,t) in enumerate(sibling_anchors(index, old, task, pattern, seen), 1):
                    stem = D['words'](Path(p).stem)
                    x = [1.,0.,0.,0.,0.,0.,min(4,len(q&stem)),min(4,len(pat&stem)),float(p in task),0.,
                         float(bool({'test','tests','spec'} & D['words'](p))),0.,1/math.sqrt(1+n/50),min(4,len(D['words'](p)&q)),
                         1.,0.,0.,0.,0.,0.,1.,0.,1.,0.,1.,0.,0.,1/math.sqrt(1+n/50),1/rank]
                    candidates.append((p,n,t,x))
            ys=[D['hit']([(p,n,text)],targets,labels) for p,n,text,_ in candidates]
            base=D['hit'](D['front'](rows),targets,[])
            sample = (parent,[x for _,_,_,x in candidates],ys,base)
            if multi:
                groups = {}
                for i, (path, _, _, _) in enumerate(candidates):
                    groups.setdefault(path, []).append(i)
                sample += (list(groups.values()),)
            out.append(sample)
        for _ in R['extract'](items,events,collections.Counter(),directed_case=case,history_context=contextual):pass
    return out


def fit(train):
    dim=next((len(x) for _,xs,_,_ in train for x in xs),14)
    weights=[0.]*dim;grad2=[1.]*dim
    for _ in range(12):
        for _,xs,ys,_ in train:
            # Normalize each page and both classes. No oversampling of specific parents/paths.
            npos=sum(ys);nneg=len(ys)-npos
            if not npos or not nneg:continue
            grad=[0.]*len(weights)
            for x,y in zip(xs,ys):
                z=max(-30,min(30,sum(a*b for a,b in zip(weights,x))))
                e=(y-1/(1+math.exp(-z)))/(npos if y else nneg)
                for i,v in enumerate(x):grad[i]+=e*v
            for i,g in enumerate(grad):
                g-=.005*weights[i];grad2[i]+=g*g;weights[i]+=.12*g/math.sqrt(grad2[i])
    return weights


def evaluate(samples,weights):
    c=collections.Counter();ds=[]
    for _,xs,ys,base in samples:
        order=sorted(range(len(xs)),key=lambda j:-sum(a*b for a,b in zip(xs[j],weights)))
        pred=any(ys[j] for j in order[:5]);c['model']+=pred;c['base']+=base;c['gains']+=pred and not base;c['losses']+=base and not pred;c['candidate_ceiling']+=any(ys);ds.append(pred-base)
    parents=len({x[0] for x in samples});return dict(pages=len(samples),parents=parents,counts=c,delta_ci95=R['cluster_deltas'](samples,ds) if parents>1 else None)


def fit_hierarchy(train):
    files, lines = [], []
    for parent, xs, ys, base, groups in train:
        leaders = [group[0] for group in groups]
        files.append((parent, [xs[i][:22] for i in leaders],
                      [any(ys[i] for i in group) for group in groups], base))
        lines.extend((parent, [xs[i][20:] for i in group], [ys[i] for i in group], base)
                     for group in groups if len(group) > 1)
    return fit(files), fit(lines)


def ranked_indices(xs, groups, flat, file_weights, line_weights, mode):
    def key(i, w, offset=0):
        return -sum(a*b for a,b in zip(xs[i][offset:], w))
    if mode == 'flat-diverse':
        selected = [min(g, key=lambda i: key(i, flat)) for g in groups]
        return sorted(selected, key=lambda i: key(i, flat))[:5]
    ranked = sorted(groups, key=lambda g: key(g[0], file_weights))[:5]
    if mode == 'file-first-anchor':
        return [g[0] for g in ranked]
    return [min(g, key=lambda i: key(i, line_weights, 20)) for g in ranked]


def reserve_slot(xs, groups, flat, contextual, keep):
    """Keep the contextual model's strongest candidates; fill from diverse expansion."""
    original = [i for i, x in enumerate(xs) if not x[22]]
    strong = sorted(original, key=lambda i: -sum(a*b for a,b in zip(xs[i], contextual)))
    chosen = strong[:keep]
    owners = {i: j for j, group in enumerate(groups) for i in group}
    used = {owners[i] for i in chosen}
    best = [max(group, key=lambda i: sum(a*b for a,b in zip(xs[i], flat)))
            for j, group in enumerate(groups) if j not in used]
    best.sort(key=lambda i: -sum(a*b for a,b in zip(xs[i], flat)))
    return (chosen + best + [i for i in strong if i not in chosen and i not in best])[:5]


def evaluate_hierarchy(samples, flat, hierarchy, mode, contextual=None):
    counts = collections.Counter()
    deltas = []
    for _, xs, ys, base, groups in samples:
        selected = (reserve_slot(xs, groups, flat, contextual, int(mode[-1]))
                    if mode.startswith("reserve-") else ranked_indices(xs, groups, flat, *hierarchy, mode))
        hit = any(ys[i] for i in selected)
        counts.update(hits=hit, base=base, gained=hit and not base, lost=base and not hit,
                      candidate_ceiling=any(ys))
        deltas.append(hit-base)
    parents = len({s[0] for s in samples})
    return dict(counts, delta_ci95=R['cluster_deltas'](samples,deltas) if parents>1 else None)


def load_fold(db,workspace,data,fold,expanded,imports=False,contextual=False,multi=False,sibling=False):
    if not expanded:return dataset(db,workspace,data,fold)
    rev=({**P['REVS'],'later':P['REVS']['fresh'],'train':'1a6c8f679baf025f6883cf2370e9c3b162f4310c'})[fold]
    with tempfile.TemporaryDirectory(prefix='fc-rank-') as tmp:
        idx_db=sqlite3.connect(str(Path(tmp)/'index.db'))
        try:
            index=P['Passages'](idx_db);index.load(workspace,rev)
            return dataset(db,workspace,data,fold,index,ImportGraph(index) if imports else None,contextual,multi,sibling)
        finally:
            idx_db.close()
            P['Passages'].source.cache_clear()


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument('--expanded', action='store_true', help='use pinned source and passage candidates')
    mode.add_argument('--imports', action='store_true', help='also use a bounded one-hop import graph')
    mode.add_argument('--contextual', action='store_true', help='expand with prior same-task calls, hints and second anchors')
    mode.add_argument('--multi-anchor', action='store_true', help='rank additional observed and directed source anchors')
    cli.add_argument('--sibling', action='store_true', help='add name-only candidates with --multi-anchor')
    cli.add_argument('--workspace', type=Path, default=Path.cwd())
    cli.add_argument('--data-dir', type=Path, default=Path.home()/'.kun/data')
    args = cli.parse_args()
    if args.sibling and not args.multi_anchor: cli.error('--sibling requires --multi-anchor')
    data, workspace = args.data_dir.resolve(), args.workspace.resolve()
    with sqlite3.connect((data/'index.sqlite3').as_uri()+'?mode=ro',uri=True) as db:
        def load(fold):
            return load_fold(db, workspace, data, fold, args.expanded or args.imports or args.contextual or args.multi_anchor,
                             args.imports, args.contextual or args.multi_anchor, args.multi_anchor, args.sibling)
        train = load('train')
        if not train: raise SystemExit('no eligible historical training pages')
        weights = fit([sample[:4] for sample in train])
        hierarchy = fit_hierarchy(train) if args.multi_anchor else None
        contextual_weights = None
        if args.multi_anchor:
            contextual_weights = fit([
                (parent, [x[:22] for x in xs if not x[22]],
                 [y for x, y in zip(xs, ys) if not x[22]], base)
                for parent, xs, ys, base, _ in train])
        used_parents = {p for p,*_ in train}
        out = dict(train_pages=len(train),train_parents=len(used_parents))
        for fold in ('dev','archive','holdout','fresh','later'):
            samples = load(fold)
            parents = {p for p,*_ in samples}
            if used_parents & parents: raise RuntimeError('parent leakage')
            used_parents |= parents
            out[fold] = evaluate([sample[:4] for sample in samples],weights)
            if hierarchy is not None:
                for variant in ('flat-diverse', 'file-first-anchor', 'hierarchy', 'reserve-3', 'reserve-4'):
                    out[fold][variant] = evaluate_hierarchy(samples, weights, hierarchy, variant, contextual_weights)
        print(json.dumps(out,indent=2))
