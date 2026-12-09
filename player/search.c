/* The engine's game-tree search (cartwheel/search.h) over rules written in Lua, bound by hand.
 *
 * The search calls the game's rules tens of thousands of times a tick, so what one call from the engine into Lua
 * costs decides whether a computer seat fits a frame. The generated binding paid, for every call: a registry lookup
 * for the game's table, a key lookup for the function, a protected call with a traceback handler put under it, and
 * (in the game) a wrapper that found the state's table by the block's address and wrote results back with cw.poke.
 * Here, while cw.search_start, cw.search_step or cw.search_run is running:
 *   - the game's functions and its state tables lie in this call's own stack slots, so a callback copies them from
 *     there;
 *   - a callback is a plain call (luaD_callnoyield), not a protected one: an error in the rules ends the
 *     cw.search_* call the game made, as an error in any function the game calls does, and whatever protects that
 *     (the player's call of fixed_update) reports it. The search is then left where it stood;
 *   - a state can be a Lua table. A game whose table has new_state gets its states as tables: the search's blocks
 *     of bytes only name them (sblock), and moves, scores and weights come back in tables the binding owns and
 *     copies out itself.
 *
 * cw.search_new(game, options) -> search | nil
 *   game: players, and the functions of cw_search_game by their names. Two shapes:
 *     states as tables (new_state given):
 *       new_state() -> a state table        copy(dst, src)            moves(state, out) -> n   (out[1..n])
 *       apply(state, move)                  undo(state, move)         turn(state) -> seat | cw.SEARCH_CHANCE
 *       terminal(state) -> boolean          evaluate(state, score)    (score[1..players])
 *       hash(state) -> integer              priority(state, move) -> number
 *       outcomes(state, out, weight) -> n   chance(state, rng)        playout(state, moves, n, rng) -> move
 *       cw.search_start(search, state) and cw.search_run(search, state) take a state table.
 *       turn and terminal may each be the name of a field of the state instead of a function: the field is the
 *       answer (turn: its integer; terminal: over unless it is 0, false or nil), read without a call. The search asks
 *       both at every position, and a rule that only returns a field costs its call and nothing else.
 *     states as bytes (state_size given, no new_state): the C shapes, with pointers:
 *       copy(dst, src)  moves(state, out, cap) -> n  evaluate(state, score)  outcomes(state, out, weight, cap) -> n
 *       playout(state, moves, n, rng) -> move  (cw.poke and cw.peek write and read them)
 *   options: a table of cw_search_options' fields (cw.search_level_options gives one), or nil.
 * cw.search_free(search)
 * cw.search_start(search, state) -> boolean
 * cw.search_step(search, ms, nodes) -> boolean (true: the answer is final)
 * cw.search_run(search, state) -> boolean, move
 * cw.search_start_background is refused: Lua runs on the main thread only.
 * The other search calls (search_result, search_get_stats, search_root_moves, search_done, search_level_options) are
 * the generated ones: a search is the engine's pointer. */
#ifdef CWL_SEARCH_STANDALONE
#include "search_shim.h" /* tools/searchbench: this file with no engine binding around it */
#else
#include "bind.h"
#endif
#include <stdlib.h>

#include "ldo.h"

/* the stack slots of a running search call, from sctx.base */
enum { F_COPY, F_MOVES, F_APPLY, F_UNDO, F_TURN, F_TERMINAL, F_EVALUATE, F_HASH, F_CHANCE, F_PRIORITY, F_PLAYOUT, F_OUTCOMES, F_NEW_STATE,
#ifdef CW_SEARCH_FEWER_CALLS /* an engine whose search takes visit and priorities */
       F_VISIT, F_PRIORITIES,
#endif
       F_N,
       S_STATES = F_N, /* slot + 1 -> state table */
       S_OUT,          /* moves, outcomes */
       S_WEIGHT,
       S_SCORE,
       S_POOL,         /* the game's spare state tables */
       S_N };
