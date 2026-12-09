/* searchbench: what a call from the engine's game-tree search into rules written in Lua costs, piece by piece, with
 * no GPU and no cart host: the player's own Lua with the runtime JIT, the engine's own search (search.c.obj out of
 * the SDK's library, or a search.c named at build time), the player's own search binding (player/search.c) and
 * Tramontane's rules in C (examples/tramontane-c) beside the Lua ones, as one WASI program that tools/searchbench.mjs
 * runs under Node (which links the JIT's modules as a cart's host does).
 *
 * The script (tools/searchbench/bench.lua) gets:
 *   cw            what the board kit's rules glue uses of the player's table: the search constants, cw.search_*,
 *                 cw.poke, cw.buffer, cw.hash_bytes. cw.search_* is the player's binding (player/search.c).
 *   old           the search calls as the generator wrote them before player/search.c: a registry lookup, a key
 *                 lookup, a protected call with a traceback handler for every callback (old.search_new and the rest),
 *                 for measuring what the binding's own code costs against what it was.
 *   sb.clock()    seconds, monotonic
 *   sb.bytes(pointer, n)  n bytes at a pointer, as a string
 *   sb.calls(fn, n, how)  n calls from C into a Lua function of one argument: how = "old" (as the generated
 *                 trampoline did it), "pcall" (a protected call alone), "call" (lua_call), "direct" (the binding's own
 *                 way); returns seconds
 *   sb.c_new(cards, moves) -> a C tm_state (userdata) dealt and played to that position
 *   sb.c_search(state, level, units) -> move, nodes, steps, seconds, {per step seconds}: the C rules under the search
 *   sb.c_counts(state, level) -> a table of how often the search called each rule in that search
 *   sb.c_micro(state, what, n) -> seconds for n rounds of one rule in C (the same loops bench.lua times in Lua)
 *   sb.jit        the JIT's control library (threshold, stats, status, compile, dump) */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"
#include "lstate.h"
#include "lobject.h"
#include "ltable.h"
#include "lstring.h"
#include "ldo.h"
#include "ljit.h"

#include "cartwheel/search.h"
#include "boardkit/bk_game.h"
#include "rules.h"

#include "search_shim.h"

/* ── what the Lua library and the binding expect of a player ─────────── */
lua_State *cwl_L;
Table *cwl_node_mt, *cwl_struct_mt;
void cwl_write(const char *s, size_t len) { fwrite(s, 1, len, stdout); }
void cwl_writef(const char *fmt, const char *arg) { fprintf(stderr, fmt, arg); }
void luaJ_getstats(int out[8]);

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (double)t.tv_sec + (double)t.tv_nsec * 1e-9;
}
static int l_clock(lua_State *L) { return lua_pushnumber(L, now()), 1; }

