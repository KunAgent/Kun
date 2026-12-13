"""Optional offline candidate expansion for fast-context-ranking-replay.py.

Search an immutable pre-window Git tree, never the checkout or history labels.
A single suggested code line competes for the fifth slot, not a sixth slot.
"""
import collections
import functools
import math
import re
import subprocess

REVISIONS = {'dev': 'f8a6a38f731572be6293ff3905b2cb885c5e178f',
             'holdout': '3fb5456d3b6ff29745cbe19554dfe2bd98c5dd8a'}


class SnapshotProbe:
    def __init__(self, workspace, fold, words):
        self.root, self.rev, self.words = workspace, REVISIONS[fold], words
        self.by_term = collections.defaultdict(set)
        self.entries = {}
        self.calls = self.blob_loads = 0
        records = self.git('ls-tree', '-rlz', self.rev, '--', 'kun/src', 'src')
        for record in records.split(b'\0'):
            if not record:
                continue
            header, path = record.split(b'\t', 1)
            mode, kind, sha, size = header.split()
            path = path.decode('utf8', 'replace')
            if mode not in (b'100644', b'100755') or kind != b'blob' or int(size) > 128 * 1024:
                continue
            if not path.endswith(('.ts', '.tsx', '.js', '.mjs', '.py', '.go', '.rs')):
                continue
            stem = path.rsplit('/', 1)[-1].rsplit('.', 1)[0]
            base = words(stem)
            tokens = words(path)
            self.entries[path] = (sha.decode(), base, tokens)
            for token in tokens:
                self.by_term[token].add(path)

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.root), *args])

    @functools.lru_cache(maxsize=128)
    def lines(self, sha):
        self.blob_loads += 1
        return self.git('cat-file', 'blob', sha).decode('utf8', 'replace').splitlines()

    def suggest(self, task, pattern, excluded):
        # No labels, subsequent tool results or summaries are inputs.
        query = self.words(task) | self.words(pattern)
        n = len(self.entries)
        terms = {t: math.log2((n + 1) / (len(self.by_term[t]) + 1)) for t in query
                 if t in self.by_term and len(self.by_term[t]) < n / 5}
        candidates = set().union(*(self.by_term[t] for t in terms)) - excluded
        ranked = []
        for path in candidates:
            sha, base, tokens = self.entries[path]
            score = sum(terms[t] * (1 if t in base else .3) for t in terms if t in tokens)
            if path in task:
                score += 20
            if path.endswith(('.test.ts', '.test.tsx')) and not ('test' in query or '测试' in task):
                score -= 8
            if score >= 9:
                ranked.append((-score, path, sha))
        symbols = set(re.findall(r'\b[A-Za-z_$][\w$]{3,}\b', task + ' ' + pattern))
        symbols = {s for s in symbols if any(c.isupper() for c in s[1:]) or '_' in s}
        best, result = None, None
        for neg, path, sha in sorted(ranked)[:3]:
            self.calls += 1
            for i, line in enumerate(self.lines(sha), 1):
                text = line.strip()
                if len(text) < 12 or len(text) > 360 or text.startswith(('//', '*', 'import ', 'from ')):
                    continue
                exact = any(re.search(r'(?<!\w)' + re.escape(s) + r'(?!\w)', text) for s in symbols)
                decl = bool(re.search(r'\b(?:function|class|type|interface|const|def|fn|func)\s+\w+', text))
                if not exact and not decl:
                    continue
                overlap = self.words(text) & terms.keys()
                if not exact and not overlap:
                    continue
                score = -neg / 4 + 10 * exact + 2 * decl + min(12, sum(terms[t] for t in overlap))
                key = (score, -i)
                if best is None or key > best:
                    best, result = key, (path, i, text)
        return result
