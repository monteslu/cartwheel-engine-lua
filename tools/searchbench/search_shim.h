/* What player/search.c takes from player/bind.h, for a build with no engine binding around it (tools/searchbench):
 * the pointer and table argument helpers, as bind.h has them. */
#ifndef CWL_SEARCH_SHIM_H
#define CWL_SEARCH_SHIM_H
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "lua.h"
#include "lauxlib.h"
#include "lgc.h"
#include "lobject.h"
#include "lstate.h"
#include "ltable.h"

#include "cartwheel/core.h"
#include "cartwheel/search.h"

extern lua_State *cwl_L;
extern Table *cwl_node_mt, *cwl_struct_mt;

static inline const TValue *cwl_arg(lua_State *L, int idx) { return idx > lua_gettop(L) ? NULL : s2v(L->ci->func.p + idx); }
static inline Table *cwl_tab(lua_State *L, int idx) {
  const TValue *o = cwl_arg(L, idx);
  return o && ttistable(o) ? hvalue(o) : NULL;
}
static inline void *cwl_to_ptr(lua_State *L, int idx) {
  const TValue *o = cwl_arg(L, idx);
  if (!o || ttisnil(o)) return NULL;
  if (ttislightuserdata(o)) return pvalue(o);
  if (ttisfulluserdata(o) && uvalue(o)->metatable == cwl_struct_mt) return getudatamem(uvalue(o));
  luaL_typeerror(L, idx, "pointer");
  return NULL;
}
static inline void cwl_push_ptr(lua_State *L, const void *p) {
  if (p) lua_pushlightuserdata(L, (void *)p);
  else lua_pushnil(L);
}
static inline const void *cwl_bytes(lua_State *L, int idx) {
  const TValue *o = cwl_arg(L, idx);
  if (o && ttisstring(o)) return getstr(tsvalue(o));
  return cwl_to_ptr(L, idx);
}
void cwl_search_open(lua_State *L);
#endif