/* ── options and stats as tables (the player's generated readers, by lua_getfield here) ── */
static lua_Number fnum(lua_State *L, int t, const char *k) { lua_getfield(L, t, k); lua_Number v = lua_tonumber(L, -1); lua_pop(L, 1); return v; }
static lua_Integer fint(lua_State *L, int t, const char *k) { lua_getfield(L, t, k); lua_Integer v = lua_isboolean(L, -1) ? lua_toboolean(L, -1) : lua_tointeger(L, -1); lua_pop(L, 1); return v; }
static void rd_options(lua_State *L, Table *t, cw_search_options *o) {
  sethvalue2s(L, L->top.p, t);
  L->top.p++;
  int i = lua_gettop(L);
  o->kind = (cw_search_kind)fint(L, i, "kind"), o->seed = (uint64_t)fint(L, i, "seed"), o->max_depth = (int)fint(L, i, "max_depth");
  o->max_nodes = fint(L, i, "max_nodes"), o->time_ms = (float)fnum(L, i, "time_ms"), o->paranoid = fint(L, i, "paranoid");
  o->mistake = (float)fnum(L, i, "mistake"), o->mistake_spread = (int)fint(L, i, "mistake_spread"), o->uct_c = (float)fnum(L, i, "uct_c");
  o->playout_depth = (int)fint(L, i, "playout_depth"), o->tree_nodes = (int)fint(L, i, "tree_nodes"), o->reward = (cw_search_reward)fint(L, i, "reward");
  o->reward_scale = (float)fnum(L, i, "reward_scale"), o->tt_entries = (int)fint(L, i, "tt_entries");
  lua_pop(L, 1);
}
static int l_level_options(lua_State *L) {
  cw_search_options o;
  cw_search_level_options((int)luaL_checkinteger(L, 1), (cw_search_kind)luaL_checkinteger(L, 2), &o);
  lua_newtable(L);
#define I(f) (lua_pushinteger(L, (lua_Integer)o.f), lua_setfield(L, -2, #f))
#define N(f) (lua_pushnumber(L, (lua_Number)o.f), lua_setfield(L, -2, #f))
  I(kind), I(seed), I(max_depth), I(max_nodes), N(time_ms), N(mistake), I(mistake_spread), N(uct_c), I(playout_depth), I(tree_nodes), I(reward), N(reward_scale), I(tt_entries);
  lua_pushboolean(L, o.paranoid), lua_setfield(L, -2, "paranoid");
  return 1;
}
static void push_stats(lua_State *L, const cw_search_stats *o_) {
  cw_search_stats o = *o_;
  lua_newtable(L);
  I(nodes), I(iterations), I(depth), I(steps), I(root_moves), I(tt_hits), I(best), N(best_value), I(chosen);
#undef I
#undef N
}
static int l_get_stats(lua_State *L) {
  cw_search_stats st;
  cw_search_get_stats(lua_touserdata(L, 1), &st);
  push_stats(L, &st);
  return 1;
}
static int l_result(lua_State *L) {
  cw_search_move m = 0;
  bool r = cw_search_result(lua_touserdata(L, 1), &m);
  lua_pushboolean(L, r);
  lua_pushinteger(L, (lua_Integer)m);
  return 2;
}

/* ── cw.poke, cw.buffer, cw.hash_bytes (the player's, cut to what the rules glue uses) ── */
static int l_poke(lua_State *L) {
  char *p = cwl_to_ptr(L, 1);
  const char *k = luaL_checkstring(L, 2);
  lua_Integer i = luaL_checkinteger(L, 3);
  if (lua_istable(L, 4)) {
    lua_Integer n = luaL_opt(L, luaL_checkinteger, 5, (lua_Integer)lua_rawlen(L, 4));
    for (lua_Integer j = 0; j < n; j++) {
      lua_rawgeti(L, 4, j + 1);
      if (k[0] == 'f') ((float *)p)[i + j] = (float)lua_tonumber(L, -1);
      else if (k[1] == '6') ((uint64_t *)p)[i + j] = (uint64_t)lua_tointeger(L, -1);
      else if (k[0] == 'i' && k[1] == '3') ((int32_t *)p)[i + j] = (int32_t)lua_tointeger(L, -1);
      else ((uint32_t *)p)[i + j] = (uint32_t)lua_tointeger(L, -1);
      lua_pop(L, 1);
    }
  }
  return 0;
}
static int l_buffer(lua_State *L) {
  size_t n = (size_t)luaL_checkinteger(L, 1);
  memset(lua_newuserdatauv(L, n, 0), 0, n);
  luaL_setmetatable(L, "cwl.struct");
  return 1;
}
/* sb.bytes(pointer, n): n bytes at a pointer as a string */
static int l_bytes(lua_State *L) {
  lua_pushlstring(L, cwl_to_ptr(L, 1), (size_t)luaL_checkinteger(L, 2));
  return 1;
}
static int l_hash_bytes(lua_State *L) {
  size_t n;
  const char *s = luaL_checklstring(L, 1, &n);
  lua_pushinteger(L, (lua_Integer)cw_hash_bytes(s, n, (uint64_t)luaL_optinteger(L, 2, 0)));
  return 1;
}

