/* Tramontane rules tests: perft with undo round trips, every wind's arrows for both fleets, the passing of winds, both
 * ways to win, the pass, the repetition draw, the deal, random games, seeded CPU games and (argument: games per pair)
 * the CPU level ladder. Each rule has a control that must come out the other way. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "boardkit/bk_match.h"
#include "cartwheel/search.h"
#include "rules.h"

static int fails = 0;
#define CHECK(cond, ...)                                                                                       \
  do {                                                                                                         \
    if (!(cond)) {                                                                                             \
      fails++;                                                                                                 \
      fprintf(stderr, "FAIL %s:%d: ", __FILE__, __LINE__);                                                     \
      fprintf(stderr, __VA_ARGS__);                                                                            \
      fprintf(stderr, "\n");                                                                                   \
    }                                                                                                          \
  } while (0)
#define CONTROL(cond, what)                                                                                    \
  do {                                                                                                         \
    if (cond) printf("CONTROL %s: caught\n", what);                                                            \
    else {                                                                                                     \
      fails++;                                                                                                 \
      fprintf(stderr, "FAIL control: %s\n", what);                                                             \
    }                                                                                                          \
  } while (0)

static int SQ(int x, int y) { return y * TM_N + x; }

static uint64_t perft(tm_state *s, int depth) {
  if (depth == 0 || tm_terminal(s)) return 1;
  tm_move m[TM_MAX_MOVES];
  int n = tm_moves(s, m, TM_MAX_MOVES);
  uint64_t t = 0;
  for (int i = 0; i < n; i++) {
    tm_state before = *s;
    tm_apply(s, m[i]);
    t += perft(s, depth - 1);
    tm_undo(s, m[i]);
    if (memcmp(&before, s, sizeof before) != 0) {
      fails++;
      fprintf(stderr, "FAIL undo did not restore the state (%s)\n", tm_wind_def(tm_move_card(m[i]))->name);
      return 0;
    }
  }
  return t;
}

static bool has_move(const tm_state *s, int card, int from, int to) {
  tm_move m[TM_MAX_MOVES];
  int n = tm_moves(s, m, TM_MAX_MOVES);
  for (int i = 0; i < n; i++)
    if (tm_move_kind(m[i]) == TM_MOVE_SAIL && tm_move_card(m[i]) == card && tm_move_from(m[i]) == from && tm_move_to(m[i]) == to) return true;
  return false;
}
static tm_move find_move(const tm_state *s, int card, int from, int to) {
  tm_move m[TM_MAX_MOVES];
  int n = tm_moves(s, m, TM_MAX_MOVES);
  for (int i = 0; i < n; i++)
    if (tm_move_kind(m[i]) == TM_MOVE_SAIL && tm_move_card(m[i]) == card && tm_move_from(m[i]) == from && tm_move_to(m[i]) == to) return m[i];
  CW_FATAL("test: no move %d %d->%d", card, from, to);
  return 0;
}

static void test_perft(void) {
  tm_state s;
  tm_init_dealt(&s, 0, 1, 2, 3, 4); /* Squall waits: its pennant is Crimson's, so Crimson starts */
  CHECK(s.to_move == 0, "the waiting wind's pennant picks who starts");
  uint64_t p1 = perft(&s, 1), p2 = perft(&s, 2), p3 = perft(&s, 3), p4 = perft(&s, 4);
  printf("perft 1..4 = %llu %llu %llu %llu\n", (unsigned long long)p1, (unsigned long long)p2, (unsigned long long)p3, (unsigned long long)p4);
  /* Tramontane (0,2),(0,-1) from the home row: only the two forward; Sirocco: (+-2,1) for 3 ships each side... */
  CHECK(p1 == 5 + 6, "perft 1 = %llu", (unsigned long long)p1);
}

