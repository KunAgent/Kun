#if defined(__APPLE__) || defined(__linux__)
#ifdef __linux__
#define _POSIX_C_SOURCE 200809L
#endif

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#ifdef __APPLE__
#include <libproc.h>
#include <sys/proc.h>
#include <sys/proc_info.h>
#ifndef SZOMB
#define SZOMB 5
#endif
#elif defined(__linux__)
#include <dirent.h>
#include "linux-proc-stat.h"
#endif

#define MAX_WAITERS 64
#define MAX_GROUPS 512
#define LINE_BUF_SIZE 8192

typedef struct {
  pid_t pid;
  uint64_t sec;
  uint64_t usec;
} KnownProc;

typedef struct {
  pid_t pid;
  pid_t ppid;
  pid_t pgid;
  uint64_t sec;
  uint64_t usec;
} ProcRow;

typedef struct {
  bool active;
  pid_t pid;
  uint64_t birth_sec;
  uint64_t birth_usec;
  int64_t owner_loss_grace_ms;
  bool track_descendants;
  bool pgid_active;
  KnownProc *known;
  size_t known_len;
  size_t known_cap;
  int64_t waiters[MAX_WAITERS];
  size_t waiter_count;
  bool has_deadline;
  int64_t deadline_ms;
  bool has_force_at;
  int64_t force_at_ms;
  bool has_term_at;
  int64_t term_at_ms;
  bool term_sent;
  char last_error[192];
} Group;

static Group g_groups[MAX_GROUPS];
static bool g_disconnected = false;
static bool g_shutdown_requested = false;
static bool g_channel_gone = false;
static int g_exit_code = 0;
static pid_t g_owner_pid = 0;
static uint64_t g_owner_sec = 0;
static uint64_t g_owner_usec = 0;
static bool g_owner_birth_readable = false;
static int g_identity_ticks = 0;
static int g_sweep_phase = 0;

static ProcRow *g_snapshot = NULL;
static size_t g_snapshot_len = 0;
static bool g_snapshot_valid = false;
#ifdef __linux__
static size_t g_snapshot_cap = 0;
#endif

static int64_t now_ms(void) {
  struct timespec ts;
  if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
  return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
}

static void clear_snapshot(void) {
  g_snapshot_valid = false;
  g_snapshot_len = 0;
}

typedef enum {
  PID_LIVE = 0,
  PID_GONE = 1,
  PID_UNREADABLE = 2
} PidState;

#ifdef __APPLE__
static PidState inspect_pid_birth(pid_t pid, uint64_t *sec, uint64_t *usec) {
  if (pid < 2) return PID_GONE;
  struct proc_bsdinfo info;
  errno = 0;
  int n = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, (int)sizeof(info));
  if (n != (int)sizeof(info)) {
    if (errno == ESRCH) return PID_GONE;
    return PID_UNREADABLE;
  }
  if (info.pbi_status == SZOMB) return PID_GONE;
  *sec = (uint64_t)info.pbi_start_tvsec;
  *usec = (uint64_t)info.pbi_start_tvusec;
  return PID_LIVE;
}

static bool pid_birth(pid_t pid, uint64_t *sec, uint64_t *usec) {
  return inspect_pid_birth(pid, sec, usec) == PID_LIVE;
}