/* ── the search calls as the generator wrote them (player/gen/cwl_types.c before player/search.c) ── */
static long old_calls;
static int traceback(lua_State *L) {
  luaL_traceback(L, L, lua_tostring(L, 1), 1);
  return 1;
}
static bool old_call(int nargs, int nresults, const char *what) {
  lua_State *L = cwl_L;
  old_calls++;
  int base = lua_gettop(L) - nargs;
  lua_pushcfunction(L, traceback);
  lua_insert(L, base);
  if (lua_pcall(L, nargs, nresults, base) == LUA_OK) {
    lua_remove(L, base);
    return true;
  }
  fprintf(stderr, "lua: %s: %s\n", what, lua_tostring(L, -1));
  exit(4);
}
enum { K_COPY, K_MOVES, K_APPLY, K_UNDO, K_TURN, K_TERMINAL, K_EVALUATE, K_HASH, K_PRIORITY, K_OUTCOMES, K_N };
static const char *const old_names[K_N] = { "copy", "moves", "apply", "undo", "turn", "terminal", "evaluate", "hash", "priority", "outcomes" };
static TString *old_k[K_N];
#define OLD_FN(k, fail) \
  lua_State *L = cwl_L; \
  lua_rawgeti(L, LUA_REGISTRYINDEX, (int)(intptr_t)user); \
  { const TValue *fv = ttistable(s2v(L->top.p - 1)) ? luaH_getshortstr(hvalue(s2v(L->top.p - 1)), old_k[k]) : NULL; \
    if (!fv || !ttisfunction(fv)) { lua_pop(L, 1); return fail; } setobj2s(L, L->top.p - 1, fv); } \
  luaL_checkstack(L, 12, NULL);
static void old_copy(void *dst, const void *src, void *user) { OLD_FN(K_COPY, ) cwl_push_ptr(L, dst); cwl_push_ptr(L, src); old_call(2, 0, "copy"); }
static int old_moves(const void *st, cw_search_move *out, int cap, void *user) {
  OLD_FN(K_MOVES, 0) cwl_push_ptr(L, st); cwl_push_ptr(L, out); lua_pushinteger(L, cap);
  old_call(3, 1, "moves");
  int r = (int)lua_tointeger(L, -1);
  lua_pop(L, 1);
  return r;
}
static void old_apply(void *st, cw_search_move m, void *user) { OLD_FN(K_APPLY, ) cwl_push_ptr(L, st); lua_pushinteger(L, (lua_Integer)m); old_call(2, 0, "apply"); }
static void old_undo(void *st, cw_search_move m, void *user) { OLD_FN(K_UNDO, ) cwl_push_ptr(L, st); lua_pushinteger(L, (lua_Integer)m); old_call(2, 0, "undo"); }
static int old_turn(const void *st, void *user) {
  OLD_FN(K_TURN, 0) cwl_push_ptr(L, st);
  old_call(1, 1, "turn");
  int r = (int)lua_tointeger(L, -1);
  lua_pop(L, 1);
  return r;
}
static bool old_terminal(const void *st, void *user) {
  OLD_FN(K_TERMINAL, 0) cwl_push_ptr(L, st);
  old_call(1, 1, "terminal");
  bool r = lua_toboolean(L, -1);
  lua_pop(L, 1);
  return r;
}
static void old_evaluate(const void *st, float score[CW_SEARCH_MAX_PLAYERS], void *user) { OLD_FN(K_EVALUATE, ) cwl_push_ptr(L, st); cwl_push_ptr(L, score); old_call(2, 0, "evaluate"); }
static uint64_t old_hash(const void *st, void *user) {
  OLD_FN(K_HASH, 0) cwl_push_ptr(L, st);
  old_call(1, 1, "hash");
  uint64_t r = (uint64_t)lua_tointeger(L, -1);
  lua_pop(L, 1);
  return r;
}
static float old_priority(const void *st, cw_search_move m, void *user) {
  OLD_FN(K_PRIORITY, 0) cwl_push_ptr(L, st); lua_pushinteger(L, (lua_Integer)m);
  old_call(2, 1, "priority");
  float r = (float)lua_tonumber(L, -1);
  lua_pop(L, 1);
  return r;
}
static int old_outcomes(const void *st, cw_search_move *out, uint32_t *w, int cap, void *user) {
  OLD_FN(K_OUTCOMES, 0) cwl_push_ptr(L, st); cwl_push_ptr(L, out); cwl_push_ptr(L, w); lua_pushinteger(L, cap);
  old_call(4, 1, "outcomes");
  int r = (int)lua_tointeger(L, -1);
  lua_pop(L, 1);
  return r;
}
static int lo_new(lua_State *L) {
  cw_search_game g = { 0 };
  cw_search_options o = { 0 };
  luaL_checktype(L, 1, LUA_TTABLE);
  g.players = (int)fint(L, 1, "players"), g.state_size = (size_t)fint(L, 1, "state_size");
#define HAS(name, fn) if (lua_getfield(L, 1, #name) == LUA_TFUNCTION) g.name = fn; lua_pop(L, 1);
  HAS(copy, old_copy) HAS(moves, old_moves) HAS(apply, old_apply) HAS(undo, old_undo) HAS(turn, old_turn) HAS(terminal, old_terminal)
  HAS(evaluate, old_evaluate) HAS(hash, old_hash) HAS(priority, old_priority) HAS(outcomes, old_outcomes)
#undef HAS
  lua_pushvalue(L, 1);
  g.user = (void *)(intptr_t)luaL_ref(L, LUA_REGISTRYINDEX); /* (never released: a benchmark) */
  if (lua_istable(L, 2)) rd_options(L, hvalue(s2v(L->ci->func.p + 2)), &o);
  cwl_push_ptr(L, cw_search_new(&g, lua_istable(L, 2) ? &o : NULL));
  return 1;
}
static int lo_free(lua_State *L) { return cw_search_free(lua_touserdata(L, 1)), 0; }
static int lo_start(lua_State *L) { return lua_pushboolean(L, cw_search_start(lua_touserdata(L, 1), cwl_to_ptr(L, 2))), 1; }
static int lo_step(lua_State *L) { return lua_pushboolean(L, cw_search_step(lua_touserdata(L, 1), (float)luaL_checknumber(L, 2), luaL_checkinteger(L, 3))), 1; }

