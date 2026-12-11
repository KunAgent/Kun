#!/usr/bin/env python3
"""Offline Fast Context visible-file reranking experiment (Python 3, no dependencies).

python3 kun/scripts/fast-context-ranking-replay.py dev
python3 kun/scripts/fast-context-ranking-replay.py holdout --strategy task-path

By default, reads only the workspace's local Fast Context child logs. Add
--snapshot-probe to search a pinned pre-window Git tree. No model, network,
checkout modifications or log contents in the output. See the replay notes in
kun/benchmarks/fast-context-ranking-replay.md for eligibility and limitations.
"""
import argparse
import collections
import json
import math
import random
import re
import sqlite3
import statistics
import time
from pathlib import Path
from fast_context_snapshot_probe import SnapshotProbe

START = '2026-10-17T00:00:00.000Z'
SPLIT = '2026-11-15T00:00:00.000Z'
END = '2026-12-10T14:46:00.000Z'
STRATEGIES = ('recorded', 'task-path', 'task-path+snippet')
STOP = set('the and for from with task file files find relevant code how implementation path src kun typescript function const export return that this where'.split())
INTENTS = {'测试': 'test tests spec', '基准': 'benchmark bench', '文档': 'docs readme', '配置': 'config settings'}


def words(text):
    text = re.sub(r'([A-Z])([A-Z][a-z])', r'\1 \2', re.sub(r'([a-z0-9])([A-Z])', r'\1 \2', text))
    return {w for w in re.findall('[a-z][a-z0-9]{2,}', text.lower()) if w not in STOP}


def rerank(files, task, strategy):
    if strategy == 'recorded':
        return list(files)
    query = words(task) | {w for mark, alias in INTENTS.items() if mark in task for w in alias.split()}
    def bonus(path):
        stem = path.rsplit('/', 1)[-1].rsplit('.', 1)[0]
        base = words(stem)
        hits = 1.5 * len(query & base) + .5 * len(query & (words(path) - base))
        # Only use lines already visible on this page, never a later read.
        if strategy == 'task-path+snippet':
            hits += .5 * min(3, len(query & words(' '.join(files[path][:3]))))
        if path in task:
            hits += 4
        return min(5, hits)
    return [p for _, p in sorted(enumerate(files), key=lambda pair: (pair[0] - bonus(pair[1]), pair[0]))]


def task_texts(prompt):
    heads = list(re.finditer(r'^Task (\d+): ', prompt, re.M))
    if not 1 <= len(heads) <= 4 or [int(m[1]) for m in heads] != list(range(1, len(heads) + 1)):
        return {}
    return {i + 1: prompt[m.end():heads[i + 1].start() if i + 1 < len(heads) else len(prompt)] for i, m in enumerate(heads)}


def fused_rows(step, owners, call_id, discoveries):
    """Experimental task view, not a replacement for a grep's own results.

    Only use successful lookups in the same step covering ALL page owners.
    Rank files by reciprocal rank across calls; glob corroborates a path but
    never supplies a code line. Prefer the focal grep for equal-ranked rows.
    """
    votes, rows = collections.Counter(), {}
    peers = [d for d in discoveries if d[0] == step and owners <= d[2]]
    for _, kind, _, paths, matches, _ in sorted(peers, key=lambda d: d[5] != call_id):
        for rank, path in enumerate(paths, 1):
            votes[path] += (1 if kind == 'grep' else 0.5) / (4 + rank)
        for path, line in matches:
            rows.setdefault(path, {})[line] = None
    files = sorted(rows, key=lambda p: -votes[p])
    # Bound display, not recall measurement. A file contributes at most two
    # front rows; retain its remainder for the union ceiling diagnostic.
    return ([(p, line) for p in files for line in list(rows[p])[:2]]
            + [(p, line) for p in files for line in list(rows[p])[2:]])


