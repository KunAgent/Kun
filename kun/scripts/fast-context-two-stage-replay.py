#!/usr/bin/env python3
"""Two-stage zero-drift deconfounded ListNet & zero-ML runtime shortlist replay.

Reads local Fast Context child logs strictly read-only and immutable pre-window
Git tree blobs via `git --no-lazy-fetch` (never touching the mutable checkout).
Learns no file paths, task IDs, or parent IDs; enforces parent-disjoint splits;
absorbs `absent_from_snap` as a nuisance term during fitting and zeroes it at
evaluation; requires exact coordinate + stripped-text match for every snapshot
anchor. Outputs aggregate JSON metrics only.

Zero third-party dependencies (Python 3.9+); uses NumPy when installed for
identical float64 optimization speedup.
"""
import argparse
import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from fast_context_two_stage_core import *  # noqa: F401,F403
from fast_context_two_stage_runtime import *  # noqa: F401,F403

def build_pages(cases, tree, contract='sub', expand_flags=frozenset(('bare', 'symdef')), anchor_mode='first_nonempty',
                feature_mode=DEFAULT_FEATURE_MODE, sym_hint_lex=DEFAULT_SYM_HINT_LEX):
    pages = []
    pat_cache = {}
    def get_rx(pat):
        v = pat_cache.get(pat)
        if v is None:
            v = compile_pattern_and_branches(pat)
            pat_cache[pat] = v
        return v

    for c in cases:
        owners = c['owners']
        seen = c['seen']
        targets = c['targets']
        labels = c['labels']
        tpaths = {p for p, _, _ in targets}
        task_text = c['task']
        task_low = task_text.lower()
        pattern = c['pattern']
        q_toks = query_tokens(task_text)
        pat_toks = set(tokens(pattern))
        per_task_toks = [query_tokens(c['tasks'][i]) for i in sorted(owners)]
        test_int = is_test_intent(task_text)
        doc_int = is_doc_intent(task_text)
        data_int = is_data_intent(task_text)
        task_syms = strong_symbols(task_text)

        focal_paths = list(dict.fromkeys(p for p, _, _ in c['rows']))
        calls = [dict(is_focal=True, step=c['step'], kind='grep', owners=owners, paths=focal_paths, lines=c['rows'], args=c['args'], truncated=c['truncated'])]
        for d in filter_discoveries(c['discoveries'], c['step'], owners, contract):
            calls.append(dict(is_focal=False, **d))

        all_pat_toks = set(pat_toks)
        all_syms = set(task_syms) | strong_symbols(pattern)
        pat_strs = [pattern] if pattern else []
        for call in calls[1:]:
            if call['kind'] == 'grep':
                cp = call['args'].get('pattern', '')
                if cp:
                    pat_strs.append(cp)
                    all_pat_toks.update(tokens(cp))
                    all_syms.update(strong_symbols(cp))

        explicit_files, explicit_dirs = extract_explicit_files(task_text, c['hints'], tree.blobs, seen)
        bare_names = set(BARE_FILE.findall(task_text))
        bare_files = {p for name in bare_names for p in tree.by_base.get(name, ())} - seen

        rel_reads = []
        read_dirs = set()
        read_stem_toks = set()
        read_imp_direct = set()
        read_peers = {q for p in seen for q in impl_test_peers(p)} - seen
        if contract != 'single':
            for rs, ridx, rpath, _, _, rlines in c['prior_reads']:
                ok = (owners <= ridx) if contract in ('sub', 'prior_sub') else (bool(owners & ridx) if contract == 'ov' else True)
                if contract == 'prior_sub' and rs >= c['step']:
                    ok = False
                if not ok:
                    continue
                rel_reads.append(rpath)
                if '/' in rpath:
                    read_dirs.add(rpath.rsplit('/', 1)[0])
                read_stem_toks.update(t for t in tree.stem_toks(rpath) if len(t) >= 3)
                txt = '\n'.join(rlines[:200])
                for spec in REL_IMPORT.findall(txt):
                    res = resolve_rel(rpath, spec, tree.blobs)
                    if res and res not in seen:
                        read_imp_direct.add(res)
                for name in BARE_FILE.findall(txt):
                    for res in tree.by_base.get(name, ()):
                        if res not in seen:
                            read_imp_direct.add(res)

        entries = {}
        def get_e(p):
            e = entries.get(p)
            if e is None:
                e = dict(
                    in_focal=0.0, focal_unt_rr=0.0,
                    cur_grep_cnt=0, pri_grep_cnt=0, cur_glob_cnt=0, pri_glob_cnt=0,
                    cur_grep_unt_rr_max=0.0, cur_grep_rlogn_sum=0.0, cur_grep_inv_unt_max=0.0,
                    cur_glob_unt_rr_max=0.0, cur_glob_inv_unt_max=0.0, pri_glob_rr_max=0.0,
                    is_top1_cur_grep=0.0, is_narrow_grep=0.0, is_narrow_glob=0.0,
                    hit_share_max=0.0, call_ids=set(), exact_owner=0.0, owner_jacc=0.0,
                    adj2_seen=0.0, call_has_seen=0.0,
                    max_br_cnt=0, br_iff_max=0.0, surf_cnt_max=0,
                    obs_lines=[], snap_lines=[], source_obs=0.0,
                    pat_snap_sc=0.0, sym_def_sc=0.0, name_ext=0.0,
                )
                entries[p] = e
            return e

        cur_arg_dirs = set()
        obs_grep_files = set()
        all_branch_tokens = []
        seen_br_tok = set()

        for ci, call in enumerate(calls):
            is_cur = (call['step'] == c['step'])
            ap = (call['args'].get('path') or '').strip().rstrip('/')
            if is_cur and ap and ap != '.':
                cur_arg_dirs.add(ap)
            raw_paths = call['paths']
            upaths = [p for p in raw_paths if p not in seen]
            if not upaths:
                continue
            seen_pos = [i for i, p in enumerate(raw_paths) if p in seen]
            raw_pos = {p: i for i, p in enumerate(raw_paths)}
            has_seen = float(bool(seen_pos))
            unt = [p for p in upaths if (test_int or not TEST_RE.search(p))]
            nunt = max(1, len(unt))
            ur = {p: i + 1 for i, p in enumerate(upaths)}
            untr = {p: i + 1 for i, p in enumerate(unt)}
            inv_unt = 1.0 / (0.5 + nunt)
            inv_logn = 1.0 / math.log2(1.5 + nunt)
            jacc = len(owners & call['owners']) / len(owners | call['owners'])
            ex_own = float(owners == call['owners'])
            cpat = call['args'].get('pattern', '') if call['kind'] == 'grep' else ''
            lcnt = collections.Counter(p for p, _, _ in call['lines'] if p not in seen)
            tot_l = max(1, sum(lcnt.values()))
            rx, br_rxs = (None, [])
            f_brs = collections.defaultdict(set)
            b_df = collections.Counter()
            f_surfs = collections.defaultdict(set)
            s_df = collections.Counter()
            line_br = {}
            n_df_pool = max(1, len(unt) if unt else len(upaths))
            if call['kind'] == 'grep' and cpat:
                rx, br_rxs = get_rx(cpat)
                for btxt, _ in br_rxs:
                    bt = tuple(tokens(btxt))
                    if bt and bt not in seen_br_tok:
                        seen_br_tok.add(bt)
                        all_branch_tokens.append(bt)
                for p, n, txt in call['lines']:
                    if p in seen or type(n) is not int or n <= 0:
                        continue
                    t300 = txt[:300]
                    bs = set()
                    for bi, (_, brx) in enumerate(br_rxs):
                        if brx.search(t300):
                            bs.add(bi)
                            f_brs[p].add(bi)
                    ss = set()
                    if rx is not None:
                        for m in rx.finditer(t300):
                            g = m.group(0).strip().lower()
                            if 2 <= len(g) <= 60:
                                ss.add(g)
                                f_surfs[p].add(g)
                    line_br[(p, n)] = bs
                pool = unt if unt else upaths
                for p in pool:
                    for bi in f_brs.get(p, ()):
                        b_df[bi] += 1
                    for g in f_surfs.get(p, ()):
                        s_df[g] += 1

            for p in upaths:
                e = get_e(p)
                e['source_obs'] = 1.0
                e['call_ids'].add(ci)
                e['exact_owner'] = max(e['exact_owner'], ex_own)
                e['owner_jacc'] = max(e['owner_jacc'], jacc)
                e['call_has_seen'] = max(e['call_has_seen'], has_seen)
                if seen_pos and min(abs(raw_pos[p] - sp) for sp in seen_pos) <= 2:
                    e['adj2_seen'] = 1.0
                urr = 1.0 / ur[p]
                rn = untr.get(p)
                untrr = (1.0 / rn) if rn is not None else 0.0
                if call['kind'] == 'grep':
                    obs_grep_files.add(p)
                    if is_cur:
                        e['cur_grep_cnt'] += 1
                        e['cur_grep_unt_rr_max'] = max(e['cur_grep_unt_rr_max'], untrr)
                        e['cur_grep_rlogn_sum'] += (untrr if rn is not None else urr * 0.25) * inv_logn
                        if rn is not None:
                            e['cur_grep_inv_unt_max'] = max(e['cur_grep_inv_unt_max'], inv_unt)
                        if ur[p] == 1:
                            e['is_top1_cur_grep'] = 1.0
                    else:
                        e['pri_grep_cnt'] += 1
                    if rn is not None and nunt <= 3:
                        e['is_narrow_grep'] = 1.0
                    if call['is_focal']:
                        e['in_focal'] = 1.0
                        e['focal_unt_rr'] = untrr
                    e['hit_share_max'] = max(e['hit_share_max'], lcnt[p] / tot_l)
                    if br_rxs and f_brs.get(p):
                        bs = f_brs[p]
                        e['max_br_cnt'] = max(e['max_br_cnt'], len(bs))
                        e['br_iff_max'] = max(e['br_iff_max'], max(math.log1p(n_df_pool / max(1, b_df[bi])) for bi in bs))
                    if len(s_df) >= 2 and f_surfs.get(p):
                        e['surf_cnt_max'] = max(e['surf_cnt_max'], len(f_surfs[p]))
                else:
                    if is_cur:
                        e['cur_glob_cnt'] += 1
                        e['cur_glob_unt_rr_max'] = max(e['cur_glob_unt_rr_max'], untrr)
                        if rn is not None:
                            e['cur_glob_inv_unt_max'] = max(e['cur_glob_inv_unt_max'], inv_unt)
                    else:
                        e['pri_glob_cnt'] += 1
                        e['pri_glob_rr_max'] = max(e['pri_glob_rr_max'], urr)
                    if rn is not None and nunt <= 5:
                        e['is_narrow_glob'] = 1.0
            if call['kind'] == 'grep':
                for p, n, txt in call['lines']:
                    e = entries.get(p)
                    if e is not None and type(n) is int and n > 0:
                        t300 = txt[:300]
                        bs = line_br.get((p, n), set())
                        lbi = sum(math.log1p(n_df_pool / max(1, b_df[bi])) for bi in bs) if (br_rxs and bs) else 0.0
                        e['obs_lines'].append((n, t300, is_cur, call['is_focal'], ci, inv_logn, classify_line(t300, rx), lbi))

        for p in explicit_files:
            e = get_e(p)
            e['exact_owner'] = 1.0
            e['owner_jacc'] = 1.0
        if 'bare' in expand_flags:
            for p in bare_files:
                e = get_e(p)
                e['name_ext'] = max(e['name_ext'], 1.5)
        if 'symdef' in expand_flags:
            for sym in all_syms:
                fs = tree.sym_to_files.get(sym)
                if fs and len(fs) <= 4:
                    w = 1.0 / len(fs)
                    for p in fs:
                        if p not in seen:
                            e = get_e(p)
                            e['sym_def_sc'] = max(e['sym_def_sc'], w)
        if 'pat_snap_trunc' in expand_flags:
            n_obs_unt = sum(1 for p, e in entries.items() if e['source_obs'] > 0 and (test_int or not TEST_RE.search(p)))
            seen_ps = set()
            for call in calls:
                if call['kind'] != 'grep' or (not call.get('truncated') and n_obs_unt >= 5):
                    continue
                ps = call['args'].get('pattern', '')
                sp = call['args'].get('path', '') or ''
                if not ps or (ps, sp) in seen_ps:
                    continue
                seen_ps.add((ps, sp))
                for rank, (p, mlines, _) in enumerate(tree.search_pattern_in_tree(ps, sp, limit=10), 1):
                    if p in seen:
                        continue
                    e = get_e(p)
                    e['pat_snap_sc'] = max(e['pat_snap_sc'], 1.0 / (1.0 + 0.35 * (rank - 1)))
                    if not e['obs_lines']:
                        for n, txt in mlines[:5]:
                            e['snap_lines'].append((n, txt, ps))

        all_paths = list(entries)
        n_cands = len(all_paths)
        if n_cands == 0:
            continue

        q_cnt = collections.Counter(tokens(task_text) + [al for k, al in ALIASES.items() if k in task_text])
        q_w = {t: tree.term_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in q_cnt.items() if tree.df.get(t, 0) < 0.35 * tree.chunks_count}
        a_cnt = collections.Counter(q_cnt)
        for ps in dict.fromkeys(pat_strs):
            for t in tokens(ps):
                a_cnt[t] += 2
        a_w = {t: tree.term_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in a_cnt.items() if tree.df.get(t, 0) < 0.35 * tree.chunks_count}
        bma_vals, qcov_vals = tree.bm25_scores(all_paths, a_w, q_w)
        max_bma = max(bma_vals) if bma_vals else 0.0
        bma_order = sorted(range(n_cands), key=lambda i: (-bma_vals[i], i))
        bma_rank = [0] * n_cands
        for r, i in enumerate(bma_order, 1):
            bma_rank[i] = r

        n_all_br = len(all_branch_tokens)
        body_br = []
        for p in all_paths:
            rec = tree.ftf.get(p)
            if n_all_br >= 2 and rec and rec[0]:
                tf = rec[1]
                body_br.append(sum(1 for bt in all_branch_tokens if all(t in tf for t in bt)) / n_all_br)
            else:
                body_br.append(0.0)

        page_stem_df = collections.Counter(t for p in all_paths for t in tree.stem_toks(p))
        dir_grep_cnt = collections.Counter(p.rsplit('/', 1)[0] for p in obs_grep_files if '/' in p)
        q_idf_tot = max(1.0, sum(tree.term_idf(t) for t in q_toks))

        obs_rows, snap_rows, in_snap = [], [], []
        fy, pdirs, has_anchor, line_x, line_y = [], [], [], [], []
        raw_obs_q, raw_q_stem, raw_exp_q, raw_head_q = [], [], [], []

        for idx_p, p in enumerate(all_paths):
            e = entries[p]
            parts = p.split('/')
            base = parts[-1]
            stem = base.rsplit('.', 1)[0] if '.' in base else base
            stem_low = stem.lower()
            pdir = '/'.join(parts[:-1])
            pdirs.append(pdir)
            parent_seg = parts[-2].lower() if len(parts) >= 2 else ''
            stoks = tree.stem_toks(p)
            ptoks = tree.path_toks(p)
            is_test = float(bool(TEST_RE.search(p)))
            is_doc = float(bool(DOC_RE.search(p)))
            is_data = float(bool(DATA_RE.search(p)))
            is_gen = float(bool(GEN_RE.search(p)))
            is_code = float(p.endswith(CODE_EXTS))
            is_exp = float(p in explicit_files)
            is_base_task = float((base in bare_names or base in task_text) and is_exp == 0.0)
            is_stem_exact = float(len(stem) >= 4 and stem_low in task_low and is_exp == 0.0)
            pdir_in_task = float(len(parent_seg) >= 3 and parent_seg in task_low)
            q_stem_idf = min(1.5, sum(tree.stem_idf(t) for t in (stoks & q_toks)) / 12.0)
            q_stem_pidf = min(1.5, sum(math.log1p(n_cands / page_stem_df[t]) for t in (stoks & q_toks)) / 10.0)
            q_stem_cov = len(stoks & q_toks) / max(1, len(stoks))
            apat_stem_idf = min(1.5, sum(tree.stem_idf(t) for t in (stoks & all_pat_toks)) / 12.0)
            q_path_idf = min(1.5, sum(tree.stem_idf(t) for t in ((ptoks - stoks) & q_toks)) / 14.0)
            max_task_stem = min(1.5, max((sum(tree.stem_idf(t) for t in (stoks & tt)) for tt in per_task_toks), default=0.0) / 12.0)
            if sym_hint_lex and is_exp > 0.5:
                q_stem_cov = max(q_stem_cov, 0.85)
                q_stem_idf = max(q_stem_idf, 0.35)
                q_path_idf = max(q_path_idf, 0.40)
                is_base_task = 1.0

            ol = e['obs_lines']
            has_efp = has_ecp = has_lfp = has_md = all_imp = all_ic = exact_sym = 0.0
            ndist = 0
            u_q = set()
            if ol:
                imps = icmts = 0
                seen_n = set()
                for n, t300, _, _, _, _, role, _ in ol:
                    if role == 'exp_fn_p':
                        has_efp = 1.0
                    elif role == 'exp_const_p':
                        has_ecp = 1.0
                    elif role == 'loc_fn_p':
                        has_lfp = 1.0
                    elif role == 'method':
                        has_md = 1.0
                    if n in seen_n:
                        continue
                    seen_n.add(n)
                    if role == 'imp':
                        imps += 1
                        icmts += 1
                    elif role == 'cmt':
                        icmts += 1
                    u_q.update(set(tokens(t300)) & q_toks)
                    if not exact_sym and task_syms and (task_syms & set(IDENT.findall(t300))):
                        exact_sym = 1.0
                ndist = len(seen_n)
                all_imp = float(imps == ndist)
                all_ic = float(icmts == ndist)
            obs_q = sum(tree.term_idf(t) for t in u_q) / q_idf_tot
            raw_obs_q.append(obs_q)
            raw_q_stem.append(q_stem_idf)

            tot_grep = e['cur_grep_cnt'] + e['pri_grep_cnt']
            is_cur_grep = float(e['cur_grep_cnt'] > 0)
            is_pri_grep = float(e['cur_grep_cnt'] == 0 and e['pri_grep_cnt'] > 0)
            is_glob_cur = float(tot_grep == 0 and e['cur_glob_cnt'] > 0)
            is_glob_pri = float(tot_grep == 0 and e['cur_glob_cnt'] == 0 and e['pri_glob_cnt'] > 0)
            is_exp_only = float(e['source_obs'] == 0 and is_exp > 0)
            is_ext_only = float(e['source_obs'] == 0 and is_exp == 0)
            read_st_ov = min(1.5, len(stoks & read_stem_toks) / 2.0) if read_stem_toks else 0.0
            read_lcp = max((lcp_segments(p, rp) for rp in rel_reads), default=0) / 5.0 if rel_reads else 0.0

            obs_feat = [
                is_cur_grep, is_pri_grep, is_glob_cur, is_glob_pri, is_exp_only, is_ext_only,
                float(len(e['call_ids']) >= 2),
                e['cur_grep_unt_rr_max'], min(1.5, e['cur_grep_rlogn_sum']), e['cur_grep_inv_unt_max'],
                e['cur_glob_unt_rr_max'], e['cur_glob_inv_unt_max'], e['pri_glob_rr_max'],
                e['is_top1_cur_grep'], e['is_narrow_grep'], e['is_narrow_glob'],
                math.log1p(e['max_br_cnt']) / 2.0, min(2.0, e['br_iff_max'] / 2.5), math.log1p(e['surf_cnt_max']) / 2.0,
                has_efp, has_ecp, has_lfp, has_md, all_imp, all_ic,
                math.log1p(ndist) / 3.0, e['hit_share_max'], min(1.5, obs_q * 2.0), exact_sym,
                is_exp, is_base_task, is_stem_exact, pdir_in_task,
                q_stem_idf, q_stem_pidf, q_stem_cov, apat_stem_idf, q_path_idf, max_task_stem,
                is_test, float(is_test and test_int), is_doc, float(is_doc and doc_int),
                is_data, float(is_data and data_int), is_gen, is_code,
                len(parts) / 8.0, float(pdir in cur_arg_dirs), float(pdir in explicit_dirs),
                math.log1p(dir_grep_cnt.get(pdir, 0)) / 3.0,
                e['adj2_seen'], e['call_has_seen'], float(pdir in read_dirs), read_st_ov, read_lcp,
                float(p in read_peers), float(p in read_imp_direct),
                e['exact_owner'], e['owner_jacc'], e['pat_snap_sc'], e['sym_def_sc'], e['name_ext'],
            ]
            if feature_mode == 'clean':
                obs_feat.extend((e['in_focal'], e['focal_unt_rr']))
            obs_rows.append(obs_feat)

            present = p in tree.blobs
            in_snap.append(present)
            etoks = tree.file_exp_toks.get(p, frozenset())
            dsyms = tree.file_decl_syms.get(p, frozenset())
            htoks = tree.file_head_toks.get(p, frozenset())
            exp_q = sum(tree.term_idf(t) for t in (etoks & q_toks)) / q_idf_tot if etoks else 0.0
            head_q = sum(tree.term_idf(t) for t in (htoks & q_toks)) / q_idf_tot if htoks else 0.0
            raw_exp_q.append(exp_q)
            raw_head_q.append(head_q)
            bma_rel = bma_vals[idx_p] / max_bma if max_bma > 0 else 0.0
            bma_rr = (1.0 / (1.0 + bma_rank[idx_p])) if bma_vals[idx_p] > 0 else 0.0
            flc = tree.line_counts.get(p)
            snap_rows.append([
                bma_rel, bma_rr, qcov_vals[idx_p], bma_rel * (1.0 - is_cur_grep), body_br[idx_p],
                min(1.5, exp_q * 2.5), min(1.0, len(dsyms & task_syms) / 2.0) if dsyms else 0.0,
                min(1.5, head_q * 2.5), min(1.5, head_q * 2.5) * (1.0 - is_cur_grep),
                math.log1p(flc) / 7.5 if flc is not None else 0.0,
            ])
            fy.append(1.0 if p in tpaths else 0.0)

            lx, ly = [], []
            if ol:
                by_n = {}
                for n, t300, is_cur, is_foc, ci, inv_ln, role, lbi in ol:
                    rec = by_n.get(n)
                    if rec is None:
                        by_n[n] = dict(n=n, txt=t300, is_cur=float(is_cur), is_foc=float(is_foc), calls={ci}, inv_ln=inv_ln, roles={role}, lbi=lbi)
                    else:
                        rec['is_cur'] = max(rec['is_cur'], float(is_cur))
                        rec['is_foc'] = max(rec['is_foc'], float(is_foc))
                        rec['calls'].add(ci)
                        rec['inv_ln'] = max(rec['inv_ln'], inv_ln)
                        rec['roles'].add(role)
                        rec['lbi'] = max(rec['lbi'], lbi)
                srecs = [by_n[n] for n in sorted(by_n)[:80]]
                m = len(srecs)
                ns = [r['n'] for r in srecs]
                def lwt(roles, cnt):
                    if roles <= {'imp'}:
                        return cnt * 0.12
                    if 'exp_fn_p' in roles or 'exp_const_p' in roles:
                        return cnt * 1.8
                    if 'loc_fn_p' in roles or 'exp_other' in roles or 'method' in roles:
                        return cnt * 1.3
                    return float(cnt)
                wts = [lwt(r['roles'], len(r['calls'])) for r in srecs]
                cov80 = [sum(wts[k] * math.exp(-abs(ns[k] - ns[j]) / 80.0) for k in range(m)) for j in range(m)]
                cov140 = [sum(wts[k] * math.exp(-abs(ns[k] - ns[j]) / 140.0) for k in range(m)) for j in range(m)]
                mc80 = max(1e-6, max(cov80))
                mc140 = max(1e-6, max(cov140))
                first_ni = next((ns[k] for k in range(m) if not (srecs[k]['roles'] <= {'imp'})), ns[0])
                for j, r in enumerate(srecs):
                    n = ns[j]
                    rs = r['roles']
                    lt = set(tokens(r['txt']))
                    rp = j / max(1, m - 1) if m > 1 else 0.5
                    lx.append([
                        float(rs <= {'imp'}), float(rs <= {'cmt'}),
                        float('exp_fn_p' in rs), float('exp_const_p' in rs), float('loc_fn_p' in rs),
                        float('method' in rs), float(n == first_ni),
                        rp, 1.0 - abs(rp - 0.55) * 2.0,
                        cov80[j] / mc80, cov140[j] / mc140,
                        min(1.5, r['lbi'] / 3.0), float(len(r['calls']) >= 2),
                        r['is_cur'], r['is_foc'], r['inv_ln'],
                        min(1.5, sum(tree.term_idf(t) for t in (lt & q_toks)) / 18.0),
                        min(1.5, sum(tree.term_idf(t) for t in (lt & all_pat_toks)) / 18.0),
                        float(n <= 30), float(31 <= n <= 120), float(121 <= n <= 240),
                        float(n <= 150), math.log1p(n) / 7.5,
                    ])
                    ly.append(is_line_hit(p, n, None, targets, labels))
            elif e['snap_lines']:
                for j, (n, txt, ps) in enumerate(e['snap_lines'][:5]):
                    rx_p, _ = get_rx(ps)
                    role = classify_line(txt[:300], rx_p)
                    lx.append([
                        float(role == 'imp'), float(role == 'cmt'),
                        float(role == 'exp_fn_p'), float(role == 'exp_const_p'), float(role == 'loc_fn_p'),
                        float(role == 'method'), float(j == 0),
                        0.0, 0.5, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.5, 0.0, 0.5,
                        float(n <= 30), float(31 <= n <= 120), float(121 <= n <= 240),
                        float(n <= 150), math.log1p(n) / 7.5,
                    ])
                    ly.append(is_line_hit(p, n, txt, targets, labels))
                if anchor_mode == 'first_nonempty':
                    anc = tree.first_ne.get(p)
                    if anc and all(anc[0] != x[0] for x in e['snap_lines'][:5]):
                        lx.append([0.0] * 23)
                        ly.append(is_line_hit(p, anc[0], anc[1], targets, labels))
            else:
                anc = tree.first_ne.get(p) if anchor_mode == 'first_nonempty' else tree.top_decl_anchor(p)
                if anc:
                    lx.append([0.0] * 23)
                    ly.append(is_line_hit(p, anc[0], anc[1], targets, labels))
            has_anchor.append(bool(ly))
            line_x.append(lx)
            line_y.append(ly)

        moq = max(raw_obs_q) if raw_obs_q else 0.0
        mqs = max(raw_q_stem) if raw_q_stem else 0.0
        meq = max(raw_exp_q) if raw_exp_q else 0.0
        mhq = max(raw_head_q) if raw_head_q else 0.0
        for i in range(n_cands):
            obs_rows[i].append(raw_obs_q[i] / moq if moq > 0 else 0.0)
            obs_rows[i].append(raw_q_stem[i] / mqs if mqs > 0 else 0.0)
            snap_rows[i].append(raw_exp_q[i] / meq if meq > 0 else 0.0)
            snap_rows[i].append(raw_head_q[i] / mhq if mhq > 0 else 0.0)
        imp_snap, nuis = deconfound_snapshot_block(snap_rows, in_snap)
        fx = [o + s + [nv] for o, s, nv in zip(obs_rows, imp_snap, nuis)]
        pages.append(dict(
            parent=c['parent'], fx=fx, fy=fy, base=baseline_hit(c, two_per_file=True),
            pdirs=pdirs, paths=all_paths, has_anchor=has_anchor, line_x=line_x, line_y=line_y,
        ))
    return pages


