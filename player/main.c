/* The Lua player: a cartwheel app whose game is Lua.
 *
 * It is the engine's scene app (project.cwproj names the main scene and the
 * input map, as for a C game) with a Lua 5.4 state on the main thread. At
 * init it runs the packed file main.lua, which defines up to three global
 * functions, the same hooks a C game gives cw_app_desc:
 *
 *   function init() end              -- once, the engine is up
 *   function fixed_update(dt) end    -- one simulation tick
 *   function update(dt) end          -- once a drawn frame, before the scene is drawn (optional: what a C game's
 *                                    -- cw_app_desc.update does; move nodes here so the frame shows them)
 *   function render(alpha) end       -- one drawn frame
 *
 * The engine's calls are the table `cw` (bind.c). `require "name"` runs the
 * packed file name.lua once and returns what it returned.
 *
 * Reload (the dev loop, docs/dev-loop.md): a host writes changed files into
 * the bytes field host.lua.inbox and sends `lua_reload`. Every file then runs
 * again from the top: main.lua, and each module as main.lua requires it. So
 *   - `persist` is the one table that outlives a reload: keep state there
 *     (or in nodes) and a reload leaves the game where it was;
 *   - a file's own locals start again (they are the new code's);
 *   - node types (cw.node_type, nodetype.c) take the new functions, and the
 *     nodes that exist follow them;
 *   - a global on_reload(), when the game defines one, runs after the files.
 * A reload is all or nothing: when a file does not compile, or running the
 * files fails, the globals, modules, hooks and node types are put back as
 * they were and the old code keeps running. When code that a reload brought
 * in fails later (an error inside a hook or a callback), the player goes back
 * to the code from before that reload. Either way the error is logged with
 * its file and line and, in a dev cart, shown on screen (overlay.c) until the
 * next reload that works.
 *
 * The collector never runs by itself: after a frame whose Lua code allocated,
 * the player runs a step sized by what was allocated, and a frame that
 * allocated nothing pays nothing. Hot functions are compiled to wasm by the
 * runtime JIT (lua-wasm-jit) where the host links them.
 *
 * Debug fields (cartwheel/debug.h): the clock-dependent ones are named host.* so checks that compare a run's state
 * across hosts leave them out: host.lua.us_total, host.lua.us_frame, host.lua.gc_us_total, host.lua.gc_us_max,
 * host.lua.gc_us_last, host.lua.jit_bytes (compiled modules carry addresses, so their size follows the memory
 * layout); then lua.frames,
 * lua.gc_steps,
 * lua.alloc_frames, lua.heap_kb, lua.arena_kb (how far into its private arena the Lua heap reaches: the same on
 * every run and backend, since Lua's addresses are), lua.signals (connections holding a Lua function now), lua.arena_overflow (pieces taken from the cart's heap once the
 * arena filled: 0 while every Lua address is the arena's), lua.errors, lua.jit_on, lua.jit_compiled,
 * lua.jit_failed, lua.jit_rejected, lua.jit_specialized, lua.jit_bails, host.lua.jit_emit_us and host.lua.jit_link_us (the
 * time compiling has taken so far: the JIT writing its modules, the host linking them), host.lua.jit_max_us and
 * host.lua.jit_max_fn (the longest single compile and the function it was),
 * lua.calls, lua.generation (1 at start, +1 per reload that took), lua.reloads,
 * lua.reverts, lua.error_shown (1 while the error panel is drawn), lua.error
 * (its text), host.lua.load_us (running the files at start), host.lua.compile_us
 * (of that: turning the files into functions, parsing source or reading
 * bytecode), host.lua.reload_us (the last reload), host.lua.inbox.
 * Debug commands: lua_errors, lua_jit [on|off|budget <n>], lua_gc [collect|reset|gen|inc], lua_frames [n], lua_take, lua_has <file>...,
 * lua_reload, lua_overlay [on|off], lua_src <file> <hex|->, lua_eval <hex source>. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/profile.h"
#include "cartwheel/project.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/shell.h"
#include "cartwheel/vfs.h"

#include "cwl.h"

#ifdef LJIT
#include "lstate.h" /* the stack's size and the call records (heap_held) */
#include "ljit.h"
void luaJ_getstats(int out[8]); /* patches/lua-wasm-jit */
extern unsigned long long (*luaJ_clock)(void);
void luaJ_gettimes(double out[3], const char **what);
static unsigned long long jit_clock(void) { return cw_profile_now_ns(); }
/* The JIT compiles at most this many modules a frame once the game is loaded (during loading: as many as turn hot).
 * The functions a game calls once a frame all reach the JIT's threshold in the same frame, and a host that compiles
 * inside the link call stalled that frame for all of them (Tramontane: forty functions in two frames, 9.9 ms of
 * hooks); they now arrive over the frames after it. A function entered or looping 1024 times within one frame is
 * compiled at once, budget or not (a search's rules, a long loop). Counts, so a run compiles the same functions in the
 * same frames every time. `lua_jit budget <n>` sets it (0: no limit). */
#ifndef CWL_JIT_FRAME_MODULES
#define CWL_JIT_FRAME_MODULES 3
#endif
extern int luaJ_framebudget;
void luaJ_newframe(void);
static float jit_emit_us, jit_link_us, jit_max_us; /* compiling so far: modules written, the host linking them; the longest one */
static char jit_max_fn[160];
#endif

lua_State *cwl_L;
cwl_stats cwl_st;