def extract(items, events, counts, probe=None, directed_case=None, history_context=False):
    prompts = [i for i in items if i['kind'] == 'user_message']
    if len(prompts) != 1:
        return
    turn = prompts[0]['turnId']
    tasks = task_texts(prompts[0]['text'])
    if not tasks:
        return
    # A call's timestamp alone cannot separate tools issued in parallel.
    steps, step = {}, None
    for e in events:
        if e.get('turnId') != turn:
            continue
        if e['kind'] == 'context_snapshot':
            step = e.get('stepIndex')
        elif e['kind'] == 'tool_call_ready' and isinstance(step, int):
            steps[e['callId']] = step
    results = {i['callId']: i for i in items if i['kind'] == 'tool_result' and i['turnId'] == turn and i.get('status') == 'completed' and not i.get('isError')}
    reads, greps, discoveries = [], [], []
    read_content = {}
    for c in items:
        if c['kind'] != 'tool_call' or c['turnId'] != turn or c['callId'] not in results or c['callId'] not in steps:
            continue
        output = results[c['callId']].get('output')
        if not isinstance(output, dict):
            continue
        args = c.get('arguments', {})
        owners = args.get('task_indexes', [1] if len(tasks) == 1 else [])
        if not isinstance(owners, list) or not owners or any(type(k) != int or k not in tasks for k in owners):
            continue
        s = steps[c['callId']]
        if c['toolName'] in ('glob', 'grep'):
            matches = [m for m in output.get('matches', []) if isinstance(m, dict) and m.get('relative_path')]
            paths = dict.fromkeys(m['relative_path'] for m in matches)
            lines = [(m['relative_path'], m.get('line', m.get('line_number'))) for m in matches] if c['toolName'] == 'grep' else []
            discoveries.append((s, c['toolName'], set(owners), paths, [(p, n) for p, n in lines if type(n) is int and n > 0], c['callId']))
        if c['toolName'] == 'read' and output.get('start_line') and output.get('relative_path'):
            reads.append((s, set(owners), output['relative_path'], output['start_line'], output.get('end_line') or output['start_line']))
            if probe is not None or directed_case is not None:
                read_content.setdefault((s, output['relative_path']), []).append((set(owners), output['start_line'], output.get('content', '').split('\n'))) 
        elif c['toolName'] == 'grep' and output.get('ranking') == 'relevance' and not args.get('cursor'):
            counts['ranked_first_pages'] += 1
            files, matched_rows = {}, []
            for m in output.get('matches', []):
                if isinstance(m, dict) and m.get('relative_path'):
                    files.setdefault(m['relative_path'], []).append(str(m.get('text', '')))
                    matched_rows.append((m['relative_path'], m.get('line', m.get('line_number', 0))))
            if len(files) >= 2:
                counts['multi_file_pages'] += 1
                greps.append((s, set(owners), files, matched_rows, c['callId'], args.get('pattern', '')))
    for s, owners, files, matched_rows, call_id, pattern in greps:
        # Exclude already-read files, even if read by a different task in this turn.
        seen = {path for step, _, path, _, _ in reads if step <= s}
        ranges = [(path, lo, hi) for step, idx, path, lo, hi in reads if step == s + 1 and owners & idx and path not in seen]
        if ranges:
            if not any(p in files for p, _, _ in ranges):
                # Require the same task to own the page, discovery AND read.
                # A sibling returning a path is not evidence that it was used.
                def found(at):
                    return {kind for step, kind, ids, paths, _, _ in discoveries if at(step)
                            for rs, rid, path, _, _ in reads
                            if rs == s + 1 and path not in seen and path in paths and owners & ids & rid}
                sibling = found(lambda step: step == s)
                counts['absent_sibling_' + ('+'.join(sorted(sibling)) or 'none')] += 1
                if not sibling and found(lambda step: step < s):
                    counts['absent_only_prior_discovery'] += 1
            task = '\n'.join(tasks[i] for i in sorted(owners))
            fused = fused_rows(s, owners, call_id, discoveries)
            if directed_case is not None:
                peers = [(kind, list(paths), lines) for step, kind, ids, paths, lines, cid in discoveries
                         if step == s and owners <= ids and cid != call_id]
                labels = [(p, lo, hi, content) for p, lo, hi in ranges
                          for ids, start, content in read_content.get((s + 1, p), [])
                          if start == lo and ids & owners]
                if history_context:
                    prior = [(kind, list(paths), lines) for step, kind, ids, paths, lines, _ in discoveries
                             if step < s and owners <= ids]
                    # Use only explicit paths in the priority block, not prose from other tasks.
                    priority = re.search(r'^Priority scope[^\n]*:\n((?:- [^\n]+(?:\n|$))+)', prompts[0]['text'], re.M)
                    hints = [line[2:] for line in priority[1].splitlines()] if priority else []
                    directed_case(task, pattern, matched_rows, peers, ranges, labels, prior, hints, seen)
                else:
                    directed_case(task, pattern, matched_rows, peers, ranges, labels)
            if probe is not None:
                counts['probe_pages'] += 1
                suggestion = probe.suggest(task, pattern, {p for p, _ in fused})
                hit = lambda rows: any(p == t and lo <= line <= hi for p, line in rows for t, lo, hi in ranges)
                old = hit(fused[:5])
                new = old
                if suggestion:
                    counts['probe_offered'] += 1
                    path, line, text = suggestion
                    # Evaluation only: exact historical source text at the same
                    # line. A stale snapshot must not get credit for a moved line.
                    verified = any(ids & owners and 0 <= line-start < len(lines) and lines[line-start].strip() == text
                                   for ids, start, lines in read_content.get((s + 1, path), []))
                    new = hit(fused[:4]) or (verified and hit([(path, line)]))
                    counts['probe_verified_new_file'] += verified and hit([(path, line)])
                counts['probe_hits'] += new
                counts['probe_gained'] += new and not old
                counts['probe_lost'] += old and not new
            yield files, task, {p for p, _, _ in ranges}, matched_rows, ranges, fused


