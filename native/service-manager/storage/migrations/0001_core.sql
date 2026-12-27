-- The experimental database has no production activation path. Never attach index.sqlite3.
CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, digest TEXT NOT NULL) STRICT;
CREATE TABLE store_identity(
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    id TEXT NOT NULL UNIQUE, phase TEXT NOT NULL CHECK(phase IN ('importing','verified')),
    source_digest TEXT NOT NULL, memory_digest TEXT NOT NULL, history_digest TEXT NOT NULL,
    -- Offline directories are not portable ownership credentials. Replacing
    -- writer.lock or cloning the folder must not manufacture a second owner.
    writer_id TEXT NOT NULL CHECK(length(writer_id)>0),
    CHECK(phase = 'importing' OR (length(source_digest)=64 AND length(memory_digest)=64 AND length(history_digest)=64))
) STRICT;
CREATE TABLE threads(
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision >= 0),
    activity TEXT NOT NULL, metadata TEXT NOT NULL CHECK(json_valid(metadata))
) STRICT;
CREATE INDEX thread_listing ON threads(activity DESC,id DESC);
CREATE TABLE turns(
    thread TEXT NOT NULL REFERENCES threads(id), id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','aborted','failed')),
    body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY(thread,id), UNIQUE(thread,ordinal)
) STRICT;
CREATE INDEX queued_turns ON turns(thread,ordinal) WHERE status='queued';
CREATE TABLE items(
    thread TEXT NOT NULL, id TEXT NOT NULL, turn TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
    body TEXT NOT NULL CHECK(json_valid(body)),
    visible INTEGER GENERATED ALWAYS AS (json_extract(body,'$.kind') NOT IN
        ('goal_context','model_context','runtime_context_source','interruption_note')) VIRTUAL,
    tool_call_id TEXT GENERATED ALWAYS AS (CASE WHEN json_extract(body,'$.kind') IN ('tool_call','tool_result')
        THEN json_extract(body,'$.callId') END) VIRTUAL,
    PRIMARY KEY(thread,id), UNIQUE(thread,ordinal),
    FOREIGN KEY(thread,turn) REFERENCES turns(thread,id)
) STRICT;
CREATE INDEX turn_items ON items(thread,turn,ordinal);
CREATE INDEX call_items ON items(thread,turn,tool_call_id,ordinal) WHERE tool_call_id IS NOT NULL;
CREATE TABLE live_checkpoints(
    thread TEXT NOT NULL, id TEXT NOT NULL, represented_seq INTEGER NOT NULL CHECK(represented_seq>=0),
    body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY(thread,id),
    FOREIGN KEY(thread,id) REFERENCES items(thread,id)
) STRICT;
CREATE TABLE events(
    thread TEXT NOT NULL REFERENCES threads(id), seq INTEGER NOT NULL CHECK(seq>=0),
    kind TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY(thread,seq)
) STRICT;
-- A usage record and its checkpoint are part of the event, not a second copy.
CREATE INDEX usage_events ON events(thread,seq) WHERE kind='usage';
CREATE TABLE fence_high_water(
    domain TEXT NOT NULL CHECK(domain IN ('thread','resource')), name TEXT NOT NULL,
    token INTEGER NOT NULL CHECK(token BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY(domain,name), UNIQUE(domain,name,token)
) STRICT;
-- A drained legacy snapshot carries source watermarks but no live timers.
CREATE TABLE host_clock(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    checked_ms INTEGER NOT NULL CHECK(checked_ms BETWEEN 0 AND 9007199254740991),
    armed INTEGER NOT NULL CHECK(armed IN (0,1)),
    suspended_ms INTEGER CHECK(suspended_ms BETWEEN 0 AND checked_ms),
    report_ms INTEGER CHECK(report_ms BETWEEN 0 AND 9007199254740991),
    source TEXT REFERENCES host_sources(source),
    grace_until_ms INTEGER NOT NULL CHECK(grace_until_ms BETWEEN 0 AND 9007199254740991)
) STRICT;
CREATE TABLE host_sources(
    source TEXT PRIMARY KEY CHECK(length(source) BETWEEN 1 AND 256),
    sequence INTEGER NOT NULL CHECK(sequence BETWEEN 1 AND 9007199254740991)
) STRICT;
INSERT INTO host_clock VALUES(1,0,0,NULL,NULL,NULL,0);
-- A retired slot retains its generation. Orphaned leases remain recoverable
-- even when a new instance has already registered for the same flavor.
CREATE TABLE runtime_slots(
    flavor TEXT PRIMARY KEY CHECK(flavor IN ('production','development')),
    instance TEXT NOT NULL CHECK(length(instance) BETWEEN 1 AND 256),
    generation INTEGER NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740991),
    heartbeat_ms INTEGER NOT NULL CHECK(heartbeat_ms BETWEEN 0 AND 9007199254740991),
    active INTEGER NOT NULL CHECK(active IN (0,1))
) STRICT;
CREATE TABLE leases(
    domain TEXT NOT NULL, name TEXT NOT NULL CHECK(length(name)>0), owner TEXT NOT NULL,
    token INTEGER NOT NULL CHECK(token>0), expires_ms INTEGER NOT NULL CHECK(expires_ms BETWEEN 0 AND 9007199254740991),
    owner_flavor TEXT REFERENCES runtime_slots(flavor), owner_generation INTEGER,
    commit_id TEXT, commit_expires_ms INTEGER,
    CHECK((domain='thread' AND owner_flavor IS NOT NULL AND owner_generation IS NOT NULL
        AND owner_generation BETWEEN 1 AND 9007199254740991) OR
        (domain='resource' AND owner_flavor IS NULL AND owner_generation IS NULL)),
    CHECK((commit_id IS NULL AND commit_expires_ms IS NULL) OR
        (domain='resource' AND commit_id IS NOT NULL AND length(commit_id) BETWEEN 1 AND 256
        AND commit_expires_ms IS NOT NULL AND commit_expires_ms BETWEEN 1 AND 9007199254740991)),
    PRIMARY KEY(domain,name), FOREIGN KEY(domain,name,token) REFERENCES fence_high_water(domain,name,token)
) STRICT;
CREATE TABLE mutation_receipts(
    thread TEXT NOT NULL REFERENCES threads(id), request TEXT NOT NULL,
    digest TEXT NOT NULL, result INTEGER NOT NULL, PRIMARY KEY(thread,request)
) STRICT;
CREATE UNIQUE INDEX one_active_turn ON turns(thread) WHERE status='running';
CREATE UNIQUE INDEX one_admission ON turns(thread,json_extract(body,'$.clientRequestId'))
    WHERE json_type(body,'$.clientRequestId')='text';
