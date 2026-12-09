/* The `cw` table: the engine's calls, by their C names without the cw_ prefix
 * (cw_node_get is cw.node_get; three.c's t3_object_add is cw.t3_object_add).
 * Hand-written for the calls Lantern Trail uses; the shapes here are what a
 * generator will follow for the rest of the API:
 *
 *   handles    a node is a userdata (one per live node, so n1 == n2 works);
 *              node.prop and node.prop = v read and write its properties by
 *              name. Every other handle (a sound, a voice, a resource, a
 *              font, an animation) is an integer. three.c objects and other C
 *              pointers are light userdata; a null pointer is nil.
 *   vectors    never tables on the way out: a vec3 is three results, a rect
 *              four, a colour four. On the way in they are plain numbers too
 *              (node3d_set_position(n, x, y, z)). Nothing here allocates per
 *              call, so a frame of game code makes no garbage.
 *   values     cw_value in: a boolean, a number, a string, a node, or the typed
 *              forms node_set_vec3 / node_set_color (cw_val_vec3 and
 *              cw_val_color in C); node.prop = {x, y, z} also works.
 *              cw_value out: its parts as results (node_get_prop), or one
 *              value for node.prop (a vector comes as a new table there).
 *   structs    a C struct passed by pointer (cw_play_desc, cw_text_style,
 *              cw_shell_desc) is a table with the same field names; missing
 *              fields are zero. The fields are read with keys interned once
 *              at start, straight from the table (no string hashing per
 *              call), so a game can keep one style table and reuse it.
 *   callbacks  a Lua function, kept in the registry; signal arguments
 *              arrive converted (a node as its userdata).
 *   debug      debug_field(name, type, count) gives a cell the engine reads;
 *              debug_set(cell, value [, index]) writes it. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/anim.h"
#include "cartwheel/audio.h"
#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/physics_nodes.h"
#include "cartwheel/profile.h"
#include "cartwheel/project.h"
#include "cartwheel/prompt.h"
#include "cartwheel/quality.h"
#include "cartwheel/render2d.h"
#include "cartwheel/resource.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/shell.h"
#include "cartwheel/ui.h"

#include "cwl.h"
/* Lua's own table code: struct fields are read with pre-interned keys */
#include "lobject.h"
#include "lstate.h"
#include "ltable.h"

/* ── interned keys ──────────────────────────────────────────────────── */

#define KEYS(K) \
  K(x) K(y) K(z) K(w) K(r) K(g) K(b) K(a) K(size) K(outline_width) K(bus) K(loop) K(volume) K(pitch) K(title) K(subtitle) \
  K(max_players) K(game_save_size) K(game_save_version) K(very_low) K(low) K(medium) \
  K(high) K(ultra) K(wrap_width) K(align) K(fixed_size) K(own_backdrop) K(fade_in) K(shared_screen)
#define K_DECL(n) static TString *k_##n;
KEYS(K_DECL)

static void keys_init(lua_State *L) {
  lua_newtable(L); /* keeps them alive */
#define K_INIT(n) \
  lua_pushliteral(L, #n); \
  k_##n = tsvalue(s2v(L->top.p - 1)); \
  lua_rawseti(L, -2, lua_rawlen(L, -2) + 1);
  KEYS(K_INIT)
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.keys");
}

/* the field `k` of the table at stack index idx (a positive index), or NULL when it is absent or idx is no table */
static inline const TValue *fld(lua_State *L, int idx, TString *k) {
  const TValue *o = s2v(L->ci->func.p + idx);
  if (idx > lua_gettop(L) || !ttistable(o)) return NULL;
  const TValue *v = luaH_getshortstr(hvalue(o), k);
  return ttisnil(v) ? NULL : v;
}
static inline double fnum(const TValue *v, double def) { return !v ? def : ttisfloat(v) ? fltvalue(v) : ttisinteger(v) ? (double)ivalue(v) : def; }
static inline bool fbool(const TValue *v) { return v && !l_isfalse(v); }
/* the i-th array item of the table at idx as a number (1-based) */
static inline double aitem(lua_State *L, int idx, int i, double def) {
  const TValue *o = s2v(L->ci->func.p + idx);
  if (!ttistable(o)) return def;
  return fnum(luaH_getint(hvalue(o), i), def);
}

/* ── handles ────────────────────────────────────────────────────────── */

#define NODE_MT "cw.node"
static int ref_nodes = LUA_NOREF; /* id -> userdata, weak values */

static void push_node(lua_State *L, cw_node n) {
  if (!n.id) { lua_pushnil(L); return; }
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_nodes);
  if (lua_rawgeti(L, -1, (lua_Integer)n.id) == LUA_TUSERDATA) {
    lua_remove(L, -2);
    return;
  }
  lua_pop(L, 1);
  cw_node *u = lua_newuserdatauv(L, sizeof(cw_node), 0);
  *u = n;
  luaL_setmetatable(L, NODE_MT);
  lua_pushvalue(L, -1);
  lua_rawseti(L, -3, (lua_Integer)n.id);
  lua_remove(L, -2);
}

/* a node argument; nil is the null node (the engine's calls take it as "no node") */
static inline cw_node to_node(lua_State *L, int idx) {
  cw_node *u = lua_touserdata(L, idx);
  if (u && lua_rawlen(L, idx) == sizeof(cw_node)) return *u;
  if (!lua_isnoneornil(L, idx)) luaL_typeerror(L, idx, "node");
  return (cw_node){ 0 };
}

#define HANDLE(T, L, i) ((T){ (uint64_t)luaL_checkinteger(L, i) })
#define push_handle(L, h) lua_pushinteger(L, (lua_Integer)(h).id)
static inline void push_ptr(lua_State *L, const void *p) {
  if (p) lua_pushlightuserdata(L, (void *)p);
  else lua_pushnil(L);
}
static inline float argf(lua_State *L, int i) { return (float)luaL_checknumber(L, i); }
static inline float optf(lua_State *L, int i, float d) { return (float)luaL_optnumber(L, i, d); }
static inline cw_color argcolor(lua_State *L, int i) { return (cw_color){ optf(L, i, 0), optf(L, i + 1, 0), optf(L, i + 2, 0), optf(L, i + 3, 0) }; }