static const char *const fn_names[F_N] = { "copy", "moves", "apply", "undo", "turn", "terminal", "evaluate", "hash", "chance", "priority", "playout", "outcomes", "new_state",
#ifdef CW_SEARCH_FEWER_CALLS
                                           "visit", "priorities",
#endif
};

/* what a block of the search holds when states are tables: which table it names */
typedef struct sblock {
  uint32_t slot;
  uint32_t pad;
} sblock;

#define CWL_SEARCH_OPTIONS_SIZE 72 /* sizeof(cw_search_options) at the engine release this was written for */

typedef struct sctx {
  lua_State *L;
  cw_search *search;
  ptrdiff_t base; /* the slots of the call in progress (savestack) */
  bool tables;
  TString *turn_key, *terminal_key; /* turn and terminal as fields of the state table (NULL: functions) */
  int players;
  int n, cap;   /* slots in use (slot 0: the state search_start was given) */
  void **owner; /* the block that names each slot: a block is known when owner[block->slot] is the block */
  sblock root;
} sctx;

static const char reg_key = 0;  /* registry: search pointer -> { slots..., [S_N + 1] = the sctx } */
static const char pool_key = 0; /* registry: game table -> its spare state tables (weak keys) */

/* t[k], an array read without a call when k is in the array part */
static inline const TValue *geti(Table *t, lua_Integer k) {
  if (l_castS2U(k) - 1u < t->alimit) return &t->array[k - 1];
  return luaH_getint(t, k);
}
static inline lua_Number numv(const TValue *v) { return ttisfloat(v) ? fltvalue(v) : ttisinteger(v) ? (lua_Number)ivalue(v) : 0; }
static inline lua_Integer intv(const TValue *v) { return ttisinteger(v) ? ivalue(v) : ttisfloat(v) ? (lua_Integer)fltvalue(v) : 0; }

#ifdef CWL_SEARCH_PCALL /* a control build: every callback a protected call again (tools/searchbench measures both) */
static void call(lua_State *L, StkId func, int nresults) {
  int nargs = (int)(L->top.p - func) - 1;
  if (lua_pcall(L, nargs, nresults, 0) != LUA_OK) lua_error(L);
}
#else
#define call(L, func, nresults) luaD_callnoyield(L, func, nresults)
#endif

#define TR \
  sctx *c = user; \
  lua_State *L = c->L; \
  StkId b = restorestack(L, c->base); \
  StkId top = L->top.p; \
  ptrdiff_t at = savestack(L, top); \
  (void)at;
#define FN(i) setobj2s(L, top, s2v(b + (i)))
#define RESULT() s2v(restorestack(L, at))
#define POP() (L->top.p = restorestack(L, at))

static l_noret no_state(lua_State *L) {
  luaL_error(L, "cw.search: the search named a state it was never given (a search made by another cw.search_new?)");
  for (;;) {}
}

/* the state a block names, written at `to` */
static inline void put_state(lua_State *L, sctx *c, StkId b, StkId to, const void *st) {
  if (c->tables) {
    uint32_t slot = ((const sblock *)st)->slot;
    if (slot >= (uint32_t)c->n || c->owner[slot] != st) no_state(L);
    const TValue *v = geti(hvalue(s2v(b + S_STATES)), (lua_Integer)slot + 1);
    setobj2s(L, to, v);
  } else setpvalue(s2v(to), (void *)st);
}

/* a block the search copies into for the first time gets a state table: a spare one of the game's, or a new one */
static void new_slot(lua_State *L, sctx *c, void *dst) {
  int base = (int)(restorestack(L, c->base) - L->ci->func.p); /* slot i is stack index base + i */
  if (c->n == c->cap) {
    c->cap = c->cap ? c->cap * 2 : 8;
    c->owner = realloc(c->owner, (size_t)c->cap * sizeof *c->owner);
  }
  lua_Integer spare = (lua_Integer)lua_rawlen(L, base + S_POOL);
  if (spare > 0) {
    lua_rawgeti(L, base + S_POOL, spare);
    lua_pushnil(L);
    lua_rawseti(L, base + S_POOL, spare);
  } else {
    lua_pushvalue(L, base + F_NEW_STATE);
    lua_call(L, 0, 1);
    if (!lua_istable(L, -1)) luaL_error(L, "cw.search: new_state must return a table");
  }
  lua_rawseti(L, base + S_STATES, c->n + 1);
  c->owner[c->n] = dst;
  ((sblock *)dst)->slot = (uint32_t)c->n++;
}

