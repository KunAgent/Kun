"""Offline exact-name definition candidates from a pre-window Git revision."""
import collections
import re
import subprocess
import time

# Unix git grep takes ERE, Python extracts the name. Deliberately narrow: avoid
# treating arbitrary occurrences, JS calls, or a path in the prompt as definitions.
MOD = '(export|default|declare|abstract|async|pub|public|private|protected|static|unsafe)'
KIND = '(function|class|interface|type|const|enum|struct|trait|def|fn|func)'
PATTERN = '^([[:blank:]]*(' + MOD + '[[:blank:]]+)*' + KIND + ')[[:blank:]]+[A-Za-z_$][A-Za-z0-9_$]*'
NAME = re.compile(r'^\s*(?:' + MOD + r'\s+)*' + KIND + r'\s+(?P<name>[A-Za-z_$][\w$]*)')
TOKEN = re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*')


class DefinitionProbe:
    def __init__(self, root, rev, extensions):
        self.by_name = collections.defaultdict(list)
        self.count = 0
        start = time.monotonic()
        cmd = ['git', '--no-lazy-fetch', '-C', str(root), 'grep', '--no-textconv', '-I', '-n', '-z', '-E', '-e', PATTERN, rev, '--']
        cmd += ['*.%s' % ext[1:] for ext in sorted(extensions)]
        # A whole-tree index build is not a free lookup; report the match bytes
        # transported and build wall time separately from per-page query costs.
        data = subprocess.run(cmd, check=False, stdout=subprocess.PIPE)
        if data.returncode not in (0, 1):
            data.check_returncode()
        self.output_bytes = len(data.stdout)
        for record in data.stdout.split(b'\n'):
            if not record:
                continue
            path, number, line = record.split(b'\0', 2)
            path = path.split(b':', 1)[1].decode('utf8', 'replace')
            text = line.decode('utf8', 'replace').strip()
            match = NAME.match(text)
            if match and 8 <= len(text) <= 360:
                self.by_name[match['name']].append((path, int(number), text))
                self.count += 1
        self.ms = round((time.monotonic() - start) * 1000)

    def suggest(self, task, pattern, excluded, words):
        # Unique spelled identifiers only; no stemming/fuzzy matching to target names.
        ids = lambda text: {s for s in TOKEN.findall(text) if len(s) >= 4 and ('_' in s or any(c.isupper() for c in s[1:]))}
        task_ids, grep_ids = ids(task), ids(pattern)
        terms = words(task + ' ' + pattern)
        candidates = []
        for name in sorted(task_ids | grep_ids):
            matches = self.by_name.get(name, ())
            if len(matches) != 1:
                continue
            path, line, text = matches[0]
            if path in excluded:
                continue
            key = (-(name in task_ids and name in grep_ids), -(name in task_ids),
                   -(path in task), -len(terms & words(path)), -len(name), path, line)
            candidates.append((key, (path, line, text)))
        return min(candidates)[1] if candidates else None
