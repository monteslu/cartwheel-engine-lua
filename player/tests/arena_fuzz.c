/* The arena under a random load: blocks of every size taken, resized and
 * freed in random order through the lua_Alloc entry, each filled with a
 * pattern of its own and checked before it is resized or freed. Two blocks
 * handed the same bytes, a block moved without its contents, or a block not
 * on a 16-byte boundary fails the run. Built with a 1 MB arena, so the load
 * also outgrows it into pieces of the C heap. scripts/test-arena.sh runs it
 * (and a build with a deliberate fault, which must fail). */
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"

#include "cwl.h"

void cw_log(cw_log_level level, const char *fmt, ...) { /* the engine's log, for the arena's one warning */
  (void)level;
  va_list ap;
  va_start(ap, fmt);
  vfprintf(stderr, fmt, ap);
  va_end(ap);
  fputc('\n', stderr);
}

#define LIVE 3000
static struct { unsigned char *p; size_t n; uint32_t id; } live[LIVE];
static uint64_t rng = 0x9E3779B97F4A7C15ull;
static uint32_t rnd(void) {
  rng ^= rng << 13, rng ^= rng >> 7, rng ^= rng << 17;
  return (uint32_t)(rng >> 16);
}
static size_t pick_size(void) {
  uint32_t k = rnd() % 100;
  if (k < 70) return 1 + rnd() % 200;       /* most Lua objects */
  if (k < 92) return 1 + rnd() % 2048;      /* either side of the small/large line */
  if (k < 99) return 1 + rnd() % 60000;
  return 1 + rnd() % 400000;
}
static void fill(unsigned char *p, size_t n, uint32_t id, size_t from) {
  for (size_t i = from; i < n; i++) p[i] = (unsigned char)(id * 31u + i * 7u);
}
static int check(const unsigned char *p, size_t n, uint32_t id, const char *when, long op) {
  for (size_t i = 0; i < n; i++)
    if (p[i] != (unsigned char)(id * 31u + i * 7u)) {
      printf("FAIL arena: block %u (%zu bytes) is damaged at byte %zu, %s, operation %ld\n", id, n, i, when, op);
      return 0;
    }
  return 1;
}

int main(int argc, char **argv) {
  long ops = argc > 1 ? atol(argv[1]) : 2000000;
  uint32_t next_id = 1;
  for (long op = 0; op < ops; op++) {
    int s = (int)(rnd() % LIVE);
    uint32_t what = rnd() % 10;
    if (!live[s].p) {
      size_t n = pick_size();
      unsigned char *p = cwl_arena_alloc(NULL, NULL, rnd() % 9, n);
      if (!p) { printf("FAIL arena: no memory for %zu bytes, operation %ld\n", n, op); return 1; }
      if ((uintptr_t)p & 15) { printf("FAIL arena: %p is not on a 16-byte boundary\n", (void *)p); return 1; }
      live[s].p = p, live[s].n = n, live[s].id = next_id++;
      fill(p, n, live[s].id, 0);
    } else if (what < 4) { /* resize */
      if (!check(live[s].p, live[s].n, live[s].id, "before a resize", op)) return 1;
      size_t n = pick_size(), keep = n < live[s].n ? n : live[s].n;
      unsigned char *p = cwl_arena_alloc(NULL, live[s].p, live[s].n, n);
      if (!p) { printf("FAIL arena: no memory to resize to %zu bytes\n", n); return 1; }
      if ((uintptr_t)p & 15) { printf("FAIL arena: %p is not on a 16-byte boundary\n", (void *)p); return 1; }
      if (!check(p, keep, live[s].id, "after a resize (the contents did not come along)", op)) return 1;
      fill(p, n, live[s].id, keep);
      live[s].p = p, live[s].n = n;
    } else { /* free */
      if (!check(live[s].p, live[s].n, live[s].id, "before its free", op)) return 1;
      cwl_arena_alloc(NULL, live[s].p, live[s].n, 0);
      live[s].p = NULL;
    }
  }
  size_t bytes = 0;
  for (int s = 0; s < LIVE; s++)
    if (live[s].p) {
      if (!check(live[s].p, live[s].n, live[s].id, "at the end", ops)) return 1;
      bytes += (live[s].n + 15) & ~(size_t)15;
      cwl_arena_alloc(NULL, live[s].p, live[s].n, 0);
    }
  cwl_arena_measure();
  if (cwl_arena.used != 0) { printf("FAIL arena: %zu bytes still counted as in use after every block was freed\n", cwl_arena.used); return 1; }
  printf("ok   arena: %ld operations, %u blocks, peak %zu bytes in use, %u pieces beyond the %u byte region, nothing damaged, all freed\n", ops, next_id - 1,
         cwl_arena.peak, cwl_arena.overflow, cwl_arena.size);
  (void)bytes;
  return 0;
}