static bool ensure_snapshot(void) {
  if (g_snapshot_valid) return true;
  /* proc_listallpids() returns a PID count (unlike proc_listpids(), which returns bytes). */
  int expected = proc_listallpids(NULL, 0);
  if (expected <= 0) return false;
  size_t count = (size_t)expected + 64;
  size_t max_count = (size_t)INT_MAX / sizeof(pid_t);
  pid_t *pids = NULL;
  int actual = 0;
  for (int attempt = 0; attempt < 3; attempt++) {
    if (count > max_count) {
      free(pids);
      return false;
    }
    pid_t *next = (pid_t *)realloc(pids, count * sizeof(pid_t));
    if (!next) {
      free(pids);
      return false;
    }
    pids = next;
    actual = proc_listallpids(pids, (int)(count * sizeof(pid_t)));
    if (actual <= 0) {
      free(pids);
      return false;
    }
    if ((size_t)actual < count) break;
    count *= 2;
  }
  size_t npids = (size_t)actual;
  ProcRow *rows = (ProcRow *)realloc(g_snapshot, (npids + 1) * sizeof(ProcRow));
  if (!rows) {
    free(pids);
    return false;
  }
  g_snapshot = rows;
  size_t out = 0;
  for (size_t i = 0; i < npids; i++) {
    pid_t pid = pids[i];
    if (pid < 2) continue;
    struct proc_bsdinfo info;
    int n = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, (int)sizeof(info));
    if (n != (int)sizeof(info) || info.pbi_status == SZOMB) continue;
    g_snapshot[out].pid = pid;
    g_snapshot[out].ppid = (pid_t)info.pbi_ppid;
    g_snapshot[out].pgid = (pid_t)info.pbi_pgid;
    g_snapshot[out].sec = (uint64_t)info.pbi_start_tvsec;
    g_snapshot[out].usec = (uint64_t)info.pbi_start_tvusec;
    out++;
  }
  free(pids);
  g_snapshot_len = out;
  g_snapshot_valid = true;
  return true;
}

static bool parse_birth_string(const char *raw, uint64_t *sec, uint64_t *usec) {
  if (!raw || strncmp(raw, "bsd:", 4) != 0) return false;
  unsigned long long s = 0, u = 0;
  if (sscanf(raw + 4, "%llu.%llu", &s, &u) != 2) return false;
  *sec = (uint64_t)s;
  *usec = (uint64_t)u;
  return true;
}

static void print_ready_message(void) {
  printf("{\"ready\":true,\"scopeOwnerPid\":%d,\"scopeOwnerBirth\":\"bsd:%llu.%llu\"}\n",
    (int)g_owner_pid, (unsigned long long)g_owner_sec, (unsigned long long)g_owner_usec);
  fflush(stdout);
}
#elif defined(__linux__)
static bool is_digits_only(const char *s) {
  if (!s || !s[0]) return false;
  for (const char *p = s; *p; p++) {
    if (*p < '0' || *p > '9') return false;
  }
  return true;
}

static PidState read_linux_proc_stat_state(pid_t pid, pid_t *ppid, pid_t *pgid, uint64_t *ticks) {
  char path[64];
  snprintf(path, sizeof(path), "/proc/%ld/stat", (long)pid);
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) {
    return (errno == ENOENT || errno == ESRCH) ? PID_GONE : PID_UNREADABLE;
  }
  char buf[4096];
  size_t total = 0;
  while (total < sizeof(buf) - 1) {
    ssize_t n = read(fd, buf + total, sizeof(buf) - 1 - total);
    if (n > 0) {
      total += (size_t)n;
    } else if (n == 0) {
      break;
    } else if (errno == EINTR) {
      continue;
    } else {
      int err = errno;
      close(fd);
      return (err == ENOENT || err == ESRCH) ? PID_GONE : PID_UNREADABLE;
    }
  }
  close(fd);
  buf[total] = '\0';
  if (parse_linux_proc_stat(buf, ppid, pgid, ticks)) return PID_LIVE;
  const char *rparen = strrchr(buf, ')');
  if (rparen && rparen[1] == ' ') {
    char st = rparen[2];
    if (st == 'Z' || st == 'X' || st == 'x') return PID_GONE;
  }
  return PID_UNREADABLE;
}

static bool read_linux_proc_stat(pid_t pid, pid_t *ppid, pid_t *pgid, uint64_t *ticks) {
  return read_linux_proc_stat_state(pid, ppid, pgid, ticks) == PID_LIVE;
}

static PidState inspect_pid_birth(pid_t pid, uint64_t *sec, uint64_t *usec) {
  if (pid < 2) return PID_GONE;
  pid_t ppid = 0, pgid = 0;
  uint64_t ticks = 0;
  PidState state = read_linux_proc_stat_state(pid, &ppid, &pgid, &ticks);
  if (state != PID_LIVE) return state;
  *sec = ticks;
  *usec = 0;
  return PID_LIVE;
}