/* ── cw_value ───────────────────────────────────────────────────────── */

/* a Lua value as a cw_value: boolean, integer, number, string, node, or a table of 2 to 4 numbers
 * ({x, y, z} or {x =, y =, z =}; {r =, g =, b =, a =} is a colour) */
static cw_value to_value(lua_State *L, int idx) {
  switch (lua_type(L, idx)) {
    case LUA_TBOOLEAN: return cw_val_bool(lua_toboolean(L, idx));
    case LUA_TNUMBER: return cw_val_float(lua_tonumber(L, idx)); /* a float that is whole sets an integer property too */
    case LUA_TSTRING: return cw_val_string(lua_tostring(L, idx));
    case LUA_TUSERDATA: {
      cw_value v = { CW_T_NODE };
      v.node = to_node(L, idx);
      return v;
    }
    case LUA_TTABLE: {
      const TValue *r = fld(L, idx, k_r);
      if (r) return cw_val_color((float)fnum(r, 0), (float)fnum(fld(L, idx, k_g), 0), (float)fnum(fld(L, idx, k_b), 0), (float)fnum(fld(L, idx, k_a), 1));
      const TValue *x = fld(L, idx, k_x);
      if (x) {
        const TValue *z = fld(L, idx, k_z), *w = fld(L, idx, k_w);
        cw_value v = { w ? CW_T_VEC4 : z ? CW_T_VEC3 : CW_T_VEC2 };
        v.v[0] = (float)fnum(x, 0), v.v[1] = (float)fnum(fld(L, idx, k_y), 0), v.v[2] = (float)fnum(z, 0), v.v[3] = (float)fnum(w, 0);
        return v;
      }
      int n = (int)lua_rawlen(L, idx);
      cw_value v = { n >= 4 ? CW_T_VEC4 : n == 3 ? CW_T_VEC3 : CW_T_VEC2 };
      for (int i = 0; i < 4 && i < n; i++) v.v[i] = (float)aitem(L, idx, i + 1, 0);
      return v;
    }
    default: luaL_typeerror(L, idx, "a property value"); return (cw_value){ 0 };
  }
}

/* a cw_value as results: one for a scalar, its parts for a vector */
static int push_value_parts(lua_State *L, const cw_value *v) {
  switch (v->type) {
    case CW_T_BOOL: lua_pushboolean(L, v->b); return 1;
    case CW_T_INT: lua_pushinteger(L, v->i); return 1;
    case CW_T_FLOAT: lua_pushnumber(L, v->f); return 1;
    case CW_T_VEC2: lua_pushnumber(L, v->v[0]); lua_pushnumber(L, v->v[1]); return 2;
    case CW_T_VEC3: lua_pushnumber(L, v->v[0]); lua_pushnumber(L, v->v[1]); lua_pushnumber(L, v->v[2]); return 3;
    case CW_T_VEC4: case CW_T_QUAT: case CW_T_COLOR:
      for (int i = 0; i < 4; i++) lua_pushnumber(L, v->v[i]);
      return 4;
    case CW_T_STRING: case CW_T_ENUM: lua_pushstring(L, v->s); return 1;
    case CW_T_NODE: push_node(L, v->node); return 1;
    case CW_T_RES: lua_pushinteger(L, (lua_Integer)v->res); return 1;
    default: lua_pushnil(L); return 1;
  }
}

/* a cw_value as one value: a vector as a new table (node.prop, signal arguments) */
static void push_value(lua_State *L, const cw_value *v) {
  static const char *const xyzw[] = { "x", "y", "z", "w" }, *const rgba[] = { "r", "g", "b", "a" };
  int n = v->type == CW_T_VEC2 ? 2 : v->type == CW_T_VEC3 ? 3 : v->type == CW_T_VEC4 || v->type == CW_T_QUAT || v->type == CW_T_COLOR ? 4 : 0;
  if (!n) { push_value_parts(L, v); return; }
  lua_createtable(L, 0, n);
  for (int i = 0; i < n; i++) {
    lua_pushnumber(L, v->v[i]);
    lua_setfield(L, -2, (v->type == CW_T_COLOR ? rgba : xyzw)[i]);
  }
}

/* ── nodes ──────────────────────────────────────────────────────────── */