static int ref_init = LUA_NOREF, ref_fixed = LUA_NOREF, ref_update = LUA_NOREF, ref_render = LUA_NOREF;

/* reload state */
static uint32_t generation, reloads, reverts;
static bool have_prev;      /* registry "cwl.prev" holds the code from before the last reload */
static bool revert_pending; /* code a reload brought in failed: go back to cwl.prev at the next hook */
static bool in_load;        /* the files are running (start or reload): an error there is the loader's to handle */
static char error_text[1024]; /* what the panel shows; empty: no error */
static char error_note[160];
static int32_t error_shown;
static bool overlay_on = CWL_DEV;
static float load_us, compile_us, reload_us;
static double compile_ns;
#define INBOX_CAP (256 * 1024)
static char *inbox;
static size_t heap_last;
static double frame_us;
static float us_fixed, us_update, us_render; /* the last frame, split by hook (host.lua.us_fixed, host.lua.us_update, host.lua.us_render) */
static double fixed_us;
static int32_t gc_gen; /* lua.gc_gen: 1 while the collector is generational */
static float arena_kb; /* lua.arena_kb, lua.arena_overflow */

/* the last frames, for lua_frames: the frame period (render to render), the hooks and the tick hook, microseconds */
#define NRING 1024
static float ring_period[NRING], ring_hooks[NRING], ring_fixed[NRING];
static uint64_t last_render_ns;
static uint32_t arena_overflow;

/* ── Lua's own output: one log line per newline ─────────────────────── */

static char linebuf[2048];
static size_t linelen;

void cwl_write(const char *s, size_t len) {
  for (size_t i = 0; i < len; i++) {
    if (s[i] == '\n') {
      linebuf[linelen] = 0;
      cw_info("%s", linebuf);
      linelen = 0;
    } else if (linelen < sizeof linebuf - 1) linebuf[linelen++] = s[i];
  }
}

void cwl_writef(const char *fmt, const char *arg) {
  char buf[1024];
  snprintf(buf, sizeof buf, fmt, arg);
  cwl_write(buf, strlen(buf));
}

/* ── calling into Lua ───────────────────────────────────────────────── */

/* every call's message handler */
static int traceback(lua_State *L) {
  const char *m = lua_tostring(L, 1);
  if (!m) m = lua_pushfstring(L, "(error object is a %s value)", luaL_typename(L, 1));
  luaL_traceback(L, L, m, 1);
  return 1;
}

static char last_error[1024];

/* the error the panel shows: the message without its traceback (the log has that) */
static void error_set(const char *msg, const char *note) {
  snprintf(error_text, sizeof error_text, "%s", msg);
  char *tb = strstr(error_text, "\nstack traceback:");
  if (tb) *tb = 0;
  snprintf(error_note, sizeof error_note, "%s", note);
}

bool cwl_call(int nargs, int nresults, const char *what) {
  lua_State *L = cwl_L;
  cwl_st.calls++;
  /* the handler goes under the function: a call can come from inside another (a signal or a shell hook reached
   * from a cw.* call), where stack indices belong to that C function */
  int base = lua_gettop(L) - nargs;
  lua_pushcfunction(L, traceback);
  lua_insert(L, base);
  if (lua_pcall(L, nargs, nresults, base) == LUA_OK) {
    lua_remove(L, base);
    return true;
  }
  const char *e = lua_tostring(L, -1);
  cwl_st.errors++;
  if (e && strncmp(e, last_error, sizeof last_error - 1)) { /* a new message: log it (not once a frame) */
    snprintf(last_error, sizeof last_error, "%s", e);
    cw_error("lua: %s: %s", what, e);
  }
  if (!in_load) {
    error_set(e ? e : "error", have_prev ? "Going back to the code from before the last reload." : "Save the file to try again.");
    if (have_prev) revert_pending = true;
  }
  lua_pop(L, 2);
  return false;
}

/* ── files: the packed .lua files, or the source a reload sent ──────── */

#define SENT_MAX 128
typedef struct sent_file {
  char name[96];
  char *src;
  size_t len, cap;
} sent_file;
static sent_file sent[SENT_MAX];

static sent_file *sent_find(const char *name, bool make) {
  for (int i = 0; i < SENT_MAX; i++)
    if (sent[i].src && !strcmp(sent[i].name, name)) return &sent[i];
  if (!make) return NULL;
  for (int i = 0; i < SENT_MAX; i++)
    if (!sent[i].src) {
      snprintf(sent[i].name, sizeof sent[i].name, "%s", name);
      sent[i].cap = 4096;
      sent[i].src = malloc(sent[i].cap);
      sent[i].len = 0;
      return &sent[i];
    }
  return NULL;
}

/* the chunk of `file` on the stack; false (and a message on the stack) when it is missing or does not compile */
static bool load_file(lua_State *L, const char *file) {
  char chunk[96];
  snprintf(chunk, sizeof chunk, "@%s", file);
  sent_file *s = sent_find(file, false);
  uint64_t t0 = cw_profile_now_ns();
  if (s) {
    bool ok = luaL_loadbuffer(L, s->src, s->len, chunk) == LUA_OK;
    compile_ns += (double)(cw_profile_now_ns() - t0);
    return ok;
  }
  size_t len = 0;
  char *src = cw_vfs_exists(file) ? cw_vfs_read(file, &len) : NULL;
  if (!src) {
    lua_pushfstring(L, "%s is not in the pack (list it in the pack's manifest)", file);
    return false;
  }
  t0 = cw_profile_now_ns(); /* not the read: the pack's own work is the same for source and bytecode */
  int st = luaL_loadbuffer(L, src, len, chunk);
  compile_ns += (double)(cw_profile_now_ns() - t0);
  free(src);
  return st == LUA_OK;
}

