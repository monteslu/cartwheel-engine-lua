/* The `cw` table. The engine's calls are generated (player/gen/, by
 * tools/gen-bindings.mjs from the engine's API data); this file holds the idioms
 * they are made of (bind.h lists the shapes) and the bindings written by hand:
 * what a signature cannot express (struct fields a game reads, arrays whose
 * length the signature does not carry, callbacks with no user pointer) and the
 * few extras Lua needs (typed property setters, debug cells, cw.new).
 *
 * Every hand-written binding is an H(name) in the table at the end; a comment
 * starting "cw.name(" above its function is its entry in docs/api/. A name in
 * that table wins over a generated one (the generator leaves it out). */
#include "gen/cwl_gen.h"
#include <math.h>

Table *cwl_node_mt, *cwl_struct_mt;

/* ── handles ────────────────────────────────────────────────────────── */

#define NODE_MT "cw.node"
#define STRUCT_MT "cw.struct"
static int ref_nodes = LUA_NOREF; /* id -> userdata, weak values */
static int ref_fns = LUA_NOREF;   /* function or table -> its registry reference */

void cwl_push_node(lua_State *L, cw_node n) {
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

/* for the player's other files (cwl.h): a node argument, as the bindings read it */
cw_node cwl_to_node(lua_State *L, int idx) { return cwl_node_arg(L, idx); }

/* the reference of the value on top of the stack (a function or a table), made once per value; pops it */
static int ref_of_top(lua_State *L) {
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_fns);
  lua_pushvalue(L, -2);
  if (lua_rawget(L, -2) == LUA_TNUMBER) {
    int ref = (int)lua_tointeger(L, -1);
    lua_pop(L, 3);
    return ref;
  }
  lua_pop(L, 1);
  lua_pushvalue(L, -2);
  int ref = luaL_ref(L, LUA_REGISTRYINDEX);
  lua_pushvalue(L, -2);
  lua_pushinteger(L, ref);
  lua_rawset(L, -3);
  lua_pop(L, 2);
  return ref;
}
int cwl_fn_ref(lua_State *L, int idx) {
  if (lua_isnoneornil(L, idx)) return LUA_NOREF;
  luaL_checktype(L, idx, LUA_TFUNCTION);
  lua_pushvalue(L, idx);
  return ref_of_top(L);
}
int cwl_table_ref(lua_State *L, Table *t) {
  luaL_checkstack(L, 6, NULL);
  sethvalue2s(L, L->top.p, t);
  L->top.p++;
  return ref_of_top(L);
}
void *cwl_tmp(lua_State *L, size_t bytes, void *stack, size_t cap) {
  if (bytes <= cap) return stack;
  luaL_checkstack(L, 4, NULL);
  return lua_newuserdatauv(L, bytes, 0); /* stays on the stack until the binding returns */
}

static inline float argf(lua_State *L, int i) { return (float)luaL_checknumber(L, i); }
static inline float optf(lua_State *L, int i, float d) { return (float)luaL_optnumber(L, i, d); }
#define HANDLE(T, L, i) ((T){ (uint64_t)luaL_checkinteger(L, i) })

/* ── cw_value ───────────────────────────────────────────────────────── */

enum { KX, KY, KZ, KW, KR, KG, KB, KA, KCOUNT };
static TString *vk[KCOUNT];

/* a Lua value as a cw_value: boolean, integer, number, string, node, or a table of 2 to 4 numbers
 * ({x, y, z} or {x =, y =, z =}; {r =, g =, b =, a =} is a colour) */
cw_value cwl_to_value(lua_State *L, int idx) {
  switch (lua_type(L, idx)) {
    case LUA_TBOOLEAN: return cw_val_bool(lua_toboolean(L, idx));
    case LUA_TNUMBER: return cw_val_float(lua_tonumber(L, idx)); /* a float that is whole sets an integer property too */
    case LUA_TSTRING: return cw_val_string(lua_tostring(L, idx));
    case LUA_TUSERDATA: {
      cw_value v = { CW_T_NODE };
      v.node = cwl_node_arg(L, idx);
      return v;
    }
    case LUA_TTABLE: {
      Table *t = hvalue(s2v(L->ci->func.p + idx));
      const TValue *r = cwl_fld(t, vk[KR]), *x;
#define N(k, d) ((float)cwl_tnum(luaH_getshortstr(t, vk[k]), d))
      if (r) return cw_val_color(N(KR, 0), N(KG, 0), N(KB, 0), N(KA, 1));
      if ((x = cwl_fld(t, vk[KX]))) {
        const TValue *z = cwl_fld(t, vk[KZ]), *w = cwl_fld(t, vk[KW]);
        cw_value v = { w ? CW_T_VEC4 : z ? CW_T_VEC3 : CW_T_VEC2 };
        v.v[0] = N(KX, 0), v.v[1] = N(KY, 0), v.v[2] = N(KZ, 0), v.v[3] = N(KW, 0);
        return v;
      }
#undef N
      int n = (int)luaH_getn(t);
      cw_value v = { n >= 4 ? CW_T_VEC4 : n == 3 ? CW_T_VEC3 : CW_T_VEC2 };
      for (int i = 0; i < 4 && i < n; i++) v.v[i] = (float)cwl_tnum(luaH_getint(t, i + 1), 0);
      return v;
    }
    default: luaL_typeerror(L, idx, "a property value"); return (cw_value){ 0 };
  }
}

/* a cw_value as results: one for a scalar, its parts for a vector */
int cwl_push_value_parts(lua_State *L, const cw_value *v) {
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
    case CW_T_NODE: cwl_push_node(L, v->node); return 1;
    case CW_T_RES: lua_pushinteger(L, (lua_Integer)v->res); return 1;
    default: lua_pushnil(L); return 1;
  }
}

/* a cw_value as one value: a vector as a new table (node.prop, signal arguments) */
void cwl_push_value(lua_State *L, const cw_value *v) {
  int n = v->type == CW_T_VEC2 ? 2 : v->type == CW_T_VEC3 ? 3 : v->type == CW_T_VEC4 || v->type == CW_T_QUAT || v->type == CW_T_COLOR ? 4 : 0;
  if (!n) { cwl_push_value_parts(L, v); return; }
  lua_createtable(L, 0, n);
  for (int i = 0; i < n; i++) {
    lua_pushnumber(L, v->v[i]);
    cwl_setk(L, vk[(v->type == CW_T_COLOR ? KR : KX) + i]);
  }
}

/* ── nodes ──────────────────────────────────────────────────────────── */