/* every wind, a lone Crimson ship in the middle: exactly its arrows; a Cobalt ship there: the arrows turned round */
static void test_winds(void) {
  int bad = 0, mirror_same = 0;
  for (int c = 0; c < TM_CARDS; c++) {
    const tm_wind *w = tm_wind_def(c);
    for (int side = 0; side < 2; side++) {
      tm_state s;
      int other = (c + 1) % TM_CARDS;
      tm_init_dealt(&s, c, other, c == 2 ? 3 : 2, c == 5 ? 6 : 5, c == 9 ? 10 : 9);
      /* the hand of the side under test gets wind c */
      s.hand[side][0] = (uint8_t)c;
      s.hand[side][1] = (uint8_t)other;
      int a = (c + 3) % TM_CARDS, b = (c + 4) % TM_CARDS;
      s.hand[side ^ 1][0] = (uint8_t)a, s.hand[side ^ 1][1] = (uint8_t)b, s.side = (uint8_t)((c + 5) % TM_CARDS);
      tm_clear(&s);
      tm_put(&s, SQ(2, 2), side ? TM_FLAG1 : TM_FLAG0);
      tm_put(&s, SQ(0, side ? 0 : 4), side ? TM_FLAG0 : TM_FLAG1);
      s.to_move = (uint8_t)side;
      tm_refresh(&s);
      for (int k = 0; k < w->n; k++) {
        int dx = w->d[k][0], dy = w->d[k][1];
        int to = side ? SQ(2 - dx, 2 - dy) : SQ(2 + dx, 2 + dy);
        if (!has_move(&s, c, SQ(2, 2), to)) bad++;
        /* the arrow not turned round, for Cobalt, is not a move (unless the wind holds the opposite arrow too) */
        bool sym = false;
        for (int q = 0; q < w->n; q++) sym = sym || (w->d[q][0] == -dx && w->d[q][1] == -dy);
        if (side && !sym && has_move(&s, c, SQ(2, 2), SQ(2 + dx, 2 + dy))) mirror_same++;
      }
    }
  }
  CHECK(bad == 0, "%d arrows missing", bad);
  CONTROL(mirror_same == 0, "Cobalt's winds are turned round: an unturned arrow is never a move");
  /* sixteen distinct winds */
  int same = 0;
  for (int a = 0; a < TM_CARDS; a++)
    for (int b = a + 1; b < TM_CARDS; b++) {
      const tm_wind *x = tm_wind_def(a), *y = tm_wind_def(b);
      if (x->n != y->n) continue;
      int hit = 0;
      for (int i = 0; i < x->n; i++)
        for (int j = 0; j < y->n; j++) hit += x->d[i][0] == y->d[j][0] && x->d[i][1] == y->d[j][1];
      same += hit == x->n;
    }
  CHECK(same == 0, "%d pairs of winds are the same", same);
  int pen[2] = { 0, 0 };
  for (int c = 0; c < TM_CARDS; c++) pen[tm_wind_def(c)->pennant]++;
  CHECK(pen[0] == 8 && pen[1] == 8, "pennants split %d / %d", pen[0], pen[1]);
}

static void test_passing(void) {
  tm_state s;
  tm_init_dealt(&s, 0, 13, 2, 3, 4);
  CHECK(s.to_move == 0, "Crimson starts");
  tm_apply(&s, find_move(&s, 13, SQ(1, 0), SQ(1, 1))); /* Zephyr forward */
  CHECK(s.side == 13 && s.hand[0][0] == 0 && s.hand[0][1] == 4, "Zephyr waits, Squall joined Crimson's hand (side %d, hand %d %d)", s.side, s.hand[0][0], s.hand[0][1]);
  CHECK(s.to_move == 1, "Cobalt to move");
  /* Cobalt uses Levant; then Zephyr is Cobalt's */
  tm_move m[TM_MAX_MOVES];
  int n = tm_moves(&s, m, TM_MAX_MOVES), k = -1;
  for (int i = 0; i < n && k < 0; i++)
    if (tm_move_card(m[i]) == 2) k = i;
  CHECK(k >= 0, "Cobalt can use Levant");
  tm_apply(&s, m[k]);
  CHECK(s.hand[1][0] == 3 && s.hand[1][1] == 13 && s.side == 2, "the wind Crimson used is Cobalt's next (hand %d %d)", s.hand[1][0], s.hand[1][1]);
  CONTROL(!(s.hand[0][0] == 13 || s.hand[0][1] == 13), "a used wind does not come back to the fleet that used it");
}