static int l_require(lua_State *L) {
  const char *name = luaL_checkstring(L, 1);
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.loaded");
  if (lua_getfield(L, -1, name) != LUA_TNIL) return 1;
  lua_pop(L, 1);
  char file[96];
  snprintf(file, sizeof file, "%s.lua", name);
  for (char *c = file; c[4]; c++)
    if (*c == '.') *c = '/'; /* a.b is a/b.lua */
  if (!load_file(L, file)) return lua_error(L);
  lua_pushvalue(L, 1);
  lua_call(L, 1, 1);
  if (lua_isnil(L, -1)) {
    lua_pop(L, 1);
    lua_pushboolean(L, 1);
  }
  lua_pushvalue(L, -1);
  lua_setfield(L, -3, name);
  return 1;
}

static int l_fround(lua_State *L) {
  lua_pushnumber(L, (lua_Number)(float)luaL_checknumber(L, 1));
  return 1;
}

static void take_hook(lua_State *L, const char *name, int *ref) {
  luaL_unref(L, LUA_REGISTRYINDEX, *ref);
  *ref = LUA_NOREF;
  if (lua_getglobal(L, name) == LUA_TFUNCTION) *ref = luaL_ref(L, LUA_REGISTRYINDEX);
  else lua_pop(L, 1);
}

static size_t heap_bytes(void);
static size_t heap_held(void);

/* ── running the files, and going back ──────────────────────────────── */

/* a shallow copy of the table at idx, pushed */
static void table_copy(lua_State *L, int idx) {
  idx = lua_absindex(L, idx);
  lua_newtable(L);
  lua_pushnil(L);
  while (lua_next(L, idx)) {
    lua_pushvalue(L, -2);
    lua_insert(L, -2);
    lua_rawset(L, -4);
  }
}

/* the table at idx takes exactly the entries of the table at from (the table itself stays: code holds it) */
static void table_assign(lua_State *L, int idx, int from) {
  idx = lua_absindex(L, idx), from = lua_absindex(L, from);
  lua_pushnil(L);
  while (lua_next(L, idx)) {
    lua_pop(L, 1);
    lua_pushvalue(L, -1);
    lua_pushnil(L);
    lua_rawset(L, idx);
  }
  lua_pushnil(L);
  while (lua_next(L, from)) {
    lua_pushvalue(L, -2);
    lua_insert(L, -2);
    lua_rawset(L, idx);
  }
}

static void hook_from(lua_State *L, int idx, const char *name, int *ref) {
  luaL_unref(L, LUA_REGISTRYINDEX, *ref);
  *ref = LUA_NOREF;
  if (lua_getfield(L, idx, name) == LUA_TFUNCTION) *ref = luaL_ref(L, LUA_REGISTRYINDEX);
  else lua_pop(L, 1);
}

/* the code as it stands, pushed: the globals, the modules, the node types and the hooks */
static void snapshot_push(lua_State *L) {
  lua_newtable(L);
  lua_pushglobaltable(L);
  table_copy(L, -1);
  lua_setfield(L, -3, "G");
  lua_pop(L, 1);
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.loaded");
  lua_setfield(L, -2, "loaded");
  cwl_nodetype_snapshot(L);
  lua_setfield(L, -2, "types");
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_init);
  lua_setfield(L, -2, "init");
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_fixed);
  lua_setfield(L, -2, "fixed_update");
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_update);
  lua_setfield(L, -2, "update");
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_render);
  lua_setfield(L, -2, "render");
}

/* put the code back as the snapshot at idx has it */
static void snapshot_restore(lua_State *L, int idx) {
  idx = lua_absindex(L, idx);
  lua_pushglobaltable(L);
  lua_getfield(L, idx, "G");
  table_assign(L, -2, -1);
  lua_pop(L, 2);
  lua_getfield(L, idx, "loaded");
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.loaded");
  lua_getfield(L, idx, "types");
  cwl_nodetype_restore(L);
  hook_from(L, idx, "init", &ref_init);
  hook_from(L, idx, "fixed_update", &ref_fixed);
  hook_from(L, idx, "update", &ref_update);
  hook_from(L, idx, "render", &ref_render);
}

/* main.lua from the top (every module runs again as it is required) and the hooks it defines; false, and the
 * message in err, when it is missing, does not compile or fails */
static bool run_files(char *err, size_t n) {
  lua_State *L = cwl_L;
  lua_newtable(L);
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.loaded");
  if (!load_file(L, "main.lua")) {
    snprintf(err, n, "%s", lua_tostring(L, -1));
    lua_pop(L, 1);
    cwl_st.errors++;
    cw_error("lua: %s", err);
    return false;
  }
  last_error[0] = 0;
  if (!cwl_call(0, 0, "main.lua")) {
    snprintf(err, n, "%s", last_error);
    return false;
  }
  take_hook(L, "init", &ref_init);
  take_hook(L, "fixed_update", &ref_fixed);
  take_hook(L, "update", &ref_update);
  take_hook(L, "render", &ref_render);
  return true;
}

