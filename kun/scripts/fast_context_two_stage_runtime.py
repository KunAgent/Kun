"""Runtime-aligned feature extraction and TypeScript weight export for Fast Context two-stage replay."""
import sys
from pathlib import Path

_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from fast_context_two_stage_core import *  # noqa: F401,F403

def summarize_runtime_prefix(raw_bytes):
    """Summarize the bounded <=24 KiB UTF-8 prefix identically to fast-context-shortlist.ts."""
    if not raw_bytes or b'\0' in raw_bytes:
        return None
    text = raw_bytes.decode('utf-8', 'replace')
    lines = text.split('\n')
    exps = EXPORT_ML.findall(text)
    decls = DECL_ML.findall(text)
    decl_syms = frozenset(decls[:80])
    et = set()
    for sym in (exps[:60] if exps else decls[:60]):
        et.update(tokens(sym))
    head_toks = frozenset(tokens('\n'.join(lines[:80])[:12000]))
    cnt = collections.Counter()
    dl = 0
    for line in lines:
        btoks = tokens(line[:1000])
        if not btoks:
            continue
        rem = RT_MAX_BODY_TOKENS - dl
        if rem <= 0:
            break
        if len(btoks) > rem:
            btoks = btoks[:rem]
        dl += len(btoks)
        cnt.update(btoks)
    return dict(
        prefix_lines=len(lines),
        exp_toks=frozenset(et),
        decl_syms=decl_syms,
        head_toks=head_toks,
        dl=dl,
        tf=dict(cnt),
    )