static void tr_copy(void *dst, const void *src, void *user) {
  TR
  if (c->tables) {
    uint32_t slot = ((const sblock *)dst)->slot;
    if (slot >= (uint32_t)c->n || c->owner[slot] != dst) {
      new_slot(L, c, dst);
      b = restorestack(L, c->base), top = L->top.p, at = savestack(L, top);
    }
  }
  FN(F_COPY);
  put_state(L, c, b, top + 1, dst);
  put_state(L, c, b, top + 2, src);
  L->top.p = top + 3;
  call(L, top, 0);
}
/* out[0..n-1] from the table in slot `s` (a list of moves) */
static int take_moves(lua_State *L, sctx *c, int s, cw_search_move *out, lua_Integer n, int cap) {
  if (n > cap) luaL_error(L, "cw.search: %d moves listed, the search takes %d", (int)n, cap);
  Table *t = hvalue(s2v(restorestack(L, c->base) + s));
  for (lua_Integer i = 0; i < n; i++) out[i] = (cw_search_move)intv(geti(t, i + 1));
  return n < 0 ? 0 : (int)n;
}
static int tr_moves(const void *st, cw_search_move *out, int cap, void *user) {
  TR
  FN(F_MOVES);
  put_state(L, c, b, top + 1, st);
  if (c->tables) {
    setobj2s(L, top + 2, s2v(b + S_OUT));
    L->top.p = top + 3;
    call(L, top, 1);
    lua_Integer n = intv(RESULT());
    POP();
    return take_moves(L, c, S_OUT, out, n, cap);
  }
  setpvalue(s2v(top + 2), out);
  setivalue(s2v(top + 3), cap);
  L->top.p = top + 4;
  call(L, top, 1);
  int n = (int)intv(RESULT());
  POP();
  return n;
}
static void tr_apply(void *st, cw_search_move m, void *user) {
  TR
  FN(F_APPLY);
  put_state(L, c, b, top + 1, st);
  setivalue(s2v(top + 2), (lua_Integer)m);
  L->top.p = top + 3;
  call(L, top, 0);
}
static void tr_undo(void *st, cw_search_move m, void *user) {
  TR
  FN(F_UNDO);
  put_state(L, c, b, top + 1, st);
  setivalue(s2v(top + 2), (lua_Integer)m);
  L->top.p = top + 3;
  call(L, top, 0);
}
/* the state table a block names, with no stack use: for the rules that are fields */
static inline Table *state_table(sctx *c, const void *st) {
  lua_State *L = c->L;
  uint32_t slot = ((const sblock *)st)->slot;
  if (slot >= (uint32_t)c->n || c->owner[slot] != st) no_state(L);
  return hvalue(geti(hvalue(s2v(restorestack(L, c->base) + S_STATES)), (lua_Integer)slot + 1));
}
static int tr_turn_field(const void *st, void *user) {
  sctx *c = user;
  return (int)intv(luaH_getshortstr(state_table(c, st), c->turn_key));
}
static bool tr_terminal_field(const void *st, void *user) {
  sctx *c = user;
  const TValue *v = luaH_getshortstr(state_table(c, st), c->terminal_key);
  return !(l_isfalse(v) || (ttisinteger(v) && ivalue(v) == 0) || (ttisfloat(v) && fltvalue(v) == 0));
}
static int tr_turn(const void *st, void *user) {
  TR
  FN(F_TURN);
  put_state(L, c, b, top + 1, st);
  L->top.p = top + 2;
  call(L, top, 1);
  int r = (int)intv(RESULT());
  POP();
  return r;
}
static bool tr_terminal(const void *st, void *user) {
  TR
  FN(F_TERMINAL);
  put_state(L, c, b, top + 1, st);
  L->top.p = top + 2;
  call(L, top, 1);
  bool r = !l_isfalse(RESULT());
  POP();
  return r;
}
static void tr_evaluate(const void *st, float score[CW_SEARCH_MAX_PLAYERS], void *user) {
  TR
  FN(F_EVALUATE);
  put_state(L, c, b, top + 1, st);
  if (c->tables) {
    setobj2s(L, top + 2, s2v(b + S_SCORE));
    L->top.p = top + 3;
    call(L, top, 0);
    Table *t = hvalue(s2v(restorestack(L, c->base) + S_SCORE));
    for (int p = 0; p < c->players; p++) score[p] = (float)numv(geti(t, p + 1));
    return;
  }
  setpvalue(s2v(top + 2), score);
  L->top.p = top + 3;
  call(L, top, 0);
}
static uint64_t tr_hash(const void *st, void *user) {
  TR
  FN(F_HASH);
  put_state(L, c, b, top + 1, st);
  L->top.p = top + 2;
  call(L, top, 1);
  uint64_t r = (uint64_t)intv(RESULT());
  POP();
  return r;
}
static void tr_chance(void *st, cw_rng *rng, void *user) {
  TR
  FN(F_CHANCE);
  put_state(L, c, b, top + 1, st);
  setpvalue(s2v(top + 2), rng);
  L->top.p = top + 3;
  call(L, top, 0);
}
static float tr_priority(const void *st, cw_search_move m, void *user) {
  TR
  FN(F_PRIORITY);
  put_state(L, c, b, top + 1, st);
  setivalue(s2v(top + 2), (lua_Integer)m);
  L->top.p = top + 3;
  call(L, top, 1);
  float r = (float)numv(RESULT());
  POP();
  return r;
}
static cw_search_move tr_playout(const void *st, const cw_search_move *moves, int n, cw_rng *rng, void *user) {
  TR
  if (c->tables) { /* the moves as a table */
    int out = (int)(b - L->ci->func.p) + S_OUT;
    for (int i = 0; i < n; i++) {
      lua_pushinteger(L, (lua_Integer)moves[i]);
      lua_rawseti(L, out, i + 1);
    }
    b = restorestack(L, c->base), top = L->top.p, at = savestack(L, top);
  }
  FN(F_PLAYOUT);
  put_state(L, c, b, top + 1, st);
  if (c->tables) {
    setobj2s(L, top + 2, s2v(b + S_OUT));
  } else setpvalue(s2v(top + 2), (void *)moves);
  setivalue(s2v(top + 3), n);
  setpvalue(s2v(top + 4), rng);
  L->top.p = top + 5;
  call(L, top, 1);
  cw_search_move r = (cw_search_move)intv(RESULT());
  POP();
  return r;
}
static int tr_outcomes(const void *st, cw_search_move *out, uint32_t *weight, int cap, void *user) {
  TR
  FN(F_OUTCOMES);
  put_state(L, c, b, top + 1, st);
  if (c->tables) {
    setobj2s(L, top + 2, s2v(b + S_OUT));
    setobj2s(L, top + 3, s2v(b + S_WEIGHT));
    L->top.p = top + 4;
    call(L, top, 1);
    lua_Integer n = intv(RESULT());
    POP();
    int k = take_moves(L, c, S_OUT, out, n, cap);
    Table *w = hvalue(s2v(restorestack(L, c->base) + S_WEIGHT));
    for (int i = 0; i < k; i++) weight[i] = (uint32_t)intv(geti(w, i + 1));
    return k;
  }
  setpvalue(s2v(top + 2), out);
  setpvalue(s2v(top + 3), weight);
  setivalue(s2v(top + 4), cap);
  L->top.p = top + 5;
  call(L, top, 1);
  int n = (int)intv(RESULT());
  POP();
  return n;
}

