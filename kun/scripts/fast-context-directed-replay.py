#!/usr/bin/env python3
"""Bounded, same-step path-directed retrieval experiment (offline, aggregate output)."""
import argparse
import collections
import functools
import hashlib
import json
import re
import runpy
import sqlite3
import subprocess
from pathlib import Path

from fast_context_definition_probe import DefinitionProbe
from fast_context_snapshot_probe import REVISIONS

REPLAY = runpy.run_path(str(Path(__file__).with_name('fast-context-ranking-replay.py')))
START, SPLIT, END = (REPLAY[key] for key in ('START', 'SPLIT', 'END'))
FRESH_END = '2026-12-10T15:32:00.000Z'  # before designing this experiment
STUDY_PARENT_HASH = '78e8f49ffd97b0c1b87ffea091db210e7c6e654f489c94f86b8a7a564ecce30c'
REVS = {**REVISIONS, 'fresh': '209c7d620f4f04754df03959239bc553d4cb367a'}
words = REPLAY['words']
EXT = {'.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java', '.kt', '.swift'}
DECL = re.compile(r'\b(?:function|class|interface|type|const|def|fn|func|enum|struct|trait)\s+([\w$]+)')
IDENT = re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*')


class Tree:
    def __init__(self, root, revision):
        self.root, self.rev = root, revision
        self.requests = self.loads = self.bytes = 0

    def lines(self, path):
        self.requests += 1
        return self._lines(path)

    @functools.lru_cache(maxsize=128)
    def _lines(self, path):
        if (Path(path).suffix not in EXT or path.startswith('/') or '\0' in path or
                any(c in ('', '.', '..') for c in path.split('/'))):
            return []
        def git(*args):
            return subprocess.check_output(['git', '--no-lazy-fetch', '--literal-pathspecs', '-C', str(self.root), *args])
        # Search an exact tree entry, never open a checkout path or follow a link.
        row = git('ls-tree', '-lz', self.rev, '--', path).rstrip(b'\0')
        if not row:
            return []
        header, name = row.split(b'\t', 1)
        mode, kind, sha, size = header.split()
        if (name != path.encode() or mode not in (b'100644', b'100755') or
                kind != b'blob' or int(size) > 128 * 1024):
            return []
        data = git('cat-file', 'blob', sha.decode('ascii'))
        self.loads += 1
        self.bytes += len(data)
        return data.decode('utf8', 'replace').splitlines()


def front(rows):
    seen = collections.Counter()
    head, tail = [], []
    for p, n in rows:
        (head if seen[p] < 2 else tail).append((p, n, None))
        seen[p] += 1
    return (head + tail)[:5]


def choose_path(peers, rows, task, pattern):
    excluded = {p for p, _ in rows}
    query = words(task + ' ' + pattern)
    votes, first_line = collections.Counter(), {}
    for _, paths, lines in peers:
        for rank, p in enumerate(paths, 1):
            if p not in excluded and Path(p).suffix in EXT:
                votes[p] += 1 / (2 + rank)
        for path, line in lines:
            first_line.setdefault(path, line)
    if not votes:
        return None, None
    def key(p):
        overlap = len(query & words(Path(p).stem))
        return (-int(p in task), -(votes[p] + .12 * min(4, overlap)), p)
    path = min(votes, key=key)
    return path, first_line.get(path)


def anchor(lines, task, pattern):
    # No historical ranges, answers or read text are inputs. Abstain on weak matches.
    symbols = {s for s in IDENT.findall(task + ' ' + pattern) if len(s) >= 4 and
               ('_' in s or any(c.isupper() for c in s[1:]))}
    terms = words(task + ' ' + pattern)
    best, result = None, None
    for n, raw in enumerate(lines, 1):
        text = raw.strip()
        if not 8 <= len(text) <= 360 or text.startswith(('//', '*', '#', 'import ', 'from ')):
            continue
        decl = DECL.search(text)
        exact = symbols.intersection(IDENT.findall(text))
        overlap = len(terms & words(text))
        if not exact and not (decl and overlap >= 2):
            continue
        key = (bool(decl and decl[1] in symbols), bool(exact), bool(decl), min(overlap, 8), -n)
        if best is None or key > best:
            best, result = key, (n, text)
    return result


def spare_slot(base):
    # Protect each file's first row; only trade away a repeated file's later row.
    return next((i for i in reversed(range(len(base))) if any(r[0] == base[i][0] for r in base[:i])), None)


def propose(task, pattern, rows, peers, tree):
    base = front(rows)
    replace = spare_slot(base)
    if replace is None:
        return base, base, base
    p, n = choose_path(peers, rows, task, pattern)
    if p is None:
        return base, base, base
    def swap(line, text):
        return base[:replace] + [(p, line, text)] + base[replace + 1:]
    if n is not None:
        peer = swap(n, None)
        return base, peer, peer
    suggestion = anchor(tree.lines(p), task, pattern)
    return base, base, swap(*suggestion) if suggestion else base


