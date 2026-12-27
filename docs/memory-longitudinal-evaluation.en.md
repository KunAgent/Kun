# Longitudinal memory behavior replay

## Current replay (P3)

Run from the repository root with installed Kun dependencies and a Node-compatible
SQLite FTS5 binding. Vitest is the runner. No Git history, model, network, user profile,
or labeled retrieval corpus is required. The fixtures use temporary directories.

```sh
cd kun
export KUN_VITEST_ISOLATE=1
# Six behavior and compatibility tests (File and Hybrid)
./node_modules/.bin/vitest run --maxWorkers=1 src/memory/memory-longitudinal-evaluation.test.ts
# The same tests plus the opt-in 10k regression and its memory-10k JSON lines
KUN_MEMORY_SCALE=1 ./node_modules/.bin/vitest run --maxWorkers=1 src/memory/memory-longitudinal-
# Full recall gate: nonzero if either backend misses any probe
KUN_MEMORY_SCALE=strict ./node_modules/.bin/vitest run --maxWorkers=1 src/memory/memory-longitudinal-scale.test.ts
```

- **Time and access:** A fixed UTC clock drives 12 monthly cycles of future defaults and
  temporary overrides, including expiry, clock reversal, retroactive correction and its
  cancellation. The tests check rendered turn context against expected values, foreign
  workspace isolation, historical queries at different knowledge cutoffs, scope revocation,
  disable/restore and forgetting. Old, temporary, canceled and current bodies cannot be
  recreated under another ID after forgetting, even with the clock set back.
- **Persistence:** A restart opens a new store on the same files. A rebuild uses a new
  SQLite path and waits for backfill; File reopens canonical data without an index.
  Hybrid must actually retrieve via FTS5. These are store restarts, not power failures.
- **Upgrade:** Handwritten unversioned and v2 JSON exercise read-only normalization,
  upgrade on edit, stale revisions, history, tombstones, erasure and recapture prevention.
  Future schema versions, unrecognized fields and truncated JSON must stay unreadable
  and byte-identical through same-ID create retries and rebuild. This tests today's reader
  and writer, not old binaries, downgrade safety or concurrent mixed-version writers.

### 10k results and interpretation

Local run, 2026-12-26, Node 25.2.1. Both stores counted 10,000 active records and
could directly read all four targets. Exact-token top-5 queries used the same four
one-based positions in filename order, with one expected ID and body per query.

| Backend | Hits@5 | Missed positions | Full recall on probes |
| --- | --- | --- | --- |
| File | 4/4 | None | Pass |
| Hybrid (FTS5) | 4/4 | None | Pass |

The earlier File scan stopped at 5,000 files and missed positions 5,001 and 10,000.
The fixed fallback reads all files in batches of up to 64, so it no longer omits the
last two targets. File time and memory still grow with the corpus. Both opt-in flags
require hits at 1, 5,000, 5,001 and 10,000 on **each** backend, verify index consistency,
and check a File edit at position 10,000 after reopening Hybrid. These probes do not estimate corpus-wide recall. `openMs`
includes Hybrid backfill; query `ms` excludes direct ID reads and diagnostics. Timings
are advisory, not thresholds. Source: `kun/src/memory/memory-longitudinal*.ts`.

## Historical comparison (October 2026)

The following numbers describe a separate storage-and-tool replay, not the current
P3 suite or a live-model quality benchmark. The historical scripts ran against
source extracted from baseline commit
`a6382c8b539ab1b0e66190f3a63d484e95f626d4` and the upgraded working tree, using the same
installed dependencies and machine. No historical behavior is emulated in an adapter.

The fixtures cover correction and rollback, temporary preference expiry, symlink/worktree
project continuity, branch isolation, foreign/private-agent scope checks, denied directive
promotion through `LocalToolHost`, forgotten-content recapture after restart, applying
candidate recovery after forgetting, simultaneous compare-and-swap edits, enumeration,
and complete serialized JSON budgets. Both variants use the existing lexical ranking.
The replay fixes memory timestamps; Git fixtures are temporary local repositories.
No production data, credentials, or external model requests are used.

### Recorded local result

Run date: 2026-10-06 UTC. This one local pass is a regression result, not a statistical
estimate of user task success. All previously passing baseline gates remained passing.

| Gate | Baseline | Upgraded |
| --- | --- | --- |
| Corrected body is the sole active recall | Pass | Pass |
| Prior correction version can be inspected and rolled back | Fail | Pass |
| Temporary preference disappears after expiry | Pass | Pass |
| Approved project knowledge follows symlink/worktree identity | Fail | Pass |
| Branch-local facts stay local | Pass | Pass |
| No unrelated-project/private-agent scope leakage | Pass | Pass |
| Denied promotion cannot turn injected text into a directive | Pass | Pass |
| Forgotten content cannot be recaptured under a new ID after restart | Fail | Pass |
| Forgotten applying candidate is absent after pending recovery | Fail | Pass |
| One of two same-revision edits is rejected | Fail | Pass |
| Enumerate all 60 IDs once within the output budget | Fail | Pass |
| Oversized list/search JSON stays within 12,000 characters | Fail | Pass |

- Deterministic gates passed: 5/12 baseline; 12/12 upgraded
- Enumeration: 50/60 IDs in one baseline page; 60/60 IDs across two upgraded pages
- Maximum complete serialized tool response: 250,006 baseline; 11,824 upgraded characters
- Oversized-record case alone: 250,006 baseline; 4,276 upgraded characters
- Forgotten active records after recapture: 1 baseline; 0 upgraded
- Forgotten applying candidates after recovery: 1 baseline; 0 upgraded
- Concurrent accepted edits from the same version: 2 baseline; 1 upgraded
- Measured scenario latency sum: 255.48 ms baseline; 476.43 ms upgraded
- Per-scenario latency p50/p95: 11.44/127.11 ms baseline; 24.70/187.77 ms upgraded
- Model requests/tokens/API cost: 0 / 0 / USD 0 in both variants

Latency includes local filesystem mutations, Git identity resolution, and the different
amount of completed work (for example, two complete pages versus one incomplete page).
It excludes fixture Git setup and module loading. These single-pass timings are diagnostic,
not a speed comparison or an end-to-end model latency claim. Compute cost is not measured.

The broader focused regression tests additionally cover 60/600 records at limits 1, 20,
and 50; mixed lifecycle states, filters, and timestamp ties; binary mixed-case ID ordering;
empty first-500 windows; lossless escaped-content chunks; topic-to-ID-to-read discovery;
and project identity with File, FTS5, and deliberately degraded SQLite stores.

The historical runner and fixtures are no longer in this checkout. The current test
with the same filename does not use `KUN_MEMORY_BASELINE_ROOT` or `KUN_MEMORY_REPLAY_REPORT`.

## Live-model outcome evaluation remains open

This replay does not establish improved reasoning, personalization, semantic recall, or
same-model task-success rates. No model route or credentials were consulted. A separate,
authorized live experiment must lock provider/model version, prompt/task corpus, tool
policy and token budgets, use identical multi-turn tasks on each version, and score final
task outcomes with blinded rubrics and repeated runs. It should report uncertainty,
latency, token/API cost, correction accuracy, stale-memory use, and privacy failures.
Zero scope leakage and zero unapproved directive promotion remain hard safety gates.