static int l_scene_app_tree(lua_State *L) { push_ptr(L, cw_scene_app_tree()); return 1; }
static int l_tree_root(lua_State *L) { push_node(L, cw_tree_root(lua_touserdata(L, 1))); return 1; }
static int l_node_get(lua_State *L) { push_node(L, cw_node_get(to_node(L, 1), luaL_checkstring(L, 2))); return 1; }
static int l_node_new(lua_State *L) { push_node(L, cw_node_new(luaL_checkstring(L, 1), luaL_checkstring(L, 2))); return 1; }
static int l_node_add_child(lua_State *L) { cw_node_add_child(to_node(L, 1), to_node(L, 2)); return 0; }
static int l_node_free(lua_State *L) { cw_node_free(to_node(L, 1)); return 0; }
static int l_node_is(lua_State *L) { lua_pushboolean(L, cw_node_is(to_node(L, 1), luaL_checkstring(L, 2))); return 1; }
static int l_node_in_group(lua_State *L) { lua_pushboolean(L, cw_node_in_group(to_node(L, 1), luaL_checkstring(L, 2))); return 1; }
static int l_node_parent(lua_State *L) { push_node(L, cw_node_parent(to_node(L, 1))); return 1; }
static int l_node_child_count(lua_State *L) { lua_pushinteger(L, cw_node_child_count(to_node(L, 1))); return 1; }
static int l_node_child(lua_State *L) { push_node(L, cw_node_child(to_node(L, 1), (int)luaL_checkinteger(L, 2))); return 1; }
static int l_node_name(lua_State *L) { lua_pushstring(L, cw_node_name(to_node(L, 1))); return 1; }
static int l_node_id(lua_State *L) { lua_pushinteger(L, (lua_Integer)to_node(L, 1).id); return 1; }
static int l_node_path(lua_State *L) {
  char buf[512];
  cw_node_path(to_node(L, 1), to_node(L, 2), buf, sizeof buf);
  lua_pushstring(L, buf);
  return 1;
}
/* tree_group(tree, group): the nodes in a group, as a new array */
static int l_tree_group(lua_State *L) {
  cw_node *nodes;
  int n = cw_tree_group(lua_touserdata(L, 1), luaL_checkstring(L, 2), &nodes);
  lua_createtable(L, n, 0);
  for (int i = 0; i < n; i++) {
    push_node(L, nodes[i]);
    lua_rawseti(L, -2, i + 1);
  }
  return 1;
}
static int l_node_set(lua_State *L) { lua_pushboolean(L, cw_node_set(to_node(L, 1), luaL_checkstring(L, 2), to_value(L, 3))); return 1; }
static int l_node_set_float(lua_State *L) { lua_pushboolean(L, cw_node_set(to_node(L, 1), luaL_checkstring(L, 2), cw_val_float(luaL_checknumber(L, 3)))); return 1; }
static int l_node_set_vec3(lua_State *L) {
  lua_pushboolean(L, cw_node_set(to_node(L, 1), luaL_checkstring(L, 2), cw_val_vec3(argf(L, 3), argf(L, 4), argf(L, 5))));
  return 1;
}
static int l_node_set_color(lua_State *L) {
  lua_pushboolean(L, cw_node_set(to_node(L, 1), luaL_checkstring(L, 2), cw_val_color(argf(L, 3), argf(L, 4), argf(L, 5), optf(L, 6, 1))));
  return 1;
}
static int l_node_get_prop(lua_State *L) {
  cw_value v = { 0 };
  if (!cw_node_get_prop(to_node(L, 1), luaL_checkstring(L, 2), &v)) return 0;
  return push_value_parts(L, &v);
}
/* node.prop */
static int node_index(lua_State *L) {
  cw_value v = { 0 };
  cw_node *u = lua_touserdata(L, 1);
  const char *key = lua_tostring(L, 2);
  if (!key || !cw_node_get_prop(*u, key, &v)) return 0;
  push_value(L, &v);
  return 1;
}
/* node.prop = value */
static int node_newindex(lua_State *L) {
  cw_node *u = lua_touserdata(L, 1);
  const char *key = luaL_checkstring(L, 2);
  if (!cw_node_set(*u, key, to_value(L, 3))) return luaL_error(L, "node %s has no property %s (or the value does not fit it)", cw_node_name(*u), key);
  return 0;
}
static int node_eq(lua_State *L) {
  cw_node *a = lua_touserdata(L, 1), *b = lua_touserdata(L, 2);
  lua_pushboolean(L, a && b && a->id == b->id);
  return 1;
}
static int node_tostring(lua_State *L) {
  cw_node *u = lua_touserdata(L, 1);
  const char *name = cw_node_name(*u);
  lua_pushfstring(L, "node(%s)", name ? name : "freed");
  return 1;
}

static int l_node3d_position(lua_State *L) {
  t3_vec3 p = cw_node3d_position(to_node(L, 1));
  lua_pushnumber(L, p.x), lua_pushnumber(L, p.y), lua_pushnumber(L, p.z);
  return 3;
}
static int l_node3d_set_position(lua_State *L) {
  cw_node3d_set_position(to_node(L, 1), (t3_vec3){ argf(L, 2), argf(L, 3), argf(L, 4) });
  return 0;
}
static int l_node3d_object(lua_State *L) { push_ptr(L, cw_node3d_object(to_node(L, 1))); return 1; }
static int l_character3d_move_and_slide(lua_State *L) { lua_pushboolean(L, cw_character3d_move_and_slide(to_node(L, 1), argf(L, 2))); return 1; }
static int l_scene_app_change_scene(lua_State *L) { lua_pushboolean(L, cw_scene_app_change_scene(luaL_checkstring(L, 1), lua_toboolean(L, 2))); return 1; }

/* ── signals: connect(emitter, signal, fn) -> connection id; fn(emitter, ...arguments) ── */

static void signal_call(cw_node emitter, const cw_value *args, int argc, void *user) {
  lua_State *L = cwl_L;
  lua_rawgeti(L, LUA_REGISTRYINDEX, (int)(intptr_t)user);
  push_node(L, emitter);
  for (int i = 0; i < argc; i++) push_value(L, &args[i]);
  cwl_call(argc + 1, 0, "signal");
}
static int l_connect(lua_State *L) {
  cw_node emitter = to_node(L, 1);
  const char *signal = luaL_checkstring(L, 2);
  luaL_checktype(L, 3, LUA_TFUNCTION);
  lua_pushvalue(L, 3);
  int ref = luaL_ref(L, LUA_REGISTRYINDEX);
  lua_pushinteger(L, (lua_Integer)cw_connect(emitter, signal, emitter, NULL, signal_call, (void *)(intptr_t)ref, 0));
  return 1;
}

/* ── three.c objects (light userdata) ───────────────────────────────── */