#ifdef CW_SEARCH_FEWER_CALLS
/* visit(state, move, score) -> cw.SEARCH_VISIT_CHANCE | _TERMINAL | _LEAF: a move played, the state it leads to scored
 * and the move taken back, in one call (the engine's cw_search_game.visit) */
static int tr_visit(void *st, cw_search_move m, float *score, void *user) {
  TR
  FN(F_VISIT);
  put_state(L, c, b, top + 1, st);
  setivalue(s2v(top + 2), (lua_Integer)m);
  if (c->tables) {
    setobj2s(L, top + 3, s2v(b + S_SCORE));
  } else setpvalue(s2v(top + 3), score);
  L->top.p = top + 4;
  call(L, top, 1);
  int kind = (int)intv(RESULT());
  POP();
  if (c->tables && kind != CW_SEARCH_VISIT_CHANCE) {
    Table *t = hvalue(s2v(restorestack(L, c->base) + S_SCORE));
    for (int p = 0; p < c->players; p++) score[p] = (float)numv(geti(t, p + 1));
  }
  return kind;
}
/* priorities(state, moves, n, out): the priority of every move of a list, out[i] for moves[i] (tables: both lists as
 * tables, out[1..n]) */
static void tr_priorities(const void *st, const cw_search_move *moves, int n, float *out, void *user) {
  TR
  if (c->tables) {
    int list = (int)(b - L->ci->func.p) + S_OUT;
    for (int i = 0; i < n; i++) {
      lua_pushinteger(L, (lua_Integer)moves[i]);
      lua_rawseti(L, list, i + 1);
    }
    b = restorestack(L, c->base), top = L->top.p, at = savestack(L, top);
  }
  FN(F_PRIORITIES);
  put_state(L, c, b, top + 1, st);
  if (c->tables) {
    setobj2s(L, top + 2, s2v(b + S_OUT));
    setivalue(s2v(top + 3), n);
    setobj2s(L, top + 4, s2v(b + S_WEIGHT));
  } else {
    setpvalue(s2v(top + 2), (void *)moves);
    setivalue(s2v(top + 3), n);
    setpvalue(s2v(top + 4), out);
  }
  L->top.p = top + 5;
  call(L, top, 0);
  if (c->tables) {
    Table *t = hvalue(s2v(restorestack(L, c->base) + S_WEIGHT));
    for (int i = 0; i < n; i++) out[i] = (float)numv(geti(t, i + 1));
  }
}
#endif