/* Every file again, all or nothing. */
static bool reload_all(char *err, size_t n) {
  lua_State *L = cwl_L;
  /* every file sent compiles, or nothing runs */
  for (int i = 0; i < SENT_MAX; i++) {
    if (!sent[i].src) continue;
    char chunk[112];
    snprintf(chunk, sizeof chunk, "@%.*s", (int)sizeof chunk - 2, sent[i].name);
    if (luaL_loadbuffer(L, sent[i].src, sent[i].len, chunk) != LUA_OK) {
      snprintf(err, n, "%s", lua_tostring(L, -1));
      lua_pop(L, 1);
      cwl_st.errors++;
      cw_error("lua: %s", err);
      return false;
    }
    lua_pop(L, 1);
  }
  snapshot_push(L);
  in_load = true;
  bool ok = run_files(err, n);
  if (ok && generation == 0 && ref_init != LUA_NOREF) { /* the files never ran before: this is the start */
    lua_rawgeti(L, LUA_REGISTRYINDEX, ref_init);
    last_error[0] = 0;
    ok = cwl_call(0, 0, "init");
    if (!ok) snprintf(err, n, "%s", last_error);
  } else if (ok) {
    if (lua_getglobal(L, "on_reload") == LUA_TFUNCTION) {
      last_error[0] = 0;
      ok = cwl_call(0, 0, "on_reload");
      if (!ok) snprintf(err, n, "%s", last_error);
    } else lua_pop(L, 1);
  }
  in_load = false;
  if (!ok) {
    snapshot_restore(L, -1);
    lua_pop(L, 1);
    last_error[0] = 0;
    return false;
  }
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.prev");
  have_prev = generation > 0;
  generation++;
  reloads++;
  revert_pending = false;
  error_text[0] = 0;
  last_error[0] = 0;
  lua_gc(L, LUA_GCCOLLECT, 0); /* the code before last goes now, not as steps during play */
  heap_last = heap_held();
  return true;
}

/* code a reload brought in failed while running: back to the code from before that reload */
static void revert(void) {
  lua_State *L = cwl_L;
  revert_pending = false;
  if (!have_prev) return;
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.prev");
  snapshot_restore(L, -1);
  lua_pop(L, 1);
  lua_pushnil(L);
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.prev");
  have_prev = false;
  reverts++;
  last_error[0] = 0;
  snprintf(error_note, sizeof error_note, "Running the code from before the last reload. Save the file to try again.");
  cw_error("lua: the reloaded code failed: running the code from before that reload until the next one");
}

/* ── the collector: a step after a frame that allocated, none otherwise ─ */

static size_t heap_bytes(void) {
  return (size_t)lua_gc(cwl_L, LUA_GCCOUNT, 0) * 1024 + (size_t)lua_gc(cwl_L, LUA_GCCOUNTB, 0);
}

/* What the game's code holds: the Lua heap without the Lua stack and its call records. The collector shrinks both
 * whenever it passes the main thread between frames (the stack is nearly empty then), and the next frame's calls grow
 * them back. Counted as an allocation, that growth asked for a collector step every frame after any frame that
 * really allocated, each of which shrank them again: a game that allocated once paid a step a frame for good
 * (Tramontane on a person's turn: 704 bytes of stack and 110 to 220 of call records a frame). */
static size_t heap_held(void) {
  lua_State *L = cwl_L;
  size_t all = heap_bytes(), own = (size_t)stacksize(L) * sizeof(StackValue) + (size_t)L->nci * sizeof(CallInfo);
#ifdef CWL_GC_COUNT_STACK /* a control build: the stack's growth counts again */
  own = 0;
#endif
  return all > own ? all - own : 0;
}

static void gc_after_frame(void) {
  size_t now = heap_held();
  if (now > heap_last) {
    cwl_st.alloc_frames++;
    int kb = (int)((now - heap_last) >> 10);
    uint64_t t0 = cw_profile_now_ns();
    lua_gc(cwl_L, LUA_GCSTEP, kb > 0 ? kb : 1);
    float us = (float)((double)(cw_profile_now_ns() - t0) * 1e-3);
    cwl_st.gc_steps++;
    cwl_st.gc_us_total += us;
    cwl_st.gc_us_last = us;
    if (us > cwl_st.gc_us_max) cwl_st.gc_us_max = us;
    now = heap_held();
  }
  heap_last = now;
  cwl_st.heap_kb = (float)heap_bytes() / 1024.0f;
  cwl_arena_measure();
  arena_kb = (float)cwl_arena.reach / 1024.0f;
  arena_overflow = cwl_arena.overflow;
}

/* ── debug commands ─────────────────────────────────────────────────── */

static int hexval(int c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }

static void cmd_jit(int argc, const char **argv, cw_reply *r) {
#ifdef LJIT
  if (argc > 2 && !strcmp(argv[1], "budget")) luaJ_framebudget = atoi(argv[2]) > 0 ? atoi(argv[2]) : 0;
  else if (argc > 1) luaJ_on = !strcmp(argv[1], "on");
  cw_reply_printf(r, "{\"jit\":%d,\"budget\":%d}", luaJ_on, luaJ_framebudget);
#else
  (void)argc, (void)argv;
  cw_reply_printf(r, "{\"jit\":0}");
#endif
}

static void gc_mode(bool generational) {
  if (generational) lua_gc(cwl_L, LUA_GCGEN, 0, 0);
  else lua_gc(cwl_L, LUA_GCINC, 0, 0, 0);
  gc_gen = generational;
  heap_last = heap_held(); /* changing the mode collects */
}

