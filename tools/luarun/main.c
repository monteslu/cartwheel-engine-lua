/* A plain Lua interpreter made of the player's own Lua, as a WASI program (scripts/lib.sh, luarun_wasm), run by
 * tools/luarun.mjs under Node: a game's Lua that needs no engine (its rules) runs on any machine that has Node,
 * with no GPU and no C compiler. What it runs is the interpreter alone: the runtime JIT needs a cart's host.
 *
 *   luarun <script.lua> [arg ...]
 *
 * The script gets `arg` (arg[0] the script, arg[1].. the rest), the base, string, table, math and utf8 libraries,
 * math.fround as the player has it, and clock(): seconds on a monotonic clock, for timing. It has no io or os
 * library and no require: a script loads its files with loadfile or dofile. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"

static int l_fround(lua_State *L) {
  lua_pushnumber(L, (lua_Number)(float)luaL_checknumber(L, 1));
  return 1;
}
static int l_clock(lua_State *L) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  lua_pushnumber(L, (lua_Number)t.tv_sec + (lua_Number)t.tv_nsec * 1e-9);
  return 1;
}
static int traceback(lua_State *L) {
  luaL_traceback(L, L, lua_tostring(L, 1), 1);
  return 1;
}

int main(int argc, char **argv) {
  if (argc < 2) return fprintf(stderr, "usage: luarun <script.lua> [arg ...]\n"), 2;
  lua_State *L = luaL_newstate();
  static const luaL_Reg libs[] = { { LUA_GNAME, luaopen_base }, { LUA_TABLIBNAME, luaopen_table }, { LUA_STRLIBNAME, luaopen_string },
                                   { LUA_MATHLIBNAME, luaopen_math }, { LUA_UTF8LIBNAME, luaopen_utf8 }, { NULL, NULL } };
  for (const luaL_Reg *lib = libs; lib->func; lib++) {
    luaL_requiref(L, lib->name, lib->func, 1);
    lua_pop(L, 1);
  }
  lua_getglobal(L, "math");
  lua_pushcfunction(L, l_fround);
  lua_setfield(L, -2, "fround");
  lua_pop(L, 1);
  lua_pushcfunction(L, l_clock);
  lua_setglobal(L, "clock");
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

/* The player's Lua carries the runtime JIT's hooks (lua-wasm-jit's patch). There is no host here to link compiled
 * code, so they are switched off and never reached. */
#include "lstate.h"
#include "ljit.h"
int luaJ_threshold = 0x7fffffff, luaJ_depth = 0, luaJ_on = 0;
int luaJ_hot(lua_State *L, Proto *p, const Instruction *pc) { (void)L, (void)p, (void)pc; return 0; }
int luaJ_enter(lua_State *L, CallInfo *ci, const Instruction *pc) { (void)L, (void)ci, (void)pc; return LUAJ_NOENTRY; }
int luaJ_trap(lua_State *L, CallInfo *ci, const Instruction *pc) { (void)L, (void)ci, (void)pc; return 0; }
void luaJ_freeproto(lua_State *L, Proto *p) { (void)L, (void)p; }