def previous_runtime_shortlist_hits(cases, tree):
    """Mirror the turn-10 shortlist heuristic that allowed 4,000-line body scans to override grep matches."""
    grep_only = rel_exact = rel_coord = 0
    for c in cases:
        targets, labels, rows = c['targets'], c['labels'], c['rows']
        q_list = fc_query_terms(c['task'])
        p_list = fc_query_terms(re.sub(r'\\[a-zA-Z]', ' ', c['pattern']))
        q_set, p_set = set(q_list), set(p_list)
        hints = [h.rstrip('/') for h in c['hints']]
        first_rank = {}
        for p, _, _ in rows:
            if p not in first_rank:
                first_rank[p] = len(first_rank)
        def run(include_related):
            best = {}
            def offer(p, n, raw, src):
                txt = raw.strip()[:300]
                if not txt:
                    return
                ws = set(fc_words(txt))
                qh = len(ws & q_set)
                ph = len(ws & p_set)
                if src != 'grep' and qh + ph == 0:
                    return
                r = first_rank.get(p)
                hinted = any(h == '.' or p == h or p.startswith(h + '/') for h in hints)
                sc = fc_score_path(p, q_list, p_list, hinted) / 3.0 + min(qh, 5) * 1.8 + min(ph, 4) + (0.0 if r is None else 4.0 / (2.0 + r)) + (1.0 if src == 'grep' else 0.0)
                ex = best.get(p)
                if ex is None or sc > ex[0]:
                    best[p] = (sc, p, n, None if src == 'grep' else txt)
            for p, n, txt in rows:
                if type(n) is int and n > 0:
                    offer(p, n, txt, 'grep')
            if include_related:
                for p in list(first_rank)[:12]:
                    for i, raw in enumerate(tree.lines(p)[:4000]):
                        if len(raw) <= 1000:
                            offer(p, i + 1, raw, 'related_line')
            return sorted(best.values(), key=lambda item: -item[0])[:5]
        grep_only += int(any(is_line_hit(p, n, t, targets, labels) for _, p, n, t in run(False)))
        top_r = run(True)
        rel_exact += int(any(is_line_hit(p, n, t, targets, labels) for _, p, n, t in top_r))
        rel_coord += int(any(is_line_hit(p, n, None, targets, labels) for _, p, n, _ in top_r))
    return dict(grep_only=grep_only, related_line_exact=rel_exact, related_line_coord_upper=rel_coord)