static void cmd_gc(int argc, const char **argv, cw_reply *r) {
  if (argc > 1 && !strcmp(argv[1], "collect")) {
    lua_gc(cwl_L, LUA_GCCOLLECT, 0);
    heap_last = heap_held();
  }
  if (argc > 1 && !strcmp(argv[1], "gen")) gc_mode(true);
  if (argc > 1 && !strcmp(argv[1], "inc")) gc_mode(false);
  if (argc > 1 && !strcmp(argv[1], "reset")) cwl_st.gc_us_max = 0;
  cw_reply_printf(r, "{\"heap_kb\":%.1f,\"heap_bytes\":%u,\"steps\":%u,\"max_us\":%.1f,\"mode\":\"%s\"}", (double)heap_bytes() / 1024.0, (unsigned)heap_bytes(),
                  cwl_st.gc_steps, (double)cwl_st.gc_us_max, gc_gen ? "gen" : "inc");
}

static void cmd_errors(int argc, const char **argv, cw_reply *r) {
  (void)argc, (void)argv;
  cw_reply_printf(r, "{\"errors\":%u,\"last\":", cwl_st.errors);
  cw_reply_str(r, last_error);
  cw_reply_printf(r, "}");
}

static int cmp_float(const void *a, const void *b) { return (*(const float *)a > *(const float *)b) - (*(const float *)a < *(const float *)b); }
static void ring_stats(const float *ring, int n, float *p50, float *p95) {
  static float sorted[NRING];
  for (int i = 0; i < n; i++) sorted[i] = ring[(cwl_st.frames - 1 - (uint32_t)i) % NRING];
  qsort(sorted, (size_t)n, sizeof *sorted, cmp_float);
  *p50 = sorted[n / 2];
  *p95 = sorted[(n * 95) / 100];
}

/* lua_frames [n]: the frame period and the hooks over the last n frames (at most 1023), median and 95th percentile;
 * the reply also goes to the log, for hosts that return no replies */
static void cmd_frames(int argc, const char **argv, cw_reply *r) {
  int n = argc > 1 ? atoi(argv[1]) : 600;
  if (n > NRING - 1) n = NRING - 1;
  if ((uint32_t)n > cwl_st.frames - 1) n = (int)cwl_st.frames - 1;
  if (n < 2) { cw_reply_error(r, "not enough frames yet"); return; }
  float p50, p95, h50, h95, f50, f95;
  ring_stats(ring_period, n, &p50, &p95);
  ring_stats(ring_hooks, n, &h50, &h95);
  ring_stats(ring_fixed, n, &f50, &f95);
  char buf[320];
  snprintf(buf, sizeof buf, "{\"frames\":%d,\"period_us_p50\":%.1f,\"period_us_p95\":%.1f,\"hooks_us_p50\":%.1f,\"hooks_us_p95\":%.1f,\"fixed_us_p50\":%.1f,\"fixed_us_p95\":%.1f,\"jit_on\":%d,\"jit_compiled\":%d}",
           n, (double)p50, (double)p95, (double)h50, (double)h95, (double)f50, (double)f95, (int)cwl_st.jit_on, (int)cwl_st.jit_compiled);
  cw_info("lua_frames %s", buf);
  cw_reply_printf(r, "%s", buf);
}

/* lua_src <file> -      forget the source sent for it (the packed file is used again)
 * lua_src <file> <hex>  append to the source sent for it */
static void cmd_src(int argc, const char **argv, cw_reply *r) {
  if (argc < 3) { cw_reply_error(r, "usage: lua_src <file> <hex|->"); return; }
  sent_file *s = sent_find(argv[1], true);
  if (!s) { cw_reply_error(r, "too many files sent"); return; }
  if (!strcmp(argv[2], "-")) {
    s->len = 0;
    cw_reply_printf(r, "{\"file\":\"%s\",\"bytes\":0}", argv[1]);
    return;
  }
  size_t n = strlen(argv[2]) / 2;
  if (s->len + n + 1 > s->cap) {
    s->cap = (s->len + n + 1) * 2;
    s->src = realloc(s->src, s->cap);
  }
  for (size_t i = 0; i < n; i++) s->src[s->len++] = (char)(hexval(argv[2][i * 2]) << 4 | hexval(argv[2][i * 2 + 1]));
  cw_reply_printf(r, "{\"file\":\"%s\",\"bytes\":%u}", argv[1], (unsigned)s->len);
}

/* the files a host wrote into the inbox become the sources sent: "cwl1\n", then per file "<name> <bytes>\n" and
 * that many bytes, a NUL after the last (a file given -1 bytes is forgotten: the packed one is used again).
 * Returns how many it took, -1 when the inbox is not in that format. */