static void test_wins(void) {
  tm_state s;
  tm_init_dealt(&s, 0, 13, 2, 3, 4);
  tm_clear(&s);
  tm_put(&s, SQ(2, 2), TM_FLAG0);
  tm_put(&s, SQ(2, 3), TM_FLAG1);
  tm_put(&s, SQ(0, 4), TM_CUTTER1);
  tm_refresh(&s);
  tm_apply(&s, find_move(&s, 13, SQ(2, 2), SQ(2, 3)));
  CHECK(s.result == TM_WIN0 && tm_end_reason(&s) == 1, "sinking the flagship wins (result %d)", s.result);
  /* the harbour: Crimson's flagship two below Cobalt's harbour, Tramontane takes it there */
  tm_init_dealt(&s, 0, 13, 2, 3, 4);
  tm_clear(&s);
  tm_put(&s, SQ(2, 2), TM_FLAG0);
  tm_put(&s, SQ(3, 2), TM_CUTTER0);
  tm_put(&s, SQ(0, 4), TM_FLAG1);
  tm_refresh(&s);
  tm_state t = s;
  tm_apply(&s, find_move(&s, 0, SQ(2, 2), SQ(2, 4)));
  CHECK(s.result == TM_WIN0 && tm_end_reason(&s) == 2, "the flagship in the other harbour wins (result %d)", s.result);
  /* control: a cutter on the harbour does not win */
  tm_clear(&t);
  tm_put(&t, SQ(2, 2), TM_CUTTER0);
  tm_put(&t, SQ(4, 0), TM_FLAG0);
  tm_put(&t, SQ(0, 4), TM_FLAG1);
  tm_refresh(&t);
  tm_apply(&t, find_move(&t, 0, SQ(2, 2), SQ(2, 4)));
  CONTROL(t.result == TM_ONGOING, "a cutter in the harbour does not win");
  /* a cutter sinking a cutter: the game goes on, one ship fewer */
  tm_init_dealt(&s, 0, 13, 2, 3, 4);
  tm_clear(&s);
  tm_put(&s, SQ(2, 0), TM_FLAG0);
  tm_put(&s, SQ(1, 2), TM_CUTTER0);
  tm_put(&s, SQ(1, 3), TM_CUTTER1);
  tm_put(&s, SQ(2, 4), TM_FLAG1);
  tm_refresh(&s);
  tm_apply(&s, find_move(&s, 13, SQ(1, 2), SQ(1, 3)));
  CHECK(s.result == TM_ONGOING && tm_ships(&s, 1) == 1 && s.irrev == 1, "a cutter sank (ships %d)", tm_ships(&s, 1));
}

static void test_pass(void) {
  /* Crimson's five ships across Cobalt's home row (a cutter on the harbour, the flagship in the corner), holding Squall
   * (forward, two sideways) and Trade Wind (forward diagonals, one sideways): forward is off the chart and every
   * sideways square is its own, so it has no sail and must give up a wind */
  tm_state s;
  tm_init_dealt(&s, 4, 5, 2, 3, 9);
  tm_clear(&s);
  tm_put(&s, SQ(0, 4), TM_FLAG0);
  for (int x = 1; x < TM_N; x++) tm_put(&s, SQ(x, 4), TM_CUTTER0);
  tm_put(&s, SQ(2, 0), TM_FLAG1);
  s.to_move = 0;
  tm_refresh(&s);
  tm_move m[TM_MAX_MOVES];
  int n = tm_moves(&s, m, TM_MAX_MOVES), sails = 0;
  for (int i = 0; i < n; i++) sails += tm_move_kind(m[i]) == TM_MOVE_SAIL;
  CHECK(sails == 0 && n == 2, "a blocked fleet has only its two passes (%d moves, %d sails)", n, sails);
  if (n == 2) {
    tm_state b = s;
    tm_apply(&s, m[1]);
    CHECK(s.side == 5 && s.to_move == 1 && memcmp(s.cell, b.cell, sizeof s.cell) == 0, "a pass gives up the wind and moves nothing (side %d)", s.side);
    tm_undo(&s, m[1]);
    CHECK(memcmp(&s, &b, sizeof s) == 0, "a pass undoes");
  }
  /* control: free one square and a sail appears */
  tm_put(&s, SQ(1, 4), TM_EMPTY);
  tm_refresh(&s);
  n = tm_moves(&s, m, TM_MAX_MOVES);
  CONTROL(n > 0 && tm_move_kind(m[0]) == TM_MOVE_SAIL, "with a square freed the fleet sails instead of passing");
}