/* cw_search_options from a table of its fields (missing fields are zero: the engine's defaults), or NULL for nil */
_Static_assert(sizeof(cw_search_options) == CWL_SEARCH_OPTIONS_SIZE, "cw_search_options changed: read its new fields in search_options()");
static const cw_search_options *search_options(lua_State *L, int idx, cw_search_options *o) {
  if (lua_isnoneornil(L, idx)) return NULL;
  luaL_checktype(L, idx, LUA_TTABLE);
  memset(o, 0, sizeof *o);
#define INT(f, T) (lua_getfield(L, idx, #f), o->f = (T)(lua_isboolean(L, -1) ? lua_toboolean(L, -1) : lua_tointeger(L, -1)), lua_pop(L, 1))
#define NUM(f) (lua_getfield(L, idx, #f), o->f = (float)lua_tonumber(L, -1), lua_pop(L, 1))
  INT(kind, cw_search_kind), INT(seed, uint64_t), INT(max_depth, int), INT(max_nodes, int64_t), NUM(time_ms), INT(paranoid, bool), NUM(mistake);
  INT(mistake_spread, int), NUM(uct_c), INT(playout_depth, int), INT(tree_nodes, int), INT(reward, cw_search_reward), NUM(reward_scale), INT(tt_entries, int);
#undef INT
#undef NUM
  return o;
}

