/* This repository's (not from the game's own tests): the C rules played through seeded random games, one line a
 * position (the deal's outcomes, then every position's legal moves, key, search key, values, move ordering and
 * repetition count), every move taken back once to check undo. The Lua port's rules must print the same lines
 * (examples/tramontane/tests/rules.mjs runs both and compares them).
 *
 *   tramontane_trace [games] [perft depth]
 *
 * With a perft depth: after the lines, the leaves of a move tree that deep from a fixed dealt position, and the time
 * it took ("perft <depth> <leaves> <ms>"), for the two builds' speed side by side. */
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#include "rules.h"

static uint32_t lcg = 12345;
static uint32_t rnd(void) {
  lcg = lcg * 1664525u + 1013904223u;
  return lcg >> 8;
}

static uint64_t perft(tm_state *s, int depth) {
  if (depth == 0 || tm_terminal(s)) return 1;
  tm_move mv[TM_MAX_MOVES];
  int n = tm_moves(s, mv, TM_MAX_MOVES);
  uint64_t c = 0;
  for (int i = 0; i < n; i++) {
    tm_apply(s, mv[i]);
    c += perft(s, depth - 1);
    tm_undo(s, mv[i]);
  }
  return c;
}

int main(int argc, char **argv) {
  int games = argc > 1 ? atoi(argv[1]) : 300, depth = argc > 2 ? atoi(argv[2]) : 0;
  const bk_game *g = tramontane_bk_game();
  for (int game = 0; game < games; game++) {
    tm_state s;
    tm_init(&s);
    while (tm_dealing(&s)) {
      bk_move out[64];
      uint32_t w[64];
      int k = g->outcomes(&s, out, w, 64, NULL);
      printf("d %d %" PRIx64 "\n", k, g->hash(&s, NULL));
      tm_apply(&s, out[rnd() % (uint32_t)k]);
    }
    while (!tm_terminal(&s)) {
      tm_move mv[TM_MAX_MOVES];
      int n = tm_moves(&s, mv, TM_MAX_MOVES);
      uint64_t mh = 0;
      float pr = 0;
      for (int i = 0; i < n; i++) mh = mh * 1000003u + mv[i], pr += tm_priority(&s, mv[i]) * (float)(i + 1);
      float sc[2];
      tm_evaluate(&s, sc);
      printf("%d %d %" PRIx64 " %" PRIx64 " %" PRIx64 " %.1f %.1f %.1f %d %d\n", s.ply, n, mh, s.key, g->hash(&s, NULL), (double)sc[0], (double)sc[1],
             (double)pr, s.reps, s.irrev);
      tm_move m = mv[rnd() % (uint32_t)n];
      tm_state b = s;
      tm_apply(&s, m);
      tm_state u = s;
      tm_undo(&u, m);
      if (u.key != b.key || u.reps != b.reps || u.irrev != b.irrev) printf("UNDO MISMATCH\n");
    }
    float sc[2];
    tm_evaluate(&s, sc);
    printf("end %d %d %d %.1f %.1f\n", s.result, tm_end_reason(&s), s.ply, (double)sc[0], (double)sc[1]);
  }
  if (depth > 0) {
    tm_state s;
    tm_init_dealt(&s, 0, 13, 2, 3, 4);
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    uint64_t leaves = perft(&s, depth);
    clock_gettime(CLOCK_MONOTONIC, &t1);
    printf("perft %d %" PRIu64 " %.1f\n", depth, leaves, (double)(t1.tv_sec - t0.tv_sec) * 1e3 + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-6);
  }
  return 0;
}