def baseline_hit(case, two_per_file=True):
    cap = 2 if two_per_file else 1
    seen = collections.Counter()
    front, rest = [], []
    for p, n, _ in case['rows']:
        (front if seen[p] < cap else rest).append((p, n, None))
        seen[p] += 1
    return int(any(is_line_hit(p, n, t, case['targets'], case['labels']) for p, n, t in (front + rest)[:5]))


def residual_taxonomy(cases, pages, tree, models, dir_pen=DEFAULT_DIR_PEN):
    f_model, l_model = models
    counts = collections.Counter()
    for c, p in zip(cases, pages):
        tpaths = {tp for tp, _, _ in c['targets']}
        elig = [i for i, ok in enumerate(p['has_anchor']) if ok]
        fs = predict_linear(f_model, p['fx']) if elig else []
        order = sorted(elig, key=lambda i: (-fs[i], i))
        top = select_top_indices(fs, elig, p['pdirs'], dir_pen=dir_pen, k=5) if elig else []
        pos_top = [i for i in top if p['fy'][i] > 0.5]
        if pos_top:
            hit = False
            any_cand = False
            for i in pos_top:
                ly = p['line_y'][i]
                if any(ly):
                    any_cand = True
                chosen = 0 if len(ly) == 1 else max(range(len(ly)), key=lambda j: predict_linear(l_model, p['line_x'][i])[j])
                if ly[chosen]:
                    hit = True
            if hit:
                counts['hit'] += 1
            elif any_cand:
                counts['miss_right_file_line_rank'] += 1
            else:
                counts['miss_right_file_no_matching_line_or_drift'] += 1
            continue
        if any(yv > 0.5 for yv in p['fy']):
            ranks = [r for r, i in enumerate(order, 1) if p['fy'][i] > 0.5]
            if not ranks:
                counts['miss_in_pool_no_snapshot_anchor'] += 1
            elif ranks[0] <= 7:
                counts['miss_file_rank_6_7'] += 1
            elif ranks[0] <= 10:
                counts['miss_file_rank_8_10'] += 1
            elif ranks[0] <= 20:
                counts['miss_file_rank_11_20'] += 1
            else:
                counts['miss_file_rank_21_plus'] += 1
            continue
        ov_paths = {fp for d in filter_discoveries(c['discoveries'], c['step'], c['owners'], 'ov') for fp in d['paths']}
        any_paths = {fp for d in filter_discoveries(c['discoveries'], c['step'], c['owners'], 'any') for fp in d['paths']}
        if tpaths & ov_paths:
            counts['miss_absent_but_in_ov_peers'] += 1
        elif tpaths & any_paths:
            counts['miss_absent_but_in_child_any'] += 1
        elif tree.covers_labels(c['labels']):
            counts['miss_absent_but_in_pinned_snapshot'] += 1
        else:
            counts['miss_absent_unrecoverable_in_pinned_snapshot'] += 1
    return dict(sorted(counts.items()))