static int l_t3_object_add(lua_State *L) { t3_object_add(lua_touserdata(L, 1), lua_touserdata(L, 2)); return 0; }
static int l_t3_release(lua_State *L) { t3_release(lua_touserdata(L, 1)); return 0; }
static int l_t3_object_update_matrix_world(lua_State *L) { t3_object_update_matrix_world(lua_touserdata(L, 1), lua_toboolean(L, 2)); return 0; }
typedef struct trav { lua_State *L; int fn; bool failed; } trav;
static void traverse_visit(t3_object *o, void *user) {
  trav *t = user;
  if (t->failed) return;
  lua_pushvalue(t->L, t->fn);
  lua_pushlightuserdata(t->L, o);
  if (lua_pcall(t->L, 1, 0, 0) != LUA_OK) t->failed = true; /* the message stays on the stack */
}
/* t3_object_traverse(o, fn): fn(object) for o and everything under it */
static int l_t3_object_traverse(lua_State *L) {
  luaL_checktype(L, 2, LUA_TFUNCTION);
  trav t = { L, 2, false };
  if (lua_touserdata(L, 1)) t3_object_traverse(lua_touserdata(L, 1), traverse_visit, &t);
  if (t.failed) return lua_error(L);
  return 0;
}
/* fields of t3_object, by name: t3_object_get(o, "visible"), t3_object_set(o, "cast_shadow", true) */
static int l_t3_object_get(lua_State *L) {
  t3_object *o = lua_touserdata(L, 1);
  const char *k = luaL_checkstring(L, 2);
  if (!o) return 0;
  if (!strcmp(k, "type")) lua_pushinteger(L, o->type);
  else if (!strcmp(k, "visible")) lua_pushboolean(L, o->visible);
  else if (!strcmp(k, "parent")) push_ptr(L, o->parent);
  else if (!strcmp(k, "cast_shadow")) lua_pushboolean(L, o->cast_shadow);
  else if (!strcmp(k, "receive_shadow")) lua_pushboolean(L, o->receive_shadow);
  else if (!strcmp(k, "name")) lua_pushstring(L, o->name);
  else return luaL_error(L, "t3_object has no field %s here", k);
  return 1;
}
static int l_t3_object_set(lua_State *L) {
  t3_object *o = lua_touserdata(L, 1);
  const char *k = luaL_checkstring(L, 2);
  if (!o) return 0;
  if (!strcmp(k, "visible")) o->visible = lua_toboolean(L, 3);
  else if (!strcmp(k, "cast_shadow")) o->cast_shadow = lua_toboolean(L, 3);
  else if (!strcmp(k, "receive_shadow")) o->receive_shadow = lua_toboolean(L, 3);
  else return luaL_error(L, "t3_object has no field %s to set here", k);
  return 0;
}
/* t3_object_matrix_world(o [, instance]): its 16 numbers (column-major); with an instance index of an
 * instanced mesh, matrix_world times that instance's matrix */
static int l_t3_object_matrix_world(lua_State *L) {
  t3_object *o = lua_touserdata(L, 1);
  if (!o) return 0;
  const float *a = o->matrix_world.e;
  float m[16];
  if (!lua_isnoneornil(L, 2) && o->type == T3_INSTANCED_MESH) {
    t3_instanced_mesh *im = (t3_instanced_mesh *)o;
    int i = (int)luaL_checkinteger(L, 2);
    if (!im->instance_matrix || i < 0 || i >= im->count) return 0;
    const float *b = im->instance_matrix->array + 16 * i;
    for (int c = 0; c < 4; c++)
      for (int r = 0; r < 4; r++) m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    a = m;
  }
  luaL_checkstack(L, 16, NULL);
  for (int i = 0; i < 16; i++) lua_pushnumber(L, a[i]);
  return 16;
}
/* t3_mesh_bounding_box(mesh): its geometry's local box (computed when it has none): minx miny minz maxx maxy maxz */
static int l_t3_mesh_bounding_box(lua_State *L) {
  t3_object *o = lua_touserdata(L, 1);
  if (!o || (o->type != T3_MESH && o->type != T3_SKINNED_MESH && o->type != T3_INSTANCED_MESH)) return 0;
  t3_mesh *m = (t3_mesh *)o;
  if (!m->geometry) return 0;
  if (!m->geometry->has_bounding_box) t3_geometry_compute_bounding_box(m->geometry);
  const t3_box3 *b = &m->geometry->bounding_box;
  lua_pushnumber(L, b->min.x), lua_pushnumber(L, b->min.y), lua_pushnumber(L, b->min.z);
  lua_pushnumber(L, b->max.x), lua_pushnumber(L, b->max.y), lua_pushnumber(L, b->max.z);
  return 6;
}
static int l_t3_instanced_mesh_count(lua_State *L) {
  t3_object *o = lua_touserdata(L, 1);
  t3_instanced_mesh *im = (t3_instanced_mesh *)o;
  lua_pushinteger(L, o && o->type == T3_INSTANCED_MESH && im->instance_matrix ? im->count : 0);
  return 1;
}

/* ── resources and animation ────────────────────────────────────────── */

static int l_res_load(lua_State *L) { push_handle(L, cw_res_load(luaL_checkstring(L, 1), (cw_res_type)luaL_checkinteger(L, 2))); return 1; }
static int l_gltf_instantiate(lua_State *L) { push_ptr(L, cw_gltf_instantiate(HANDLE(cw_res, L, 1))); return 1; }
/* res_gltf(res): the fields of cw_gltf a game reads: animation_count, or nil when it did not load */
static int l_res_gltf_animation_count(lua_State *L) {
  const cw_gltf *g = cw_res_gltf(HANDLE(cw_res, L, 1));
  if (!g || !g->gltf) return 0;
  lua_pushinteger(L, g->gltf->animation_count);
  return 1;
}
/* res_gltf_animation(res, index): the clip (a pointer) and its name */
static int l_res_gltf_animation(lua_State *L) {
  const cw_gltf *g = cw_res_gltf(HANDLE(cw_res, L, 1));
  int i = (int)luaL_checkinteger(L, 2);
  if (!g || !g->gltf || i < 0 || i >= g->gltf->animation_count) return 0;
  push_ptr(L, g->gltf->animations[i]);
  lua_pushstring(L, g->gltf->animations[i]->name);
  return 2;
}
static int l_anim_from_t3_clip(lua_State *L) { push_handle(L, cw_anim_from_t3_clip(lua_touserdata(L, 1), luaL_checkstring(L, 2))); return 1; }
static int l_anim_set_stored(lua_State *L) { cw_anim_set_stored(HANDLE(cw_anim, L, 1), lua_toboolean(L, 2)); return 0; }
static int l_anim_release(lua_State *L) { cw_anim_release(HANDLE(cw_anim, L, 1)); return 0; }
static int l_anim_player_add(lua_State *L) { cw_anim_player_add(to_node(L, 1), luaL_checkstring(L, 2), HANDLE(cw_anim, L, 3)); return 0; }
static int l_anim_player_play(lua_State *L) { cw_anim_player_play(to_node(L, 1), luaL_checkstring(L, 2), optf(L, 3, 0)); return 0; }

/* ── input ──────────────────────────────────────────────────────────── */