def build_runtime_raw_pages(cases, tree, contract='sub', expand_flags=frozenset(('bare', 'symdef')),
                            anchor_mode='first_nonempty', sym_hint_lex=DEFAULT_SYM_HINT_LEX):
    """Build observation-only (64f) pages matching fast-context-shortlist.ts without whole-repo body DF."""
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
        calls = [dict(is_focal=True, step=c['step'], kind='grep', owners=owners, paths=focal_paths, lines=c['rows'], args=c['args'])]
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
                for spec in REL_IMPORT.findall(txt)[:24]:
                    res = resolve_rel(rpath, spec, tree.blobs)
                    if res and res not in seen:
                        read_imp_direct.add(res)
                for name in BARE_FILE.findall(txt)[:24]:
                    for res in tree.by_base.get(name, ()):
                        if res not in seen:
                            read_imp_direct.add(res)

        entries = {}
        def get_e(p):
            e = entries.get(p)
            if e is None:
                e = dict(
                    cur_grep_cnt=0, pri_grep_cnt=0, cur_glob_cnt=0, pri_glob_cnt=0,
                    cur_grep_unt_rr_max=0.0, cur_grep_rlogn_sum=0.0, cur_grep_inv_unt_max=0.0,
                    cur_glob_unt_rr_max=0.0, cur_glob_inv_unt_max=0.0, pri_glob_rr_max=0.0,
                    is_top1_cur_grep=0.0, is_narrow_grep=0.0, is_narrow_glob=0.0,
                    hit_share_max=0.0, call_ids=set(), exact_owner=0.0, owner_jacc=0.0,
                    adj2_seen=0.0, call_has_seen=0.0,
                    max_br_cnt=0, br_iff_max=0.0, surf_cnt_max=0,
                    obs_lines=[], source_obs=0.0, sym_def_sc=0.0, name_ext=0.0,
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
            pool = unt if unt else upaths
            n_df_pool = max(1, len(pool))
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
                    if rx is not None:
                        for m in rx.finditer(t300):
                            g = m.group(0).strip().lower()
                            if 2 <= len(g) <= 60:
                                f_surfs[p].add(g)
                    line_br[(p, n)] = bs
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

        all_paths = list(entries)
        n_cands = len(all_paths)
        if n_cands == 0:
            continue

        # Smooth candidate-pool IDF derived solely from observed grep snippets (zero disk I/O).
        obs_df = collections.Counter()
        obs_doc_count = 0
        for p in all_paths:
            ol = entries[p]['obs_lines']
            if not ol:
                continue
            obs_doc_count += 1
            ftoks = set()
            for _, t300, _, _, _, _, _, _ in ol:
                ftoks.update(tokens(t300))
            for t in ftoks:
                obs_df[t] += 1
        def obs_idf(term):
            return math.log1p((obs_doc_count + 1.0) / (1.0 + obs_df.get(term, 0)))
        obs_q_idf_tot = max(1e-6, sum(obs_idf(t) for t in q_toks))
        obs_p_idf_tot = max(1e-6, sum(obs_idf(t) for t in all_pat_toks))

        page_stem_df = collections.Counter(t for p in all_paths for t in tree.stem_toks(p))
        dir_grep_cnt = collections.Counter(p.rsplit('/', 1)[0] for p in obs_grep_files if '/' in p)

        obs_rows, fy, has_anchor, line_x, line_y, is_cur_grep_flags = [], [], [], [], [], []
        raw_obs_q, raw_q_stem = [], []
        for p in all_paths:
            e = entries[p]
            parts = p.split('/')
            base = parts[-1]
            stem = base.rsplit('.', 1)[0] if '.' in base else base
            stem_low = stem.lower()
            pdir = '/'.join(parts[:-1])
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
            obs_q = (sum(obs_idf(t) for t in u_q) / obs_q_idf_tot) if u_q else 0.0
            raw_obs_q.append(obs_q)
            raw_q_stem.append(q_stem_idf)

            tot_grep = e['cur_grep_cnt'] + e['pri_grep_cnt']
            is_cur_grep = float(e['cur_grep_cnt'] > 0)
            is_cur_grep_flags.append(is_cur_grep)
            is_pri_grep = float(e['cur_grep_cnt'] == 0 and e['pri_grep_cnt'] > 0)
            is_glob_cur = float(tot_grep == 0 and e['cur_glob_cnt'] > 0)
            is_glob_pri = float(tot_grep == 0 and e['cur_glob_cnt'] == 0 and e['pri_glob_cnt'] > 0)
            is_exp_only = float(e['source_obs'] == 0 and is_exp > 0)
            is_ext_only = float(e['source_obs'] == 0 and is_exp == 0)
            read_st_ov = min(1.5, len(stoks & read_stem_toks) / 2.0) if read_stem_toks else 0.0
            read_lcp = max((lcp_segments(p, rp) for rp in rel_reads), default=0) / 5.0 if rel_reads else 0.0

            obs_rows.append([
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
                e['exact_owner'], e['owner_jacc'], e['sym_def_sc'], e['name_ext'],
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
                    qf = (sum(obs_idf(t) for t in (lt & q_toks)) / obs_q_idf_tot) if (lt & q_toks) else 0.0
                    pf = (sum(obs_idf(t) for t in (lt & all_pat_toks)) / obs_p_idf_tot) if (lt & all_pat_toks) else 0.0
                    lx.append([
                        float(rs <= {'imp'}), float(rs <= {'cmt'}),
                        float('exp_fn_p' in rs), float('exp_const_p' in rs), float('loc_fn_p' in rs),
                        float('method' in rs), float(n == first_ni),
                        rp, 1.0 - abs(rp - 0.55) * 2.0,
                        cov80[j] / mc80, cov140[j] / mc140,
                        min(1.5, r['lbi'] / 3.0), float(len(r['calls']) >= 2),
                        r['is_cur'], r['is_foc'], r['inv_ln'],
                        min(1.5, qf * 2.0), min(1.5, pf * 2.0),
                        float(n <= 30), float(31 <= n <= 120), float(121 <= n <= 240),
                        float(n <= 150), math.log1p(n) / 7.5,
                    ])
                    ly.append(is_line_hit(p, n, None, targets, labels))
            else:
                anc = tree.first_ne.get(p) if anchor_mode == 'first_nonempty' else tree.top_decl_anchor(p)
                if anc:
                    lx.append([0.0] * len(RT_LINE_FEATURE_NAMES))
                    ly.append(is_line_hit(p, anc[0], anc[1], targets, labels))
            has_anchor.append(bool(ly))
            line_x.append(lx)
            line_y.append(ly)

        moq = max(raw_obs_q) if raw_obs_q else 0.0
        mqs = max(raw_q_stem) if raw_q_stem else 0.0
        for i in range(n_cands):
            obs_rows[i].append(raw_obs_q[i] / moq if moq > 0 else 0.0)
            obs_rows[i].append(raw_q_stem[i] / mqs if mqs > 0 else 0.0)

        q_cnt = collections.Counter(tokens(task_text) + [al for k, al in ALIASES.items() if k in task_text])
        a_cnt = collections.Counter(q_cnt)
        for ps in dict.fromkeys(pat_strs):
            for t in tokens(ps):
                a_cnt[t] += 2
        pages.append(dict(
            parent=c['parent'], obs=obs_rows, fy=fy, base=baseline_hit(c, True),
            pdirs=[p.rsplit('/', 1)[0] if '/' in p else '' for p in all_paths],
            paths=all_paths, has_anchor=has_anchor, line_x=line_x, line_y=line_y,
            is_cur_grep=is_cur_grep_flags, q_toks=q_toks, task_syms=task_syms,
            q_cnt=q_cnt, a_cnt=a_cnt, branch_toks=all_branch_tokens,
        ))
    return pages


def attach_runtime_bodies(raw_pages, tree, obs_models):
    """Pre-rank by obs-only model, summarize <=24 top files (<=24 KiB each), and deconfound missing bodies."""
    out = []
    for idx_pg, p in enumerate(raw_pages):
        om = obs_models[idx_pg] if isinstance(obs_models, list) else obs_models
        paths = p['paths']
        n_cands = len(paths)
        scores = predict_linear(om, p['obs'])
        top_body = set(sorted(range(n_cands), key=lambda i: (-scores[i], paths[i]))[:RT_MAX_BODY_READS])
        summaries = [tree.rt_body(paths[i]) if i in top_body else None for i in range(n_cands)]
        body_df = collections.Counter()
        n_bodies = 0
        for s in summaries:
            if s is not None:
                n_bodies += 1
                for t in s['tf']:
                    body_df[t] += 1
        def b_idf(term):
            return math.log1p((n_bodies + 1.0) / (1.0 + body_df.get(term, 0)))
        max_df = 0.85 * n_bodies if n_bodies >= 8 else (n_bodies + 1)
        q_w = {t: b_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in p['q_cnt'].items() if body_df.get(t, 0) < max_df}
        a_w = {t: b_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in p['a_cnt'].items() if body_df.get(t, 0) < max_df}
        q_tot = max(1e-6, sum(q_w.values()))
        q_idf_tot = max(1e-6, sum(b_idf(t) for t in p['q_toks']))
        avgdl = 450.0
        bma_vals = [0.0] * n_cands
        qcov_vals = [0.0] * n_cands
        for i, s in enumerate(summaries):
            if s is None or not s['dl']:
                continue
            tf = s['tf']
            denom = 1.2 * (0.25 + 0.75 * (s['dl'] / avgdl))
            sa = qc = 0.0
            for t, w in a_w.items():
                f = tf.get(t)
                if f:
                    sa += w * (2.2 * f) / (f + denom)
            for t, w in q_w.items():
                if t in tf:
                    qc += w
            bma_vals[i] = sa
            qcov_vals[i] = qc / q_tot
        max_bma = max(bma_vals) if bma_vals else 0.0
        order = sorted(range(n_cands), key=lambda i: (-bma_vals[i], i))
        bma_rank = [0] * n_cands
        for r, i in enumerate(order, 1):
            bma_rank[i] = r
        br_toks = p['branch_toks']
        n_br = len(br_toks)
        snap_rows, has_body, raw_eq, raw_hq = [], [], [], []
        for i, s in enumerate(summaries):
            if s is None:
                has_body.append(False)
                raw_eq.append(0.0)
                raw_hq.append(0.0)
                snap_rows.append([0.0] * 10)
                continue
            has_body.append(True)
            tf = s['tf']
            bbr = (sum(1 for bt in br_toks if all(t in tf for t in bt)) / n_br) if (n_br >= 2 and s['dl']) else 0.0
            eq = (sum(b_idf(t) for t in (s['exp_toks'] & p['q_toks'])) / q_idf_tot) if s['exp_toks'] else 0.0
            hq = (sum(b_idf(t) for t in (s['head_toks'] & p['q_toks'])) / q_idf_tot) if s['head_toks'] else 0.0
            raw_eq.append(eq)
            raw_hq.append(hq)
            bma_rel = bma_vals[i] / max_bma if max_bma > 0 else 0.0
            bma_rr = (1.0 / (1.0 + bma_rank[i])) if bma_vals[i] > 0 else 0.0
            icg = p['is_cur_grep'][i]
            snap_rows.append([
                bma_rel, bma_rr, qcov_vals[i], bma_rel * (1.0 - icg), bbr,
                min(1.5, eq * 2.5), min(1.0, len(s['decl_syms'] & p['task_syms']) / 2.0) if s['decl_syms'] else 0.0,
                min(1.5, hq * 2.5), min(1.5, hq * 2.5) * (1.0 - icg),
                math.log1p(s['prefix_lines']) / 7.5,
            ])
        meq = max(raw_eq) if raw_eq else 0.0
        mhq = max(raw_hq) if raw_hq else 0.0
        for i in range(n_cands):
            snap_rows[i].append(raw_eq[i] / meq if meq > 0 else 0.0)
            snap_rows[i].append(raw_hq[i] / mhq if mhq > 0 else 0.0)
        imp_snap, nuis = deconfound_snapshot_block(snap_rows, has_body)
        fx = [o + s + [nv] for o, s, nv in zip(p['obs'], imp_snap, nuis)]
        out.append(dict(
            parent=p['parent'], fx=fx, fy=p['fy'], base=p['base'],
            pdirs=p['pdirs'], paths=paths, has_anchor=p['has_anchor'],
            line_x=p['line_x'], line_y=p['line_y'],
        ))
    return out


def round_model(model, strip_last=False, digits=6):
    w, mu, sd = model
    if strip_last:
        w, mu, sd = w[:-1], mu[:-1], sd[:-1]
    return (
        [round(float(x), digits) for x in w],
        [round(float(x), digits) for x in mu],
        [round(float(x), digits) for x in sd],
    )


def export_runtime_weights_ts(dest_path, obs_model, full_model, line_model, l2, line_l2, train_pages, train_parents):
    om = round_model(obs_model, strip_last=False)
    fm = round_model(full_model, strip_last=True)
    lm = round_model(line_model, strip_last=False)
    def synth(n):
        return [round(((i * 7 + 3) % 11) / 10.0, 2) for i in range(n)]
    obs_vec = synth(len(RT_OBS_FEATURE_NAMES))
    full_vec = synth(len(RT_OBS_FEATURE_NAMES) + len(RT_BODY_FEATURE_NAMES))
    line_vec = synth(len(RT_LINE_FEATURE_NAMES))
    def dot_std(m, vec):
        w, mu, sd = m
        return round(sum(((v - m_) / s_) * w_ for v, w_, m_, s_ in zip(vec, w, mu, sd)), 9)
    payload = dict(
        obsModel=dict(w=om[0], mu=om[1], sd=om[2]),
        fileModel=dict(w=fm[0], mu=fm[1], sd=fm[2]),
        lineModel=dict(w=lm[0], mu=lm[1], sd=lm[2]),
        parityCheck=dict(
            obsScore=dot_std(om, obs_vec),
            fileScore=dot_std(fm, full_vec),
            lineScore=dot_std(lm, line_vec),
        ),
    )
    header = (
        '/**\n'
        ' * Offline-fitted two-stage convex ListNet parameters for fast-context-shortlist.ts.\n'
        f' * Trained strictly on the parent-disjoint `train` cohort ({train_pages} pages, {train_parents} parents,\n'
        f' * prior to 2026-09-01, pinned Git rev {REVS["train"][:12]}) with l2={l2}, line_l2={line_l2}.\n'
        ' * Contains numeric feature standardization (mu, sd) and linear weights (w) only:\n'
        ' * no file paths, task IDs, parent IDs, or log content. The `absent_from_body`\n'
        ' * deconfounding nuisance column was absorbed at fit time and dropped here.\n'
        ' *\n'
        ' * Regenerate via:\n'
        ' *   python3 -B kun/scripts/fast-context-two-stage-replay.py --runtime-aligned --locked-late \\\n'
        ' *     --export-ts kun/src/adapters/tool/fast-context-shortlist-weights.ts\n'
        ' */\n'
        'export interface FastContextLinearModel {\n'
        '  readonly w: readonly number[]\n'
        '  readonly mu: readonly number[]\n'
        '  readonly sd: readonly number[]\n'
        '}\n\n'
        f'export const FAST_CONTEXT_RT_OBS_DIM = {len(RT_OBS_FEATURE_NAMES)}\n'
        f'export const FAST_CONTEXT_RT_BODY_DIM = {len(RT_BODY_FEATURE_NAMES)}\n'
        f'export const FAST_CONTEXT_RT_LINE_DIM = {len(RT_LINE_FEATURE_NAMES)}\n'
        f'export const FAST_CONTEXT_RT_MAX_BODY_READS = {RT_MAX_BODY_READS}\n'
        f'export const FAST_CONTEXT_RT_MAX_BODY_BYTES = {RT_MAX_BODY_BYTES}\n'
        f'export const FAST_CONTEXT_RT_MAX_BODY_TOKENS = {RT_MAX_BODY_TOKENS}\n\n'
        'export const FAST_CONTEXT_SHORTLIST_WEIGHTS: {\n'
        '  readonly obsModel: FastContextLinearModel\n'
        '  readonly fileModel: FastContextLinearModel\n'
        '  readonly lineModel: FastContextLinearModel\n'
        '  readonly parityCheck: { readonly obsScore: number; readonly fileScore: number; readonly lineScore: number }\n'
        '} = '
    )
    dest_path.write_text(header + json.dumps(payload, separators=(',', ':')) + '\n', encoding='utf-8')


def run_runtime_aligned(args, cases_by_fold, folds, t0):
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
            tree_cache[rev] = TreeSnapshot(
                args.workspace.resolve(), rev, needed, full_body_df=False, max_file_bytes=RT_MAX_FILE_BYTES
            )
            print(f'[rt-tree] {f} ({rev[:12]}): {tree_cache[rev].files_count} files ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
        trees[f] = tree_cache[rev]

    sym_hint_lex = not args.no_sym_hint_lex
    eval_folds = [f for f in folds if f != 'train']
    raw_tr = build_runtime_raw_pages(cases_by_fold['train'], trees['train'], 'sub', frozenset(('bare', 'symdef')), 'first_nonempty', sym_hint_lex)
    parents = sorted({p['parent'] for p in raw_tr})
    pmap = {pr: int(hashlib.md5(pr.encode()).hexdigest(), 16) % 5 for pr in parents}
    fold_obs = {}
    for k in range(5):
        tk = [p for p in raw_tr if pmap[p['parent']] != k]
        fold_obs[k] = fit_listnet([(p['obs'], p['fy']) for p in tk], l2=args.l2, sd_floor=DEFAULT_SD_FLOOR, has_nuisance=False)
    oof_obs_models = [fold_obs[pmap[p['parent']]] for p in raw_tr]
    obs_full = fit_listnet([(p['obs'], p['fy']) for p in raw_tr], l2=args.l2, sd_floor=DEFAULT_SD_FLOOR, has_nuisance=False)
    tr_full = attach_runtime_bodies(raw_tr, trees['train'], oof_obs_models)

    cv_hits = cv_fhits = 0
    for k in range(5):
        tk = [p for p in tr_full if pmap[p['parent']] != k]
        vk = [p for p in tr_full if pmap[p['parent']] == k]
        r_cv = eval_pages(vk, fit_two_stage(tk, l2=args.l2), dir_pen=args.dir_pen)
        cv_hits += r_cv['hits']
        cv_fhits += r_cv['file_hits']
    full_model, line_model = fit_two_stage(tr_full, l2=args.l2)
    om_r = round_model(obs_full, strip_last=False)
    fm_r_raw = round_model(full_model, strip_last=True)
    fm_eval = (fm_r_raw[0] + [0.0], fm_r_raw[1] + [0.0], fm_r_raw[2] + [1.0])
    lm_eval = round_model(line_model, strip_last=False)

    results = {}
    for label, contract, amode in [
        ('rt_p3_single_decl40', 'single', 'top_code'),
        ('rt_p3_prior_sub_decl40', 'prior_sub', 'top_code'),
        ('rt_p3_step_sub_decl40', 'sub', 'top_code'),
        ('rt_p3_step_sub_top1', 'sub', 'first_nonempty'),
    ]:
        row = {}
        for f in eval_folds:
            raw_f = build_runtime_raw_pages(cases_by_fold[f], trees[f], contract, frozenset(('bare', 'symdef')), amode, sym_hint_lex)
            built_f = attach_runtime_bodies(raw_f, trees[f], om_r)
            row[f] = eval_pages(built_f, (fm_eval, lm_eval), dir_pen=args.dir_pen, with_ci=(f in ('archive', 'holdout')))
        # Also evaluate obs-only pre-ranker on step_sub_top1 for diagnostic comparison.
        if label == 'rt_p3_step_sub_top1':
            obs_row = {}
            for f in eval_folds:
                raw_f = build_runtime_raw_pages(cases_by_fold[f], trees[f], contract, frozenset(('bare', 'symdef')), amode, sym_hint_lex)
                obs_pages = [dict(p, fx=p['obs']) for p in raw_f]
                obs_row[f] = eval_pages(obs_pages, (om_r, lm_eval), dir_pen=args.dir_pen, with_ci=(f in ('archive', 'holdout')))
            results['rt_p3_obs_only_step_sub_top1'] = obs_row
        results[label] = row

    if args.export_ts is not None:
        export_runtime_weights_ts(args.export_ts, obs_full, full_model, line_model, args.l2, DEFAULT_LINE_L2, len(raw_tr), len(parents))
        print(f'[export] wrote {args.export_ts}', file=sys.stderr, flush=True)
    for snap in tree_cache.values():
        snap.close()
    print(json.dumps(dict(
        mode='runtime_aligned',
        dims=dict(obs=len(RT_OBS_FEATURE_NAMES), body=len(RT_BODY_FEATURE_NAMES), line=len(RT_LINE_FEATURE_NAMES)),
        bounds=dict(max_file_bytes=RT_MAX_FILE_BYTES, max_body_bytes=RT_MAX_BODY_BYTES, max_body_tokens=RT_MAX_BODY_TOKENS, max_body_reads=RT_MAX_BODY_READS),
        train_cv5=dict(hits=cv_hits, file_hits=cv_fhits, pages=len(raw_tr), parents=len(parents)),
        results=results,
        elapsed_seconds=round(time.monotonic() - t0, 2),
    ), indent=2))