/* ── sb.calls: a call from C into Lua, four ways ─────────────────────── */
static int l_calls(lua_State *L) {
  luaL_checktype(L, 1, LUA_TFUNCTION);
  lua_Integer n = luaL_checkinteger(L, 2);
  const char *how = luaL_checkstring(L, 3);
  static int probe;
  void *arg = &probe;
  double t0;
  if (!strcmp(how, "old")) { /* a table in the registry, the function its field: as a generated trampoline finds it */
    lua_newtable(L);
    lua_pushvalue(L, 1);
    lua_setfield(L, -2, "apply");
    void *user = (void *)(intptr_t)luaL_ref(L, LUA_REGISTRYINDEX);
    t0 = now();
    for (lua_Integer i = 0; i < n; i++) old_apply(arg, (cw_search_move)i, user);
  } else if (!strcmp(how, "pcall")) {
    t0 = now();
    for (lua_Integer i = 0; i < n; i++) {
      lua_pushvalue(L, 1);
      lua_pushlightuserdata(L, arg);
      lua_pushinteger(L, i);
      if (lua_pcall(L, 2, 0, 0) != LUA_OK) return lua_error(L);
    }
  } else if (!strcmp(how, "call")) {
    t0 = now();
    for (lua_Integer i = 0; i < n; i++) {
      lua_pushvalue(L, 1);
      lua_pushlightuserdata(L, arg);
      lua_pushinteger(L, i);
      lua_call(L, 2, 0);
    }
  } else { /* direct: the values written on the stack, luaD_callnoyield (what player/search.c does) */
    lua_checkstack(L, 8);
    t0 = now();
    for (lua_Integer i = 0; i < n; i++) {
      StkId top = L->top.p;
      setobj2s(L, top, s2v(L->ci->func.p + 1));
      setpvalue(s2v(top + 1), arg);
      setivalue(s2v(top + 2), i);
      L->top.p = top + 3;
      luaD_callnoyield(L, top, 0);
    }
  }
  lua_pushnumber(L, now() - t0);
  return 1;
}

