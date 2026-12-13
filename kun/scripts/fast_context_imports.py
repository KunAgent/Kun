"""Bounded one-hop neighbor retrieval within the pinned offline passage index."""
from collections import defaultdict
from pathlib import PurePosixPath
import posixpath
import re

from fast_context_passages import tokens

# This is a lexical import graph, not a JS parser. Do not resolve packages or aliases.
SPEC = re.compile(r'''(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)['"](\.{1,2}/[^'"\n]+)['"]''')
EXTS = ('.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs')


def resolve(path, spec, known):
    dest = posixpath.normpath(posixpath.join(posixpath.dirname(path), spec))
    if dest.startswith(('../', '/')) or dest in ('.', '..'):
        return None
    if dest in known:
        return dest
    stem, ext = posixpath.splitext(dest)
    if ext:
        variants = {'.js': ('.ts', '.tsx'), '.jsx': ('.tsx',), '.mjs': ('.mts',), '.cjs': ('.cts',)}.get(ext, ())
        return next((stem + e for e in variants if stem + e in known), None)
    return next((base + e for base in (dest, dest + '/index') for e in EXTS if base + e in known), None)


class ImportGraph:
    def __init__(self, index):
        known = {p for p, in index.db.execute('SELECT path FROM files') if p.endswith(EXTS)}
        self.outbound = defaultdict(set)
        self.inbound = defaultdict(set)
        for path, source in index.db.execute('SELECT path,source FROM files'):
            if path not in known:
                continue
            for spec in set(SPEC.findall(source)):
                other = resolve(path, spec, known)
                if other and other != path:
                    self.outbound[path].add(other)
                    self.inbound[other].add(path)

    def neighbors(self, seeds, task, pattern):
        """Score neighbors by agreement across seeds, dampening high-degree modules."""
        q = set(tokens(task + ' ' + pattern))
        scores = defaultdict(float)
        for rank, path in enumerate(seeds[:12], 1):
            for group in (self.outbound.get(path, ()), self.inbound.get(path, ())):
                w = 1 / ((2 + rank) * max(1, len(group)) ** 0.5)
                for target in group:
                    scores[target] += w
        for path in scores:
            scores[path] += .06 * min(5, len(q.intersection(tokens(PurePosixPath(path).stem))))
        return sorted(scores, key=lambda path: (-scores[path], path))[:16]