static bool pid_birth(pid_t pid, uint64_t *sec, uint64_t *usec) {
  return inspect_pid_birth(pid, sec, usec) == PID_LIVE;
}

static bool ensure_snapshot(void) {
  if (g_snapshot_valid) return true;
  DIR *dir = opendir("/proc");
  if (!dir) return false;
  size_t out = 0;
  struct dirent *ent = NULL;
  while ((ent = readdir(dir)) != NULL) {
    if (!is_digits_only(ent->d_name)) continue;
    long pid_long = strtol(ent->d_name, NULL, 10);
    if (pid_long < 2) continue;
    pid_t pid = (pid_t)pid_long;
    pid_t ppid = 0, pgid = 0;
    uint64_t ticks = 0;
    if (!read_linux_proc_stat(pid, &ppid, &pgid, &ticks)) continue;
    if (out >= g_snapshot_cap) {
      size_t next = g_snapshot_cap ? g_snapshot_cap * 2 : 256;
      ProcRow *rows = (ProcRow *)realloc(g_snapshot, next * sizeof(ProcRow));
      if (!rows) {
        closedir(dir);
        return false;
      }
      g_snapshot = rows;
      g_snapshot_cap = next;
    }
    g_snapshot[out].pid = pid;
    g_snapshot[out].ppid = ppid;
    g_snapshot[out].pgid = pgid;
    g_snapshot[out].sec = ticks;
    g_snapshot[out].usec = 0;
    out++;
  }
  closedir(dir);
  g_snapshot_len = out;
  g_snapshot_valid = true;
  return true;
}

static bool parse_birth_string(const char *raw, uint64_t *sec, uint64_t *usec) {
  *usec = 0;
  return parse_linux_birth_ticks(raw, sec);
}

static void print_ready_message(void) {
  printf("{\"ready\":true,\"scopeOwnerPid\":%d,\"scopeOwnerBirth\":\"%llu\"}\n",
    (int)g_owner_pid, (unsigned long long)g_owner_sec);
  fflush(stdout);
}
#endif

static KnownProc *find_known(Group *g, pid_t pid) {
  for (size_t i = 0; i < g->known_len; i++) {
    if (g->known[i].pid == pid) return &g->known[i];
  }
  return NULL;
}

static void upsert_known(Group *g, pid_t pid, uint64_t sec, uint64_t usec) {
  KnownProc *existing = find_known(g, pid);
  if (existing) {
    existing->sec = sec;
    existing->usec = usec;
    return;
  }
  if (g->known_len >= g->known_cap) {
    size_t next = g->known_cap ? g->known_cap * 2 : 16;
    KnownProc *grown = (KnownProc *)realloc(g->known, next * sizeof(KnownProc));
    if (!grown) return;
    g->known = grown;
    g->known_cap = next;
  }
  g->known[g->known_len++] = (KnownProc){ .pid = pid, .sec = sec, .usec = usec };
}

static bool pid_in_list(const pid_t *arr, size_t len, pid_t target) {
  for (size_t i = 0; i < len; i++) {
    if (arr[i] == target) return true;
  }
  return false;
}

