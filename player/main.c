/* The Lua player: a cartwheel app whose game is Lua.
 *
 * It is the engine's scene app (project.cwproj names the main scene and the
 * input map, as for a C game) with a Lua 5.4 state on the main thread. At
 * init it runs the packed file main.lua, which defines up to three global
 * functions, the same hooks a C game gives cw_app_desc:
 *
 *   function init() end              -- once, the engine is up
 *   function fixed_update(dt) end    -- one simulation tick
 *   function render(alpha) end       -- one drawn frame
 *
 * The engine's calls are the table `cw` (bind.c). `require "name"` runs the
 * packed file name.lua once and returns what it returned. `persist` is a
 * table that outlives a reload of the game's files: keep state there (or in
 * nodes) and a reload leaves the game where it was.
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
 * lua.alloc_frames, lua.heap_kb, lua.errors, lua.jit_on, lua.jit_compiled,
 * lua.jit_failed, lua.jit_rejected, lua.jit_specialized, lua.jit_bails,
 * lua.calls.
 * Debug commands: lua_errors, lua_jit [on|off], lua_gc [collect], lua_src <file> <hex|->,
 * lua_reload [file] (run a file again: the packed one, or the source sent
 * with lua_src), lua_eval <hex source>. */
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
#include "ljit.h"
void luaJ_getstats(int out[8]); /* patches/lua-wasm-jit */
#endif

lua_State *cwl_L;
cwl_stats cwl_st;

static int ref_init = LUA_NOREF, ref_fixed = LUA_NOREF, ref_render = LUA_NOREF;
static size_t heap_last;
static double frame_us;
static float us_fixed, us_render; /* the last frame, split by hook (host.lua.us_fixed, host.lua.us_render) */
static double fixed_us;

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
  lua_pop(L, 2);
  return false;
}

/* ── files: the packed .lua files, or the source a reload sent ──────── */

typedef struct sent_file {
  char name[64];
  char *src;
  size_t len, cap;
} sent_file;
static sent_file sent[16];

static sent_file *sent_find(const char *name, bool make) {
  for (int i = 0; i < 16; i++)
    if (sent[i].src && !strcmp(sent[i].name, name)) return &sent[i];
  if (!make) return NULL;
  for (int i = 0; i < 16; i++)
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
  if (s) return luaL_loadbuffer(L, s->src, s->len, chunk) == LUA_OK;
  size_t len = 0;
  char *src = cw_vfs_exists(file) ? cw_vfs_read(file, &len) : NULL;
  if (!src) {
    lua_pushfstring(L, "%s is not in the pack (list it in the pack's manifest)", file);
    return false;
  }
  int st = luaL_loadbuffer(L, src, len, chunk);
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

/* run main.lua (again) and take the hooks it defines */
static bool run_main(void) {
  lua_State *L = cwl_L;
  if (!load_file(L, "main.lua")) { /* missing, or it does not compile: the hooks in place stay */
    snprintf(last_error, sizeof last_error, "%s", lua_tostring(L, -1));
    cw_error("lua: %s", last_error);
    cwl_st.errors++;
    lua_pop(L, 1);
    return false;
  }
  bool ok = cwl_call(0, 0, "main.lua");
  take_hook(L, "init", &ref_init);
  take_hook(L, "fixed_update", &ref_fixed);
  take_hook(L, "render", &ref_render);
  return ok;
}

/* ── the collector: a step after a frame that allocated, none otherwise ─ */

static size_t heap_bytes(void) {
  return (size_t)lua_gc(cwl_L, LUA_GCCOUNT, 0) * 1024 + (size_t)lua_gc(cwl_L, LUA_GCCOUNTB, 0);
}

static void gc_after_frame(void) {
  size_t now = heap_bytes();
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
    now = heap_bytes();
  }
  heap_last = now;
  cwl_st.heap_kb = (float)now / 1024.0f;
}

/* ── debug commands ─────────────────────────────────────────────────── */

static int hexval(int c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }

static void cmd_jit(int argc, const char **argv, cw_reply *r) {
#ifdef LJIT
  if (argc > 1) luaJ_on = !strcmp(argv[1], "on");
  cw_reply_printf(r, "{\"jit\":%d}", luaJ_on);
#else
  (void)argc, (void)argv;
  cw_reply_printf(r, "{\"jit\":0}");
#endif
}

static void cmd_gc(int argc, const char **argv, cw_reply *r) {
  if (argc > 1 && !strcmp(argv[1], "collect")) {
    lua_gc(cwl_L, LUA_GCCOLLECT, 0);
    heap_last = heap_bytes();
  }
  if (argc > 1 && !strcmp(argv[1], "reset")) cwl_st.gc_us_max = 0;
  cw_reply_printf(r, "{\"heap_kb\":%.1f,\"steps\":%u,\"max_us\":%.1f}", (double)heap_bytes() / 1024.0, cwl_st.gc_steps, (double)cwl_st.gc_us_max);
}

static void cmd_errors(int argc, const char **argv, cw_reply *r) {
  (void)argc, (void)argv;
  cw_reply_printf(r, "{\"errors\":%u,\"last\":", cwl_st.errors);
  cw_reply_str(r, last_error);
  cw_reply_printf(r, "}");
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

/* lua_reload [file]: main.lua again (the hooks it defines replace the old ones), or a module again */
static void cmd_reload(int argc, const char **argv, cw_reply *r) {
  uint32_t errors = cwl_st.errors;
  lua_State *L = cwl_L;
  if (argc < 2 || !strcmp(argv[1], "main.lua")) run_main();
  else {
    char name[96];
    snprintf(name, sizeof name, "%s", argv[1]);
    char *dot = strrchr(name, '.');
    if (dot) *dot = 0;
    if (load_file(L, argv[1])) {
      lua_pushstring(L, name);
      if (cwl_call(1, 1, argv[1])) {
        lua_getfield(L, LUA_REGISTRYINDEX, "cwl.loaded");
        lua_insert(L, -2);
        if (lua_isnil(L, -1)) { lua_pop(L, 1); lua_pushboolean(L, 1); }
        lua_setfield(L, -2, name);
        lua_pop(L, 1);
      }
    } else {
      snprintf(last_error, sizeof last_error, "%s", lua_tostring(L, -1));
      cw_error("lua: %s", last_error);
      lua_pop(L, 1);
      cwl_st.errors++;
    }
  }
  if (cwl_st.errors != errors) cw_reply_error(r, "%s", last_error[0] ? last_error : "the file did not load: the old code keeps running");
  else cw_reply_printf(r, "{\"reloaded\":\"%s\",\"frame\":%u}", argc > 1 ? argv[1] : "main.lua", cwl_st.frames);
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
  if (luaL_loadbuffer(L, src, n, "=eval") != LUA_OK) {
    cw_reply_error(r, "%s", lua_tostring(L, -1));
    lua_pop(L, 1);
  } else if (cwl_call(0, 1, "eval")) {
    cw_reply_str(r, luaL_tolstring(L, -1, NULL));
    lua_pop(L, 2);
  } else cw_reply_error(r, "%s", cwl_st.errors != errors && last_error[0] ? last_error : "error");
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
#endif
}

static void init(void *user) {
  (void)user;
  static const luaL_Reg libs[] = { { LUA_GNAME, luaopen_base },       { LUA_COLIBNAME, luaopen_coroutine }, { LUA_TABLIBNAME, luaopen_table },
                                   { LUA_STRLIBNAME, luaopen_string }, { LUA_MATHLIBNAME, luaopen_math },    { LUA_UTF8LIBNAME, luaopen_utf8 },
                                   { LUA_DBLIBNAME, luaopen_debug },   { NULL, NULL } };
  lua_State *L = cwl_L = luaL_newstate();
  if (!L) { cw_error("lua: cannot create a state"); return; }
  lua_gc(L, LUA_GCSTOP, 0); /* the player steps it (gc_after_frame) */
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
#ifdef LJIT
  luaopen_wcljit(L);
  lua_setfield(L, -2, "jit");
#ifdef CWL_JIT_OFF
  luaJ_on = 0; /* the control build: the interpreter alone */
#endif
#endif
  lua_setglobal(L, "cw");

  cw_debug_field("host.lua.us_total", &cwl_st.lua_us_total, CW_DBG_F64, 1);
  cw_debug_field("host.lua.gc_us_total", &cwl_st.gc_us_total, CW_DBG_F64, 1);
  cw_debug_f32("host.lua.us_frame", &cwl_st.lua_us_frame);
  cw_debug_f32("host.lua.us_fixed", &us_fixed);
  cw_debug_f32("host.lua.us_render", &us_render);
  cw_debug_f32("host.lua.gc_us_max", &cwl_st.gc_us_max);
  cw_debug_f32("host.lua.gc_us_last", &cwl_st.gc_us_last);
  cw_debug_f32("lua.heap_kb", &cwl_st.heap_kb);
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
  cw_debug_command("lua_jit", "lua_jit [on|off]: the runtime JIT's switch (off: the interpreter alone)", cmd_jit);
  cw_debug_command("lua_gc", "lua_gc [collect|reset]: the Lua heap; collect runs a full collection, reset clears the longest step", cmd_gc);
  cw_debug_command("lua_errors", "lua_errors: how many Lua errors so far, and the last one", cmd_errors);
  cw_debug_command("lua_src", "lua_src <file> <hex|->: send a file's new source (appended; - forgets it)", cmd_src);
  cw_debug_command("lua_reload", "lua_reload [file]: run main.lua (or a module) again, from the source sent or the pack", cmd_reload);
  cw_debug_command("lua_eval", "lua_eval <hex source>: run a chunk, reply with its first result", cmd_eval);

  run_main();
  if (ref_init != LUA_NOREF) {
    lua_rawgeti(L, LUA_REGISTRYINDEX, ref_init);
    cwl_call(0, 0, "init");
  }
  /* what loading made and dropped goes now, under the loading screen, not as steps during play */
  lua_gc(L, LUA_GCCOLLECT, 0);
  heap_last = heap_bytes();
  gc_after_frame();
  jit_fields();
}

static void fixed_update(void *user, double dt) {
  (void)user;
  lua_State *L = cwl_L;
  if (!L || ref_fixed == LUA_NOREF) return;
#ifdef LJIT
  luaJ_checkrestore(L);
#endif
  uint64_t t0 = cw_profile_now_ns();
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_fixed);
  lua_pushnumber(L, dt);
  cwl_call(1, 0, "fixed_update");
  fixed_us += (double)(cw_profile_now_ns() - t0) * 1e-3;
}