def logs(path):
    with path.open() as stream:
        yield from (json.loads(line) for line in stream if line.strip())


def experiment(args):
    root = args.data_dir.resolve()
    with sqlite3.connect((root / 'index.sqlite3').as_uri() + '?mode=ro', uri=True) as db:
        rows = list(db.execute("SELECT id, parent_thread_id, created_at FROM threads WHERE workspace=? AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL AND created_at>=? AND created_at<? ORDER BY created_at,id", (str(args.workspace.resolve()), START, END)))
    groups = collections.defaultdict(set)
    for _, parent, date in rows:
        groups[parent].add('dev' if date < SPLIT else 'holdout')
    counts = collections.Counter()
    samples = []
    probe = SnapshotProbe(args.workspace.resolve(), args.split, words) if args.snapshot_probe else None
    for child, parent, date in rows:
        if ('dev' if date < SPLIT else 'holdout') != args.split:
            continue
        counts['window_children'] += 1
        if len(groups[parent]) != 1:
            counts['excluded_cross_split_children'] += 1
            continue
        directory = root / 'threads' / child
        try:
            # Keep the final revision of each item without changing insertion order.
            items = list({i['id']: i for i in logs(directory / 'messages.jsonl')}.values())
            samples.extend((parent, child, *sample) for sample in extract(items, logs(directory / 'events.jsonl'), counts, probe))
        except FileNotFoundError:
            counts['missing_logs'] += 1
    if not samples:
        raise SystemExit('No eligible samples')
    counts.update(pages=len(samples), parents=len({x[0] for x in samples}), children=len({x[1] for x in samples}), visible_positive=sum(bool(x[2].keys() & x[4]) for x in samples))
    counts['any_visible_target_row'] = sum(any(p == t and isinstance(line, int) and lo <= line <= hi
                                                for p, line in x[5] for t, lo, hi in x[6]) for x in samples)
    counts['any_fused_target_row'] = sum(any(p == t and lo <= line <= hi for p, line in x[7] for t, lo, hi in x[6]) for x in samples)
    if probe is not None:
        counts.update(snapshot_index_files=len(probe.entries), probe_file_inspections=probe.calls, probe_blob_loads=probe.blob_loads)
    strategies = STRATEGIES if args.split == 'dev' else ('recorded', args.strategy)
    ranks, metrics = {}, {}
    for name in strategies:
        start = time.perf_counter()
        orders = [rerank(x[2], x[3], name) for x in samples]
        ms = (time.perf_counter() - start) * 1000 / len(samples)
        r = [next((i for i, path in enumerate(order, 1) if path in sample[4]), math.inf) for order, sample in zip(orders, samples)]
        ranks[name] = r
        metrics[name] = {'hits@1': sum(i == 1 for i in r), 'hits@3': sum(i <= 3 for i in r), 'mrr': round(statistics.mean(1/i for i in r), 5), 'rerank_ms_per_page': round(ms, 3)}
        if name != 'recorded':
            base = ranks['recorded']
            metrics[name].update(improved=sum(a < b for a, b in zip(r, base)), worsened=sum(a > b for a, b in zip(r, base)), delta_mrr_ci95=cluster_interval(samples, r, base))
    print(json.dumps({'split': args.split, 'counts': counts, 'file_metrics': metrics, 'line_metrics': line_metrics(samples)}, indent=2))