static int inbox_take(void) {
  if (!inbox || !inbox[0]) return 0;
  const char *p = inbox, *end = inbox + INBOX_CAP;
  int n = 0;
  bool ok = !strncmp(p, "cwl1\n", 5);
  p += 5;
  while (ok && p < end && *p) {
    const char *nl = memchr(p, '\n', (size_t)(end - p));
    char line[160];
    if (!nl || nl - p >= (long)sizeof line) { ok = false; break; }
    memcpy(line, p, (size_t)(nl - p));
    line[nl - p] = 0;
    char *sp = strrchr(line, ' ');
    if (!sp || sp == line || strlen(line) - strlen(sp) >= sizeof sent[0].name) { ok = false; break; }
    *sp = 0;
    long len = strtol(sp + 1, NULL, 10);
    p = nl + 1;
    sent_file *s = sent_find(line, len >= 0);
    if (len < 0) {
      if (s) { free(s->src); s->src = NULL; }
    } else {
      if (!s || p + len > end) { ok = false; break; }
      if ((size_t)len + 1 > s->cap) {
        s->cap = (size_t)len + 1;
        s->src = realloc(s->src, s->cap);
      }
      memcpy(s->src, p, (size_t)len);
      s->len = (size_t)len;
      p += len;
    }
    n++;
  }
  inbox[0] = 0;
  return ok ? n : -1;
}

static void cmd_take(int argc, const char **argv, cw_reply *r) {
  (void)argc, (void)argv;
  int n = inbox_take();
  if (n < 0) cw_reply_error(r, "host.lua.inbox is not in the format lua_take reads (see its help)");
  else cw_reply_printf(r, "{\"files\":%d}", n);
}

/* lua_reload: the inbox, then every file again */
static void cmd_reload(int argc, const char **argv, cw_reply *r) {
  (void)argc, (void)argv;
  int took = inbox_take();
  if (took < 0) { cw_reply_error(r, "host.lua.inbox is not in the format lua_take reads (see its help)"); return; }
  char err[1024];
  uint64_t t0 = cw_profile_now_ns();
  bool ok = reload_all(err, sizeof err);
  reload_us = (float)((double)(cw_profile_now_ns() - t0) * 1e-3);
  if (!ok) {
    error_set(err, "The old code keeps running. Save the file to try again.");
    cw_reply_error(r, "%s", error_text);
    return;
  }
  cw_reply_printf(r, "{\"reloaded\":true,\"files\":%d,\"generation\":%u,\"frame\":%u,\"us\":%.0f}", took, generation, cwl_st.frames, (double)reload_us);
}

/* lua_has <file>...: for each, 1 when the cart has it (in its pack, or sent), else 0 */
static void cmd_has(int argc, const char **argv, cw_reply *r) {
  cw_reply_printf(r, "{\"has\":[");
  for (int i = 1; i < argc; i++) cw_reply_printf(r, "%s%d", i > 1 ? "," : "", sent_find(argv[i], false) || cw_vfs_exists(argv[i]) ? 1 : 0);
  cw_reply_printf(r, "]}");
}

static void cmd_overlay(int argc, const char **argv, cw_reply *r) {
  if (argc > 1) overlay_on = !strcmp(argv[1], "on");
  cw_reply_printf(r, "{\"overlay\":%d,\"error\":", overlay_on);
  cw_reply_str(r, error_text);
  cw_reply_printf(r, "}");
}

/* lua_eval <hex source>: run a chunk; its first result, as text */
static void cmd_eval(int argc, const char **argv, cw_reply *r) {
  if (argc < 2) { cw_reply_error(r, "usage: lua_eval <hex source>"); return; }
  size_t n = strlen(argv[1]) / 2;
  char *src = malloc(n + 1);
  for (size_t i = 0; i < n; i++) src[i] = (char)(hexval(argv[1][i * 2]) << 4 | hexval(argv[1][i * 2 + 1]));
  lua_State *L = cwl_L;
  uint32_t errors = cwl_st.errors;
  last_error[0] = 0;
  bool was = in_load;
  in_load = true; /* a tool's chunk failing is the tool's error: no panel, no going back */
  if (luaL_loadbuffer(L, src, n, "=eval") != LUA_OK) {
    cw_reply_error(r, "%s", lua_tostring(L, -1));
    lua_pop(L, 1);
  } else if (cwl_call(0, 1, "eval")) {
    cw_reply_str(r, luaL_tolstring(L, -1, NULL));
    lua_pop(L, 2);
  } else cw_reply_error(r, "%s", cwl_st.errors != errors && last_error[0] ? last_error : "error");
  in_load = was;
  last_error[0] = 0;
  free(src);
}

/* ── the app's hooks ────────────────────────────────────────────────── */

static void jit_fields(void) {
#ifdef LJIT
  int s[8];
  luaJ_getstats(s);
  cwl_st.jit_on = luaJ_on;
  cwl_st.jit_compiled = s[0];
  cwl_st.jit_failed = s[1];
  cwl_st.jit_rejected = s[2];
  cwl_st.jit_specialized = s[3];
  cwl_st.jit_bails = s[4];
  cwl_st.jit_bytes = s[5];
  double t[3];
  const char *what = "";
  luaJ_gettimes(t, &what);
  jit_emit_us = (float)t[0], jit_link_us = (float)t[1];
  if ((float)t[2] != jit_max_us) {
    jit_max_us = (float)t[2];
    snprintf(jit_max_fn, sizeof jit_max_fn, "%s", what);
  }
#endif
}

/* an error outside any protected call (the player makes none): say it, then stop */
static int panic(lua_State *L) {
  const char *m = lua_tostring(L, -1);
  CW_FATAL("lua: unprotected error: %s", m ? m : "(not a string)");
  return 0;
}