static int l_project_load_input(lua_State *L) { lua_pushinteger(L, cw_project_load_input()); return 1; }
static int l_action_find(lua_State *L) { lua_pushinteger(L, cw_action_find(luaL_checkstring(L, 1))); return 1; }
static int l_action_just_pressed(lua_State *L) { lua_pushboolean(L, cw_action_just_pressed((int)luaL_checkinteger(L, 1), (cw_action)luaL_checkinteger(L, 2))); return 1; }
static int l_input_axis(lua_State *L) {
  lua_pushnumber(L, cw_input_axis((int)luaL_checkinteger(L, 1), (cw_action)luaL_checkinteger(L, 2), (cw_action)luaL_checkinteger(L, 3)));
  return 1;
}
static int l_input_rumble(lua_State *L) { cw_input_rumble((int)luaL_checkinteger(L, 1), argf(L, 2), argf(L, 3), (int)luaL_checkinteger(L, 4)); return 0; }

/* ── audio ──────────────────────────────────────────────────────────── */

/* sound_from_pcm(samples, frames, channels, sample_rate): samples is an array of numbers */
static int l_sound_from_pcm(lua_State *L) {
  luaL_checktype(L, 1, LUA_TTABLE);
  int frames = (int)luaL_checkinteger(L, 2), channels = (int)luaL_optinteger(L, 3, 1), rate = (int)luaL_optinteger(L, 4, 48000);
  size_t n = (size_t)frames * (size_t)channels;
  float *pcm = malloc(n * sizeof(float) + 4);
  for (size_t i = 0; i < n; i++) pcm[i] = (float)aitem(L, 1, (int)i + 1, 0);
  push_handle(L, cw_sound_from_pcm(pcm, frames, channels, rate, NULL));
  free(pcm);
  return 1;
}
/* audio_play(sound [, desc]): desc is a table of cw_play_desc's fields (bus, loop, volume, pitch, fade_in) */
static int l_audio_play(lua_State *L) {
  cw_play_desc d = { 0 };
  const TValue *v;
  if ((v = fld(L, 2, k_bus))) d.bus = (cw_bus)fnum(v, 0);
  d.loop = fbool(fld(L, 2, k_loop));
  if ((v = fld(L, 2, k_volume))) d.volume = (float)fnum(v, 0);
  if ((v = fld(L, 2, k_pitch))) d.pitch = (float)fnum(v, 0);
  if ((v = fld(L, 2, k_fade_in))) d.fade_in = (float)fnum(v, 0);
  push_handle(L, cw_audio_play(HANDLE(cw_sound, L, 1), &d));
  return 1;
}
static int l_voice_is_playing(lua_State *L) { lua_pushboolean(L, cw_voice_is_playing(HANDLE(cw_voice, L, 1))); return 1; }
static int l_voice_stop(lua_State *L) { cw_voice_stop(HANDLE(cw_voice, L, 1), optf(L, 2, 0)); return 0; }

/* ── quality ────────────────────────────────────────────────────────── */

static int ref_quality = LUA_NOREF;
static void quality_changed(cw_quality q, void *user) {
  (void)user;
  if (ref_quality == LUA_NOREF) return;
  lua_rawgeti(cwl_L, LUA_REGISTRYINDEX, ref_quality);
  lua_pushinteger(cwl_L, (lua_Integer)q);
  cwl_call(1, 0, "quality_on_change");
}
static int l_quality_auto(lua_State *L) { cw_quality_auto(lua_toboolean(L, 1), optf(L, 2, 0)); return 0; }
static int l_quality_auto_measure(lua_State *L) { cw_quality_auto_measure(lua_toboolean(L, 1)); return 0; }
static int l_quality_get(lua_State *L) { lua_pushinteger(L, (lua_Integer)cw_quality_get()); return 1; }
static int l_gfx_get(lua_State *L) { lua_pushinteger(L, cw_gfx_get((int)luaL_checkinteger(L, 1))); return 1; }
/* quality_lever_add(name, {values...}, {very_low =, low =, medium =, high =, ultra =}) -> the lever */
static int l_quality_lever_add(lua_State *L) {
  const char *name = strdup(luaL_checkstring(L, 1)); /* the engine keeps the pointers */
  int n = (int)luaL_len(L, 2);
  const char **values = calloc((size_t)n + 1, sizeof *values);
  for (int i = 0; i < n; i++) {
    lua_rawgeti(L, 2, i + 1);
    values[i] = strdup(luaL_checkstring(L, -1));
    lua_pop(L, 1);
  }
  cw_quality_lever_presets p = { (uint8_t)fnum(fld(L, 3, k_very_low), 0), (uint8_t)fnum(fld(L, 3, k_low), 0), (uint8_t)fnum(fld(L, 3, k_medium), 0),
                                 (uint8_t)fnum(fld(L, 3, k_high), 0), (uint8_t)fnum(fld(L, 3, k_ultra), 0) };
  lua_pushinteger(L, cw_quality_lever_add(name, values, n, p));
  return 1;
}
static int l_quality_on_change(lua_State *L) {
  luaL_unref(L, LUA_REGISTRYINDEX, ref_quality);
  ref_quality = LUA_NOREF;
  if (lua_isfunction(L, 1)) {
    lua_pushvalue(L, 1);
    ref_quality = luaL_ref(L, LUA_REGISTRYINDEX);
  }
  cw_quality_on_change(ref_quality == LUA_NOREF ? NULL : quality_changed, NULL);
  return 0;
}

/* ── the shell ──────────────────────────────────────────────────────── */

