#ifndef KUN_LINUX_PROC_STAT_H
#define KUN_LINUX_PROC_STAT_H

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>

static inline bool is_proc_space(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r';
}

/*
 * Parses /proc/<pid>/stat after the final ')' (comm may contain spaces and ')').
 * Field indices after ") ":
 *   0 = state (reject Z/X/x dead or zombie processes)
 *   1 = ppid
 *   2 = pgrp (pgid)
 *  19 = starttime (clock ticks since boot; matches JS guard identity())
 */
static inline bool parse_linux_proc_stat(
  const char *stat_buf,
  pid_t *out_ppid,
  pid_t *out_pgid,
  uint64_t *out_start_ticks
) {
  if (!stat_buf || !out_ppid || !out_pgid || !out_start_ticks) return false;
  const char *rparen = strrchr(stat_buf, ')');
  if (!rparen || rparen[1] != ' ') return false;
  const char *p = rparen + 2;
  if (*p == '\0' || is_proc_space(*p)) return false;
  char state = *p;
  if (state == 'Z' || state == 'X' || state == 'x') return false;
  p++;
  if (!is_proc_space(*p)) return false;

  long long ppid_val = 0;
  long long pgid_val = 0;
  unsigned long long ticks_val = 0;

  for (int field = 1; field <= 19; field++) {
    while (*p == ' ' || *p == '\t') p++;
    if (*p == '\0' || *p == '\n' || *p == '\r') return false;
    char *end = NULL;
    if (field == 19) {
      if (*p < '0' || *p > '9') return false;
      ticks_val = strtoull(p, &end, 10);
    } else if (field == 1 || field == 2) {
      if (*p != '-' && (*p < '0' || *p > '9')) return false;
      long long v = strtoll(p, &end, 10);
      if (field == 1) ppid_val = v;
      else pgid_val = v;
    } else {
      end = (char *)p;
      while (*end != '\0' && !is_proc_space(*end)) end++;
    }
    if (end == p || (*end != '\0' && !is_proc_space(*end))) return false;
    p = end;
  }

  *out_ppid = (pid_t)ppid_val;
  *out_pgid = (pid_t)pgid_val;
  *out_start_ticks = (uint64_t)ticks_val;
  return true;
}

static inline bool parse_linux_birth_ticks(const char *raw, uint64_t *out_ticks) {
  if (!raw || !out_ticks || raw[0] < '0' || raw[0] > '9') return false;
  char *end = NULL;
  unsigned long long v = strtoull(raw, &end, 10);
  if (end == raw || *end != '\0') return false;
  *out_ticks = (uint64_t)v;
  return true;
}

#endif