/* cw.node_id(node) -> integer: the node's id (the number the engine's handle holds) */
static int l_node_id(lua_State *L) { lua_pushinteger(L, (lua_Integer)cwl_node_arg(L, 1).id); return 1; }
/* cw.tree_group(tree, group) -> {node...}: the nodes in a group, in tree order, as a new array */
static int l_tree_group(lua_State *L) {
  cw_node *nodes;
  int n = cw_tree_group(cwl_to_ptr(L, 1), luaL_checkstring(L, 2), &nodes);
  lua_createtable(L, n, 0);
  for (int i = 0; i < n; i++) {
    cwl_push_node(L, nodes[i]);
    lua_rawseti(L, -2, i + 1);
  }
  return 1;
}
/* cw.node_set_float(node, prop, number) -> boolean: cw_node_set with cw_val_float, no conversion guessed */
static int l_node_set_float(lua_State *L) { lua_pushboolean(L, cw_node_set(cwl_node_arg(L, 1), luaL_checkstring(L, 2), cw_val_float(luaL_checknumber(L, 3)))); return 1; }
/* cw.node_set_vec3(node, prop, x, y, z) -> boolean: cw_node_set with cw_val_vec3 (no table made) */
static int l_node_set_vec3(lua_State *L) {
  lua_pushboolean(L, cw_node_set(cwl_node_arg(L, 1), luaL_checkstring(L, 2), cw_val_vec3(argf(L, 3), argf(L, 4), argf(L, 5))));
  return 1;
}
/* cw.node_set_color(node, prop, r, g, b [, a]) -> boolean: cw_node_set with cw_val_color (a is 1 when left out) */
static int l_node_set_color(lua_State *L) {
  lua_pushboolean(L, cw_node_set(cwl_node_arg(L, 1), luaL_checkstring(L, 2), cw_val_color(argf(L, 3), argf(L, 4), argf(L, 5), optf(L, 6, 1))));
  return 1;
}
/* cw.node_get_prop(node, prop) -> value...: the property's value (a vector as its numbers); nothing when the node has
 * no such property */
static int l_node_get_prop(lua_State *L) {
  cw_value v = { 0 };
  if (!cw_node_get_prop(cwl_node_arg(L, 1), luaL_checkstring(L, 2), &v)) return 0;
  return cwl_push_value_parts(L, &v);
}
/* cw.node_props(node) -> {{name =, type =, flags =, doc =, owner =}...}: every property of the node's type chain, base
 * type first (owner is the name of the type that declares it) */
