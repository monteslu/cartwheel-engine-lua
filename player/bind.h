/* The idioms every binding is made of, generated (player/gen/) or written by
 * hand (bind.c). These are the shapes of the `cw` table:
 *
 *   names      the engine's calls by their C names without the cw_ prefix
 *              (cw_node_get is cw.node_get; three.c's t3_object_add is
 *              cw.t3_object_add); enum constants the same way (CW_ALIGN_LEFT is
 *              cw.ALIGN_LEFT, T3_MESH is cw.T3_MESH).
 *   handles    a node is a userdata (one per live node, so n1 == n2 works);
 *              node.prop and node.prop = v read and write its properties by
 *              name. Every other handle (a sound, a voice, a resource, a
 *              font, an animation) is an integer; 0 is "none".
 *   pointers   three.c objects and other C pointers are light userdata; a
 *              null pointer is nil. cw.new("cw_rng") makes a zeroed struct of
 *              that C type for the calls that take a pointer to one;
 *              cw.get / cw.set read and write one field of a struct by name,
 *              cw.read / cw.write all of them as a table.
 *   vectors    never tables on the way out: a vec3 is three results, a rect
 *              four, a colour four, a matrix sixteen. On the way in they are
 *              plain numbers too (node3d_set_position(n, x, y, z)); only a
 *              struct of more than four numbers goes in as one array
 *              ({cw.t3_object_matrix_world(o)}). Nothing here allocates per
 *              call, so a frame of game code makes no garbage.
 *   values     cw_value in: a boolean, a number, a string, a node, or a table
 *              of 2 to 4 numbers ({x, y, z}, {x =, y =, z =}, {r =, g =, b =,
 *              a =}). cw_value out: its parts as results, or one value for
 *              node.prop (a vector comes as a new table there).
 *   structs    a C struct passed by pointer or by value (cw_play_desc,
 *              cw_text_style) is a table with the same field names; missing
 *              fields are zero. The fields are read with keys interned once at
 *              start, straight from the table (no string hashing per call),
 *              so a game can keep one table and reuse it. A struct the engine
 *              returns or fills comes back as a new table.
 *   arrays     a pointer with its count is one table; vectors lie flat in it
 *              ({x1, y1, x2, y2}). Bytes are a string.
 *   results    the C return value first, then each out parameter in order.
 *   callbacks  a Lua function, kept in the registry; its arguments arrive
 *              converted the same way (a node as its userdata). */
#ifndef CWL_BIND_H
#define CWL_BIND_H
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "gen/cwl_headers.h"

#include "cwl.h"
/* Lua's own table code: struct fields are read with pre-interned keys */
#include "lgc.h"
#include "lobject.h"
#include "lstate.h"
#include "ltable.h"

/* the metatables of a node and of a struct made by cw.new (compared by address) */
extern Table *cwl_node_mt, *cwl_struct_mt;

void cwl_push_node(lua_State *L, cw_node n);
cw_value cwl_to_value(lua_State *L, int idx);
int cwl_push_value_parts(lua_State *L, const cw_value *v);
void cwl_push_value(lua_State *L, const cw_value *v);
/* the registry reference of the function at idx (the same function gives the same reference); LUA_NOREF for nil */
int cwl_fn_ref(lua_State *L, int idx);
/* the same for a table (a struct's callbacks live in the table it was read from) */
int cwl_table_ref(lua_State *L, Table *t);
/* a block for one call's arrays: the caller's stack buffer when it fits, else a userdata the collector frees */
void *cwl_tmp(lua_State *L, size_t bytes, void *stack, size_t cap);

typedef void (*cwl_rd_fn)(lua_State *L, Table *t, void *out);

/* the value at a positive stack index, or NULL past the top */
static inline const TValue *cwl_arg(lua_State *L, int idx) { return idx > lua_gettop(L) ? NULL : s2v(L->ci->func.p + idx); }
/* the table at a positive stack index, or NULL */
static inline Table *cwl_tab(lua_State *L, int idx) {
  const TValue *o = cwl_arg(L, idx);
  return o && ttistable(o) ? hvalue(o) : NULL;
}
/* the field `k` (an interned key) of a table, or NULL when it is absent */
#ifndef CWL_SLOW_KEYS
static inline const TValue *cwl_fld(Table *t, TString *k) {
  const TValue *v = luaH_getshortstr(t, k);
  return ttisnil(v) ? NULL : v;
}
#else
/* The benchmark gate's control (cmake -DCWL_SLOW_KEYS=ON): the same read through Lua's public API, as a binding
 * written without the interned keys would do it: lua_getfield with the key as a C string, which hashes and interns
 * the name on every read. tests/bench-gate.mjs must fail a player built this way. */
