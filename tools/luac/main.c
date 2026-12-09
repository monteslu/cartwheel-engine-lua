/* luac for the player: Lua source on stdin, bytecode on stdout, made by the player's own Lua (so the player
 * reads it back with the same lundump). Built as a WASI program (scripts/lib.sh, luac_wasm) and run by
 * tools/luac.mjs under Node: packing a release needs no C compiler.
 *
 *   luac <chunk name> [strip]
 *
 * The chunk name is what error messages and tracebacks call the file ("@main.lua" reads as main.lua:12:).
 * With `strip` the line numbers and names go, and errors can no longer say where they happened. A file that does
 * not compile is reported on stderr as the player would report it, and the exit status is 1. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "lua.h"
#include "lauxlib.h"

static int writer(lua_State *L, const void *p, size_t n, void *out) {
  (void)L;
  return fwrite(p, 1, n, (FILE *)out) != n;
}

int main(int argc, char **argv) {
  if (argc < 2) return fprintf(stderr, "usage: luac <chunk name> [strip] < source > bytecode\n"), 2;
  size_t cap = 1 << 16, len = 0, got;
  char *src = malloc(cap);
  while ((got = fread(src + len, 1, cap - len, stdin)) > 0) {
    len += got;
    if (len == cap) src = realloc(src, cap *= 2);
  }
  lua_State *L = luaL_newstate();
  if (luaL_loadbufferx(L, src, len, argv[1], "t") != LUA_OK) return fprintf(stderr, "%s\n", lua_tostring(L, -1)), 1;
  if (lua_dump(L, writer, stdout, argc > 2 && !strcmp(argv[2], "strip"))) return fprintf(stderr, "cannot write the bytecode\n"), 1;
  return fflush(stdout) ? 1 : 0;
}

/* The player's Lua carries the runtime JIT's hooks (lua-wasm-jit's patch). A compiler runs no Lua, so here they
 * are switched off and never reached. */
#include "lstate.h"
#include "ljit.h"
int luaJ_threshold = 0x7fffffff, luaJ_depth = 0, luaJ_on = 0;
int luaJ_hot(lua_State *L, Proto *p, const Instruction *pc) { (void)L, (void)p, (void)pc; return 0; }
int luaJ_enter(lua_State *L, CallInfo *ci, const Instruction *pc) { (void)L, (void)ci, (void)pc; return LUAJ_NOENTRY; }
int luaJ_trap(lua_State *L, CallInfo *ci, const Instruction *pc) { (void)L, (void)ci, (void)pc; return 0; }
void luaJ_freeproto(lua_State *L, Proto *p) { (void)L, (void)p; }