static void render(void *user, double alpha) {
  (void)user;
  lua_State *L = cwl_L;
  if (!L) return;
  uint64_t t0 = cw_profile_now_ns();
  if (ref_render != LUA_NOREF) {
    lua_rawgeti(L, LUA_REGISTRYINDEX, ref_render);
    lua_pushnumber(L, alpha);
    cwl_call(1, 0, "render");
  }
  frame_us = (double)(cw_profile_now_ns() - t0) * 1e-3;
  us_render = (float)frame_us;
  us_fixed = (float)fixed_us;
  frame_us += fixed_us;
  fixed_us = 0;
  cwl_st.lua_us_total += frame_us;
  cwl_st.lua_us_frame = (float)frame_us;
  frame_us = 0;
  cwl_st.frames++;
  gc_after_frame();
  jit_fields();
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width = 960, .height = 540, .debug = true, .init = init, .fixed_update = fixed_update, .render = render };
  cw_project_apply_app(&app); /* render.* and the name from project.cwproj */
  app.save = cw_shell_save_region(); /* the shell's settings and the game's save data, kept between runs */
  app.save_size = cw_shell_save_region_size();
  const char *scene = cw_project_get("main_scene");
  return cw_scene_app(scene && scene[0] ? scene : "main.cwscene", &app);
}
