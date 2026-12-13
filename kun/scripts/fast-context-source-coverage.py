#!/usr/bin/env python3
"""Diagnostic only: can historical candidates exist? Labels never go into ranking."""
import argparse
import collections
import datetime
import functools
import json
from pathlib import Path
import runpy
import sqlite3
import subprocess

P=runpy.run_path(str(Path(__file__).with_name('fast-context-passage-replay.py')))


@functools.lru_cache(maxsize=128)
def versions(workspace, path):
    if not path or '\0' in path or any(p in ('', '.', '..') for p in path.split('/')): return []
    # Include branch history reachable locally today. Commit dates are not
    # trustworthy proof of checkout, so this is an optimistic diagnostic only.
    out=subprocess.check_output(['git','--no-lazy-fetch','--literal-pathspecs','-C',str(workspace),
                                 'log','--all','--full-history','--format=%ct %H','--',path])
    return [(int(line.split()[0]),line.split()[1].decode()) for line in out.splitlines() if line.strip()]


def parent_has_line(items, cutoff, workspace, labels):
    """Audit only completed, pre-child source results, not user/assistant text."""
    args={it['callId']:it.get('arguments',{}) for it in items if it['kind']=='tool_call'}
    paths={p for p,_,_,_ in labels}
    for it in items:
        stamp=it.get('finishedAt') or it.get('createdAt')
        if (it['kind']!='tool_result' or it.get('status')!='completed' or it.get('isError') or
                not stamp or stamp>=cutoff):continue
        tool=it.get('toolName'); out=it.get('output'); a=args.get(it['callId'],{})
        if not isinstance(out,dict):continue
        def matches(path,n,text):
            if not isinstance(path,str) or type(n) is not int or not isinstance(text,str):return False
            if Path(path).is_absolute():
                try:path=Path(path).relative_to(workspace).as_posix()
                except ValueError:return False
            if path not in paths:return False
            return any(t==path and lo<=n<=hi and n-lo<len(lines) and text.strip()==lines[n-lo].strip()
                       for t,lo,hi,lines in labels)
        if tool in ('read','write'):
            p=out.get('relative_path') or a.get('path'); start=out.get('start_line',1)
            text=out.get('content') if tool=='read' else a.get('content')
            if type(start) is int and isinstance(text,str) and any(matches(p,start+j,line) for j,line in enumerate(text.split('\n'))):return True
        elif tool=='grep' and any(matches(m.get('relative_path'),m.get('line'),m.get('text')) for m in out.get('matches',[]) if isinstance(m,dict)):return True
    return False


def has_checkout_marker(record):
    """Metadata only, never infer a checkout from source text or an mtime."""
    if isinstance(record, list):
        return any(has_checkout_marker(x) for x in record)
    if not isinstance(record, dict):
        return False
    return any((bool(v) and any(t in k.lower() for t in ('checkpoint', 'checkout', 'worktree', 'githead', 'commitsha', 'workingtree')))
               or has_checkout_marker(v) for k, v in record.items())


def run(workspace,data):
    store=P['Availability'](workspace); R=P['R']; revision=P['REVS']['holdout']; counts=collections.Counter()
    with sqlite3.connect((data/'index.sqlite3').as_uri()+'?mode=ro',uri=True) as db:
        for child,parent in P['cohort'](db,workspace,'holdout'):
            directory=data/'threads'/child; items=list({i['id']:i for i in R['logs'](directory/'messages.jsonl')}.values())
            # This broader oracle may even use successful grep results before this
            # step from another task in the same turn, but never later results.
            events=list(R['logs'](directory/'events.jsonl')); steps={}; step=None
            for e in events:
                if e['kind']=='context_snapshot': step=e['stepIndex']
                elif e['kind']=='tool_call_ready': steps[e['callId']]=step
            results={i['callId']:i for i in items if i['kind']=='tool_result' and i.get('status')=='completed' and not i.get('isError')}
            seen=[]; step_for_rows=collections.defaultdict(list)
            for i in items:
                if i['kind']!='tool_call' or i.get('toolName')!='grep' or i['callId'] not in results or i['callId'] not in steps:continue
                s=steps[i['callId']]; out=results[i['callId']].get('output');
                if not isinstance(out,dict): continue
                rows=[(m['relative_path'],m.get('line',m.get('line_number',0))) for m in out.get('matches',[]) if isinstance(m,dict) and m.get('relative_path')]
                seen.extend((s,p,n) for p,n in rows)
                step_for_rows[tuple(rows)].append(s)
            date=db.execute('SELECT created_at FROM threads WHERE id=?',(child,)).fetchone()[0]; near=store.before(date)
            limit=datetime.datetime.fromisoformat(date.replace('Z','+00:00')).timestamp()
            def evaluate(task,pattern,rows,peers,targets,labels):
                counts['pages']+=1
                visible=P['D']['hit']([(p,n,None) for p,n in rows]+[(p,n,None) for _,_,lines in peers for p,n in lines],targets,labels)
                if visible or store.covers(revision,labels) or store.covers(near,labels):counts['either_or_visible']+=1;return
                counts['residual']+=1
                # In case of identical result pages at different times, do not
                # claim evidence from an ambiguous intervening call.
                s=min(step_for_rows[tuple(rows)])
                if P['D']['hit']([(p,n,None) for st,p,n in seen if st<=s],targets,labels):counts['extra_observed']+=1;return
                paths=set(t for t,_,_ in targets); options=set()
                for path in paths: options.update(rev for ts,rev in versions(workspace,path) if ts<=limit)
                if not options:counts['no_recorded_prequery_path_revision']+=1
                counts['historical_versions_examined_upper_bound']+=len(options)
                if any(store.covers(rev,labels) for rev in sorted(options)):counts['rescued_older_or_branch']+=1
                else:
                    history=data/'threads'/parent/'messages.jsonl'
                    if history.is_file() and parent_has_line(list(R['logs'](history)),date,workspace,labels):counts['rescued_parent_source']+=1
                    else:counts['unreconstructed']+=1
            before = counts['pages']
            for _ in R['extract'](items,events,collections.Counter(),directed_case=evaluate):pass
            if counts['pages'] > before:
                counts['eligible_children'] += 1
                meta = directory / 'metadata.jsonl'
                counts['children_with_metadata_log'] += meta.is_file()
                counts['children_with_checkout_marker_in_start_or_metadata'] += (
                    any(has_checkout_marker(e) for e in events if e['kind']=='turn_started') or
                    (meta.is_file() and any(has_checkout_marker(e) for e in R['logs'](meta))))
    return counts


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__);cli.add_argument('--workspace',type=Path,default=Path.cwd());cli.add_argument('--data-dir',type=Path,default=Path.home()/'.kun/data');a=cli.parse_args();print(json.dumps(run(a.workspace.resolve(),a.data_dir.resolve()),indent=2))