CREATE TABLE sessions(
    thread TEXT PRIMARY KEY REFERENCES threads(id), body TEXT NOT NULL CHECK(json_valid(body))
) STRICT;
CREATE TABLE history_versions(
    thread TEXT PRIMARY KEY REFERENCES threads(id), generation TEXT NOT NULL
) STRICT;
CREATE TABLE manager_snapshot(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), body TEXT NOT NULL CHECK(json_valid(body))
) STRICT;
CREATE TABLE event_cursors(
    thread TEXT PRIMARY KEY REFERENCES threads(id), seq INTEGER NOT NULL CHECK(seq BETWEEN 0 AND 9007199254740991)
) STRICT;
CREATE TABLE hybrid_threads(thread TEXT PRIMARY KEY REFERENCES threads(id)) STRICT;
-- The only external paths are derived from a validated kind and identifier.
-- Content belongs to the candidate; no hard links to the export or user data.
CREATE TABLE blobs(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('attachments','artifacts')),
  digest TEXT NOT NULL CHECK(length(digest)=64), bytes INTEGER NOT NULL CHECK(bytes>=0),
  metadata TEXT NOT NULL CHECK(json_valid(metadata))
) STRICT;
CREATE TABLE blob_references(
  thread TEXT NOT NULL REFERENCES threads(id), id TEXT NOT NULL REFERENCES blobs(id),
  PRIMARY KEY(thread,id)
) STRICT;
CREATE TABLE snapshots(
  thread TEXT NOT NULL REFERENCES threads(id), id TEXT NOT NULL,
  manifest TEXT NOT NULL CHECK(json_valid(manifest)), PRIMARY KEY(thread,id)
) STRICT;
-- Optional, closed SQLite exports. Never treat the memory search index as the
-- canonical memory record or use the bundled index.sqlite3 as a new store.
CREATE TABLE domain_copies(
  name TEXT PRIMARY KEY, digest TEXT NOT NULL CHECK(length(digest)=64),
  bytes INTEGER NOT NULL CHECK(bytes>0), inventory TEXT NOT NULL CHECK(json_valid(inventory))
) STRICT;
-- A call id is single-use for a turn. Reusing it with a new tool name or
-- argument digest is a conflict, not permission to execute again.
CREATE TABLE operation_journal(
  thread TEXT NOT NULL, turn TEXT NOT NULL, call TEXT NOT NULL,
  tool TEXT NOT NULL, args_hash TEXT NOT NULL CHECK(length(args_hash)=64),
  status TEXT NOT NULL CHECK(status IN ('started','completed','unknown')),
  started_at TEXT NOT NULL, resolved_at TEXT, result TEXT, reason TEXT,
  PRIMARY KEY(thread,turn,call),
  FOREIGN KEY(thread,turn) REFERENCES turns(thread,id),
  CHECK ((status='started' AND resolved_at IS NULL AND result IS NULL AND reason IS NULL)
      OR (status='completed' AND resolved_at IS NOT NULL AND result IS NOT NULL AND json_valid(result) AND reason IS NULL)
      OR (status='unknown' AND resolved_at IS NOT NULL AND result IS NULL AND reason IS NOT NULL))
) STRICT;
CREATE INDEX unfinished_operations ON operation_journal(thread,turn) WHERE status='started';

-- Immutable offline Memory export. Never serve the raw documents as search results.
CREATE TABLE memory_documents(
  path TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(length(CAST(body AS BLOB)) <= 16777216 AND json_valid(body))
) STRICT;

-- The request key and descriptor file name are part of the offline inventory.
-- Tombstones must survive even when the last reference is no longer retained.
CREATE TABLE history_documents(
    path TEXT PRIMARY KEY, reference_id TEXT UNIQUE, reserved_thread TEXT UNIQUE,
    body TEXT NOT NULL CHECK(json_valid(body)),
    CHECK((reference_id IS NULL) != (reserved_thread IS NULL))
) STRICT;
