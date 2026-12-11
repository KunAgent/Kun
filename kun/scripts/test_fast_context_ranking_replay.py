"""Small replay fixtures: python3 -B kun/scripts/test_fast_context_ranking_replay.py"""
import collections
import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path

REPLAY = runpy.run_path(str(Path(__file__).with_name('fast-context-ranking-replay.py')))


DIRECT = runpy.run_path(str(Path(__file__).with_name('fast-context-directed-replay.py')))


class ReplayTest(unittest.TestCase):
    def test_same_round_fusion_keeps_task_boundaries(self):
        discoveries = [
            (1, 'grep', {1, 2}, ['a'], [('a', 1), ('a', 1)], 'focal'),
            (1, 'grep', {2}, ['b'], [('b', 2)], 'partial'),
            (2, 'grep', {1, 2}, ['c'], [('c', 3)], 'future'),
            (1, 'glob', {1, 2}, ['d'], [], 'path-only'),
        ]
        self.assertEqual(REPLAY['fused_rows'](1, {1, 2}, 'focal', discoveries), [('a', 1)])

    def test_new_snapshot_line_requires_historical_content_at_same_location(self):
        items = [dict(id='prompt', kind='user_message', turnId='turn', text='Task 1: inspect example')]
        events = []

        def tool(step, name, output):
            call = str(len(items))
            events.extend([dict(kind='context_snapshot', turnId='turn', stepIndex=step),
                           dict(kind='tool_call_ready', turnId='turn', callId=call)])
            common = dict(turnId='turn', callId=call, toolName=name)
            items.extend([dict(kind='tool_call', arguments={'task_indexes': [1]}, **common),
                          dict(kind='tool_result', status='completed', output=output, **common)])

        tool(1, 'grep', {'ranking': 'relevance', 'matches': [
            {'relative_path': 'a', 'line': 7}, {'relative_path': 'b', 'line': 2}]})
        tool(2, 'read', {'relative_path': 'c', 'start_line': 10, 'end_line': 11,
                         'content': 'first\n  second'})

        class Probe:
            def __init__(self, line, text):
                self.suggestion = ('c', line, text)

            def suggest(self, task, pattern, excluded):
                return self.suggestion

        for line, text, expected in [(11, 'second', 1), (10, 'second', 0), (11, 'stale', 0)]:
            with self.subTest(line=line, text=text):
                counts = collections.Counter()
                self.assertEqual(len(list(REPLAY['extract'](items, events, counts, Probe(line, text)))), 1)
                self.assertEqual(counts['probe_gained'], expected)
                self.assertEqual(counts['probe_hits'], expected)


    def test_directed_peers_cannot_use_future_or_partial_task_lookups(self):
        items = [dict(kind='user_message', turnId='turn', text='Task 1: search\nTask 2: measure')]
        events = []
        def add(step, tool, owners, output):
            call = str(len(items))
            common = dict(callId=call, turnId='turn', toolName=tool)
            events.extend([dict(kind='context_snapshot', turnId='turn', stepIndex=step),
                           dict(kind='tool_call_ready', turnId='turn', callId=call)])
            items.extend([dict(kind='tool_call', arguments={'task_indexes': owners}, **common),
                          dict(kind='tool_result', status='completed', output=output, **common)])
        add(0, 'glob', [2], dict(matches=[dict(relative_path='partial-prior.ts')]))
        add(0, 'glob', [1, 2], dict(matches=[dict(relative_path='prior.ts')]))
        add(1, 'grep', [1, 2], dict(ranking='relevance', matches=[dict(relative_path=p, line=1) for p in ['a.ts', 'b.ts']]))
        for step, owners, path in [(1, [1], 'partial.ts'), (1, [1, 2], 'peer.ts'), (2, [1, 2], 'future.ts')]:
            add(step, 'glob', owners, dict(matches=[dict(relative_path=path)]))
        add(2, 'read', [2], dict(relative_path='peer.ts', start_line=3, end_line=3, content='example'))
        seen = []
        list(REPLAY['extract'](items, events, collections.Counter(), directed_case=lambda *case: seen.append(case[3])))
        self.assertEqual(seen, [[('glob', ['peer.ts'], [])]])
        prior = []
        list(REPLAY['extract'](items, events, collections.Counter(), history_context=True,
                               directed_case=lambda *case: prior.append(case[6])))
        self.assertEqual(prior, [[('glob', ['prior.ts'], [])]])

    def test_peer_swap_preserves_five_slot_budget_and_first_per_file(self):
        rows = [('a.ts', i) for i in (1, 2, 3)] + [('b.ts', i) for i in (1, 2)]
        peers = [('grep', ['peer.ts'], [('peer.ts', 9)])]
        # No tree object: using an already-returned line must not read a file.
        base, peer, directed = DIRECT['propose']('', '', rows, peers, None)
        self.assertEqual(len(base), len(directed))
        self.assertEqual(directed, peer)
        self.assertEqual(directed, [('a.ts', 1, None), ('a.ts', 2, None), ('b.ts', 1, None),
                                    ('b.ts', 2, None), ('peer.ts', 9, None)])
        unique = [(p+'.ts', 1) for p in 'abcde']
        self.assertEqual(len(set(map(tuple, DIRECT['propose']('', '', unique, peers, None)))), 1)

    def test_snapshot_and_index_read_only_the_pinned_tree(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args):
                return subprocess.check_output(['git', '-C', tmp, *args], stderr=subprocess.DEVNULL).decode().strip()
            git('init', '-q')
            old = 'export function lookupTarget() {}'
            for name, text in [('anchor.ts', old), ('a.ts', 'export function otherName() {}'),
                               ('b.ts', 'export function otherName() {}')]:
                (root / name).write_text(text + '\n')
            git('add', '.')
            git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
                '-c', 'commit.gpgsign=false', 'commit', '-qm', 'snapshot')
            rev = git('rev-parse', 'HEAD')
            (root / 'anchor.ts').write_text('export function changedName() {}\n')
            tree = DIRECT['Tree'](root, rev)
            rows = [('a.ts', n) for n in (1, 2, 3)] + [('b.ts', 1)]
            peers = [('glob', ['anchor.ts'], [])]
            base, peer, directed = DIRECT['propose']('find lookupTarget', '', rows, peers, tree)
            self.assertEqual(tree.requests, 1)
            self.assertEqual(base, peer)
            self.assertIn(('anchor.ts', 1, old), directed)
            targets = [('anchor.ts', 1, 1)]
            self.assertTrue(DIRECT['hit'](directed, targets, [('anchor.ts', 1, 1, [old])]))
            self.assertFalse(DIRECT['hit'](directed, targets, [('anchor.ts', 1, 1, ['stale'])]))
            index = DIRECT['DefinitionProbe'](root, rev, {'.ts'})
            self.assertEqual(index.suggest('lookupTarget', '', set(), DIRECT['words']), ('anchor.ts', 1, old))
            for name, exclude in [('otherName', set()), ('changedName', set()), ('lookupTarget', {'anchor.ts'})]:
                self.assertIsNone(index.suggest(name, '', exclude, DIRECT['words']))


if __name__ == '__main__':
    unittest.main()