static int ref_start = LUA_NOREF, ref_sound = LUA_NOREF, ref_screen = LUA_NOREF, ref_quit = LUA_NOREF;
static size_t game_save_size;
static void shell_start(int players, void *user) {
  (void)user;
  lua_rawgeti(cwl_L, LUA_REGISTRYINDEX, ref_start);
  lua_pushinteger(cwl_L, players);
  cwl_call(1, 0, "shell start");
}
static void shell_quit(void *user) {
  (void)user;
  lua_rawgeti(cwl_L, LUA_REGISTRYINDEX, ref_quit);
  cwl_call(0, 0, "shell quit");
}
static void shell_sound(cw_shell_sound s, void *user) {
  (void)user;
  lua_rawgeti(cwl_L, LUA_REGISTRYINDEX, ref_sound);
  lua_pushinteger(cwl_L, s);
  cwl_call(1, 0, "shell sound");
}
static void shell_screen(cw_shell_screen from, cw_shell_screen to, void *user) {
  (void)user;
  lua_rawgeti(cwl_L, LUA_REGISTRYINDEX, ref_screen);
  lua_pushinteger(cwl_L, from);
  lua_pushinteger(cwl_L, to);
  cwl_call(2, 0, "shell screen_changed");
}
static int field_ref(lua_State *L, int idx, const char *k) {
  if (lua_getfield(L, idx, k) != LUA_TFUNCTION) {
    lua_pop(L, 1);
    return LUA_NOREF;
  }
  return luaL_ref(L, LUA_REGISTRYINDEX);
}
static const char *field_str(lua_State *L, int idx, TString *k) {
  const TValue *v = fld(L, idx, k);
  return v && ttisstring(v) ? strdup(getstr(tsvalue(v))) : NULL; /* the shell keeps the pointer */
}
/* shell_init{ title =, subtitle =, max_players =, shared_screen =, game_save_size =, game_save_version =,
 *             start = function(players), quit = function(), sound = function(s), screen_changed = function(from, to) } */
static int l_shell_init(lua_State *L) {
  luaL_checktype(L, 1, LUA_TTABLE);
  cw_shell_desc d = { 0 };
  d.title = field_str(L, 1, k_title);
  d.subtitle = field_str(L, 1, k_subtitle);
  d.max_players = (int)fnum(fld(L, 1, k_max_players), 1);
  d.shared_screen = fbool(fld(L, 1, k_shared_screen));
  d.game_save_size = game_save_size = (size_t)fnum(fld(L, 1, k_game_save_size), 0);
  d.game_save_version = (uint16_t)fnum(fld(L, 1, k_game_save_version), 0);
  if ((ref_start = field_ref(L, 1, "start")) != LUA_NOREF) d.start = shell_start;
  if ((ref_quit = field_ref(L, 1, "quit")) != LUA_NOREF) d.quit = shell_quit;
  if ((ref_sound = field_ref(L, 1, "sound")) != LUA_NOREF) d.sound = shell_sound;
  if ((ref_screen = field_ref(L, 1, "screen_changed")) != LUA_NOREF) d.screen_changed = shell_screen;
  cw_shell_init(&d);
  return 0;
}
static int l_shell_update(lua_State *L) { lua_pushboolean(L, cw_shell_update()); return 1; }
static int l_shell_draw(lua_State *L) { (void)L; cw_shell_draw(); return 0; }
static int l_shell_hud_shown(lua_State *L) { lua_pushboolean(L, cw_shell_hud_shown()); return 1; }
static int l_shell_start(lua_State *L) { cw_shell_start((int)luaL_checkinteger(L, 1)); return 0; }
static int l_shell_sfx_bus(lua_State *L) { lua_pushinteger(L, cw_shell_sfx_bus()); return 1; }
static int l_shell_music_bus(lua_State *L) { lua_pushinteger(L, cw_shell_music_bus()); return 1; }
static int l_shell_save_commit(lua_State *L) { (void)L; cw_shell_save_commit(); return 0; }
/* shell_split(cameras): one view per camera node in the array (the default pipeline) */
static int l_shell_split(lua_State *L) {
  cw_node cams[CW_SHELL_MAX_SEATS] = { 0 };
  int n = (int)luaL_len(L, 1);
  for (int i = 0; i < n && i < CW_SHELL_MAX_SEATS; i++) {
    lua_rawgeti(L, 1, i + 1);
    cams[i] = to_node(L, -1);
    lua_pop(L, 1);
  }
  lua_pushinteger(L, cw_shell_split(NULL, cams));
  return 1;
}
static int l_shell_player_rect(lua_State *L) {
  cw_rect r = cw_shell_player_rect((int)luaL_checkinteger(L, 1));
  lua_pushnumber(L, r.x), lua_pushnumber(L, r.y), lua_pushnumber(L, r.w), lua_pushnumber(L, r.h);
  return 4;
}
/* The game's save data (cw_shell_game_save) as 32-bit integers: shell_game_save_i32(index [, value]) reads slot
 * `index` (from 0), and writes it first when a value is given. game_save_size is in bytes (4 a slot). */
static int l_shell_game_save_i32(lua_State *L) {
  int32_t *p = cw_shell_game_save();
  lua_Integer i = luaL_checkinteger(L, 1);
  if (!p || i < 0 || (size_t)(i + 1) * 4 > game_save_size) return luaL_error(L, "save slot %d is outside game_save_size", (int)i);
  if (!lua_isnoneornil(L, 2)) p[i] = (int32_t)luaL_checkinteger(L, 2);
  lua_pushinteger(L, p[i]);
  return 1;
}

/* ── 2D drawing ─────────────────────────────────────────────────────── */