static int collect_members(Group *g, pid_t **out_live, size_t *out_len) {
  *out_live = NULL;
  *out_len = 0;
  if (!ensure_snapshot()) {
    snprintf(g->last_error, sizeof(g->last_error), "Could not verify owned process group: process listing failed");
    return -1;
  }
  size_t cap = g_snapshot_len > 16 ? g_snapshot_len : 16;
  pid_t *live = (pid_t *)malloc(cap * sizeof(pid_t));
  pid_t *pgids = (pid_t *)malloc((cap + 1) * sizeof(pid_t));
  if (!live || !pgids) {
    free(live);
    free(pgids);
    snprintf(g->last_error, sizeof(g->last_error), "Out of memory collecting owned group");
    return -1;
  }
  if (g->pgid_active) {
    bool has_pgid_member = false;
    for (size_t i = 0; i < g_snapshot_len; i++) {
      const ProcRow *r = &g_snapshot[i];
      if (r->pid == g->pid && (r->sec != g->birth_sec || r->usec != g->birth_usec)) {
        /* Leader PID was recycled: retire pgid matching so unrelated processes
           are never killed while verified known descendants can still be reaped. */
        g->pgid_active = false;
        break;
      }
      if (r->pgid == g->pid) has_pgid_member = true;
    }
    if (!has_pgid_member) g->pgid_active = false;
  }
  size_t live_len = 0;
  size_t pgid_len = 0;
  if (g->pgid_active) {
    pgids[pgid_len++] = g->pid;
  }

  for (size_t i = 0; i < g_snapshot_len; i++) {
    const ProcRow *r = &g_snapshot[i];
    KnownProc *k = find_known(g, r->pid);
    if (!k || k->sec != r->sec || k->usec != r->usec) continue;
    live[live_len++] = r->pid;
    if (g->track_descendants && !pid_in_list(pgids, pgid_len, r->pgid)) {
      pgids[pgid_len++] = r->pgid;
    }
  }

  bool added = true;
  while (added) {
    added = false;
    for (size_t i = 0; i < g_snapshot_len; i++) {
      const ProcRow *r = &g_snapshot[i];
      if (pid_in_list(live, live_len, r->pid)) continue;
      bool by_pgid = pid_in_list(pgids, pgid_len, r->pgid);
      bool by_ppid = g->track_descendants && pid_in_list(live, live_len, r->ppid);
      if (!by_pgid && !by_ppid) continue;
      if (r->pid == g->pid && (r->sec != g->birth_sec || r->usec != g->birth_usec)) {
        g->pgid_active = false;
        continue;
      }
      live[live_len++] = r->pid;
      upsert_known(g, r->pid, r->sec, r->usec);
      if (g->track_descendants && !pid_in_list(pgids, pgid_len, r->pgid)) {
        pgids[pgid_len++] = r->pgid;
      }
      added = true;
    }
  }

  free(pgids);
  *out_live = live;
  *out_len = live_len;
  return 0;
}

static bool signal_group(Group *g, int sig) {
  pid_t *live = NULL;
  size_t live_len = 0;
  if (collect_members(g, &live, &live_len) != 0) return false;
  if (live_len == 0) {
    free(live);
    return true;
  }
  if (g->pgid_active && kill(-g->pid, sig) != 0 && errno != ESRCH) {
    int err = errno;
    free(live);
    snprintf(g->last_error, sizeof(g->last_error), "killpg failed: %s", strerror(err));
    return false;
  }
  if (g->track_descendants || !g->pgid_active) {
    for (size_t i = 0; i < live_len; i++) {
      pid_t pid = live[i];
      KnownProc *k = find_known(g, pid);
      uint64_t sec = 0, usec = 0;
      if (!k || !pid_birth(pid, &sec, &usec) || sec != k->sec || usec != k->usec) continue;
      if (kill(pid, sig) != 0 && errno != ESRCH) {
        int err = errno;
        free(live);
        snprintf(g->last_error, sizeof(g->last_error), "kill failed: %s", strerror(err));
        return false;
      }
    }
  }
  free(live);
  return true;
}

static void send_reply(int64_t id, const char *err) {
  if (g_channel_gone || id <= 0) return;
  if (err && err[0]) {
    printf("{\"id\":%lld,\"error\":\"", (long long)id);
    for (const char *p = err; *p; p++) {
      if (*p == '"' || *p == '\\') putchar('\\');
      if ((unsigned char)*p >= 0x20) putchar(*p);
    }
    printf("\"}\n");
  } else {
    printf("{\"id\":%lld}\n", (long long)id);
  }
  fflush(stdout);
}

static void free_group(Group *g) {
  free(g->known);
  memset(g, 0, sizeof(*g));
}