/* the table of a search (pushed) and its sctx */
static sctx *ctx_of(lua_State *L, int idx) {
  const TValue *o = cwl_arg(L, idx);
  if (!o || !ttislightuserdata(o)) luaL_typeerror(L, idx, "search");
  lua_rawgetp(L, LUA_REGISTRYINDEX, &reg_key);
  lua_rawgetp(L, -1, pvalue(o));
  if (!lua_istable(L, -1)) luaL_argerror(L, idx, "not a search cw.search_new made (or one already freed)");
  lua_remove(L, -2);
  lua_rawgeti(L, -1, S_N + 1);
  sctx *c = lua_touserdata(L, -1);
  lua_pop(L, 1);
  return c;
}
/* The slots of a search call, pushed: the callbacks find the game's functions and its tables there until the call
 * returns. Returns the base to put back (a search call made from inside a callback of the same search). */
static ptrdiff_t enter(lua_State *L, sctx *c) {
  int t = lua_gettop(L); /* the search's table */
  luaL_checkstack(L, S_N + 24, NULL);
  for (int i = 0; i < S_N; i++) lua_rawgeti(L, t, i + 1);
  ptrdiff_t prev = c->base;
  c->base = savestack(L, L->top.p - S_N);
  c->L = L;
  return prev;
}

/* cw.search_new(game, options) -> search | nil: the engine's game-tree search over a game whose rules are Lua functions.
 * `game` is a table: players, and cw_search_game's functions by their names. With new_state() in it a state is a Lua
 * table: new_state() -> state, copy(dst, src), moves(state, out) -> n (out[1..n]), apply(state, move),
 * undo(state, move), turn(state) -> seat or cw.SEARCH_CHANCE, terminal(state) -> boolean, evaluate(state, score)
 * (score[1..players]), hash(state) -> integer, priority(state, move) -> number, outcomes(state, out, weight) -> n,
 * chance(state, rng), playout(state, moves, n, rng) -> move; turn and terminal may each be the name of a field of the
 * state instead (the field is the answer, read without a call). Without new_state a state is state_size bytes and the
 * functions get pointers as the C ones do (moves(state, out, cap), evaluate(state, score), outcomes(state, out, weight,
 * cap): cw.poke fills them). `options` is a table of cw_search_options' fields or nil. nil when a required function is
 * missing. A rule that raises an error ends the cw.search_* call that reached it. */
