"""Offline passage retrieval over immutable Git objects. No evaluation labels in this module."""
import collections
import functools
import math
import re
import subprocess
import time
from pathlib import PurePosixPath

WORD = re.compile(r'[A-Za-z][A-Za-z0-9_$]{1,100}|[\u4e00-\u9fff]+')
PART = re.compile(r'[A-Z]+(?=[A-Z][a-z]|\b)|[A-Z]?[a-z]+|[A-Z]+|[0-9]+')
STOP = set('the and to or for of in is at this an as by with from else export function const import return type string null true false let void number async await default task file files implementation src kun where how find code line lines test'.split())
ALIASES = {'缓存':'cache', '权限':'permission', '会话':'session', '线程':'thread', '任务':'task', '事件':'event', '模型':'model', '搜索':'search', '检索':'retrieval', '工具':'tool', '配置':'config', '请求':'request', '存储':'store', '记忆':'memory', '调度':'schedule', '重试':'retry', '超时':'timeout', '渲染':'render', '测试':'test', '组件':'component', '预算':'budget', '索引':'index', '取消':'cancel'}
EXT = set('ts tsx js jsx mjs cjs mts cts py rs go java kt swift sh ps1 c h cpp cs rb php vue svelte md css sql yml yaml html json'.split())


@functools.lru_cache(maxsize=48000)
def forms(word):
    if '\u4e00' <= word[0] <= '\u9fff':
        return tuple(word[i:i+2] for i in range(len(word)-1))
    return tuple(dict.fromkeys([word.lower().replace('_','').replace('$',''), *(p.lower() for p in PART.findall(word))]))


def tokens(text):
    return [v for w in WORD.findall(text) for v in forms(w) if len(v) > 1 and v not in STOP]


class Passages:
    def __init__(self, db):
        self.db = db
        db.execute('CREATE VIRTUAL TABLE chunks USING fts5(name,body, file_id UNINDEXED, start UNINDEXED, detail=column)')
        db.execute('CREATE TABLE files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, source TEXT)')
        self.files = self.chunks = self.bytes = 0

    def add(self, path, raw):
        if b'\0' in raw: return
        text = raw.decode('utf-8', 'replace')
        # Match the source read tool's LF-based line coordinates.
        lines = text.split('\n')
        self.files += 1; self.bytes += len(raw)
        self.db.execute('INSERT INTO files VALUES(?,?,?)', (self.files, path, text))
        name = ' '.join(tokens(path))
        for i in range(0,len(lines),24):
            body = ' '.join(tokens('\n'.join(line[:1000] for line in lines[i:i+24])))
            if not body: continue
            self.db.execute('INSERT INTO chunks VALUES(?,?,?,?)', (name,body,self.files,i))
            self.chunks += 1

    def load(self, root, rev):
        start = time.monotonic()
        git = ['git','--no-lazy-fetch','-C',str(root)]
        entries = subprocess.check_output(git + ['ls-tree','-rlz',rev]).split(b'\0')
        with subprocess.Popen(git + ['cat-file','--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as blobs:
            try:
                for entry in entries:
                    if not entry: continue
                    head, path = entry.split(b'\t',1); mode, kind, sha, size = head.split(); path = path.decode('utf8','replace')
                    if mode not in (b'100644',b'100755') or kind != b'blob' or int(size)>256*1024: continue
                    if PurePosixPath(path).suffix[1:].lower() not in EXT or path.endswith(('.min.js','.min.css','package-lock.json')): continue
                    blobs.stdin.write(sha+b'\n'); blobs.stdin.flush(); header = blobs.stdout.readline().split()
                    if header[:2] != [sha,b'blob']: raise RuntimeError('unavailable Git blob')
                    raw = blobs.stdout.read(int(header[2]))
                    if blobs.stdout.read(1) != b'\n': raise RuntimeError('invalid Git batch framing')
                    self.add(path,raw)
            finally:
                blobs.stdin.close()
        if blobs.returncode: raise RuntimeError('git cat-file failed')
        self.db.execute("INSERT INTO chunks(chunks) VALUES('optimize')")
        self.db.execute('CREATE VIRTUAL TABLE terms USING fts5vocab(chunks,row)'); self.db.commit()
        return round(time.monotonic()-start,2)

    @functools.lru_cache(maxsize=512)
    def source(self, file_id):
        path, text = self.db.execute('SELECT path,source FROM files WHERE id=?',(file_id,)).fetchone()
        return path, text.split('\n')

    def path_anchor(self, path, task, pattern):
        row = self.db.execute('SELECT id FROM files WHERE path=?',(path,)).fetchone()
        if not row: return None
        _, lines = self.source(row[0]); terms=set(tokens(task)) | set(tokens(pattern)); best=None
        for n,raw in enumerate(lines,1):
            text=raw.strip()
            if not 8<=len(text)<=360 or text.startswith(('import ','from ','//','*','#')): continue
            overlap=terms.intersection(tokens(text)); decl=bool(re.search(r'\b(function|class|interface|const|def|enum|fn|func)\s+\w+',text))
            if not overlap or (not decl and len(overlap)<2):continue
            key=(min(len(overlap),8),decl,-n)
            if best is None or key>best[0]:best=(key,(path,n,text))
        return best[1] if best else None

    def search(self, task, pattern):
        terms = collections.Counter(tokens(task) + tokens(pattern)*2 + [v for k,v in ALIASES.items() if k in task]); weights = {}
        if not terms: return []
        for t in terms:
            row = self.db.execute('SELECT doc FROM terms WHERE term=?',(t,)).fetchone()
            if row and row[0] < .25*self.chunks:
                weights[t] = math.log(1 + self.chunks/row[0]) * (1+min(3,terms[t])/4)
        selected = sorted(weights, key=lambda t:(-weights[t],t))[:12]
        if not selected: return []
        query = ' OR '.join('"'+t+'"' for t in selected)
        pages = self.db.execute('SELECT file_id,start FROM chunks WHERE chunks MATCH ? ORDER BY bm25(chunks,2.5,1) LIMIT 50',(query,))
        seen,out = set(),[]
        for fid,i in pages:
            if fid in seen: continue
            path,lines = self.source(fid); anchor = None
            for n,line in enumerate(lines[i:i+24],i+1):
                text = line.strip()
                if not 8 <= len(text) <= 360: continue
                overlap = set(tokens(text)) & weights.keys()
                score = sum(weights[t] for t in sorted(overlap))
                if text.startswith(('import ','from ','//','*')): score *= .6
                key = (score,-n)
                if anchor is None or key > anchor[0]: anchor = (key,(path,n,text))
            if anchor:
                out.append(anchor[1]); seen.add(fid)
        return out