static cw_text_style to_style(lua_State *L, int idx) {
  cw_text_style st = { 0 };
  const TValue *v;
  st.size = (float)fnum(fld(L, idx, k_size), 0);
  st.outline_width = (float)fnum(fld(L, idx, k_outline_width), 0);
  if ((v = fld(L, idx, k_wrap_width))) st.wrap_width = (float)fnum(v, 0);
  if ((v = fld(L, idx, k_align))) st.align = (cw_text_align)fnum(v, 0);
  st.fixed_size = fbool(fld(L, idx, k_fixed_size));
  st.own_backdrop = fbool(fld(L, idx, k_own_backdrop));
  if ((v = fld(L, idx, k_r))) st.color = (cw_color){ (float)fnum(v, 0), (float)fnum(fld(L, idx, k_g), 0), (float)fnum(fld(L, idx, k_b), 0), (float)fnum(fld(L, idx, k_a), 1) };
  return st;
}
static int l_ui_font_sans(lua_State *L) { push_handle(L, cw_ui_font_sans()); return 1; }
static int l_r2d_begin(lua_State *L) { (void)L; cw_r2d_begin(NULL); return 0; }
static int l_r2d_end(lua_State *L) { (void)L; cw_r2d_end(); return 0; }
static int l_r2d_canvas_size(lua_State *L) {
  cw_vec2 s = cw_r2d_canvas_size();
  lua_pushnumber(L, s.x), lua_pushnumber(L, s.y);
  return 2;
}
/* r2d_circle(cx, cy, radius, segments, r, g, b, a) */
static int l_r2d_circle(lua_State *L) { cw_r2d_circle(cw_v2(argf(L, 1), argf(L, 2)), argf(L, 3), (int)luaL_checkinteger(L, 4), argcolor(L, 5)); return 0; }
/* r2d_rect(x, y, w, h, r, g, b, a) */
static int l_r2d_rect(lua_State *L) { cw_r2d_rect((cw_rect){ argf(L, 1), argf(L, 2), argf(L, 3), argf(L, 4) }, argcolor(L, 5)); return 0; }
/* r2d_round_rect(x, y, w, h, radius, segments, r, g, b, a) */
static int l_r2d_round_rect(lua_State *L) {
  cw_r2d_round_rect((cw_rect){ argf(L, 1), argf(L, 2), argf(L, 3), argf(L, 4) }, argf(L, 5), (int)luaL_checkinteger(L, 6), argcolor(L, 7));
  return 0;
}
/* r2d_polygon(r, g, b, a, x1, y1, x2, y2, ...): the colour first, then the points */
static int l_r2d_polygon(lua_State *L) {
  cw_vec2 pts[32];
  int n = (lua_gettop(L) - 4) / 2;
  if (n > 32) n = 32;
  for (int i = 0; i < n; i++) pts[i] = cw_v2(argf(L, 5 + i * 2), argf(L, 6 + i * 2));
  cw_r2d_polygon(pts, n, argcolor(L, 1));
  return 0;
}
/* font_measure(font, text, style) -> width, height, lines */
static int l_font_measure(lua_State *L) {
  cw_text_style st = to_style(L, 3);
  cw_text_metrics m = cw_font_measure(HANDLE(cw_font, L, 1), luaL_checkstring(L, 2), &st);
  lua_pushnumber(L, m.width), lua_pushnumber(L, m.height), lua_pushinteger(L, m.lines);
  return 3;
}
/* r2d_text(font, text, x, y, style) -> width, height */
static int l_r2d_text(lua_State *L) {
  cw_text_style st = to_style(L, 5);
  cw_text_metrics m = cw_r2d_text(HANDLE(cw_font, L, 1), luaL_checkstring(L, 2), cw_v2(argf(L, 3), argf(L, 4)), &st);
  lua_pushnumber(L, m.width), lua_pushnumber(L, m.height);
  return 2;
}
/* prompt_text(font, text, player, x, y, size, align [, r, g, b, a]) -> width, height */
static int l_prompt_text(lua_State *L) {
  cw_vec2 s = cw_prompt_text(HANDLE(cw_font, L, 1), luaL_checkstring(L, 2), (int)luaL_checkinteger(L, 3), cw_v2(argf(L, 4), argf(L, 5)), argf(L, 6),
                             argcolor(L, 8), (cw_text_align)luaL_optinteger(L, 7, CW_ALIGN_LEFT));
  lua_pushnumber(L, s.x), lua_pushnumber(L, s.y);
  return 2;
}

/* ── debug fields and commands ──────────────────────────────────────── */

typedef struct cell { cw_debug_type type; uint32_t count; void *p; } cell;
/* debug_field(name, type, count): a cell of `count` values the debug channel reads; type is "i32", "u32", "f32" or "f64" */
static int l_debug_field(lua_State *L) {
  const char *name = strdup(luaL_checkstring(L, 1)), *t = luaL_optstring(L, 2, "i32");
  uint32_t count = (uint32_t)luaL_optinteger(L, 3, 1);
  cell *c = lua_newuserdatauv(L, sizeof *c, 0);
  c->type = !strcmp(t, "f32") ? CW_DBG_F32 : !strcmp(t, "f64") ? CW_DBG_F64 : !strcmp(t, "u32") ? CW_DBG_U32 : CW_DBG_I32;
  c->count = count ? count : 1;
  c->p = calloc(c->count, 8);
  cw_debug_field(name, c->p, c->type, c->count);
  lua_pushvalue(L, -1); /* a cell lives as long as the program: the engine holds its memory */
  luaL_ref(L, LUA_REGISTRYINDEX);
  return 1;
}
/* debug_set(cell, value [, index]) */
static int l_debug_set(lua_State *L) {
  cell *c = lua_touserdata(L, 1);
  uint32_t i = (uint32_t)luaL_optinteger(L, 3, 0);
  if (!c || i >= c->count) return luaL_argerror(L, 3, "index outside the cell");
  switch (c->type) {
    case CW_DBG_F32: ((float *)c->p)[i] = (float)lua_tonumber(L, 2); break;
    case CW_DBG_F64: ((double *)c->p)[i] = lua_tonumber(L, 2); break;
    case CW_DBG_U32: ((uint32_t *)c->p)[i] = (uint32_t)(lua_isinteger(L, 2) ? lua_tointeger(L, 2) : (lua_Integer)lua_tonumber(L, 2)); break;
    default: ((int32_t *)c->p)[i] = (int32_t)(lua_isinteger(L, 2) ? lua_tointeger(L, 2) : lua_isboolean(L, 2) ? lua_toboolean(L, 2) : (lua_Integer)lua_tonumber(L, 2)); break;
  }
  return 0;
}
/* a command's Lua function, by the command's name (argv[0]): fn(arg1, arg2, ...) returns the reply (JSON text),
 * or nil and an error message */