static inline const TValue *cwl_fld(Table *t, TString *k) {
  static TValue hold;
  lua_State *L = cwl_L;
  sethvalue2s(L, L->top.p, t);
  L->top.p++;
  lua_getfield(L, -1, getstr(k));
  setobj(L, &hold, s2v(L->top.p - 1));
  lua_pop(L, 2);
  return ttisnil(&hold) ? NULL : &hold;
}
#endif
static inline double cwl_tnum(const TValue *v, double def) { return ttisfloat(v) ? fltvalue(v) : ttisinteger(v) ? (double)ivalue(v) : def; }
static inline lua_Integer cwl_tint(const TValue *v, lua_Integer def) {
  return ttisinteger(v) ? ivalue(v) : ttisfloat(v) ? (lua_Integer)fltvalue(v) : ttisboolean(v) ? !l_isfalse(v) : def;
}
static inline bool cwl_tbool(const TValue *v) { return !l_isfalse(v); }
/* a string field: the engine's own copy (interned), so a struct that keeps the pointer stays valid */
static inline const char *cwl_tstr(const TValue *v) { return ttisstring(v) ? cw_intern(getstr(tsvalue(v))) : NULL; }
static inline void cwl_tstrcpy(const TValue *v, char *dst, size_t cap) {
  if (ttisstring(v)) snprintf(dst, cap, "%s", getstr(tsvalue(v)));
}
static inline cw_node cwl_tnode(const TValue *v) {
  if (ttisfulluserdata(v) && uvalue(v)->metatable == cwl_node_mt) return *(cw_node *)getudatamem(uvalue(v));
  return (cw_node){ 0 };
}
static inline void *cwl_tptr(const TValue *v) {
  if (ttislightuserdata(v)) return pvalue(v);
  if (ttisfulluserdata(v) && uvalue(v)->metatable == cwl_struct_mt) return getudatamem(uvalue(v));
  return NULL;
}
/* one number of a vector held in a table: by name ({x = 1}) or by place ({1}) */
static inline const TValue *cwl_leaf(Table *s, TString *k, int i) {
  const TValue *v = cwl_fld(s, k);
  return v ? v : luaH_getint(s, i);
}
/* t[k] = the value on top, for the table just under it (k an interned key); pops the value */
static inline void cwl_setk(lua_State *L, TString *k) {
  TValue key;
  Table *t = hvalue(s2v(L->top.p - 2));
  setsvalue(L, &key, k);
  luaH_set(L, t, &key, s2v(L->top.p - 1));
  invalidateTMcache(t);
  luaC_barrierback(L, obj2gco(t), s2v(L->top.p - 1));
  L->top.p--;
}

/* a node argument; nil is the null node (the engine's calls take it as "no node") */
static inline cw_node cwl_node_arg(lua_State *L, int idx) {
  const TValue *o = cwl_arg(L, idx);
  if (!o || ttisnil(o)) return (cw_node){ 0 };
  if (ttisfulluserdata(o) && uvalue(o)->metatable == cwl_node_mt) return *(cw_node *)getudatamem(uvalue(o));
  luaL_typeerror(L, idx, "node");
  return (cw_node){ 0 };
}
/* a pointer argument: light userdata, a struct made by cw.new, or nil (NULL) */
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
/* bytes: a string's own memory, or a pointer */
static inline const void *cwl_bytes(lua_State *L, int idx) {
  const TValue *o = cwl_arg(L, idx);
  if (o && ttisstring(o)) return getstr(tsvalue(o));
  return cwl_to_ptr(L, idx);
}
/* a struct of n floats given as one array table */
static inline void cwl_flat_table(lua_State *L, int idx, float *out, int n) {
  Table *t = cwl_tab(L, idx);
  if (!t) luaL_typeerror(L, idx, "table of numbers");
  for (int i = 0; i < n; i++) out[i] = (float)cwl_tnum(luaH_getint(t, i + 1), 0);
}
/* a struct by value: a table of its fields (missing fields are zero) */
static inline void cwl_struct_arg(lua_State *L, int idx, void *out, size_t size, cwl_rd_fn rd) {
  Table *t = cwl_tab(L, idx);
  memset(out, 0, size);
  if (t) rd(L, t, out);
  else luaL_typeerror(L, idx, "table");
}
/* a struct by const pointer: a table of its fields (converted into tmp), or a pointer to one; nil is NULL where the
 * function allows it */
static inline const void *cwl_struct_ptr(lua_State *L, int idx, void *tmp, size_t size, cwl_rd_fn rd, int nullable) {
  const TValue *o = cwl_arg(L, idx);
  if (o && ttistable(o)) {
    memset(tmp, 0, size);
    rd(L, hvalue(o), tmp);
    return tmp;
  }
  if ((!o || ttisnil(o)) && !nullable) luaL_typeerror(L, idx, "table");
  return cwl_to_ptr(L, idx);
}
/* a number macro as an integer or a float, by its C type */
#define CWL_PUSH_NUMBER(L, v) _Generic((v), float: lua_pushnumber(L, (lua_Number)(v)), double: lua_pushnumber(L, (lua_Number)(v)), default: lua_pushinteger(L, (lua_Integer)(v)))
/* a string the engine keeps a pointer to after the call: its own interned copy */
static inline const char *cwl_keep_string(const char *s) { return s ? cw_intern(s) : NULL; }
#endif