static void finish_group(Group *g, const char *err) {
  for (size_t i = 0; i < g->waiter_count; i++) {
    send_reply(g->waiters[i], err);
  }
  g->waiter_count = 0;
  if (!err || !err[0]) {
    pid_t gone_pid = g->pid;
    free_group(g);
    if (!g_channel_gone) {
      printf("{\"gone\":%d}\n", (int)gone_pid);
      fflush(stdout);
    }
  }
}

static Group *find_group(pid_t pid) {
  for (size_t i = 0; i < MAX_GROUPS; i++) {
    if (g_groups[i].active && g_groups[i].pid == pid) return &g_groups[i];
  }
  return NULL;
}

static size_t active_group_count(void) {
  size_t n = 0;
  for (size_t i = 0; i < MAX_GROUPS; i++) {
    if (g_groups[i].active) n++;
  }
  return n;
}

static void begin_stop(Group *g, int64_t grace_ms, int64_t timeout_ms, int64_t id) {
  if (!g_disconnected && g->waiter_count == 0) {
    g->has_deadline = false;
    g->has_force_at = false;
    g->last_error[0] = '\0';
  }
  if (id > 0 && g->waiter_count < MAX_WAITERS) {
    g->waiters[g->waiter_count++] = id;
  }
  int64_t t = now_ms();
  int64_t dl = t + timeout_ms;
  int64_t fa = t + grace_ms;
  g->deadline_ms = g->has_deadline ? (dl < g->deadline_ms ? dl : g->deadline_ms) : dl;
  g->has_deadline = true;
  g->force_at_ms = g->has_force_at ? (fa < g->force_at_ms ? fa : g->force_at_ms) : fa;
  g->has_force_at = true;
  g->term_at_ms = t;
  g->has_term_at = true;
  g->term_sent = false;
  if (signal_group(g, grace_ms > 0 ? SIGTERM : SIGKILL)) {
    g->term_sent = true;
  }
}

static bool owner_dead(void) {
  int kill_rc = kill(g_owner_pid, 0);
  int kill_err = kill_rc == 0 ? 0 : errno;
  if (kill_rc != 0 && kill_err == ESRCH) return true;
  g_identity_ticks++;
  if (kill_rc == 0 && g_identity_ticks < 50) return false;
  if (kill_rc != 0 && kill_err == EPERM && g_identity_ticks < 10) return false;
  g_identity_ticks = 0;
  uint64_t sec = 0, usec = 0;
  PidState state = inspect_pid_birth(g_owner_pid, &sec, &usec);
  if (state == PID_GONE) return true;
  if (state == PID_LIVE) {
    g_owner_birth_readable = true;
    return sec != g_owner_sec || usec != g_owner_usec;
  }
  /* PID became unreadable after previously verifying owner birth (e.g. recycled by another UID). */
  return kill_rc != 0 && kill_err == EPERM && g_owner_birth_readable;
}

static void owner_lost(void) {
  if (g_disconnected) return;
  g_disconnected = true;
  int64_t t = now_ms();
  for (size_t i = 0; i < MAX_GROUPS; i++) {
    Group *g = &g_groups[i];
    if (!g->active) continue;
    int64_t grace = g->owner_loss_grace_ms;
    g->term_at_ms = t + (grace > 5000 ? grace - 5000 : 0);
    g->has_term_at = true;
    g->force_at_ms = t + (grace > 1000 ? grace - 1000 : 0);
    g->has_force_at = true;
    g->deadline_ms = t + grace;
    g->has_deadline = true;
  }
}

static bool extract_int64(const char *json, const char *key, int64_t *out) {
  char pat[64];
  snprintf(pat, sizeof(pat), "\"%s\":", key);
  const char *p = strstr(json, pat);
  if (!p) return false;
  p += strlen(pat);
  while (*p == ' ' || *p == '\t') p++;
  if (*p != '-' && (*p < '0' || *p > '9')) return false;
  char *end = NULL;
  long long v = strtoll(p, &end, 10);
  if (end == p) return false;
  *out = (int64_t)v;
  return true;
}

