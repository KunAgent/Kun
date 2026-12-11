"""Run with python3 -B kun/scripts/test_fast_context_passages.py."""
import runpy
import sqlite3
import unittest
from pathlib import Path
from fast_context_passages import Passages
from fast_context_imports import ImportGraph, resolve
from fast_context_multi_anchor import expand, sibling_anchors

REPLAY=runpy.run_path(str(Path(__file__).with_name('fast-context-passage-replay.py')))


class PassageTests(unittest.TestCase):
    def test_pinned_passage_emits_one_actual_line(self):
        with sqlite3.connect(':memory:') as db:
            idx=Passages(db)
            line='function parseWidgetId(value) { return value; }'
            idx.add('src/widget.ts', ('\n'*24+line).encode())
            for n in range(14): idx.add(f'src/noise{n}.ts', b'export const noise = 17')
            db.execute('CREATE VIRTUAL TABLE terms USING fts5vocab(chunks,row)')
            hits=idx.search('定位 parseWidgetId', '')
            self.assertIn(('src/widget.ts',25,line),hits[:5])
            self.assertEqual(idx.path_anchor('src/widget.ts','parseWidgetId',''),('src/widget.ts',25,line))
            self.assertEqual(idx.search('***',''),[])
            self.assertEqual(idx.search('nonexistentXYZ',''),[])

    def test_import_graph_uses_existing_relative_modules_in_both_directions(self):
        with sqlite3.connect(':memory:') as db:
            idx = Passages(db)
            idx.add('a/view.ts', b"import { handler } from './handler.js'; import 'external';")
            idx.add('a/handler.ts', b'export function handler() {}')
            idx.add('external.ts', b'export const noise = 2')
            graph = ImportGraph(idx)
            self.assertEqual(graph.neighbors(['a/view.ts'], '', ''), ['a/handler.ts'])
            self.assertEqual(graph.neighbors(['a/handler.ts'], '', ''), ['a/view.ts'])
            self.assertIsNone(resolve('a/view.ts', '../../outside.js', {'../outside.js'}))
            self.assertIsNone(resolve('a/view.ts', './absent.js', {'a/view.ts'}))

    def test_context_anchors_are_observations_not_invented_offsets(self):
        ranker = runpy.run_path(str(Path(__file__).with_name('fast-context-chronological-ranker.py')))
        prior = [('grep', ['old', 'seen'], [('old', 8), ('seen', 42)])]
        rows = [('a', 5), ('a', 15), ('a', 58), ('a', 95)]
        got = list(ranker['contextual_features']('', '', rows, [], None, prior, ['absent.ts'], {'seen'}))
        self.assertEqual([(p,n) for p,n,_,_ in got], [('a',5), ('a',58), ('old',8)])
        scores = ranker['evaluate']([('parent', [[1.]]*6, [False]*5+[True], False)], [0.])
        self.assertEqual(scores['counts']['candidate_ceiling'], 1)
        self.assertEqual(scores['counts']['model'], 0)

    def test_multi_anchor_keeps_observed_and_snapshot_sources_distinct(self):
        with sqlite3.connect(':memory:') as db:
            index = Passages(db)
            text = 'export function parseWidget() {}'
            index.add('widget.ts', ('\n'*24 + text).encode())
            initial = [('widget.ts', 1, None, [0., 1., 1.])]
            result = list(expand(initial, 'parseWidget', '', [('widget.ts', 12), ('widget.ts', 12),
                                 ('other.ts', 9)], [], index, {'other.ts'}))
            self.assertEqual([(p,n,t) for p,n,t,_ in result],
                             [('widget.ts', 1, None), ('widget.ts', 12, None), ('widget.ts', 25, text)])
            self.assertTrue(all(len(x) == 9 for _,_,_,x in result))

    def test_name_search_returns_real_line_and_excludes_seen_files(self):
        with sqlite3.connect(':memory:') as db:
            idx = Passages(db)
            text = 'export function parseWidget() {}'
            idx.add('src/parseWidget.ts', text.encode())
            for n in range(9):
                idx.add(f'src/noise{n}.ts', b'export const other = 17')
            db.execute('CREATE VIRTUAL TABLE terms USING fts5vocab(chunks,row)')
            self.assertEqual(list(sibling_anchors(idx, [], 'parseWidget', '', set())),
                             [('src/parseWidget.ts', 1, text)])
            self.assertEqual(list(sibling_anchors(idx, [], 'parseWidget', '', {'src/parseWidget.ts'})), [])

    def test_diverse_ranking_spends_at_most_one_slot_per_file(self):
        ranker = runpy.run_path(str(Path(__file__).with_name('fast-context-chronological-ranker.py')))
        xs = [[v] for v in (9, 8, 6, 5, 4, 3, 2, 1)]
        groups = [[0,1], [2], [3], [4], [5], [6], [7]]
        self.assertEqual(ranker['ranked_indices'](xs, groups, [1], [], [], 'flat-diverse'), [0,2,3,4,5])

    def test_step_reconstruction_rejects_partial_batches(self):
        def item(kind,**extra):return dict(kind=kind,turnId='t',**extra)
        items=[item('model_context',stepIndex=0),item('tool_call',callId='x'),item('tool_call',callId='y'),
               item('tool_result',callId='y'),item('tool_result',callId='x'),item('tool_call',callId='z'),item('tool_result',callId='z')]
        markers=REPLAY['archived_step_events'](items,[])
        self.assertEqual([x['stepIndex'] for x in markers if x['kind']=='context_snapshot'],[0,0,1])
        self.assertIsNone(REPLAY['archived_step_events'](items[:-1],[]))
        self.assertIsNone(REPLAY['archived_step_events'](items,[item('context_snapshot',stepIndex=0),item('tool_call_ready',callId='z')]))

    def test_diversity_bounded_and_unavailable_paths_not_fabricated(self):
        class Index:
            calls=0
            def path_anchor(self,p,task,pattern): self.calls+=1;return None
        idx=Index(); rows=[('a.ts',1),('a.ts',2),('b.ts',8)]; peers=[('glob',[str(i)+'.ts' for i in range(9)],[]),('grep',['c.ts'],[('c.ts',3)])]
        predictions=REPLAY['diverse']('task','',rows,peers,idx,[(f'r{i}.ts',2,'actual line') for i in range(10)])
        self.assertEqual(len(predictions),5);self.assertEqual(len({p for p,_,_ in predictions}),5)
        self.assertLessEqual(idx.calls,3);self.assertTrue(all(not p[0].isdigit() for p,_,_ in predictions))

    def test_oracle_checks_location_and_historical_content(self):
        class Store(REPLAY['Availability']):
            def lines(self,rev,p):return ['other','the target'] if p=='a' else []
        store=Store(None)
        self.assertTrue(store.covers('rev',[('a',2,2,[' the target '])]))
        self.assertFalse(store.covers('rev',[('a',1,1,['the target']),('absent',2,2,['the target'])]))
        self.assertFalse(store.covers('rev',[('a',2,2,[])]))


if __name__=='__main__':unittest.main()