/* ── the C rules ─────────────────────────────────────────────────────── */
static tm_state *c_state(lua_State *L, int i) { return luaL_checkudata(L, i, "sb.tm_state"); }
static int l_c_new(lua_State *L) { /* ({c00, c01, c10, c11, side}, {moves}) */
  int c[5];
  for (int i = 0; i < 5; i++) lua_rawgeti(L, 1, i + 1), c[i] = (int)lua_tointeger(L, -1), lua_pop(L, 1);
  tm_state *s = lua_newuserdatauv(L, sizeof *s, 0);
  memset(s, 0, sizeof *s);
  luaL_setmetatable(L, "sb.tm_state");
  tm_init_dealt(s, c[0], c[1], c[2], c[3], c[4]);
  int n = lua_istable(L, 2) ? (int)lua_rawlen(L, 2) : 0;
  for (int i = 0; i < n; i++) {
    lua_rawgeti(L, 2, i + 1);
    tm_apply(s, (tm_move)lua_tointeger(L, -1));
    lua_pop(L, 1);
  }
  return 1;
}
static int l_c_key(lua_State *L) { return lua_pushinteger(L, (lua_Integer)c_state(L, 1)->key), 1; }
static int l_c_moves(lua_State *L) {
  tm_move mv[TM_MAX_MOVES];
  int n = tm_moves(c_state(L, 1), mv, TM_MAX_MOVES);
  lua_createtable(L, n, 0);
  for (int i = 0; i < n; i++) lua_pushinteger(L, (lua_Integer)mv[i]), lua_rawseti(L, -2, i + 1);
  return 1;
}
static int l_c_search(lua_State *L) { /* (state, level, units a step) -> move, nodes, steps, seconds, {seconds a step} */
  const tm_state *s = c_state(L, 1);
  cw_search_options o;
  tramontane_level_options((int)luaL_checkinteger(L, 2), &o);
  o.seed = (uint64_t)luaL_optinteger(L, 4, 7);
  int64_t units = luaL_checkinteger(L, 3);
  cw_search *ss = cw_search_new(tramontane_bk_game(), &o);
  lua_newtable(L);
  double t0 = now(), t = t0;
  int steps = 0;
  bool ok = cw_search_start(ss, s);
  while (ok) {
    bool done = cw_search_step(ss, 0, units);
    double t1 = now();
    lua_pushnumber(L, t1 - t);
    lua_rawseti(L, -2, ++steps);
    t = t1;
    if (done) break;
  }
  double total = now() - t0;
  cw_search_move m = CW_SEARCH_MOVE_NONE;
  cw_search_stats st;
  cw_search_result(ss, &m);
  cw_search_get_stats(ss, &st);
  cw_search_free(ss);
  lua_pushinteger(L, (lua_Integer)m);
  lua_pushinteger(L, st.nodes);
  lua_pushinteger(L, steps);
  lua_pushnumber(L, total);
  lua_pushvalue(L, -5);
  return 5;
}
/* the same search with every rule counted */
static const bk_game *cg;
static long cnt[K_N];
static void n_copy(void *d, const void *s, void *u) { cnt[K_COPY]++; memcpy(d, s, sizeof(tm_state)); (void)u; }
static int n_moves(const void *s, cw_search_move *o, int cap, void *u) { cnt[K_MOVES]++; return cg->moves(s, o, cap, u); }
static void n_apply(void *s, cw_search_move m, void *u) { cnt[K_APPLY]++; cg->apply(s, m, u); }
static void n_undo(void *s, cw_search_move m, void *u) { cnt[K_UNDO]++; cg->undo(s, m, u); }
static int n_turn(const void *s, void *u) { cnt[K_TURN]++; return cg->turn(s, u); }
static bool n_terminal(const void *s, void *u) { cnt[K_TERMINAL]++; return cg->terminal(s, u); }
static void n_evaluate(const void *s, float sc[CW_SEARCH_MAX_PLAYERS], void *u) { cnt[K_EVALUATE]++; cg->evaluate(s, sc, u); }
static uint64_t n_hash(const void *s, void *u) { cnt[K_HASH]++; return cg->hash(s, u); }
static float n_priority(const void *s, cw_search_move m, void *u) { cnt[K_PRIORITY]++; return cg->priority(s, m, u); }
static int n_outcomes(const void *s, cw_search_move *o, uint32_t *w, int cap, void *u) { cnt[K_OUTCOMES]++; return cg->outcomes(s, o, w, cap, u); }
static int l_c_counts(lua_State *L) {
  const tm_state *s = c_state(L, 1);
  cw_search_options o;
  tramontane_level_options((int)luaL_checkinteger(L, 2), &o);
  o.seed = (uint64_t)luaL_optinteger(L, 3, 7);
  cg = tramontane_bk_game();
  cw_search_game g = *cg;
  g.copy = n_copy, g.moves = n_moves, g.apply = n_apply, g.undo = n_undo, g.turn = n_turn, g.terminal = n_terminal, g.evaluate = n_evaluate;
  g.hash = n_hash, g.priority = n_priority, g.outcomes = n_outcomes;
  memset(cnt, 0, sizeof cnt);
  cw_search *ss = cw_search_new(&g, &o);
  cw_search_move m;
  cw_search_run(ss, s, &m);
  cw_search_stats st;
  cw_search_get_stats(ss, &st);
  cw_search_free(ss);
  lua_newtable(L);
  for (int i = 0; i < K_N; i++) lua_pushinteger(L, cnt[i]), lua_setfield(L, -2, old_names[i]);
  lua_pushinteger(L, st.nodes), lua_setfield(L, -2, "nodes");
  return 1;
}
/* one rule in C, n rounds over the state's own moves (the loops bench.lua runs in Lua), called through the game's
 * function pointers as the search calls them */
