# Fast Context: next-read line retrieval replay

**Decision:** spread the first two matches from each visible file across the front of the already-budgeted Fast Context grep page. Keep the remaining matches in their original order. This changes neither the page membership nor the number of tool calls. Do not enable the two candidate-expansion experiments below by default.

## Reproduce

From the repository root, with Python 3 and the original workspace's local Kun history:

```sh
PYTHONHASHSEED=0 python3 -B kun/scripts/fast-context-ranking-replay.py dev --snapshot-probe
PYTHONHASHSEED=0 python3 -B kun/scripts/fast-context-ranking-replay.py holdout --strategy task-path --snapshot-probe
```

`--workspace` must match the workspace path in the history index; `--data-dir` defaults to `~/.kun/data`. The optional snapshot probe also needs this repository's pinned Git objects (see `fast_context_snapshot_probe.py`); omit it to replay the recorded candidates alone. The script reports aggregates, does not call a model, and does not export prompts, paths from logs, or source text.

## What is measured

One observation is the first page of a ranked grep with at least two visible files and an eligible read in the next model step. A hit means one of the first five match rows is inside any such read's file and inclusive line range. The read and grep must share a task; files already read in or before the grep step are excluded. A page can miss even when another lookup successfully directs the model to the file. Multiple pages can share a next read. This measures early exposure to subsequent reads, **not** task completion, correctness, or latency.

The UTC window starts October 17, 2026, splits on November 15, and ends before December 10 at 14:46. Exclude conversations spanning the split. Development: 53 eligible pages in 13 parent conversations. Held out from development: 234 pages in 59 parents. The confidence intervals resample whole parent conversations, not individual pages. This previously evaluated holdout should not be used to tune new variants and then claim an independent test.

| First-five strategy | Dev hits / 53 | Holdout hits / 234 | Holdout gained / lost vs preceding row |
| --- | ---: | ---: | ---: |
| Recorded order | 17 | 88 | — |
| Two per visible file first | 19 | 118 | 32 / 2 |
| Pool same-step lookup results covering the page's tasks | 24 | 123 | 13 / 8 |
| Use slot five for a new candidate from a pre-window Git tree when available | 23 | 107 | 3 / 19 |

The two-per-file order improved the hit rate by 12.82 percentage points (paired parent bootstrap 95% interval: +8.25 to +17.07). The pooling increment was +2.14 points (−1.80 to +6.28); it is a separate experimental task view, not a grep response. The snapshot probe consulted up to three candidate files per page; a suggested line earned credit only when it matched historical read content at the same location, ignoring outer whitespace. It found some useful new evidence but displaced more hits than it gained.

## Why page ordering alone cannot deliver 10× fewer misses

The original order missed 146/234; the implemented order missed 116/234. The latter misses partition into **36** pages with a matching line lower down, **5** with a target file but no line in the read range, and **75** with no target file on this page. Of those 75, the path was visible in another same-task lookup in the same step on 53 pages, only in an earlier lookup on 9, and in neither on 13. Visibility is not proof that the model used a particular lookup.

Tenfold fewer misses on this cohort requires at least **220 hits** (at most 14 misses). Even with hindsight, reordering existing rows can hit at most **154** pages. Pooling the eligible same-step rows raises this upper bound to **180**, still 40 short. These are candidate-availability ceilings, not measured ranking gains. The next retrieval experiment should target those missing lines before tuning another ranker, and validate on new parent conversations with independent file/range labels and a fixed read/token budget.
