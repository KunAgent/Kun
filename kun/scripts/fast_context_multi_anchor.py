"""Candidate expansion using observed lines and windows from pinned source only."""
import collections
import math
from pathlib import PurePosixPath

from fast_context_passages import ALIASES, tokens


def expand(existing, task, pattern, rows, calls, index, seen):
    """Keep all old candidates; add observed hits and a bounded directed scan."""
    query = set(tokens(task)) | {v for k, v in ALIASES.items() if k in task}
    needle = set(tokens(pattern))
    observed = collections.defaultdict(dict)
    for rank, matches in enumerate([rows, *(matches for _, _, matches in calls)]):
        for path, n in matches:
            if path not in seen and type(n) is int and n > 0:
                observed[path].setdefault(n, rank)
    preferred = {}
    for path, n, text, x in existing:
        preferred.setdefault(path, x)
        yield path, n, text, x + [0.] * 6
    emitted = {(p, n) for p, n, _, _ in existing}
    for path, lines in observed.items():
        if path not in preferred:
            continue
        x = preferred[path]
        for n, rank in list(lines.items())[:30]:
            if (path, n) not in emitted:
                yield path, n, None, x + [1., 1/(1+rank), 0., 0., 0., 1/math.sqrt(1+n/50)]
                emitted.add((path, n))
    # Scan only already identified files; score near the line as well as on it.
    if index is None:
        return
    priority = sorted(preferred, key=lambda p: (-preferred[p][1], -preferred[p][2], -len(query.intersection(tokens(PurePosixPath(p).stem))), p))
    for path in priority[:12]:
        row = index.db.execute('SELECT id FROM files WHERE path=?', (path,)).fetchone()
        if not row:
            continue
        _, lines = index.source(row[0])
        best = []
        for start in range(0, min(len(lines), 4000), 20):
            block = lines[start:start+20]
            overlap = query.intersection(tokens('\n'.join(line[:400] for line in block)))
            if not overlap and query:
                continue
            for n, raw in enumerate(block, start+1):
                if (path, n) in emitted:
                    continue
                text = raw.strip()
                if not 8 <= len(text) <= 360:
                    continue
                terms = set(tokens(text))
                q = min(8, len(query & terms)); k = min(8, len(needle & terms))
                if not q and not k:
                    continue
                score = 2*q + k + .3*min(10, len(overlap))
                best.append((-score, n, text, q, k))
        used = []
        for _, n, text, q, k in sorted(best):
            if any(abs(n-other) < 24 for other in used):
                continue
            used.append(n)
            yield path, n, text, preferred[path] + [1., 0., 1., q, k, 1/math.sqrt(1+n/50)]
            if len(used) == 3:
                break


def sibling_anchors(index, existing, task, pattern, seen):
    """Add files with related names, independently of the body BM25 cutoff."""
    known = {p for p, _, _, _ in existing} | seen
    stems = [PurePosixPath(p).stem for p, _, _, x in existing if x[1] > 0][:8]
    terms = collections.Counter(tokens(task) + tokens(pattern) + tokens(' '.join(stems)))
    weights = {}
    for term, count in terms.items():
        freq = index.db.execute('SELECT doc FROM terms WHERE term=?', (term,)).fetchone()
        if freq and freq[0] < .15 * index.chunks:
            weights[term] = math.log1p(index.chunks / freq[0]) * min(3, count)
    query = ' OR '.join('"' + t + '"' for t in sorted(weights, key=lambda t: (-weights[t], t))[:12])
    if not query:
        return
    # Bound the matching blocks first, then deduplicate file attempts.
    rows = index.db.execute('SELECT file_id, bm25(chunks, 1, 0) FROM chunks WHERE chunks MATCH ? ORDER BY 2, file_id LIMIT 250', ('name : (' + query + ')',))
    tried = set()
    for fid, _ in rows:
        if fid in tried:
            continue
        tried.add(fid)
        path, _ = index.source(fid)
        if path in known:
            continue
        if len(tried) > 24:
            break
        anchor = index.path_anchor(path, task + ' ' + PurePosixPath(path).stem, pattern)
        if anchor:
            yield anchor