static void init(void *user) {
  (void)user;
  static const luaL_Reg libs[] = { { LUA_GNAME, luaopen_base },       { LUA_COLIBNAME, luaopen_coroutine }, { LUA_TABLIBNAME, luaopen_table },
                                   { LUA_STRLIBNAME, luaopen_string }, { LUA_MATHLIBNAME, luaopen_math },    { LUA_UTF8LIBNAME, luaopen_utf8 },
                                   { LUA_DBLIBNAME, luaopen_debug },   { NULL, NULL } };
#ifdef CWL_NO_ARENA
  lua_State *L = cwl_L = luaL_newstate(); /* a control build: Lua on the cart's heap, shared with the engine's threads */
#else
  lua_State *L = cwl_L = lua_newstate(cwl_arena_alloc, NULL);
#endif
  if (!L) { cw_error("lua: cannot create a state"); return; }
  lua_atpanic(L, panic);
  lua_gc(L, LUA_GCSTOP, 0); /* the player steps it (gc_after_frame) */
#ifdef CWL_GC_GEN
  gc_mode(true);
#endif
  for (const luaL_Reg *lib = libs; lib->func; lib++) {
    luaL_requiref(L, lib->name, lib->func, 1);
    lua_pop(L, 1);
  }
  /* the same random numbers on every run and host (stock Lua seeds from the clock and an address) */
  if (luaL_dostring(L, "math.randomseed(20261208, 0)")) cw_error("lua: math.randomseed failed");
  lua_settop(L, 0);
  lua_getglobal(L, "math");
  lua_pushcfunction(L, l_fround); /* a number as the nearest 32-bit float (what the engine stores) */
  lua_setfield(L, -2, "fround");
  lua_pop(L, 1);
  lua_newtable(L);
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.loaded");
  lua_pushcfunction(L, l_require);
  lua_setglobal(L, "require");
  lua_newtable(L);
  lua_setglobal(L, "persist");
  cwl_open_cw(L);
  cwl_open_nodetype(L); /* cw.node_type */
#ifdef LJIT
  luaopen_wcljit(L);
  lua_setfield(L, -2, "jit");
#ifdef CWL_JIT_OFF
  luaJ_on = 0; /* the control build: the interpreter alone */
#endif
#endif
  lua_setglobal(L, "cw");

#ifdef CWL_PLAYER_PROGRAMS
  cwl_programs_fields(); /* programs.c: the player's program table and the states built at run time */
#endif
  cw_debug_field("host.lua.us_total", &cwl_st.lua_us_total, CW_DBG_F64, 1);
  cw_debug_field("host.lua.gc_us_total", &cwl_st.gc_us_total, CW_DBG_F64, 1);
  cw_debug_f32("host.lua.us_frame", &cwl_st.lua_us_frame);
  cw_debug_f32("host.lua.us_fixed", &us_fixed);
  cw_debug_f32("host.lua.us_update", &us_update);
  cw_debug_f32("host.lua.us_render", &us_render);
  cw_debug_f32("host.lua.gc_us_max", &cwl_st.gc_us_max);
  cw_debug_f32("host.lua.gc_us_last", &cwl_st.gc_us_last);
  cw_debug_f32("lua.heap_kb", &cwl_st.heap_kb);
  cw_debug_f32("lua.arena_kb", &arena_kb);
  cw_debug_u32("lua.arena_overflow", &arena_overflow);
  cw_debug_u32("lua.signals", &cwl_signals_live);
  cw_debug_i32("lua.gc_gen", &gc_gen);
  cw_debug_u32("lua.frames", &cwl_st.frames);
  cw_debug_u32("lua.gc_steps", &cwl_st.gc_steps);
  cw_debug_u32("lua.alloc_frames", &cwl_st.alloc_frames);
  cw_debug_u32("lua.errors", &cwl_st.errors);
  cw_debug_u32("lua.calls", &cwl_st.calls);
  cw_debug_i32("lua.jit_on", &cwl_st.jit_on);
  cw_debug_i32("lua.jit_compiled", &cwl_st.jit_compiled);
  cw_debug_i32("lua.jit_failed", &cwl_st.jit_failed);
  cw_debug_i32("lua.jit_rejected", &cwl_st.jit_rejected);
  cw_debug_i32("lua.jit_specialized", &cwl_st.jit_specialized);
  cw_debug_i32("lua.jit_bails", &cwl_st.jit_bails);
  cw_debug_i32("host.lua.jit_bytes", &cwl_st.jit_bytes);
#ifdef LJIT
  luaJ_clock = jit_clock;
  cw_debug_f32("host.lua.jit_emit_us", &jit_emit_us);
  cw_debug_f32("host.lua.jit_link_us", &jit_link_us);
  cw_debug_f32("host.lua.jit_max_us", &jit_max_us);
  cw_debug_bytes("host.lua.jit_max_fn", jit_max_fn, sizeof jit_max_fn);
#endif
  cw_debug_command("lua_jit", "lua_jit [on|off|budget <n>]: the runtime JIT's switch (off: the interpreter alone); budget: the modules it compiles a frame (0: no limit)", cmd_jit);
  cw_debug_command("lua_gc", "lua_gc [collect|reset|gen|inc]: the Lua heap; collect runs a full collection, reset clears the longest step, gen and inc switch the collector between generational and incremental", cmd_gc);
  cw_debug_command("lua_frames", "lua_frames [n]: the frame period and the time in the game's hooks over the last n frames (median, 95th percentile)", cmd_frames);
  cw_debug_command("lua_errors", "lua_errors: how many Lua errors so far, and the last one", cmd_errors);
  inbox = calloc(1, INBOX_CAP);
  cw_debug_bytes("host.lua.inbox", inbox, INBOX_CAP);
  cw_debug_bytes("lua.error", error_text, sizeof error_text);
  cw_debug_i32("lua.error_shown", &error_shown);
  cw_debug_u32("lua.generation", &generation);
  cw_debug_u32("lua.reloads", &reloads);
  cw_debug_u32("lua.reverts", &reverts);
  cw_debug_f32("host.lua.load_us", &load_us);
  cw_debug_f32("host.lua.compile_us", &compile_us);
  cw_debug_f32("host.lua.reload_us", &reload_us);
  cw_debug_command("lua_src", "lua_src <file> <hex|->: send a file's new source (appended; - forgets it)", cmd_src);
  cw_debug_command("lua_take", "lua_take: take the files written into host.lua.inbox (\"cwl1\\n\" then, per file, \"<name> <bytes>\\n\" and the bytes)", cmd_take);
  cw_debug_command("lua_reload", "lua_reload: take the inbox, then run every file again (all or nothing: on an error the old code keeps running)", cmd_reload);
  cw_debug_command("lua_has", "lua_has <file>...: which of the files the cart has (packed or sent): 1 or 0 each", cmd_has);
  cw_debug_command("lua_overlay", "lua_overlay [on|off]: the on-screen error panel", cmd_overlay);
  cw_debug_command("lua_eval", "lua_eval <hex source>: run a chunk, reply with its first result", cmd_eval);

  uint64_t t0 = cw_profile_now_ns();
  compile_ns = 0;
  char err[1024];
  in_load = true;
  if (run_files(err, sizeof err)) generation = 1;
  else error_set(err, "Save the file to try again.");
  in_load = false;
  load_us = (float)((double)(cw_profile_now_ns() - t0) * 1e-3);
  compile_us = (float)(compile_ns * 1e-3);
  if (ref_init != LUA_NOREF) {
    lua_rawgeti(L, LUA_REGISTRYINDEX, ref_init);
    cwl_call(0, 0, "init");
  }
#ifdef LJIT
  luaJ_framebudget = CWL_JIT_FRAME_MODULES; /* from here on: loading compiled what it made hot without a limit */
  luaJ_newframe();
#endif
  /* what loading made and dropped goes now, under the loading screen, not as steps during play */
  lua_gc(L, LUA_GCCOLLECT, 0);
  heap_last = heap_held();
  gc_after_frame();
  jit_fields();
}