static int l_c_micro(lua_State *L) {
  tm_state s = *c_state(L, 1);
  const char *what = luaL_checkstring(L, 2);
  lua_Integer n = luaL_checkinteger(L, 3);
  const bk_game *g = tramontane_bk_game();
  cw_search_game v = *g; /* a copy the compiler cannot see through */
  volatile cw_search_game *vg = &v;
  tm_move mv[TM_MAX_MOVES];
  int nm = vg->moves(&s, mv, TM_MAX_MOVES, NULL);
  float sc[CW_SEARCH_MAX_PLAYERS];
  volatile uint64_t sink = 0;
  double t0 = now();
  long calls = 0;
  if (!strcmp(what, "moves")) for (lua_Integer i = 0; i < n; i++) sink += (uint64_t)vg->moves(&s, mv, TM_MAX_MOVES, NULL), calls++;
  else if (!strcmp(what, "apply_undo")) for (lua_Integer i = 0; i < n; i++) for (int j = 0; j < nm; j++) vg->apply(&s, mv[j], NULL), vg->undo(&s, mv[j], NULL), calls += 2;
  else if (!strcmp(what, "evaluate")) for (lua_Integer i = 0; i < n; i++) vg->evaluate(&s, sc, NULL), sink += (uint64_t)sc[0], calls++;
  else if (!strcmp(what, "hash")) for (lua_Integer i = 0; i < n; i++) sink += vg->hash(&s, NULL), calls++;
  else if (!strcmp(what, "terminal")) for (lua_Integer i = 0; i < n; i++) sink += vg->terminal(&s, NULL), calls++;
  else if (!strcmp(what, "turn")) for (lua_Integer i = 0; i < n; i++) sink += (uint64_t)vg->turn(&s, NULL), calls++;
  else if (!strcmp(what, "priority")) for (lua_Integer i = 0; i < n; i++) for (int j = 0; j < nm; j++) sink += (uint64_t)vg->priority(&s, mv[j], NULL), calls++;
  else if (!strcmp(what, "leaf")) /* what a leaf costs the search: apply, terminal, turn, evaluate, undo */
    for (lua_Integer i = 0; i < n; i++) for (int j = 0; j < nm; j++) {
      vg->apply(&s, mv[j], NULL);
      if (!vg->terminal(&s, NULL)) sink += (uint64_t)vg->turn(&s, NULL);
      vg->evaluate(&s, sc, NULL);
      vg->undo(&s, mv[j], NULL);
      calls += 5;
    }
  else return luaL_error(L, "c_micro: no %s", what);
  lua_pushnumber(L, now() - t0);
  lua_pushinteger(L, calls);
  return 2;
}