def hit(rows, targets, labels):
    for p, n, text in rows:
        if type(n) is not int or not any(t == p and lo <= n <= hi for t, lo, hi in targets):
            continue
        if text is None or any(t == p and lo <= n <= hi and n-lo < len(content) and content[n-lo].strip() == text
                               for t, lo, hi, content in labels):
            return True
    return False


def cohort(db, workspace, fold):
    rows = list(db.execute("SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL AND created_at>=? AND created_at<? ORDER BY created_at,id", (str(workspace), START, FRESH_END)))
    old = collections.defaultdict(set)
    for _, p, d in rows:
        if d < END:
            old[p].add('dev' if d < SPLIT else 'holdout')
    if fold == 'fresh':
        return [(c, p) for c, p, d in rows if d >= END and p not in old and hashlib.sha256(p.encode()).hexdigest() != STUDY_PARENT_HASH]
    return [(c, p) for c, p, d in rows if d < END and old[p] == {fold}]


def run(workspace, data_dir, fold):
    tree = Tree(workspace, REVS[fold])
    index = DefinitionProbe(workspace, REVS[fold], EXT)
    with sqlite3.connect((data_dir / 'index.sqlite3').as_uri() + '?mode=ro', uri=True) as db:
        children = cohort(db, workspace, fold)
    pairs, counts = [], collections.Counter()
    for child, parent in children:
        directory = data_dir / 'threads' / child
        if not all((directory / name).is_file() for name in ('messages.jsonl', 'events.jsonl')):
            counts['missing_logs'] += 1
            continue
        items = list({i['id']: i for i in REPLAY['logs'](directory / 'messages.jsonl')}.values())
        def evaluate(task, pattern, rows, peers, targets, labels):
            base, peer, directed = propose(task, pattern, rows, peers, tree)
            b, p, d = [hit(r, targets, labels) for r in (base, peer, directed)]
            enriched = directed
            slot = spare_slot(base)
            if slot is not None and directed == base:
                known = {path for path, _ in rows} | {path for _, paths, _ in peers for path in paths}
                suggestion = index.suggest(task, pattern, known, words)
                if suggestion:
                    enriched = directed[:slot] + [suggestion] + directed[slot + 1:]
            e = hit(enriched, targets, labels)
            counts['index_offers'] += enriched != directed
            counts['index_gains_over_directed'] += e and not d
            counts['index_losses_over_directed'] += d and not e
            pairs.append((parent, b, p, d, e))
            counts['peer_offers'] += peer != base
            counts['snapshot_offers'] += directed != peer
            counts['snapshot_gains_over_peer'] += d and not p
            counts['snapshot_losses_over_peer'] += p and not d
            # Deliberately optimistic: allow any row on a genuinely new sibling path.
            focal = {p for p, _ in rows}
            available = {p for _, paths, _ in peers for p in paths if p not in focal and Path(p).suffix in EXT}
            counts['oracle_page_rows_or_any_new_peer_path'] += (hit([(p,n,None) for p,n in rows], targets, labels)
                                                               or any(t in available for t,_,_ in targets))
        for _ in REPLAY['extract'](items, REPLAY['logs'](directory / 'events.jsonl'), collections.Counter(), directed_case=evaluate):
            pass
    totals = {k: sum(x[i] for x in pairs) for i,k in enumerate(('current', 'peer', 'directed', 'plus_index'), 1)}
    for i, key in [(2, 'peer'), (3, 'directed'), (4, 'plus_index')]:
        counts[key + '_gained'] = sum(x[i] and not x[1] for x in pairs)
        counts[key + '_lost'] = sum(x[1] and not x[i] for x in pairs)
    interval = REPLAY['cluster_deltas'](pairs, [int(x[3])-int(x[1]) for x in pairs]) if len({x[0] for x in pairs}) >= 2 else None
    return dict(fold=fold, pages=len(pairs), parents=len({x[0] for x in pairs}), window_children=len(children), hits=totals,
                counts=counts, directed_minus_current_ci95=interval, snapshot_path_requests=tree.requests,
                snapshot_blob_loads=tree.loads, snapshot_bytes_loaded=tree.bytes,
                index_declarations=index.count, index_build_ms=index.ms, index_git_output_bytes=index.output_bytes)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('fold', choices=['dev', 'holdout', 'fresh'])
    cli.add_argument('--workspace', type=Path, default=Path.cwd())
    cli.add_argument('--data-dir', type=Path, default=Path.home() / '.kun/data')
    args = cli.parse_args()
    print(json.dumps(run(args.workspace.resolve(), args.data_dir.resolve(), args.fold), indent=2))