static bool extract_bool(const char *json, const char *key, bool fallback) {
  char pat[64];
  snprintf(pat, sizeof(pat), "\"%s\":", key);
  const char *p = strstr(json, pat);
  if (!p) return fallback;
  p += strlen(pat);
  while (*p == ' ' || *p == '\t') p++;
  if (strncmp(p, "true", 4) == 0) return true;
  if (strncmp(p, "false", 5) == 0) return false;
  return fallback;
}

static void handle_line(const char *line) {
  clear_snapshot();
  int64_t id = 0;
  extract_int64(line, "id", &id);
  if (strstr(line, "\"type\":\"register\"")) {
    if (g_disconnected || g_shutdown_requested) {
      send_reply(id, "Owner is stopping");
      return;
    }
    int64_t pid_val = 0, grace = 20000;
    extract_int64(line, "pid", &pid_val);
    extract_int64(line, "ownerLossGraceMs", &grace);
    bool track = extract_bool(line, "trackDescendants", true);
    uint64_t sec = 0, usec = 0;
    if (pid_val < 2 || !pid_birth((pid_t)pid_val, &sec, &usec)) {
      send_reply(id, "Could not establish owned process identity");
      return;
    }
    Group *g = find_group((pid_t)pid_val);
    if (!g) {
      for (size_t i = 0; i < MAX_GROUPS; i++) {
        if (!g_groups[i].active) { g = &g_groups[i]; break; }
      }
    }
    if (!g) {
      send_reply(id, "Owned process group table is full");
      return;
    }
    free_group(g);
    g->active = true;
    g->pid = (pid_t)pid_val;
    g->birth_sec = sec;
    g->birth_usec = usec;
    g->owner_loss_grace_ms = grace;
    g->track_descendants = track;
    g->pgid_active = true;
    upsert_known(g, g->pid, sec, usec);
    send_reply(id, NULL);
  } else if (strstr(line, "\"type\":\"stop\"")) {
    int64_t pid_val = 0, grace = 0, timeout = 5000;
    extract_int64(line, "pid", &pid_val);
    extract_int64(line, "graceMs", &grace);
    extract_int64(line, "timeoutMs", &timeout);
    Group *g = find_group((pid_t)pid_val);
    if (!g) {
      send_reply(id, NULL);
      return;
    }
    begin_stop(g, grace, timeout, id);
  } else if (strstr(line, "\"type\":\"shutdown\"")) {
    int64_t grace = 0, timeout = 5000;
    extract_int64(line, "graceMs", &grace);
    extract_int64(line, "timeoutMs", &timeout);
    g_shutdown_requested = true;
    for (size_t i = 0; i < MAX_GROUPS; i++) {
      if (g_groups[i].active) begin_stop(&g_groups[i], grace, timeout, 0);
    }
    send_reply(id, NULL);
  }
}

static bool tick(void) {
  clear_snapshot();
  if (!g_disconnected && owner_dead()) owner_lost();
  if (g_shutdown_requested && active_group_count() == 0) return false;
  if (g_channel_gone && active_group_count() == 0) return false;
  g_sweep_phase++;
  if (g_sweep_phase < 5 && !g_disconnected && !g_shutdown_requested) return true;
  g_sweep_phase = 0;
  int64_t t = now_ms();
  for (size_t i = 0; i < MAX_GROUPS; i++) {
    Group *g = &g_groups[i];
    if (!g->active) continue;
    pid_t *live = NULL;
    size_t live_len = 0;
    if (collect_members(g, &live, &live_len) != 0) {
      if (g->has_deadline && t >= g->deadline_ms) {
        finish_group(g, g->last_error[0] ? g->last_error : "Owned process group inspection failed");
        if (g_disconnected) g_exit_code = 1;
      }
      continue;
    }
    free(live);
    if (live_len == 0) {
      finish_group(g, NULL);
      continue;
    }
    g->last_error[0] = '\0';
    if (g->has_force_at && t >= g->force_at_ms) {
      signal_group(g, SIGKILL);
    } else if (g->has_term_at && t >= g->term_at_ms && !g->term_sent) {
      if (signal_group(g, SIGTERM)) g->term_sent = true;
    }
    if (g->has_deadline && t >= g->deadline_ms) {
      finish_group(g, g->last_error[0] ? g->last_error : "Owned process group did not exit before deadline");
      if (g_disconnected) g_exit_code = 1;
    }
  }
  size_t remaining = active_group_count();
  if (g_disconnected || g_shutdown_requested) {
    bool all_expired = true;
    for (size_t i = 0; i < MAX_GROUPS; i++) {
      if (g_groups[i].active && (!g_groups[i].has_deadline || t < g_groups[i].deadline_ms)) {
        all_expired = false;
        break;
      }
    }
    if (all_expired) {
      if (remaining > 0) g_exit_code = 1;
      return false;
    }
  }
  if (g_shutdown_requested && remaining == 0) return false;
  if (g_channel_gone && remaining == 0) return false;
  return true;
}