int l_search_new(lua_State *L) {
  luaL_checktype(L, 1, LUA_TTABLE);
  cw_search_options ov;
  const cw_search_options *o = search_options(L, 2, &ov);
  cw_search_game g = { 0 };
  lua_getfield(L, 1, "players");
  g.players = (int)lua_tointeger(L, -1);
  lua_getfield(L, 1, "state_size");
  g.state_size = (size_t)lua_tointeger(L, -1);
  lua_pop(L, 2);
  lua_createtable(L, S_N + 1, 0);
  int t = lua_gettop(L);
  bool has[F_N];
  TString *turn_key = NULL, *terminal_key = NULL;
  for (int i = 0; i < F_N; i++) {
    int type = lua_getfield(L, 1, fn_names[i]);
    has[i] = type == LUA_TFUNCTION;
    /* turn and terminal as the name of a field (kept in the slot, which keeps the string alive) */
    bool field = type == LUA_TSTRING && (i == F_TURN || i == F_TERMINAL) && tsvalue(s2v(L->top.p - 1))->tt == LUA_VSHRSTR;
    if (field && i == F_TURN) turn_key = tsvalue(s2v(L->top.p - 1));
    if (field && i == F_TERMINAL) terminal_key = tsvalue(s2v(L->top.p - 1));
    if (has[i] || field) lua_rawseti(L, t, i + 1);
    else lua_pushboolean(L, 0), lua_rawseti(L, t, i + 1), lua_pop(L, 1);
  }
  bool tables = has[F_NEW_STATE];
  if ((turn_key || terminal_key) && !tables) return luaL_argerror(L, 1, "turn or terminal as a field's name needs states that are tables (new_state)");
  if (tables && !has[F_COPY]) return luaL_argerror(L, 1, "a game whose states are tables (new_state) needs copy(dst, src)");
  if (tables) g.state_size = sizeof(sblock);
  if (has[F_COPY]) g.copy = tr_copy;
  if (has[F_MOVES]) g.moves = tr_moves;
  if (has[F_APPLY]) g.apply = tr_apply;
  if (has[F_UNDO]) g.undo = tr_undo;
  if (has[F_TURN]) g.turn = tr_turn;
  else if (turn_key) g.turn = tr_turn_field;
  if (has[F_TERMINAL]) g.terminal = tr_terminal;
  else if (terminal_key) g.terminal = tr_terminal_field;
  if (has[F_EVALUATE]) g.evaluate = tr_evaluate;
  if (has[F_HASH]) g.hash = tr_hash;
  if (has[F_CHANCE]) g.chance = tr_chance;
  if (has[F_PRIORITY]) g.priority = tr_priority;
  if (has[F_PLAYOUT]) g.playout = tr_playout;
  if (has[F_OUTCOMES]) g.outcomes = tr_outcomes;
#ifdef CW_SEARCH_FEWER_CALLS
  if (has[F_VISIT]) g.visit = tr_visit;
  if (has[F_PRIORITIES]) g.priorities = tr_priorities;
#endif
  sctx *c = calloc(1, sizeof *c);
  g.user = c;
  c->search = cw_search_new(&g, o);
  if (!c->search) {
    free(c);
    return 0;
  }
  c->L = L, c->tables = tables, c->players = g.players;
  c->turn_key = turn_key, c->terminal_key = terminal_key;
  c->cap = 8, c->owner = calloc((size_t)c->cap, sizeof *c->owner);
  c->n = 1, c->owner[0] = &c->root; /* slot 0: the state cw.search_start is given */
  lua_newtable(L), lua_rawseti(L, t, S_STATES + 1);
  lua_newtable(L), lua_rawseti(L, t, S_OUT + 1);
  lua_newtable(L), lua_rawseti(L, t, S_WEIGHT + 1);
  lua_createtable(L, CW_SEARCH_MAX_PLAYERS, 0);
  for (int p = 0; p < CW_SEARCH_MAX_PLAYERS; p++) lua_pushinteger(L, 0), lua_rawseti(L, -2, p + 1);
  lua_rawseti(L, t, S_SCORE + 1);
  /* the game's spare state tables: what its searches made and freed (a seat makes a search a decision) */
  if (lua_rawgetp(L, LUA_REGISTRYINDEX, &pool_key) != LUA_TTABLE) {
    lua_pop(L, 1);
    lua_newtable(L);
    lua_newtable(L);
    lua_pushliteral(L, "k");
    lua_setfield(L, -2, "__mode");
    lua_setmetatable(L, -2);
    lua_pushvalue(L, -1);
    lua_rawsetp(L, LUA_REGISTRYINDEX, &pool_key);
  }
  lua_pushvalue(L, 1);
  if (lua_rawget(L, -2) != LUA_TTABLE) {
    lua_pop(L, 1);
    lua_newtable(L);
    lua_pushvalue(L, 1);
    lua_pushvalue(L, -2);
    lua_rawset(L, -4);
  }
  lua_rawseti(L, t, S_POOL + 1);
  lua_pop(L, 1);
  lua_pushlightuserdata(L, c);
  lua_rawseti(L, t, S_N + 1);
  if (lua_rawgetp(L, LUA_REGISTRYINDEX, &reg_key) != LUA_TTABLE) {
    lua_pop(L, 1);
    lua_newtable(L);
    lua_pushvalue(L, -1);
    lua_rawsetp(L, LUA_REGISTRYINDEX, &reg_key);
  }
  lua_pushvalue(L, t);
  lua_rawsetp(L, -2, c->search);
  lua_pushlightuserdata(L, c->search);
  return 1;
}