static int l_node_props(lua_State *L) {
  enum { CAP = 512 };
  const cw_prop **props = lua_newuserdatauv(L, sizeof(*props) * CAP * 2, 0);
  const cw_node_type **owners = (const cw_node_type **)(props + CAP);
  int n = cw_node_props(cwl_node_arg(L, 1), props, owners, CAP);
  if (n > CAP) n = CAP;
  lua_createtable(L, n, 0);
  for (int i = 0; i < n; i++) {
    lua_createtable(L, 0, 5);
    lua_pushstring(L, props[i]->name), lua_setfield(L, -2, "name");
    lua_pushinteger(L, props[i]->type), lua_setfield(L, -2, "type");
    lua_pushinteger(L, props[i]->flags), lua_setfield(L, -2, "flags");
    lua_pushstring(L, props[i]->doc), lua_setfield(L, -2, "doc");
    lua_pushstring(L, owners[i] ? owners[i]->name : NULL), lua_setfield(L, -2, "owner");
    lua_rawseti(L, -2, i + 1);
  }
  return 1;
}
/* node.prop */
static int node_index(lua_State *L) {
  cw_value v = { 0 };
  cw_node *u = lua_touserdata(L, 1);
  const char *key = lua_tostring(L, 2);
  if (!key || !cw_node_get_prop(*u, key, &v)) return 0;
  cwl_push_value(L, &v);
  return 1;
}
/* node.prop = value */
static int node_newindex(lua_State *L) {
  cw_node *u = lua_touserdata(L, 1);
  const char *key = luaL_checkstring(L, 2);
  if (!cw_node_set(*u, key, cwl_to_value(L, 3))) return luaL_error(L, "node %s has no property %s (or the value does not fit it)", cw_node_name(*u), key);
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

/* ── signals: the function of a connection is held while the connection lives and released when its emitter
 * is freed or cw.disconnect is called (signals.c) ── */

static void signal_call(cw_node emitter, const cw_value *args, int argc, void *user) {
  lua_State *L = cwl_L;
  luaL_checkstack(L, argc + 4, NULL);
  cwl_signal_push(L, user);
  cwl_push_node(L, emitter);
  for (int i = 0; i < argc; i++) cwl_push_value(L, &args[i]);
  cwl_call(argc + 1, 0, "signal");
}
/* cw.connect(emitter, signal, fn [, flags]) -> integer: fn(emitter, ...) runs when the signal is emitted (its
 * arguments converted; a vector comes as a table); returns the connection id for cw.disconnect. The C form
 * cw.connect(emitter, signal, target, method [, fn, flags]) calls a method of a target node instead. */
static int l_connect(lua_State *L) {
  cw_node emitter = cwl_node_arg(L, 1);
  const char *signal = luaL_checkstring(L, 2);
  uint64_t id;
  if (lua_isfunction(L, 3)) {
    lua_pushvalue(L, 3);
    void *user = cwl_signal_keep(L, emitter);
    id = cw_connect(emitter, signal, emitter, NULL, signal_call, user, (uint32_t)luaL_optinteger(L, 4, 0));
    cwl_signal_bound(user, id);
  } else {
    cw_node target = cwl_node_arg(L, 3);
    const char *method = luaL_optstring(L, 4, NULL);
    void *user = NULL;
    if (!lua_isnoneornil(L, 5)) {
      luaL_checktype(L, 5, LUA_TFUNCTION);
      lua_pushvalue(L, 5);
      user = cwl_signal_keep(L, emitter);
    }
    id = cw_connect(emitter, signal, target, method, user ? signal_call : NULL, user, (uint32_t)luaL_optinteger(L, 6, 0));
    if (user) cwl_signal_bound(user, id);
  }
  lua_pushinteger(L, (lua_Integer)id);
  return 1;
}
/* cw.disconnect(connection): ends a connection made with cw.connect and releases its function */
static int l_disconnect(lua_State *L) {
  uint64_t id = (uint64_t)luaL_checkinteger(L, 1);
  cw_disconnect(id);
  cwl_signal_disconnected(L, id);
  return 0;
}
/* cw.node_free(node): frees a node and everything under it; the functions of its connections are released at the
 * frame's end */
static int l_node_free(lua_State *L) {
  cw_node_free(cwl_node_arg(L, 1));
  cwl_signals_touch();
  return 0;
}
/* cw.scene_app_change_scene(path [, reread]) -> boolean: changes the scene; the old scene's nodes are gone, and the
 * functions of their connections are released at the frame's end */
static int l_scene_app_change_scene(lua_State *L) {
  lua_pushboolean(L, cw_scene_app_change_scene(luaL_checkstring(L, 1), lua_toboolean(L, 2)));
  cwl_signals_touch();
  return 1;
}

/* ── three.c objects: the fields a game reads, and a walk without a registry reference ── */

typedef struct trav { lua_State *L; int fn; bool failed; } trav;
static void traverse_visit(t3_object *o, void *user) {
  trav *t = user;
  if (t->failed) return;
  lua_pushvalue(t->L, t->fn);
  lua_pushlightuserdata(t->L, o);
  if (lua_pcall(t->L, 1, 0, 0) != LUA_OK) t->failed = true; /* the message stays on the stack */
}
/* cw.t3_object_traverse(o, fn): fn(object) for o and everything under it */
static int l_t3_object_traverse(lua_State *L) {
  luaL_checktype(L, 2, LUA_TFUNCTION);
  trav t = { L, 2, false };
  void *o = cwl_to_ptr(L, 1);
  if (o) t3_object_traverse(o, traverse_visit, &t);
  if (t.failed) return lua_error(L);
  return 0;
}
typedef struct walk { lua_State *L; int fn; bool failed; } walk;
static bool walk_visit(cw_node n, void *user) {
  walk *w = user;
  if (w->failed) return false;
  lua_pushvalue(w->L, w->fn);
  cwl_push_node(w->L, n);
  if (lua_pcall(w->L, 1, 1, 0) != LUA_OK) { w->failed = true; return false; }
  bool go = lua_isnil(w->L, -1) || lua_toboolean(w->L, -1); /* nothing returned: keep walking */
  lua_pop(w->L, 1);
  return go;
}
/* cw.node_walk(root, fn): fn(node) for root and every node under it, depth first; return false from fn to skip that
 * node's children */
static int l_node_walk(lua_State *L) {
  luaL_checktype(L, 2, LUA_TFUNCTION);
  walk w = { L, 2, false };
  cw_node_walk(cwl_node_arg(L, 1), walk_visit, &w);
  if (w.failed) return lua_error(L);
  return 0;
}
/* cw.t3_object_get(o, field) -> value: a field of t3_object by name: "type", "visible", "parent", "cast_shadow",
 * "receive_shadow", "name" (cw.get(o, "t3_object", field) reads any field) */
static int l_t3_object_get(lua_State *L) {
  t3_object *o = cwl_to_ptr(L, 1);
  const char *k = luaL_checkstring(L, 2);
  if (!o) return 0;
  if (!strcmp(k, "type")) lua_pushinteger(L, o->type);
  else if (!strcmp(k, "visible")) lua_pushboolean(L, o->visible);
  else if (!strcmp(k, "parent")) cwl_push_ptr(L, o->parent);
  else if (!strcmp(k, "cast_shadow")) lua_pushboolean(L, o->cast_shadow);
  else if (!strcmp(k, "receive_shadow")) lua_pushboolean(L, o->receive_shadow);
  else if (!strcmp(k, "name")) lua_pushstring(L, o->name);
  else return luaL_error(L, "t3_object has no field %s here", k);
  return 1;
}
/* cw.t3_object_set(o, field, value): sets "visible", "cast_shadow" or "receive_shadow" (cw.set(o, "t3_object", field,
 * value) writes any field) */
static int l_t3_object_set(lua_State *L) {
  t3_object *o = cwl_to_ptr(L, 1);
  const char *k = luaL_checkstring(L, 2);
  if (!o) return 0;
  if (!strcmp(k, "visible")) o->visible = lua_toboolean(L, 3);
  else if (!strcmp(k, "cast_shadow")) o->cast_shadow = lua_toboolean(L, 3);
  else if (!strcmp(k, "receive_shadow")) o->receive_shadow = lua_toboolean(L, 3);
  else return luaL_error(L, "t3_object has no field %s to set here", k);
  return 0;
}
/* cw.t3_object_matrix_world(o [, instance]) -> 16 numbers: its world matrix (column-major); with an instance index of
 * an instanced mesh, the world matrix times that instance's matrix */
static int l_t3_object_matrix_world(lua_State *L) {
  t3_object *o = cwl_to_ptr(L, 1);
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
/* cw.t3_mesh_bounding_box(mesh) -> minx, miny, minz, maxx, maxy, maxz: its geometry's local box (computed when it has
 * none); nothing for an object that is not a mesh */
static int l_t3_mesh_bounding_box(lua_State *L) {
  t3_object *o = cwl_to_ptr(L, 1);
  if (!o || (o->type != T3_MESH && o->type != T3_SKINNED_MESH && o->type != T3_INSTANCED_MESH)) return 0;
  t3_mesh *m = (t3_mesh *)o;
  if (!m->geometry) return 0;
  if (!m->geometry->has_bounding_box) t3_geometry_compute_bounding_box(m->geometry);
  const t3_box3 *b = &m->geometry->bounding_box;
  lua_pushnumber(L, b->min.x), lua_pushnumber(L, b->min.y), lua_pushnumber(L, b->min.z);
  lua_pushnumber(L, b->max.x), lua_pushnumber(L, b->max.y), lua_pushnumber(L, b->max.z);
  return 6;
}
/* cw.t3_mesh_set_material(mesh, index, material): puts a material in a mesh's slot (index from 0): the new one is
 * retained and the one it replaces released, so a material the game made for the slot (cw.t3_material_clone) is
 * released by the game after the call. Nothing happens for an object that is not a mesh or a slot it does not have. */
static int l_t3_mesh_set_material(lua_State *L) {
  t3_object *o = cwl_to_ptr(L, 1);
  lua_Integer i = luaL_checkinteger(L, 2);
  t3_material *m = cwl_to_ptr(L, 3);
  if (!o || !m || (o->type != T3_MESH && o->type != T3_SKINNED_MESH && o->type != T3_INSTANCED_MESH)) return 0;
  t3_mesh *mesh = (t3_mesh *)o;
  if (i < 0 || i >= mesh->material_count || mesh->materials[i] == m) return 0;
  t3_retain(m);
  t3_release(mesh->materials[i]);
  mesh->materials[i] = m;
  return 0;
}
/* cw.t3_instanced_mesh_count(o) -> integer: how many instances an instanced mesh draws (0 for anything else) */
static int l_t3_instanced_mesh_count(lua_State *L) {
  t3_object *o = cwl_to_ptr(L, 1);
  t3_instanced_mesh *im = (t3_instanced_mesh *)o;
  lua_pushinteger(L, o && o->type == T3_INSTANCED_MESH && im->instance_matrix ? im->count : 0);
  return 1;
}
/* cw.t3_cube_texture_new(size, faces) -> pointer: faces is an array of six strings of size x size RGBA8 bytes
 * (px, nx, py, ny, pz, nz) */
static int l_t3_cube_texture_new(lua_State *L) {
  int size = (int)luaL_checkinteger(L, 1);
  const uint8_t *faces[6];
  luaL_checktype(L, 2, LUA_TTABLE);
  for (int i = 0; i < 6; i++) {
    size_t len = 0;
    lua_rawgeti(L, 2, i + 1);
    faces[i] = (const uint8_t *)luaL_checklstring(L, -1, &len);
    if (len < (size_t)size * (size_t)size * 4) return luaL_error(L, "face %d holds %d bytes, a %dx%d RGBA8 face needs %d", i + 1, (int)len, size, size, size * size * 4);
  }
  cwl_push_ptr(L, t3_cube_texture_new(size, faces));
  return 1;
}
/* cw.t3_gltf_parse(bytes) -> pointer: a self-contained .glb (or a .gltf with no external files) from memory */
static int l_t3_gltf_parse(lua_State *L) {
  size_t len = 0;
  const char *data = luaL_checklstring(L, 1, &len);
  cwl_push_ptr(L, t3_gltf_parse(data, len, NULL, NULL));
  return 1;
}

/* ── resources and animation: the fields of cw_gltf a game reads ───── */

/* cw.res_gltf_animation_count(res) -> integer: how many animations a loaded glTF resource has; nothing when it did
 * not load */
static int l_res_gltf_animation_count(lua_State *L) {
  const cw_gltf *g = cw_res_gltf(HANDLE(cw_res, L, 1));
  if (!g || !g->gltf) return 0;
  lua_pushinteger(L, g->gltf->animation_count);
  return 1;
}
/* cw.res_gltf_animation(res, index) -> pointer, string: the clip (for cw.anim_from_t3_clip) and its name; index from 0 */
static int l_res_gltf_animation(lua_State *L) {
  const cw_gltf *g = cw_res_gltf(HANDLE(cw_res, L, 1));
  int i = (int)luaL_checkinteger(L, 2);
  if (!g || !g->gltf || i < 0 || i >= g->gltf->animation_count) return 0;
  cwl_push_ptr(L, g->gltf->animations[i]);
  lua_pushstring(L, g->gltf->animations[i]->name);
  return 2;
}

/* ── audio ──────────────────────────────────────────────────────────── */

/* cw.audio_render(frames) -> {number...}: offline mode only: mixes that many stereo frames and returns them
 * interleaved (two numbers a frame) */
static int l_audio_render(lua_State *L) {
  int frames = (int)luaL_checkinteger(L, 1);
  if (frames < 0 || frames > 1 << 20) return luaL_argerror(L, 1, "0 to 1048576 frames");
  float *out = lua_newuserdatauv(L, sizeof(float) * 2 * (size_t)frames + 8, 0);
  cw_audio_render(out, frames);
  lua_createtable(L, frames * 2, 0);
  for (int i = 0; i < frames * 2; i++) {
    lua_pushnumber(L, out[i]);
    lua_rawseti(L, -2, i + 1);
  }
  return 1;
}

/* ── navigation ─────────────────────────────────────────────────────── */

static int take_path(lua_State *L, bool with_links) {
  cw_navmesh nm = HANDLE(cw_navmesh, L, 1);
  uint32_t ticket = (uint32_t)luaL_checkinteger(L, 2);
  int max = (int)luaL_optinteger(L, 3, 256), count = 0;
  if (max < 0 || max > 65536) return luaL_argerror(L, 3, "0 to 65536");
  t3_vec3 *pts = lua_newuserdatauv(L, (sizeof(t3_vec3) + sizeof(uint32_t)) * (size_t)(max + 1), 0);
  uint32_t *links = (uint32_t *)(pts + max + 1);
  cw_nav_path_status st = with_links ? cw_nav_take_path_links(nm, ticket, pts, links, max, &count) : cw_nav_take_path(nm, ticket, pts, max, &count);
  lua_pushinteger(L, st);
  if (count > max) count = max;
  lua_createtable(L, count * 3, 0);
  for (int i = 0; i < count; i++) {
    lua_pushnumber(L, pts[i].x), lua_rawseti(L, -2, i * 3 + 1);
    lua_pushnumber(L, pts[i].y), lua_rawseti(L, -2, i * 3 + 2);
    lua_pushnumber(L, pts[i].z), lua_rawseti(L, -2, i * 3 + 3);
  }
  if (!with_links) return 2;
  lua_createtable(L, count, 0);
  for (int i = 0; i < count; i++) lua_pushinteger(L, links[i]), lua_rawseti(L, -2, i + 1);
  return 3;
}
/* cw.nav_take_path(navmesh, ticket [, max]) -> status, {x1, y1, z1, x2, ...}: a queued request's status
 * (cw.NAV_PATH_*) and, once answered, its waypoints lying flat (at most max, 256 when left out) */
static int l_nav_take_path(lua_State *L) { return take_path(L, false); }
/* cw.nav_take_path_links(navmesh, ticket [, max]) -> status, {x1, y1, z1, ...}, {link...}: cw.nav_take_path with each
 * waypoint's link id */
static int l_nav_take_path_links(lua_State *L) { return take_path(L, true); }

/* ── quality ────────────────────────────────────────────────────────── */

/* cw.quality_lever_add(name, values, presets) -> integer: a game's own render setting: its name, its values' labels
 * (an array of strings, cheapest first) and the value each preset picks ({very_low =, low =, medium =, high =,
 * ultra =}); returns its setting id for cw.gfx_get, -1 when full. The engine keeps the strings. */
static int l_quality_lever_add(lua_State *L) {
  const char *name = cw_intern(luaL_checkstring(L, 1)); /* the engine keeps the pointers */
  int n = (int)luaL_len(L, 2);
  const char **values = calloc((size_t)n + 1, sizeof *values); /* kept for the program's life, as the engine asks */
  for (int i = 0; i < n; i++) {
    lua_rawgeti(L, 2, i + 1);
    values[i] = cw_intern(luaL_checkstring(L, -1));
    lua_pop(L, 1);
  }
  cw_quality_lever_presets p;
  cwl_struct_arg(L, 3, &p, sizeof p, (cwl_rd_fn)cwl_rd_cw_quality_lever_presets);
  lua_pushinteger(L, cw_quality_lever_add(name, values, n, p));
  return 1;
}

/* ── the shell ──────────────────────────────────────────────────────── */

static size_t game_save_size;
/* cw.shell_init(desc): desc is a table of cw_shell_desc's fields; its callbacks (start, quit, sound, screen_changed,
 * pause_item, ...) are Lua functions in the same table */
static int l_shell_init(lua_State *L) {
  cw_shell_desc d;
  cwl_struct_arg(L, 1, &d, sizeof d, (cwl_rd_fn)cwl_rd_cw_shell_desc);
  game_save_size = d.game_save_size;
  cw_shell_init(&d);
  return 0;
}
/* cw.shell_split(pipeline, cameras) -> integer: one view per camera node in the array (nil pipeline: the default
 * one); returns the number of views */
static int l_shell_split(lua_State *L) {
  cw_node cams[CW_SHELL_MAX_SEATS] = { 0 };
  int at = lua_istable(L, 1) ? 1 : 2; /* shell_split(cameras) is accepted too */
  luaL_checktype(L, at, LUA_TTABLE);
  int n = (int)luaL_len(L, at);
  for (int i = 0; i < n && i < CW_SHELL_MAX_SEATS; i++) {
    lua_rawgeti(L, at, i + 1);
    cams[i] = cwl_node_arg(L, -1);
    lua_pop(L, 1);
  }
  lua_pushinteger(L, cw_shell_split(at == 2 ? cwl_to_ptr(L, 1) : NULL, cams));
  return 1;
}
/* cw.shell_game_save_i32(index [, value]) -> integer: the game's save data (cw_shell_game_save) as 32-bit integers:
 * reads slot `index` (from 0), writing it first when a value is given. game_save_size is in bytes (4 a slot). */
static int l_shell_game_save_i32(lua_State *L) {
  int32_t *p = cw_shell_game_save();
  lua_Integer i = luaL_checkinteger(L, 1);
  if (!p || i < 0 || (size_t)(i + 1) * 4 > game_save_size) return luaL_error(L, "save slot %d is outside game_save_size", (int)i);
  if (!lua_isnoneornil(L, 2)) p[i] = (int32_t)luaL_checkinteger(L, 2);
  lua_pushinteger(L, p[i]);
  return 1;
}

/* ── saves ──────────────────────────────────────────────────────────── */

/* cw.getenv(name) -> string or nil: an environment variable, as C's getenv gives it: the process's natively, and in
 * a cart what the host set through the debug channel's env request (a check's or a tool's switch, such as a game's
 * "draw no HUD"). nil when it is not set. */
static int l_getenv(lua_State *L) {
  const char *v = getenv(luaL_checkstring(L, 1));
  if (v) lua_pushstring(L, v);
  else lua_pushnil(L);
  return 1;
}
/* cw.app_save_i32(index [, value]) -> integer: the program's save area (what a C game names in cw_app_desc.save) as
 * 32-bit integers, for a game that does not use the shell (cw.shell_init): reads slot `index` (from 0), writing it
 * first when a value is given; cw.save_commit() then stores it. A game on the shell keeps its data with
 * cw.shell_game_save_i32 instead: the shell owns this area there. */
static int l_app_save_i32(lua_State *L) {
  int32_t *p = cw_shell_save_region();
  lua_Integer i = luaL_checkinteger(L, 1);
  if (!p || i < 0 || (size_t)(i + 1) * 4 > cw_shell_save_region_size()) return luaL_error(L, "save slot %d is outside the save area", (int)i);
  if (!lua_isnoneornil(L, 2)) p[i] = (int32_t)luaL_checkinteger(L, 2);
  lua_pushinteger(L, p[i]);
  return 1;
}
/* cw.save_open(store, size) -> boolean: binds a store (cw.new("cw_save_store")) to a zeroed block of `size` bytes
 * that lives as long as the program */
static int l_save_open(lua_State *L) {
  cw_save_store *st = cwl_to_ptr(L, 1);
  size_t size = (size_t)luaL_checkinteger(L, 2);
  if (!st) return luaL_argerror(L, 1, "a cw_save_store");
  lua_pushboolean(L, cw_save_open(st, calloc(1, size ? size : 1), size, NULL, NULL));
  return 1;
}
/* cw.save_read(store, slot, version, size) -> result, string: a slot's bytes (always `size` of them) and how the read
 * went (cw.SAVE_*); an older version is discarded (no migration hook from Lua) */
static int l_save_read(lua_State *L) {
  cw_save_store *st = cwl_to_ptr(L, 1);
  const char *slot = luaL_checkstring(L, 2);
  uint16_t version = (uint16_t)luaL_checkinteger(L, 3);
  size_t size = (size_t)luaL_checkinteger(L, 4);
  if (size > 1 << 24) return luaL_argerror(L, 4, "at most 16 MB");
  void *out = lua_newuserdatauv(L, size ? size : 1, 0);
  memset(out, 0, size);
  lua_pushinteger(L, cw_save_read(st, slot, version, out, size, NULL, NULL));
  lua_pushlstring(L, out, size);
  return 2;
}
/* cw.story_save(story) -> string: the story's save (flags, stats, lines said, the last save point) as bytes for
 * cw.story_load */
static int l_story_save(lua_State *L) {
  const cw_story *st = cwl_to_ptr(L, 1);
  size_t need = cw_story_save(st, NULL, 0);
  void *buf = lua_newuserdatauv(L, need ? need : 1, 0);
  size_t n = cw_story_save(st, buf, need);
  lua_pushlstring(L, buf, n < need ? n : need);
  return 1;
}

/* ── debug fields and commands ──────────────────────────────────────── */

typedef struct cell { cw_debug_type type; uint32_t count; void *p; } cell;
/* cw.debug_field(name [, type, count]) -> cell: a named value the debug channel reads: `count` numbers of type "i32"
 * (the default), "u32", "f32" or "f64", or text of up to `count` bytes ("bytes": a JSON report a check reads). The
 * engine reads C memory, so Lua writes it through cw.debug_set. */
static int l_debug_field(lua_State *L) {
  const char *name = cw_intern(luaL_checkstring(L, 1)), *t = luaL_optstring(L, 2, "i32");
  uint32_t count = (uint32_t)luaL_optinteger(L, 3, 1);
  cell *c = lua_newuserdatauv(L, sizeof *c, 0);
  c->type = !strcmp(t, "f32") ? CW_DBG_F32 : !strcmp(t, "f64") ? CW_DBG_F64 : !strcmp(t, "u32") ? CW_DBG_U32 : !strcmp(t, "bytes") ? CW_DBG_BYTES : CW_DBG_I32;
  c->count = count ? count : 1;
  c->p = calloc(c->count, 8);
  cw_debug_field(name, c->p, c->type, c->count);
  lua_pushvalue(L, -1); /* a cell lives as long as the program: the engine holds its memory */
  luaL_ref(L, LUA_REGISTRYINDEX);
  return 1;
}
static void debug_set_one(lua_State *L, cell *c, uint32_t i, int v) {
  switch (c->type) {
    case CW_DBG_F32: ((float *)c->p)[i] = (float)lua_tonumber(L, v); break;
    case CW_DBG_F64: ((double *)c->p)[i] = lua_tonumber(L, v); break;
    case CW_DBG_U32: ((uint32_t *)c->p)[i] = (uint32_t)(lua_isinteger(L, v) ? lua_tointeger(L, v) : (lua_Integer)lua_tonumber(L, v)); break;
    default: ((int32_t *)c->p)[i] = (int32_t)(lua_isinteger(L, v) ? lua_tointeger(L, v) : lua_isboolean(L, v) ? lua_toboolean(L, v) : (lua_Integer)lua_tonumber(L, v)); break;
  }
}
/* cw.debug_set(cell, value [, index]): writes a cell made by cw.debug_field (index from 0); a "bytes" cell takes a
 * string (cut to the cell's size, always ending in a zero byte). A table as the value writes its items from `index`
 * on in one call (an array a game keeps and publishes every frame). */
static int l_debug_set(lua_State *L) {
  cell *c = lua_touserdata(L, 1);
  uint32_t i = (uint32_t)luaL_optinteger(L, 3, 0);
  if (!c || i >= c->count) return luaL_argerror(L, 3, "index outside the cell");
  if (lua_istable(L, 2) && c->type != CW_DBG_BYTES) {
    uint32_t n = (uint32_t)lua_rawlen(L, 2);
    if (n > c->count - i) n = c->count - i;
    for (uint32_t k = 0; k < n; k++) {
      lua_rawgeti(L, 2, (lua_Integer)k + 1);
      debug_set_one(L, c, i + k, -1);
      lua_pop(L, 1);
    }
    return 0;
  }
  switch (c->type) {
    case CW_DBG_BYTES: {
      size_t n = 0;
      const char *s = luaL_checklstring(L, 2, &n);
      if (n > c->count - 1) n = c->count - 1;
      memcpy(c->p, s, n);
      ((char *)c->p)[n] = 0;
      break;
    }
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
/* cw.debug_command(name, usage, fn): a debug command: fn(arg1, arg2, ...) gets the words after the name as strings and
 * returns the reply as JSON text, or nil and an error message */
static int l_debug_command(lua_State *L) {
  const char *name = luaL_checkstring(L, 1), *usage = luaL_checkstring(L, 2);
  luaL_checktype(L, 3, LUA_TFUNCTION);
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.commands");
  bool known = lua_getfield(L, -1, name) != LUA_TNIL;
  lua_pop(L, 1);
  lua_pushvalue(L, 3);
  lua_setfield(L, -2, name);
  if (!known) cw_debug_command(cw_intern(name), cw_intern(usage), command_call);
  return 0;
}

/* cw.error(message): logs at error level (the engine's cw_error) */
static int l_error(lua_State *L) { cw_error("%s", luaL_checkstring(L, 1)); return 0; }
/* cw.warn(message): logs at warning level (the engine's cw_warn) */
static int l_warn(lua_State *L) { cw_warn("%s", luaL_checkstring(L, 1)); return 0; }
/* cw.info(message): logs at info level (the engine's cw_info) */
static int l_info(lua_State *L) { cw_info("%s", luaL_checkstring(L, 1)); return 0; }
/* cw.clock() -> number: seconds on the monotonic clock, for timing code (cw.time is the engine's frame time, which
 * stands still inside a frame; never feed this one to the simulation) */
static int l_clock(lua_State *L) { lua_pushnumber(L, (double)cw_profile_now_ns() * 1e-9); return 1; }
/* cw.nop(): does nothing: what crossing from Lua into C and back costs (the benchmarks time it) */
static int l_nop(lua_State *L) { (void)L; return 0; }

/* cw.sinf(x) -> number: C's sinf: the sine of a 32-bit float as a C game's float math has it (math.sin works in
 * doubles, and its result rounded to 32 bits is now and then one step from sinf's: a port that must make a C game's
 * numbers bit for bit uses this) */
static int l_sinf(lua_State *L) { lua_pushnumber(L, (lua_Number)sinf((float)luaL_checknumber(L, 1))); return 1; }
/* cw.expf(x) -> number: C's expf, as cw.sinf is C's sinf */
static int l_expf(lua_State *L) { lua_pushnumber(L, (lua_Number)expf((float)luaL_checknumber(L, 1))); return 1; }
/* cw.cosf(x) -> number: C's cosf, as cw.sinf is C's sinf */
static int l_cosf(lua_State *L) { lua_pushnumber(L, (lua_Number)cosf((float)luaL_checknumber(L, 1))); return 1; }
/* cw.acosf(x) -> number: C's acosf, as cw.sinf is C's sinf */
static int l_acosf(lua_State *L) { lua_pushnumber(L, (lua_Number)acosf((float)luaL_checknumber(L, 1))); return 1; }
/* ── C structs from Lua: cw.new, cw.get, cw.set, cw.read, cw.write ──── */

static int ref_structs = LUA_NOREF, ref_keys = LUA_NOREF; /* C type name -> index in cwl_structs; field name -> key index */
static const cwl_struct_info *struct_arg(lua_State *L, int idx) {
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_structs);
  lua_pushvalue(L, idx);
  if (lua_rawget(L, -2) != LUA_TNUMBER) { luaL_error(L, "no C struct named %s", luaL_tolstring(L, idx, NULL)); return NULL; }
  const cwl_struct_info *s = &cwl_structs[lua_tointeger(L, -1)];
  lua_pop(L, 2);
  return s;
}
static int key_arg(lua_State *L, int idx, const cwl_struct_info *s) {
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_keys);
  lua_pushvalue(L, idx);
  if (lua_rawget(L, -2) != LUA_TNUMBER) return luaL_error(L, "%s has no field %s", s->name, luaL_tolstring(L, idx, NULL));
  int k = (int)lua_tointeger(L, -1);
  lua_pop(L, 2);
  return k;
}
/* cw.new(type [, count]) -> struct: a zeroed C struct of that type (count of them in a row, 1 when left out), owned by
 * Lua: pass it where a call takes a pointer to one (cw.rng_seed(cw.new("cw_rng"), 7)) */
static int l_new(lua_State *L) {
  const cwl_struct_info *s = struct_arg(L, 1);
  lua_Integer n = luaL_optinteger(L, 2, 1);
  if (n < 1 || n > 1 << 20) return luaL_argerror(L, 2, "1 to 1048576");
  void *p = lua_newuserdatauv(L, s->size * (size_t)n, 0);
  memset(p, 0, s->size * (size_t)n);
  luaL_setmetatable(L, STRUCT_MT);
  return 1;
}
/* cw.at(pointer, type, index) -> pointer: the index-th struct (from 0) of an array of them (a cw.new with a count, or
 * an array the engine gave); valid as long as the array is */
static int l_at(lua_State *L) {
  char *p = cwl_to_ptr(L, 1);
  const cwl_struct_info *s = struct_arg(L, 2);
  cwl_push_ptr(L, p ? p + s->size * (size_t)luaL_checkinteger(L, 3) : NULL);
  return 1;
}
/* cw.get(pointer, type, field) -> value: one field of a C struct by name (a vector as a table {x =, y =, z =}, a nested
 * struct as a table, a pointer as light userdata) */
static int l_get(lua_State *L) {
  const void *p = cwl_to_ptr(L, 1);
  const cwl_struct_info *s = struct_arg(L, 2);
  int k = key_arg(L, 3, s);
  if (!p) return luaL_argerror(L, 1, "a pointer");
  if (!s->get(L, p, k)) return luaL_error(L, "%s has no field %s that Lua can read", s->name, lua_tostring(L, 3));
  return 1;
}
/* cw.set(pointer, type, field, value): writes one field of a C struct by name (a vector from a table {x =, y =, z =} or
 * {x, y, z}) */
static int l_set(lua_State *L) {
  void *p = cwl_to_ptr(L, 1);
  const cwl_struct_info *s = struct_arg(L, 2);
  int k = key_arg(L, 3, s);
  luaL_checkany(L, 4);
  if (!p) return luaL_argerror(L, 1, "a pointer");
  if (!s->set(L, p, k, s2v(L->ci->func.p + 4))) return luaL_error(L, "%s has no field %s that Lua can write", s->name, lua_tostring(L, 3));
  return 0;
}
/* cw.read(pointer, type) -> table: every field of a C struct that Lua can read, as a new table */
static int l_read(lua_State *L) {
  const void *p = cwl_to_ptr(L, 1);
  const cwl_struct_info *s = struct_arg(L, 2);
  if (!p) return luaL_argerror(L, 1, "a pointer");
  s->wr(L, p);
  return 1;
}
/* cw.write(pointer, type, table): writes the fields the table has into a C struct (the others keep their values) */
static int l_write(lua_State *L) {
  void *p = cwl_to_ptr(L, 1);
  const cwl_struct_info *s = struct_arg(L, 2);
  luaL_checktype(L, 3, LUA_TTABLE);
  if (!p) return luaL_argerror(L, 1, "a pointer");
  s->rd(L, hvalue(s2v(L->ci->func.p + 3)), p);
  return 0;
}
/* cw.sizeof(type) -> integer: the size in bytes of a C struct */
static int l_sizeof(lua_State *L) { lua_pushinteger(L, (lua_Integer)struct_arg(L, 1)->size); return 1; }
/* cw.peek(pointer, kind, index) -> number: one number of a C array the engine gave: kind is "f32", "f64", "i8", "u8",
 * "i16", "u16", "i32", "u32" or "ptr"; index counts items from 0. Nothing checks the bounds: the count comes from the
 * call that gave the pointer. */
static int l_peek(lua_State *L) {
  const char *p = cwl_to_ptr(L, 1);
  const char *k = luaL_checkstring(L, 2);
  lua_Integer i = luaL_optinteger(L, 3, 0);
  if (!p) return luaL_argerror(L, 1, "a pointer");
  if (!strcmp(k, "f32")) lua_pushnumber(L, ((const float *)p)[i]);
  else if (!strcmp(k, "f64")) lua_pushnumber(L, ((const double *)p)[i]);
  else if (!strcmp(k, "u8")) lua_pushinteger(L, ((const uint8_t *)p)[i]);
  else if (!strcmp(k, "i8")) lua_pushinteger(L, ((const int8_t *)p)[i]);
  else if (!strcmp(k, "u16")) lua_pushinteger(L, ((const uint16_t *)p)[i]);
  else if (!strcmp(k, "i16")) lua_pushinteger(L, ((const int16_t *)p)[i]);
  else if (!strcmp(k, "u32")) lua_pushinteger(L, ((const uint32_t *)p)[i]);
  else if (!strcmp(k, "i32")) lua_pushinteger(L, ((const int32_t *)p)[i]);
  else if (!strcmp(k, "i64")) lua_pushinteger(L, (lua_Integer)((const int64_t *)p)[i]);
  else if (!strcmp(k, "ptr")) cwl_push_ptr(L, ((void *const *)p)[i]);
  else return luaL_argerror(L, 2, "f32, f64, i8, u8, i16, u16, i32, u32, i64 or ptr");
  return 1;
}
/* one item of a poke: the value at stack index v written as item i of kind k at p */
static inline bool poke_one(lua_State *L, char *p, const char *k, lua_Integer i, int v) {
  switch (k[0]) {
    case 'f':
      if (k[1] == '3') ((float *)p)[i] = (float)lua_tonumber(L, v);
      else ((double *)p)[i] = lua_tonumber(L, v);
      return true;
    case 'u': case 'i': {
      lua_Integer n = lua_isinteger(L, v) ? lua_tointeger(L, v) : lua_isboolean(L, v) ? lua_toboolean(L, v) : (lua_Integer)lua_tonumber(L, v);
      switch (k[1]) {
        case '8': ((uint8_t *)p)[i] = (uint8_t)n; return true;
        case '1': ((uint16_t *)p)[i] = (uint16_t)n; return true;
        case '3': ((uint32_t *)p)[i] = (uint32_t)n; return true;
        case '6': ((uint64_t *)p)[i] = (uint64_t)n; return true;
      }
      return false;
    }
    case 'p': ((void **)p)[i] = cwl_to_ptr(L, v); return true;
  }
  return false;
}
/* cw.poke(pointer, kind, index, value [, count]): writes one number into a C array the engine gave or a block made by
 * cw.buffer: kind as cw.peek's ("f32", "f64", "i8", "u8", "i16", "u16", "i32", "u32", "i64" or "ptr"), index counts
 * items from 0. With a table as the value its first `count` items (all of them when left out) are written from
 * `index` on, in one call: the moves a rules callback lists for the engine's search, a score per player. Nothing
 * checks the bounds. */
static int l_poke(lua_State *L) {
  char *p = cwl_to_ptr(L, 1);
  const char *k = luaL_checkstring(L, 2);
  lua_Integer i = luaL_checkinteger(L, 3);
  if (!p) return luaL_argerror(L, 1, "a pointer");
  if (lua_istable(L, 4)) {
    lua_Integer n = luaL_opt(L, luaL_checkinteger, 5, (lua_Integer)lua_rawlen(L, 4));
    for (lua_Integer j = 0; j < n; j++) {
      lua_rawgeti(L, 4, j + 1);
      if (!poke_one(L, p, k, i + j, -1)) return luaL_argerror(L, 2, "f32, f64, i8, u8, i16, u16, i32, u32, i64 or ptr");
      lua_pop(L, 1);
    }
    return 0;
  }
  if (!poke_one(L, p, k, i, 4)) return luaL_argerror(L, 2, "f32, f64, i8, u8, i16, u16, i32, u32, i64 or ptr");
  return 0;
}
/* cw.buffer(bytes) -> pointer: a zeroed block of memory owned by Lua, for the calls that take a pointer to bytes and for
 * cw.peek, cw.poke and cw.hash32_at (a state kept in the byte layout a C game hashes) */
static int l_buffer(lua_State *L) {
  lua_Integer n = luaL_checkinteger(L, 1);
  if (n < 1 || n > 1 << 28) return luaL_argerror(L, 1, "1 to 268435456");
  void *p = lua_newuserdatauv(L, (size_t)n, 0);
  memset(p, 0, (size_t)n);
  luaL_setmetatable(L, STRUCT_MT);
  return 1;
}
/* cw.hash32_at(pointer, length [, h]) -> integer: the engine's cw_hash32 (FNV-1a, chainable; h is cw.HASH32_INIT when
 * left out) over `length` bytes at a pointer: cw.hash32 takes a string, which a game that hashes a block every tick
 * would have to build every tick */
static int l_hash32_at(lua_State *L) {
  const void *p = cwl_to_ptr(L, 1);
  lua_Integer n = luaL_checkinteger(L, 2);
  if (!p || n < 0) return luaL_argerror(L, 1, "a pointer and a length");
  lua_pushinteger(L, (lua_Integer)cw_hash32(p, (size_t)n, (uint32_t)luaL_optinteger(L, 3, (lua_Integer)CW_HASH32_INIT)));
  return 1;
}
/* cw.bytes(pointer, length) -> string: a copy of `length` bytes at a pointer the engine gave */
static int l_bytes(lua_State *L) {
  const char *p = cwl_to_ptr(L, 1);
  lua_Integer n = luaL_checkinteger(L, 2);
  if (!p || n < 0) return 0;
  lua_pushlstring(L, p, (size_t)n);
  return 1;
}

/* ── the table ──────────────────────────────────────────────────────── */

#define H(n) { #n, l_##n }
static const luaL_Reg cw_hand[] = {
  /* engine calls bound by hand */
  H(tree_group), H(node_get_prop), H(node_props), H(node_walk), H(connect), H(disconnect), H(node_free), H(scene_app_change_scene), H(t3_object_traverse), H(t3_cube_texture_new), H(t3_gltf_parse),
  H(audio_render), H(nav_take_path), H(nav_take_path_links), H(quality_lever_add), H(shell_init), H(shell_split), H(save_open),
  H(save_read), H(story_save), H(debug_field), H(debug_command),
  /* the game-tree search over rules written in Lua (search.c) */
  H(search_new), H(search_free), H(search_start), H(search_step), H(search_run), H(search_start_background),
  /* what Lua needs besides */
  H(node_id), H(node_set_float), H(node_set_vec3), H(node_set_color), H(t3_object_get), H(t3_object_set), H(t3_object_matrix_world),
  H(t3_mesh_bounding_box), H(t3_mesh_set_material), H(t3_instanced_mesh_count), H(res_gltf_animation_count), H(res_gltf_animation), H(shell_game_save_i32),
  H(debug_set), H(error), H(warn), H(info), H(clock), H(nop), H(sinf), H(expf), H(cosf), H(acosf), H(new), H(at), H(get), H(set), H(read), H(write), H(sizeof), H(peek), H(poke), H(buffer), H(app_save_i32), H(getenv), H(hash32_at), H(bytes),
  { NULL, NULL }
};

int cwl_open_cw(lua_State *L) {
  /* the keys struct fields are read with, interned once and kept alive */
  static const char *const vnames[KCOUNT] = { "x", "y", "z", "w", "r", "g", "b", "a" };
  lua_createtable(L, CWL_KEY_COUNT + KCOUNT, 0);
  lua_createtable(L, 0, CWL_KEY_COUNT);
  for (int i = 0; i < CWL_KEY_COUNT + KCOUNT; i++) {
    lua_pushstring(L, i < CWL_KEY_COUNT ? cwl_key_names[i] : vnames[i - CWL_KEY_COUNT]);
    if (i < CWL_KEY_COUNT) {
      cwl_k[i] = tsvalue(s2v(L->top.p - 1));
      lua_pushvalue(L, -1);
      lua_pushinteger(L, i);
      lua_rawset(L, -4); /* name -> key index (cw.get, cw.set) */
    } else vk[i - CWL_KEY_COUNT] = tsvalue(s2v(L->top.p - 1));
    lua_rawseti(L, -3, i + 1);
  }
  ref_keys = luaL_ref(L, LUA_REGISTRYINDEX);
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.keys");
  lua_createtable(L, 0, CWL_STRUCT_COUNT);
  for (int i = 0; i < CWL_STRUCT_COUNT; i++) lua_pushinteger(L, i), lua_setfield(L, -2, cwl_structs[i].name);
  ref_structs = luaL_ref(L, LUA_REGISTRYINDEX);
  lua_newtable(L);
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.commands");
  lua_newtable(L);
  ref_fns = luaL_ref(L, LUA_REGISTRYINDEX);
  lua_newtable(L); /* id -> node userdata; weak values: a node nothing holds is dropped */
  lua_newtable(L);
  lua_pushliteral(L, "v");
  lua_setfield(L, -2, "__mode");
  lua_setmetatable(L, -2);
  ref_nodes = luaL_ref(L, LUA_REGISTRYINDEX);
  luaL_newmetatable(L, NODE_MT);
  cwl_node_mt = hvalue(s2v(L->top.p - 1));
  lua_pushcfunction(L, node_index), lua_setfield(L, -2, "__index");
  lua_pushcfunction(L, node_newindex), lua_setfield(L, -2, "__newindex");
  lua_pushcfunction(L, node_eq), lua_setfield(L, -2, "__eq");
  lua_pushcfunction(L, node_tostring), lua_setfield(L, -2, "__tostring");
  lua_pop(L, 1);
  luaL_newmetatable(L, STRUCT_MT);
  cwl_struct_mt = hvalue(s2v(L->top.p - 1));
  lua_pop(L, 1);
  lua_createtable(L, 0, 4096);
  cwl_gen_open(L);
  luaL_setfuncs(L, cw_hand, 0); /* after the generated ones: a hand-written name wins */
#ifdef CW_SEARCH_FEWER_CALLS /* a search.h newer than the API data the constants are generated from (cmake -DCWL_SEARCH_SRC) */
  lua_pushinteger(L, CW_SEARCH_VISIT_CHANCE), lua_setfield(L, -2, "SEARCH_VISIT_CHANCE");
  lua_pushinteger(L, CW_SEARCH_VISIT_TERMINAL), lua_setfield(L, -2, "SEARCH_VISIT_TERMINAL");
  lua_pushinteger(L, CW_SEARCH_VISIT_LEAF), lua_setfield(L, -2, "SEARCH_VISIT_LEAF");
#endif
  return 1;
}