int main(void) {
  signal(SIGPIPE, SIG_IGN);
  const char *env_pid = getenv("KUN_PROCESS_STACK_OWNER_PID");
  g_owner_pid = (env_pid && env_pid[0]) ? (pid_t)strtol(env_pid, NULL, 10) : getppid();
  if (g_owner_pid < 2) return 1;
  const char *env_birth = getenv("KUN_PROCESS_STACK_OWNER_BIRTH");
  if (!parse_birth_string(env_birth, &g_owner_sec, &g_owner_usec)) {
    if (!pid_birth(g_owner_pid, &g_owner_sec, &g_owner_usec)) return 1;
    g_owner_birth_readable = true;
  } else {
    uint64_t probe_sec = 0, probe_usec = 0;
    if (inspect_pid_birth(g_owner_pid, &probe_sec, &probe_usec) == PID_LIVE) {
      g_owner_birth_readable = true;
    }
  }

  int flags = fcntl(STDIN_FILENO, F_GETFL, 0);
  if (flags >= 0) fcntl(STDIN_FILENO, F_SETFL, flags | O_NONBLOCK);
  print_ready_message();

  char buf[LINE_BUF_SIZE];
  size_t len = 0;
  int64_t next_tick = now_ms() + 100;

  while (true) {
    int64_t t = now_ms();
    int timeout = (int)(next_tick > t ? next_tick - t : 0);
    struct pollfd pfd = { .fd = STDIN_FILENO, .events = POLLIN, .revents = 0 };
    int rc = g_channel_gone ? poll(NULL, 0, timeout > 0 ? timeout : 100) : poll(&pfd, 1, timeout);
    if (!g_channel_gone && rc > 0 && (pfd.revents & (POLLIN | POLLHUP | POLLERR))) {
      while (true) {
        if (len >= sizeof(buf) - 1) len = 0;
        ssize_t n = read(STDIN_FILENO, buf + len, sizeof(buf) - 1 - len);
        if (n > 0) {
          len += (size_t)n;
          buf[len] = '\0';
          char *start = buf;
          char *nl = NULL;
          while ((nl = strchr(start, '\n')) != NULL) {
            *nl = '\0';
            if (nl > start) handle_line(start);
            start = nl + 1;
          }
          size_t rem = strlen(start);
          if (rem > 0 && start != buf) memmove(buf, start, rem);
          len = rem;
        } else if (n == 0) {
          g_channel_gone = true;
          if (!tick()) goto done;
          break;
        } else {
          if (errno == EAGAIN || errno == EWOULDBLOCK) break;
          g_channel_gone = true;
          if (!tick()) goto done;
          break;
        }
      }
    }
    t = now_ms();
    if (t >= next_tick) {
      next_tick = t + 100;
      if (!tick()) break;
    }
  }

done:
  for (size_t i = 0; i < MAX_GROUPS; i++) {
    if (g_groups[i].active) free_group(&g_groups[i]);
  }
  free(g_snapshot);
  return g_exit_code;
}
#else
int main(void) { return 1; }
#endif