static void test_repetition(void) {
  /* two lone flagships far apart; each ply picks the move that brings back a position seen most often (never a
   * win), so the game must end in a repetition draw */
  tm_state s;
  tm_init_dealt(&s, 10, 11, 12, 13, 14);
  tm_clear(&s);
  tm_put(&s, SQ(0, 1), TM_FLAG0);
  tm_put(&s, SQ(4, 3), TM_FLAG1);
  tm_refresh(&s);
  int plies = 0;
  while (!tm_terminal(&s) && plies < TM_MAX_PLY) {
    tm_move m[TM_MAX_MOVES];
    int n = tm_moves(&s, m, TM_MAX_MOVES), best = -1, br = -1;
    for (int i = 0; i < n; i++) {
      tm_apply(&s, m[i]);
      int r = s.result == TM_WIN0 || s.result == TM_WIN1 ? -2 : s.reps;
      tm_undo(&s, m[i]);
      if (r > br) br = r, best = i;
    }
    tm_apply(&s, m[best]);
    plies++;
  }
  CHECK(s.result == TM_DRAW && tm_end_reason(&s) == 3, "shuffling back and forth ends in a repetition draw (result %d after %d plies, reps %d)", s.result, plies, s.reps);
  CONTROL(plies < TM_MAX_PLY, "the repetition came before the ply cap");
}

static void test_deal(void) {
  int first[2] = { 0, 0 };
  for (uint64_t seed = 1; seed <= 64; seed++) {
    tm_state s0;
    tm_init(&s0);
    bk_match *m = bk_match_new(tramontane_bk_game(), &s0, seed);
    const tm_state *s = bk_match_state(m);
    uint32_t seen = 0;
    int cards[5] = { s->hand[0][0], s->hand[0][1], s->hand[1][0], s->hand[1][1], s->side };
    bool ok = s->dealt == 5;
    for (int i = 0; i < 5; i++) {
      ok = ok && cards[i] < TM_CARDS && !(seen & (1u << cards[i]));
      seen |= 1u << cards[i];
    }
    CHECK(ok, "seed %llu: five distinct winds dealt", (unsigned long long)seed);
    CHECK(s->to_move == tm_wind_def(s->side)->pennant, "the waiting wind's pennant starts");
    CHECK(s->hand[0][0] < s->hand[0][1] && s->hand[1][0] < s->hand[1][1], "hands sorted");
    first[s->to_move]++;
    bk_match_free(m);
  }
  for (uint64_t seed = 2020; seed <= 2030; seed++) { /* the gates' seeds: who starts */
    tm_state s0;
    tm_init(&s0);
    bk_match *m = bk_match_new(tramontane_bk_game(), &s0, seed);
    printf("deal seed %llu: %s starts\n", (unsigned long long)seed, ((const tm_state *)bk_match_state(m))->to_move ? "Cobalt" : "Crimson");
    bk_match_free(m);
  }
  CHECK(first[0] > 10 && first[1] > 10, "both fleets start sometimes (%d / %d)", first[0], first[1]);
  /* the deal undoes: from a fresh state, deal five, undo five */
  tm_state s, b;
  tm_init(&s);
  b = s;
  int cards[5] = { 7, 3, 12, 1, 9 };
  for (int i = 0; i < 5; i++) tm_apply(&s, bk_move_pack(TM_MOVE_DEAL, cards[i], 0, 0, 0, 0, 0, 0));
  CHECK(s.hand[0][0] == 3 && s.hand[0][1] == 7 && s.side == 9 && s.to_move == tm_wind_def(9)->pennant, "dealt in order");
  for (int i = 4; i >= 0; i--) tm_undo(&s, bk_move_pack(TM_MOVE_DEAL, cards[i], 0, 0, 0, 0, 0, 0));
  CHECK(memcmp(&s, &b, sizeof s) == 0, "the deal undoes");
}

static void test_random_games(int n) {
  int res[4] = { 0, 0, 0, 0 };
  cw_rng rng;
  cw_rng_seed(&rng, 99);
  for (int g = 0; g < n; g++) {
    tm_state s0;
    tm_init(&s0);
    bk_match *m = bk_match_new(tramontane_bk_game(), &s0, (uint64_t)g + 1);
    tm_state s = *(const tm_state *)bk_match_state(m);
    bk_match_free(m);
    while (!tm_terminal(&s)) {
      tm_move mv[TM_MAX_MOVES];
      int k = tm_moves(&s, mv, TM_MAX_MOVES);
      CHECK(k > 0, "a live position with no move");
      if (k <= 0) break;
      tm_move pick = mv[cw_rng_int(&rng, 0, k - 1)];
      tm_state b = s;
      tm_apply(&s, pick);
      tm_state a = s;
      tm_undo(&s, pick);
      CHECK(memcmp(&s, &b, sizeof s) == 0, "undo round trip at ply %d", b.ply);
      s = a;
      CHECK(s.key == b.key || s.ply == b.ply + 1, "ply");
    }
    res[s.result]++;
  }
  printf("random games: %d Crimson, %d Cobalt, %d draws\n", res[1], res[2], res[3]);
  CHECK(res[1] + res[2] + res[3] == n, "every random game ended");
}