def line_metrics(samples):
    # Same rows and original file order. Two rows per file in the first pass,
    # then append the rest in their historical order. No extra reads or rows.
    result = {}
    for name in ('recorded', 'two-per-file-first', 'same-round-fusion'):
        hits = []
        for _, _, _, _, _, rows, targets, fused in samples:
            if name == 'same-round-fusion':
                rows = fused
            elif name == 'two-per-file-first':
                seen = collections.Counter()
                front, rest = [], []
                for path, line in rows:
                    (front if seen[path] < 2 else rest).append((path, line))
                    seen[path] += 1
                rows = front + rest
            hits.append(any(p == target and lo <= line <= hi for p, line in rows[:5] if isinstance(line, int) for target, lo, hi in targets))
        result[name] = {'next_read_range_hit_in_first_5_rows': sum(hits)}
        if name != 'recorded':
            # Compare each incremental variant against its predecessor.
            result[name].update(versus=previous, gained=sum(a and not b for a, b in zip(hits, baseline)), lost=sum(b and not a for a, b in zip(hits, baseline)), delta_hit_rate_ci95=cluster_deltas(samples, [a-b for a,b in zip(hits, baseline)]))
        baseline, previous = hits, name
    return result


def cluster_interval(samples, ranks, baseline):
    return cluster_deltas(samples, [1/new - 1/old for new, old in zip(ranks, baseline)])


def cluster_deltas(samples, changes):
    # Resample whole parent conversations; related calls are not independent.
    by_parent = collections.defaultdict(list)
    for sample, delta in zip(samples, changes):
        by_parent[sample[0]].append(delta)
    groups = [(sum(v), len(v)) for v in by_parent.values()]
    rng = random.Random(931)
    deltas = []
    for _ in range(2000):
        chosen = rng.choices(groups, k=len(groups))
        deltas.append(sum(v for v, _ in chosen) / sum(n for _, n in chosen))
    deltas.sort()
    return [round(deltas[i], 5) for i in (49, 1949)]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('split', choices=['dev', 'holdout'])
    parser.add_argument('--strategy', choices=STRATEGIES[1:])
    parser.add_argument('--snapshot-probe', action='store_true', help='test one new source anchor from a pinned pre-window Git revision of DeepSeek-GUI')
    parser.add_argument('--workspace', type=Path, default=Path.cwd())
    parser.add_argument('--data-dir', type=Path, default=Path.home() / '.kun/data')
    args = parser.parse_args()
    if args.split == 'holdout' and not args.strategy:
        parser.error('select a strategy on dev before evaluating holdout')
    experiment(args)