def oracle_ceiling(cases, tree, contract):
    hit = 0
    for c in cases:
        obs_ok = any(is_line_hit(p, n, None, c['targets'], c['labels']) for p, n, _ in c['rows'] if type(n) is int and n > 0)
        if not obs_ok:
            for d in filter_discoveries(c['discoveries'], c['step'], c['owners'], contract):
                if any(is_line_hit(p, n, None, c['targets'], c['labels']) for p, n, _ in d['lines']):
                    obs_ok = True
                    break
        if obs_ok or tree.covers_labels(c['labels']):
            hit += 1
    return hit


def extract_cases_from_logs(workspace, data_dir, fold, loaders):
    C, P, D, R = loaders
    db_uri = f'file:{data_dir / "index.sqlite3"}?mode=ro'
    with sqlite3.connect(db_uri, uri=True) as db:
        if fold == 'train':
            rows = db.execute(
                "SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? "
                "AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL "
                "AND created_at<? ORDER BY created_at,id",
                (str(workspace), D['FRESH_END']),
            ).fetchall()
            excluded = {p for _, p, d in rows if d >= P['ARCHIVE_START']}
            children = [(cid, p) for cid, p, d in rows if d < P['ARCHIVE_START'] and p not in excluded]
        elif fold == 'later':
            rows = db.execute(
                "SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? "
                "AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL "
                "AND created_at<? ORDER BY created_at,id",
                (str(workspace), C['LATER_END']),
            ).fetchall()
            old = {p for _, p, d in rows if d < D['FRESH_END']}
            children = [
                (cid, p) for cid, p, d in rows
                if d >= D['FRESH_END'] and p not in old and hashlib.sha256(p.encode()).hexdigest() != D['STUDY_PARENT_HASH']
            ]
        else:
            children = P['cohort'](db, workspace, fold)

    cases = []
    for child, parent in children:
        tdir = data_dir / 'threads' / child
        if not (tdir / 'events.jsonl').is_file() or not (tdir / 'messages.jsonl').is_file():
            continue
        items = list({i['id']: i for i in R['logs'](tdir / 'messages.jsonl')}.values())
        events = list(R['logs'](tdir / 'events.jsonl'))
        if fold in ('train', 'archive'):
            events = P['archived_step_events'](items, events)
            if events is None:
                continue
            for it in items:
                if it['kind'] == 'tool_result' and it.get('toolName') == 'grep' and isinstance(it.get('output'), dict):
                    out = it['output']
                    out['ranking'] = 'relevance' if 'ranking' not in out else 'skip'
        prompts = [i for i in items if i['kind'] == 'user_message']
        if len(prompts) != 1:
            continue
        prompt_text = prompts[0]['text']
        turn = prompts[0]['turnId']
        tasks = R['task_texts'](prompt_text)
        if not tasks:
            continue
        steps, step = {}, None
        for ev in events:
            if ev.get('turnId') != turn:
                continue
            if ev['kind'] == 'context_snapshot':
                step = ev.get('stepIndex')
            elif ev['kind'] == 'tool_call_ready' and isinstance(step, int):
                steps[ev['callId']] = step
        results = {
            i['callId']: i for i in items
            if i['kind'] == 'tool_result' and i['turnId'] == turn and i.get('status') == 'completed' and not i.get('isError')
        }
        reads, greps, discoveries = [], [], []
        read_content = {}
        for item in items:
            if item['kind'] != 'tool_call' or item['turnId'] != turn or item['callId'] not in steps or item['callId'] not in results:
                continue
            s = steps[item['callId']]
            args = item.get('arguments', {})
            owners = args.get('task_indexes', [1] if len(tasks) == 1 else [])
            if not isinstance(owners, list) or not owners or any(type(k) != int or k not in tasks for k in owners):
                continue
            output = results[item['callId']].get('output')
            if not isinstance(output, dict):
                continue
            if item['toolName'] in ('glob', 'grep'):
                matches = [m for m in output.get('matches', []) if isinstance(m, dict) and m.get('relative_path')]
                paths = list(dict.fromkeys(m['relative_path'] for m in matches))
                lines = [
                    (m['relative_path'], m.get('line', m.get('line_number')), str(m.get('text', '')))
                    for m in matches
                ] if item['toolName'] == 'grep' else []
                lines = [(p, n, t) for p, n, t in lines if type(n) is int and n > 0]
                discoveries.append(dict(
                    step=s, kind=item['toolName'], owners=set(owners), paths=paths, lines=lines,
                    call_id=item['callId'], args=args,
                    truncated=bool(output.get('truncated') or output.get('has_more')),
                ))
            if item['toolName'] == 'read' and output.get('start_line') and output.get('relative_path'):
                lo = output['start_line']
                hi = output.get('end_line') or lo
                clines = output.get('content', '').split('\n')
                reads.append((s, set(owners), output['relative_path'], lo, hi, clines))
                read_content.setdefault((s, output['relative_path']), []).append((set(owners), lo, clines))
            elif item['toolName'] == 'grep' and output.get('ranking') == 'relevance' and not args.get('cursor'):
                files_seen = set()
                rows = []
                for m in output.get('matches', []):
                    if isinstance(m, dict) and m.get('relative_path'):
                        files_seen.add(m['relative_path'])
                        rows.append((m['relative_path'], m.get('line', m.get('line_number', 0)), str(m.get('text', ''))))
                if len(files_seen) >= 2:
                    greps.append(dict(step=s, owners=set(owners), rows=rows, call_id=item['callId'], args=args, output=output))
        priority = re.search(r'^Priority scope[^\n]*:\n((?:- [^\n]+(?:\n|$))+)', prompt_text, re.M)
        hints = [line[2:].strip() for line in priority[1].splitlines()] if priority else []
        for g in greps:
            s = g['step']
            owners = g['owners']
            seen = {path for rs, _, path, _, _, _ in reads if rs <= s}
            ranges = [(path, lo, hi) for rs, idx, path, lo, hi, _ in reads if rs == s + 1 and owners & idx and path not in seen]
            if not ranges:
                continue
            labels = [
                (p, lo, hi, content) for p, lo, hi in ranges
                for idx, start, content in read_content.get((s + 1, p), [])
                if start == lo and idx & owners
            ]
            cases.append(dict(
                parent=parent, step=s, owners=owners, tasks=tasks,
                task='\n'.join(tasks[i] for i in sorted(owners)),
                pattern=g['args'].get('pattern', ''), args=g['args'],
                truncated=bool(g['output'].get('truncated') or g['output'].get('has_more')),
                rows=g['rows'],
                discoveries=[d for d in discoveries if d['step'] <= s and d['call_id'] != g['call_id']],
                prior_reads=[r for r in reads if r[0] <= s],
                hints=hints, seen=seen, targets=ranges, labels=labels,
            ))
    return cases


