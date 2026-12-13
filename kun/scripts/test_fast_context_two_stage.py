"""Unit tests for fast-context-two-stage-replay.py (zero external dependencies)."""
import json
import math
import runpy
import tempfile
import unittest
from pathlib import Path

MOD = runpy.run_path(str(Path(__file__).with_name('fast-context-two-stage-replay.py')))


class TwoStageReplayTests(unittest.TestCase):
    def test_deconfound_mean_imputes_absent_rows_and_zeros_nuisance_weight(self):
        snap = [[2.0, 4.0], [4.0, 8.0], [0.0, 0.0]]
        imputed, nuis = MOD['deconfound_snapshot_block'](snap, [True, True, False])
        self.assertEqual(imputed, [[2.0, 4.0], [4.0, 8.0], [3.0, 6.0]])
        self.assertEqual(nuis, [0.0, 0.0, 1.0])
        groups = [
            ([[1.0, 0.0], [0.0, 1.0]], [1.0, 0.0]),
            ([[1.0, 0.0], [0.0, 1.0]], [1.0, 0.0]),
            ([[0.2, 0.0], [0.0, 1.0]], [1.0, 0.0]),
        ]
        w_py, mu_py, sd_py = MOD['fit_listnet'](groups, l2=1.0, has_nuisance=True, force_python=True)
        self.assertEqual(w_py[-1], 0.0)
        self.assertGreater(w_py[0], 0.0)
        if MOD['np'] is not None:
            w_np, mu_np, sd_np = MOD['fit_listnet'](groups, l2=1.0, has_nuisance=True, force_python=False)
            for a, b in zip(w_py + mu_py + sd_py, w_np + mu_np + sd_np):
                self.assertAlmostEqual(a, b, places=6)

    def test_filter_discoveries_enforces_task_and_step_contracts(self):
        discs = [
            dict(id='prior_cov', step=0, owners={1, 2}),
            dict(id='prior_part', step=0, owners={1}),
            dict(id='peer_cov', step=1, owners={1, 2}),
            dict(id='peer_ov', step=1, owners={2, 3}),
            dict(id='peer_other', step=1, owners={3}),
            dict(id='future', step=2, owners={1, 2}),
        ]
        ids = lambda c: [d['id'] for d in MOD['filter_discoveries'](discs, 1, {1, 2}, c)]
        self.assertEqual(ids('single'), [])
        self.assertEqual(ids('prior_sub'), ['prior_cov'])
        self.assertEqual(ids('sub'), ['prior_cov', 'peer_cov'])
        self.assertEqual(ids('ov'), ['prior_cov', 'prior_part', 'peer_cov', 'peer_ov'])
        self.assertEqual(ids('any'), ['prior_cov', 'prior_part', 'peer_cov', 'peer_ov', 'peer_other'])

    def test_classify_line_and_alternation_branches(self):
        rx, branches = MOD['compile_pattern_and_branches'](r'(?:parseWidget|renderView)')
        self.assertEqual(len(branches), 2)
        self.assertEqual(MOD['classify_line']("import { parseWidget } from './w'", rx), 'imp')
        self.assertEqual(MOD['classify_line']('// parseWidget comment', rx), 'cmt')
        self.assertEqual(MOD['classify_line']('export function parseWidget(x: string) {}', rx), 'exp_fn_p')
        self.assertEqual(MOD['classify_line']('export const parseWidget = 42', rx), 'exp_const_p')
        self.assertEqual(MOD['classify_line']('function renderView() {}', rx), 'loc_fn_p')
        self.assertEqual(MOD['classify_line']('private async loadItem() {}', rx), 'method')
        self.assertEqual(MOD['classify_line']('return parseWidget(input)', rx), 'body')

    def test_explicit_files_ignore_traversal_and_seen_paths(self):
        explicit, dirs = MOD['extract_explicit_files'](
            'Check src/a.ts and src/seen.ts',
            ['src/hint.ts', '/abs/secret.ts', '../escape.ts', 'src/dir-only'],
            {'src/a.ts', 'src/hint.ts', 'src/seen.ts'},
            {'src/seen.ts'},
        )
        self.assertEqual(explicit, {'src/a.ts', 'src/hint.ts'})
        self.assertEqual(dirs, {'src'})

    def test_line_hit_requires_exact_location_and_text_for_snapshot_lines(self):
        targets = [('src/a.ts', 10, 12)]
        labels = [('src/a.ts', 10, 12, ['line ten', '  line eleven  ', 'line twelve'])]
        self.assertTrue(MOD['is_line_hit']('src/a.ts', 11, None, targets, labels))
        self.assertTrue(MOD['is_line_hit']('src/a.ts', 11, 'line eleven', targets, labels))
        self.assertFalse(MOD['is_line_hit']('src/a.ts', 10, 'line eleven', targets, labels))
        self.assertFalse(MOD['is_line_hit']('src/a.ts', 11, 'drifted line', targets, labels))

    def test_select_top_indices_applies_directory_diminishing_returns(self):
        scores = [5.0, 4.9, 4.8, 4.7, 4.6, 4.55]
        pdirs = ['d1', 'd1', 'd1', 'd1', 'd1', 'd2']
        self.assertEqual(MOD['select_top_indices'](scores, list(range(6)), pdirs, dir_pen=0.0, k=5), [0, 1, 2, 3, 4])
        self.assertEqual(MOD['select_top_indices'](scores, list(range(6)), pdirs, dir_pen=0.3, k=5), [0, 1, 5, 2, 3])

    def test_runtime_prefix_summary_and_ts_export(self):
        self.assertIsNone(MOD['summarize_runtime_prefix'](b''))
        self.assertIsNone(MOD['summarize_runtime_prefix'](b'abc\x00def'))
        text = ('export class AlphaWidget {}\n' + ('betaGamma ' * 30 + '\n') * 40).encode('utf-8')
        summary = MOD['summarize_runtime_prefix'](text)
        self.assertIsNotNone(summary)
        self.assertEqual(summary['dl'], MOD['RT_MAX_BODY_TOKENS'])
        self.assertIn('AlphaWidget', summary['decl_syms'])
        self.assertIn('alphawidget', summary['exp_toks'])

        obs_dim = len(MOD['RT_OBS_FEATURE_NAMES'])
        body_dim = len(MOD['RT_BODY_FEATURE_NAMES'])
        line_dim = len(MOD['RT_LINE_FEATURE_NAMES'])
        make_model = lambda d: ([0.1 * ((i % 5) - 2) for i in range(d)], [0.05 * i for i in range(d)], [0.5 + 0.01 * i for i in range(d)])
        obs_m = make_model(obs_dim)
        full_m_with_nuisance = make_model(obs_dim + body_dim + 1)
        line_m = make_model(line_dim)
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / 'weights.ts'
            MOD['export_runtime_weights_ts'](dest, obs_m, full_m_with_nuisance, line_m, 25.0, 18.0, 484, 158)
            raw = dest.read_text(encoding='utf-8')
            payload = json.loads(raw.split('} = ', 1)[1])
            for key, dim in (('obsModel', obs_dim), ('fileModel', obs_dim + body_dim), ('lineModel', line_dim)):
                for arr_name in ('w', 'mu', 'sd'):
                    arr = payload[key][arr_name]
                    self.assertEqual(len(arr), dim)
                    self.assertTrue(all(math.isfinite(v) for v in arr))
            def expected_dot(m, dim):
                vec = [round(((i * 7 + 3) % 11) / 10.0, 2) for i in range(dim)]
                return round(sum(((v - mu) / sd) * w for v, w, mu, sd in zip(vec, m['w'], m['mu'], m['sd'])), 9)
            self.assertEqual(payload['parityCheck']['obsScore'], expected_dot(payload['obsModel'], obs_dim))
            self.assertEqual(payload['parityCheck']['fileScore'], expected_dot(payload['fileModel'], obs_dim + body_dim))
            self.assertEqual(payload['parityCheck']['lineScore'], expected_dot(payload['lineModel'], line_dim))


if __name__ == '__main__':
    unittest.main()