/* cw.search_free(search): frees a search (nil is a no-op); its state tables are kept for the game's next search */
int l_search_free(lua_State *L) {
  if (lua_isnoneornil(L, 1)) return 0;
  sctx *c = ctx_of(L, 1);
  int t = lua_gettop(L);
  cw_search_free(c->search);
  /* its state tables go back to the game's spares (not slot 0: that one is the game's own state) */
  lua_rawgeti(L, t, S_STATES + 1);
  lua_rawgeti(L, t, S_POOL + 1);
  lua_Integer spare = (lua_Integer)lua_rawlen(L, -1);
  for (int i = 1; i < c->n; i++) {
    lua_rawgeti(L, -2, i + 1);
    lua_rawseti(L, -2, ++spare);
  }
  lua_rawgetp(L, LUA_REGISTRYINDEX, &reg_key);
  lua_pushnil(L);
  lua_rawsetp(L, -2, c->search);
  free(c->owner);
  free(c);
  return 0;
}

/* the state argument of start and run: a table (slot 0) or bytes */
static const void *root_arg(lua_State *L, sctx *c, int t, int idx) {
  if (!c->tables) {
    const void *p = cwl_bytes(L, idx);
    if (!p) luaL_argerror(L, idx, "a state (a pointer or a string of state_size bytes)");
    return p;
  }
  luaL_checktype(L, idx, LUA_TTABLE);
  lua_rawgeti(L, t, S_STATES + 1);
  lua_pushvalue(L, idx);
  lua_rawseti(L, -2, 1);
  lua_pop(L, 1);
  c->root.slot = 0;
  return &c->root;
}

/* cw.search_start(search, state) -> boolean: starts a search for the seat to move in `state` (a state table, or bytes
 * for a game without new_state), which is copied; false when the state is terminal or a chance node */
int l_search_start(lua_State *L) {
  sctx *c = ctx_of(L, 1);
  const void *st = root_arg(L, c, lua_gettop(L), 2);
  ptrdiff_t prev = enter(L, c);
  bool r = cw_search_start(c->search, st);
  c->base = prev;
  lua_pushboolean(L, r);
  return 1;
}
/* cw.search_step(search, ms, nodes) -> boolean: one slice of work, until `nodes` more positions (0: no limit) or `ms`
 * milliseconds (0: none); true when the answer is final (cw.search_result has it) */
int l_search_step(lua_State *L) {
  sctx *c = ctx_of(L, 1);
  float ms = (float)luaL_optnumber(L, 2, 0);
  int64_t nodes = (int64_t)luaL_optinteger(L, 3, 0);
  ptrdiff_t prev = enter(L, c);
  bool r = cw_search_step(c->search, ms, nodes);
  c->base = prev;
  lua_pushboolean(L, r);
  return 1;
}
/* cw.search_run(search, state) -> boolean, move: starts and runs to the end; the chosen move */
int l_search_run(lua_State *L) {
  sctx *c = ctx_of(L, 1);
  const void *st = root_arg(L, c, lua_gettop(L), 2);
  cw_search_move m = 0;
  ptrdiff_t prev = enter(L, c);
  bool r = cw_search_run(c->search, st, &m);
  c->base = prev;
  lua_pushboolean(L, r);
  lua_pushinteger(L, (lua_Integer)m);
  return 2;
}
/* cw.search_start_background(search, state): refused with an error: the rules are Lua functions, which run on the main
 * thread only. Spread the search over ticks with cw.search_start and cw.search_step */
int l_search_start_background(lua_State *L) {
  return luaL_error(L, "cw.search_start_background: rules written in Lua run on the main thread only (use cw.search_start and cw.search_step)");
}

#ifdef CWL_SEARCH_STANDALONE
void cwl_search_open(lua_State *L) {
  static const luaL_Reg f[] = { { "search_new", l_search_new }, { "search_free", l_search_free }, { "search_start", l_search_start },
                                { "search_step", l_search_step }, { "search_run", l_search_run }, { "search_start_background", l_search_start_background }, { NULL, NULL } };
  luaL_setfuncs(L, f, 0);
}
#endif