int main(int argc, char **argv) {
  if (argc < 2) return fprintf(stderr, "usage: searchbench <script.lua> [arg ...]\n"), 2;
  lua_State *L = cwl_L = luaL_newstate();
  static const luaL_Reg libs[] = { { LUA_GNAME, luaopen_base }, { LUA_TABLIBNAME, luaopen_table }, { LUA_STRLIBNAME, luaopen_string },
                                   { LUA_MATHLIBNAME, luaopen_math }, { LUA_UTF8LIBNAME, luaopen_utf8 }, { LUA_DBLIBNAME, luaopen_debug }, { NULL, NULL } };
  for (const luaL_Reg *lib = libs; lib->func; lib++) {
    luaL_requiref(L, lib->name, lib->func, 1);
    lua_pop(L, 1);
  }
  luaL_newmetatable(L, "cwl.struct");
  cwl_struct_mt = hvalue(s2v(L->top.p - 1));
  luaL_newmetatable(L, "sb.tm_state");
  lua_pop(L, 2);
  for (int i = 0; i < K_N; i++) { /* the keys a generated trampoline looks its function up with, kept alive */
    lua_pushstring(L, old_names[i]);
    old_k[i] = tsvalue(s2v(L->top.p - 1));
    lua_setfield(L, LUA_REGISTRYINDEX, old_names[i]);
  }
  /* cw: the constants and the calls the rules glue uses; the search calls are the player's binding */
  static const luaL_Reg cwf[] = { { "poke", l_poke }, { "buffer", l_buffer }, { "hash_bytes", l_hash_bytes }, { "search_level_options", l_level_options },
                                  { "search_get_stats", l_get_stats }, { "search_result", l_result }, { NULL, NULL } };
  static const luaL_Reg oldf[] = { { "search_new", lo_new }, { "search_free", lo_free }, { "search_start", lo_start }, { "search_step", lo_step }, { NULL, NULL } };
  luaL_newlib(L, cwf);
  lua_pushinteger(L, CW_SEARCH_CHANCE), lua_setfield(L, -2, "SEARCH_CHANCE");
  lua_pushinteger(L, CW_SEARCH_MAX_MOVES), lua_setfield(L, -2, "SEARCH_MAX_MOVES");
  lua_pushinteger(L, CW_SEARCH_MAX_PLAYERS), lua_setfield(L, -2, "SEARCH_MAX_PLAYERS");
  lua_pushnumber(L, CW_SEARCH_WIN), lua_setfield(L, -2, "SEARCH_WIN");
  lua_pushnumber(L, CW_SEARCH_LOSS), lua_setfield(L, -2, "SEARCH_LOSS");
  lua_pushinteger(L, CW_SEARCH_MINIMAX), lua_setfield(L, -2, "SEARCH_MINIMAX");
#ifdef CW_SEARCH_FEWER_CALLS /* (built with an engine search that takes visit and priorities: CWL_SEARCH_SRC) */
  lua_pushinteger(L, CW_SEARCH_VISIT_CHANCE), lua_setfield(L, -2, "SEARCH_VISIT_CHANCE");
  lua_pushinteger(L, CW_SEARCH_VISIT_TERMINAL), lua_setfield(L, -2, "SEARCH_VISIT_TERMINAL");
  lua_pushinteger(L, CW_SEARCH_VISIT_LEAF), lua_setfield(L, -2, "SEARCH_VISIT_LEAF");
#endif
  luaL_newlib(L, oldf); /* old.* beside it: the generated shape */
  lua_setglobal(L, "old");
#ifdef SB_HAVE_BINDING
  cwl_search_open(L); /* player/search.c: cw.search_new, search_free, search_start, search_step, search_run */
#endif
  lua_setglobal(L, "cw");
  static const luaL_Reg sbf[] = { { "clock", l_clock }, { "bytes", l_bytes }, { "calls", l_calls }, { "c_new", l_c_new }, { "c_key", l_c_key }, { "c_moves", l_c_moves },
                                  { "c_search", l_c_search }, { "c_counts", l_c_counts }, { "c_micro", l_c_micro }, { NULL, NULL } };
  luaL_newlib(L, sbf);
  luaopen_wcljit(L);
  lua_setfield(L, -2, "jit");
  lua_setglobal(L, "sb");
  lua_createtable(L, argc - 1, 1);
  for (int i = 1; i < argc; i++) {
    lua_pushstring(L, argv[i]);
    lua_rawseti(L, -2, i - 1);
  }
  lua_setglobal(L, "arg");
  lua_pushcfunction(L, traceback);
  if (luaL_loadfile(L, argv[1]) != LUA_OK || lua_pcall(L, 0, 0, 1) != LUA_OK) return fprintf(stderr, "%s\n", lua_tostring(L, -1)), 1;
  return fflush(stdout) ? 1 : 0;
}