/* ── the CPU ── */

static int64_t total_nodes, total_searches;

static int play(int l0, int l1, uint64_t seed, int *plies, uint64_t *key) {
  const bk_game *g = tramontane_bk_game();
  tm_state s0;
  tm_init(&s0);
  bk_match *bm = bk_match_new(g, &s0, seed);
  tm_state s = *(const tm_state *)bk_match_state(bm);
  bk_match_free(bm);
  while (!tm_terminal(&s)) {
    cw_search_options o;
    tramontane_level_options(s.to_move == 0 ? l0 : l1, &o);
    o.seed = seed * 0x9e3779b97f4a7c15ull ^ s.key;
    cw_search *ss = cw_search_new(g, &o);
    bk_move m = BK_MOVE_NONE;
    if (!ss || !cw_search_run(ss, &s, &m)) m = BK_MOVE_NONE;
    cw_search_stats st;
    cw_search_get_stats(ss, &st);
    cw_search_free(ss);
    total_nodes += st.nodes;
    total_searches++;
    if (m == BK_MOVE_NONE || !tm_is_legal(&s, m)) {
      fails++;
      fprintf(stderr, "FAIL illegal CPU move at ply %d\n", s.ply);
      break;
    }
    tm_apply(&s, m);
  }
  if (plies) *plies = s.ply;
  if (key) *key = s.key;
  return s.result;
}

static void test_cpu_games(void) {
  for (int a = 0; a < 3; a++) {
    int pl = 0;
    int r = play(a, a, 5 + (uint64_t)a, &pl, NULL);
    CHECK(r == TM_WIN0 || r == TM_WIN1 || r == TM_DRAW, "level %d game ended with %d", a, r);
    printf("cpu game level %d vs %d: result %d after %d plies\n", a, a, r, pl);
  }
  int p1 = 0, p2 = 0;
  uint64_t k1 = 0, k2 = 0, k3 = 0;
  int r1 = play(1, 0, 7, &p1, &k1), r2 = play(1, 0, 7, &p2, &k2);
  CHECK(r1 == r2 && p1 == p2 && k1 == k2, "the same seed played a different game");
  play(1, 0, 8, NULL, &k3);
  CONTROL(k3 != k1, "another seed plays another game");
}

static void test_levels(int n) {
  const char *name[3] = { "Easy", "Normal", "Hard" };
  int pairs[3][2] = { { 1, 0 }, { 2, 1 }, { 2, 0 } };
  for (int p = 0; p < 3; p++) {
    int a = pairs[p][0], b = pairs[p][1], win = 0, loss = 0, draw = 0, plysum = 0;
    total_nodes = total_searches = 0;
    for (int g = 0; g < n; g++) {
      int ply = 0;
      /* colours alternate; the deal follows the seed */
      int r = g % 2 == 0 ? play(a, b, 300 + (uint64_t)g, &ply, NULL) : play(b, a, 300 + (uint64_t)g, &ply, NULL);
      plysum += ply;
      int awins = g % 2 == 0 ? TM_WIN0 : TM_WIN1;
      if (r == TM_DRAW) draw++;
      else if (r == awins) win++;
      else loss++;
    }
    printf("LEVELS %s vs %s over %d games: %d wins, %d losses, %d draws (avg %d plies, %lld nodes per search)\n", name[a], name[b], n,
           win, loss, draw, plysum / n, (long long)(total_nodes / (total_searches ? total_searches : 1)));
    CHECK(win >= 3 * (loss + 1) / 2 && win * 10 >= n * 6, "%s did not beat %s clearly", name[a], name[b]);
  }
}

int main(int argc, char **argv) {
  test_perft();
  test_winds();
  test_passing();
  test_wins();
  test_pass();
  test_repetition();
  test_deal();
  test_random_games(300);
  test_cpu_games();
  int lv = argc > 1 ? atoi(argv[1]) : 0;
  if (lv > 0) test_levels(lv);
  if (fails) {
    fprintf(stderr, "%d failures\n", fails);
    return 1;
  }
  printf("all tramontane rules tests passed\n");
  return 0;
}