def main():
    parser = argparse.ArgumentParser(description='Reproduce two-stage ListNet and zero-ML runtime shortlist replays (aggregates only).')
    parser.add_argument('--workspace', type=Path, default=DEFAULT_WORKSPACE)
    parser.add_argument('--data', type=Path, default=DEFAULT_DATA)
    parser.add_argument('--feature-mode', choices=('clean_nf', 'clean'), default=DEFAULT_FEATURE_MODE)
    parser.add_argument('--no-sym-hint-lex', action='store_true')
    parser.add_argument('--dir-pen', type=float, default=DEFAULT_DIR_PEN)
    parser.add_argument('--l2', type=float, default=DEFAULT_L2)
    parser.add_argument('--train-plus-archive', action='store_true')
    parser.add_argument('--locked-late', action='store_true', help='Also score the unmerged 1-parent fresh (7p) and later (3p) windows.')
    parser.add_argument('--with-pattern-regrep', action='store_true', help='Also run B3 packed-tree git grep expansion on truncated/sparse calls.')
    parser.add_argument('--runtime-aligned', action='store_true', help='Train and evaluate the runtime-aligned bounded 64+12f two-stage model (candidate-pool IDF, <=24 KiB top-24 body prefix).')
    parser.add_argument('--export-ts', type=Path, default=None, help='With --runtime-aligned, write numeric weights module to this TypeScript path.')
    args = parser.parse_args()

    t0 = time.monotonic()
    C = runpy.run_path(str(SCRIPTS_DIR / 'fast-context-chronological-ranker.py'))
    loaders = (C, C['P'], C['D'], C['R'])
    folds = ['train', 'dev', 'archive', 'holdout'] + (['fresh', 'later'] if args.locked_late else [])
    cases_by_fold = {}
    for f in folds:
        cases_by_fold[f] = extract_cases_from_logs(args.workspace.resolve(), args.data.resolve(), f, loaders)
        print(f'[cases] {f}: {len(cases_by_fold[f])} pages ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
    if args.runtime_aligned:
        run_runtime_aligned(args, cases_by_fold, folds, t0)
        return
    tree_cache = {}
    trees = {}
    for f in folds:
        rev = REVS[f]
        if rev not in tree_cache:
            needed = set()
            for ff in folds:
                if REVS[ff] != rev:
                    continue
                for c in cases_by_fold[ff]:
                    for p, _, _ in c['rows']:
                        needed.add(p)
                    for d in c['discoveries']:
                        needed.update(d['paths'])
                    needed.update(h.strip().rstrip('/') for h in c['hints'])
                    needed.update(EXPLICIT_PATH.findall(c['task']))
            tree_cache[rev] = TreeSnapshot(args.workspace.resolve(), rev, needed)
            print(f'[tree] {f} ({rev[:12]}): {tree_cache[rev].files_count} files ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
        trees[f] = tree_cache[rev]

    eval_folds = [f for f in folds if f != 'train']
    baselines = {}
    for f in eval_folds:
        cs = cases_by_fold[f]
        tr_snap = trees[f]
        entry = dict(
            pages=len(cs),
            parents=len({c['parent'] for c in cs}),
            two_per_file=sum(baseline_hit(c, True) for c in cs),
            one_per_file_front=sum(baseline_hit(c, False) for c in cs),
            oracle_obs_sub_plus_snap=oracle_ceiling(cs, tr_snap, 'sub'),
            oracle_obs_any_plus_snap=oracle_ceiling(cs, tr_snap, 'any'),
            previous_runtime_shortlist=previous_runtime_shortlist_hits(cs, tr_snap),
        )
        for nm, mode, pam in [
            ('runtime_v1_single', 'single', 'decl40'),
            ('runtime_v2_prior_sub_decl40', 'prior_sub', 'decl40'),
            ('runtime_v2_prior_sub_top1', 'prior_sub', 'first_nonempty'),
            ('runtime_v3_step_sub_decl40', 'sub', 'decl40'),
            ('runtime_v3_step_sub_top1', 'sub', 'first_nonempty'),
            ('runtime_v4_step_ov_top1', 'ov', 'first_nonempty'),
        ]:
            lh = fh = 0
            for c in cs:
                tpaths = {p for p, _, _ in c['targets']}
                preds = zero_ml_shortlist(c, tr_snap, mode, pam)
                fh += int(any(p in tpaths for p, _, _ in preds))
                lh += int(any(is_line_hit(p, ln, tx, c['targets'], c['labels']) for p, ln, tx in preds))
            entry[nm] = dict(hits=lh, file_hits=fh)
        baselines[f] = entry

    track_specs = [
        ('A0_single_obs', 'single', frozenset(), 'first_nonempty'),
        ('A1_single_bare_symdef', 'single', frozenset(('bare', 'symdef')), 'first_nonempty'),
        ('B0_prior_sub_obs', 'prior_sub', frozenset(), 'first_nonempty'),
        ('B1_sub_obs', 'sub', frozenset(), 'first_nonempty'),
        ('B2_sub_bare_symdef', 'sub', frozenset(('bare', 'symdef')), 'first_nonempty'),
        ('B2_sub_bare_symdef_topcode', 'sub', frozenset(('bare', 'symdef')), 'top_code'),
        *(([('B3_sub_bare_symdef_pat_trunc', 'sub', frozenset(('bare', 'symdef', 'pat_snap_trunc')), 'first_nonempty')]) if args.with_pattern_regrep else []),
        ('C0_ov_bare_symdef', 'ov', frozenset(('bare', 'symdef')), 'first_nonempty'),
        ('C1_any_bare_symdef', 'any', frozenset(('bare', 'symdef')), 'first_nonempty'),
    ]
    print(f'[baselines] done ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
    sym_hint_lex = not args.no_sym_hint_lex
    tracks = {}
    taxonomy = {}
    for name, contract, eflags, amode in track_specs:
        built = {
            f: build_pages(cases_by_fold[f], trees[f], contract, eflags, amode, args.feature_mode, sym_hint_lex)
            for f in folds
        }
        tr = built['train']
        parents = sorted({p['parent'] for p in tr})
        pmap = {pr: int(hashlib.md5(pr.encode()).hexdigest(), 16) % 5 for pr in parents}
        cv_hits = cv_fhits = 0
        for k in range(5):
            tk = [p for p in tr if pmap[p['parent']] != k]
            vk = [p for p in tr if pmap[p['parent']] == k]
            r_cv = eval_pages(vk, fit_two_stage(tk, l2=args.l2), dir_pen=args.dir_pen)
            cv_hits += r_cv['hits']
            cv_fhits += r_cv['file_hits']
        models = fit_two_stage(tr, l2=args.l2)
        row = dict(train_cv5=dict(hits=cv_hits, file_hits=cv_fhits, pages=len(tr)))
        for f in eval_folds:
            row[f] = eval_pages(built[f], models, dir_pen=args.dir_pen, with_ci=(f in ('archive', 'holdout')))
        if args.train_plus_archive:
            models_ta = fit_two_stage(tr + built['archive'], l2=args.l2 + 10.0)
            row['train_plus_archive'] = {
                f: eval_pages(built[f], models_ta, dir_pen=args.dir_pen, with_ci=(f == 'holdout'))
                for f in eval_folds if f != 'archive'
            }
        tracks[name] = row
        print(f'[track] {name} done ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
        if name == 'B2_sub_bare_symdef':
            for f in ('dev', 'archive', 'holdout'):
                taxonomy[f] = residual_taxonomy(cases_by_fold[f], built[f], trees[f], models, dir_pen=args.dir_pen)

    for snap in tree_cache.values():
        snap.close()

    report = dict(
        config=dict(
            feature_mode=args.feature_mode,
            sym_hint_lex=sym_hint_lex,
            dir_pen=args.dir_pen,
            l2=args.l2,
            numpy_used=np is not None,
        ),
        cohorts={f: dict(pages=len(cases_by_fold[f]), parents=len({c['parent'] for c in cases_by_fold[f]}), rev=REVS[f]) for f in folds},
        baselines=baselines,
        tracks=tracks,
        residual_taxonomy_B2=taxonomy,
        elapsed_seconds=round(time.monotonic() - t0, 2),
    )
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