static void fixed_update(void *user, double dt) {
  (void)user;
  lua_State *L = cwl_L;
  if (!L) return;
  if (revert_pending) revert();
  if (ref_fixed == LUA_NOREF) return;
#ifdef LJIT
  luaJ_checkrestore(L);
#endif
  uint64_t t0 = cw_profile_now_ns();
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_fixed);
  lua_pushnumber(L, dt);
  cwl_call(1, 0, "fixed_update");
  fixed_us += (double)(cw_profile_now_ns() - t0) * 1e-3;
}

/* the frame's update, before the scene is drawn: its time counts with the tick's (the hooks' total), not as a tick */
static double update_us;
static void update(void *user, double dt) {
  (void)user;
  lua_State *L = cwl_L;
  if (!L || ref_update == LUA_NOREF) return;
  if (revert_pending) revert();
  uint64_t t0 = cw_profile_now_ns();
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_update);
  lua_pushnumber(L, dt);
  cwl_call(1, 0, "update");
  update_us += (double)(cw_profile_now_ns() - t0) * 1e-3;
}

static void render(void *user, double alpha) {
  (void)user;
  lua_State *L = cwl_L;
  if (!L) return;
  if (revert_pending) revert();
  uint64_t t0 = cw_profile_now_ns();
  uint32_t slot = cwl_st.frames % NRING;
  ring_period[slot] = last_render_ns ? (float)((double)(t0 - last_render_ns) * 1e-3) : 0;
  last_render_ns = t0;
  if (ref_render != LUA_NOREF) {
    lua_rawgeti(L, LUA_REGISTRYINDEX, ref_render);
    lua_pushnumber(L, alpha);
    cwl_call(1, 0, "render");
  }
  frame_us = (double)(cw_profile_now_ns() - t0) * 1e-3;
  us_render = (float)frame_us;
  us_fixed = (float)fixed_us;
  us_update = (float)update_us;
  frame_us += fixed_us + update_us;
  fixed_us = 0;
  update_us = 0;
  cwl_st.lua_us_total += frame_us;
  cwl_st.lua_us_frame = (float)frame_us;
  ring_hooks[slot] = (float)frame_us;
  ring_fixed[slot] = us_fixed;
  frame_us = 0;
  cwl_st.frames++;
  error_shown = overlay_on && error_text[0];
  if (error_shown) cwl_overlay_draw("Lua error", error_text, error_note);
  cwl_signals_frame(L);
  gc_after_frame();
  jit_fields();
#ifdef LJIT
  luaJ_newframe(); /* the next frame's modules */
#endif
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width = 960, .height = 540, .debug = true, .init = init, .fixed_update = fixed_update, .update = update, .render = render };
  cw_project_apply_app(&app); /* render.* and the name from project.cwproj */
  app.save = cw_shell_save_region(); /* the shell's settings and the game's save data, kept between runs */
  app.save_size = cw_shell_save_region_size();
  const char *scene = cw_project_get("main_scene");
  return cw_scene_app(scene && scene[0] ? scene : "main.cwscene", &app);
}