static void command_call(int argc, const char **argv, cw_reply *r) {
  lua_State *L = cwl_L;
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.commands");
  lua_getfield(L, -1, argv[0]);
  lua_remove(L, -2);
  for (int i = 1; i < argc; i++) lua_pushstring(L, argv[i]);
  if (!cwl_call(argc - 1, 2, argv[0])) { cw_reply_error(r, "the command's Lua function failed (see the log)"); return; }
  if (lua_isstring(L, -2)) cw_reply_raw(r, lua_tostring(L, -2));
  else cw_reply_error(r, "%s", lua_isstring(L, -1) ? lua_tostring(L, -1) : "no reply");
  lua_pop(L, 2);
}
/* debug_command(name, usage, fn) */
static int l_debug_command(lua_State *L) {
  const char *name = luaL_checkstring(L, 1), *usage = luaL_checkstring(L, 2);
  luaL_checktype(L, 3, LUA_TFUNCTION);
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.commands");
  bool known = lua_getfield(L, -1, name) != LUA_TNIL;
  lua_pop(L, 1);
  lua_pushvalue(L, 3);
  lua_setfield(L, -2, name);
  if (!known) cw_debug_command(strdup(name), strdup(usage), command_call);
  return 0;
}

static int l_error(lua_State *L) { cw_error("%s", luaL_checkstring(L, 1)); return 0; }
static int l_info(lua_State *L) { cw_info("%s", luaL_checkstring(L, 1)); return 0; }
/* seconds on the monotonic clock (for timing code: never feed it to the simulation) */
static int l_time(lua_State *L) { lua_pushnumber(L, (double)cw_profile_now_ns() * 1e-9); return 1; }
/* a call that does nothing: what crossing from Lua into C and back costs (the benchmarks time it) */
static int l_nop(lua_State *L) { (void)L; return 0; }

/* ── the table ──────────────────────────────────────────────────────── */

#define F(n) { #n, l_##n }
static const luaL_Reg cw_funcs[] = {
  F(scene_app_tree), F(tree_root), F(node_get), F(node_new), F(node_add_child), F(node_free), F(node_is), F(node_in_group), F(node_parent), F(node_child_count), F(node_child),
  F(node_name), F(node_id), F(node_path), F(tree_group), F(node_set), F(node_set_float), F(node_set_vec3), F(node_set_color), F(node_get_prop),
  F(node3d_position), F(node3d_set_position), F(node3d_object), F(character3d_move_and_slide), F(scene_app_change_scene), F(connect),
  F(t3_object_add), F(t3_release), F(t3_object_update_matrix_world), F(t3_object_traverse), F(t3_object_get), F(t3_object_set),
  F(t3_object_matrix_world), F(t3_mesh_bounding_box), F(t3_instanced_mesh_count), F(res_load), F(gltf_instantiate), F(res_gltf_animation_count),
  F(res_gltf_animation), F(anim_from_t3_clip), F(anim_set_stored), F(anim_release), F(anim_player_add), F(anim_player_play),
  F(project_load_input), F(action_find), F(action_just_pressed), F(input_axis), F(input_rumble), F(sound_from_pcm), F(audio_play),
  F(voice_is_playing), F(voice_stop), F(quality_auto), F(quality_auto_measure), F(quality_get), F(gfx_get), F(quality_lever_add),
  F(quality_on_change), F(shell_init), F(shell_update), F(shell_draw), F(shell_hud_shown), F(shell_start), F(shell_sfx_bus), F(shell_music_bus),
  F(shell_save_commit), F(shell_split), F(shell_player_rect), F(shell_game_save_i32), F(ui_font_sans), F(r2d_begin), F(r2d_end),
  F(r2d_canvas_size), F(r2d_circle), F(r2d_rect), F(r2d_round_rect), F(r2d_polygon), F(font_measure), F(r2d_text), F(prompt_text),
  F(debug_field), F(debug_set), F(debug_command), F(error), F(info), F(time), F(nop), { NULL, NULL }
};

void cwl_push_node(lua_State *L, cw_node n) { push_node(L, n); }
cw_node cwl_to_node(lua_State *L, int idx) { return to_node(L, idx); }

int cwl_open_cw(lua_State *L) {
  keys_init(L);
  lua_newtable(L);
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.commands");
  lua_newtable(L); /* id -> node userdata; weak values: a node nothing holds is dropped */
  lua_newtable(L);
  lua_pushliteral(L, "v");
  lua_setfield(L, -2, "__mode");
  lua_setmetatable(L, -2);
  ref_nodes = luaL_ref(L, LUA_REGISTRYINDEX);
  luaL_newmetatable(L, NODE_MT);
  lua_pushcfunction(L, node_index), lua_setfield(L, -2, "__index");
  lua_pushcfunction(L, node_newindex), lua_setfield(L, -2, "__newindex");
  lua_pushcfunction(L, node_eq), lua_setfield(L, -2, "__eq");
  lua_pushcfunction(L, node_tostring), lua_setfield(L, -2, "__tostring");
  lua_pop(L, 1);
  luaL_newlib(L, cw_funcs);
#define C(name, v) (lua_pushinteger(L, (lua_Integer)(v)), lua_setfield(L, -2, name))
  C("RES_GLTF", CW_RES_GLTF);
  C("ALIGN_LEFT", CW_ALIGN_LEFT), C("ALIGN_CENTER", CW_ALIGN_CENTER), C("ALIGN_RIGHT", CW_ALIGN_RIGHT);
  C("SHELL_TITLE", CW_SHELL_TITLE), C("SHELL_JOIN", CW_SHELL_JOIN), C("SHELL_PLAY", CW_SHELL_PLAY), C("SHELL_PAUSE", CW_SHELL_PAUSE);
  C("SHELL_SETTINGS", CW_SHELL_SETTINGS);
  C("SHELL_SND_MOVE", CW_SHELL_SND_MOVE), C("SHELL_SND_SELECT", CW_SHELL_SND_SELECT), C("SHELL_SND_BACK", CW_SHELL_SND_BACK);
  C("SHELL_SND_JOIN", CW_SHELL_SND_JOIN), C("SHELL_SND_PAUSE", CW_SHELL_SND_PAUSE);
  C("T3_MESH", T3_MESH), C("T3_INSTANCED_MESH", T3_INSTANCED_MESH), C("T3_SKINNED_MESH", T3_SKINNED_MESH);
  C("QUALITY_VERY_LOW", CW_QUALITY_VERY_LOW), C("QUALITY_LOW", CW_QUALITY_LOW);
#undef C
  return 1;
}
