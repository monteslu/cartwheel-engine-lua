/* Node types written in Lua.
 *
 *   cw.node_type("Bobber", "Node3D", {
 *     ready = function(self) self.t = 0 end,
 *     fixed_update = function(self, dt) self.t = self.t + dt end,
 *   })
 *   local n = cw.node_new("Bobber", "b1")   -- or a scene file names the type
 *
 * registers the type with the engine (cw_node_type_register), deriving from an engine type or from another Lua
 * type. Its functions are the engine's node callbacks by name: init, destroy, enter_tree, ready, exit_tree,
 * fixed_update (dt), update (dt), pre_render (alpha), children_changed. Each gets `self`: a table the player
 * keeps per node, with self.node the node; whatever else the game puts in it lives as long as the node.
 *
 * Calling cw.node_type again with a name that exists (the file ran again: a reload) swaps the functions and
 * keeps the nodes: every node of the type follows the new code from its next callback, its `self` untouched.
 * The engine does the same for C types (cw_node_type_register keeps the data layout and takes the new
 * behaviour); the parent cannot change. The engine calls only the callbacks a type has, so a type pays for
 * the functions it defines and nothing else. */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/scene.h"

#include "cwl.h"

enum { CB_INIT, CB_DESTROY, CB_ENTER_TREE, CB_READY, CB_EXIT_TREE, CB_FIXED_UPDATE, CB_UPDATE, CB_PRE_RENDER, CB_CHILDREN_CHANGED, CB_COUNT };
static const char *const cb_names[CB_COUNT] = { "init", "destroy", "enter_tree", "ready", "exit_tree", "fixed_update", "update", "pre_render", "children_changed" };

#define TYPES_MAX 128
typedef struct ltype {
  cw_node_type t; /* first: the engine's pointer to it is a pointer to this */
  char name[64], parent[64];
  int ref[CB_COUNT]; /* the functions, in the registry */
} ltype;
static ltype types[TYPES_MAX];
static int type_count;
static int ref_selves = LUA_NOREF; /* node id -> self */

/* a node's data for a Lua type: which type it is (the callbacks get only the node and this) */
typedef struct node_data { int32_t slot; } node_data;

static ltype *type_of_data(cw_node n, void *data) {
  for (const cw_node_type *t = cw_node_get_type(n); t; t = t->base) {
    if ((const ltype *)t < types || (const ltype *)t >= types + TYPES_MAX) continue; /* an engine type */
    if (cw_node_data_t(n, t) == data) return (ltype *)t;
  }
  return NULL;
}

/* self for the node, pushed (made on first use) */
static void push_self(lua_State *L, cw_node n) {
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_selves);
  if (lua_rawgeti(L, -1, (lua_Integer)n.id) != LUA_TTABLE) {
    lua_pop(L, 1);
    lua_newtable(L);
    cwl_push_node(L, n);
    lua_setfield(L, -2, "node");
    lua_pushvalue(L, -1);
    lua_rawseti(L, -3, (lua_Integer)n.id);
  }
  lua_remove(L, -2);
}

/* call the type's function `cb` for the node: self and, when has_arg, a number */
static void call(cw_node n, void *data, int cb, bool has_arg, double arg) {
  lua_State *L = cwl_L;
  int slot = ((node_data *)data)->slot;
  if (!L || slot < 0 || slot >= type_count || types[slot].ref[cb] == LUA_NOREF) return;
  lua_rawgeti(L, LUA_REGISTRYINDEX, types[slot].ref[cb]);
  push_self(L, n);
  if (has_arg) lua_pushnumber(L, arg);
  cwl_call(has_arg ? 2 : 1, 0, cb_names[cb]);
}

static void t_init(cw_node n, void *data) {
  ltype *t = type_of_data(n, data);
  ((node_data *)data)->slot = t ? (int32_t)(t - types) : -1;
  call(n, data, CB_INIT, false, 0);
}
static void t_destroy(cw_node n, void *data) {
  call(n, data, CB_DESTROY, false, 0);
  lua_State *L = cwl_L;
  if (!L) return;
  /* parents' destroy run after their children's: self goes with the last Lua type in the chain */
  ltype *lt = type_of_data(n, data);
  bool base_most = true;
  for (const cw_node_type *b = lt ? lt->t.base : NULL; b; b = b->base)
    if ((const ltype *)b >= types && (const ltype *)b < types + TYPES_MAX) base_most = false;
  if (!base_most) return;
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_selves);
  lua_pushnil(L);
  lua_rawseti(L, -2, (lua_Integer)n.id);
  lua_pop(L, 1);
}
static void t_enter_tree(cw_node n, void *data) { call(n, data, CB_ENTER_TREE, false, 0); }
static void t_ready(cw_node n, void *data) { call(n, data, CB_READY, false, 0); }
static void t_exit_tree(cw_node n, void *data) { call(n, data, CB_EXIT_TREE, false, 0); }
static void t_fixed_update(cw_node n, void *data, double dt) { call(n, data, CB_FIXED_UPDATE, true, dt); }
static void t_update(cw_node n, void *data, double dt) { call(n, data, CB_UPDATE, true, dt); }
static void t_pre_render(cw_node n, void *data, double alpha) { call(n, data, CB_PRE_RENDER, true, alpha); }
static void t_children_changed(cw_node n, void *data) { call(n, data, CB_CHILDREN_CHANGED, false, 0); }

/* Give the type `name` the functions of the table at idx and register it; false, with a message pushed, when
 * it cannot be (a new parent for a type that exists, an unknown parent, no room). */
static bool define(lua_State *L, const char *name, const char *parent, int idx) {
  idx = lua_absindex(L, idx);
  ltype *t = NULL;
  for (int i = 0; i < type_count; i++)
    if (!strcmp(types[i].name, name)) t = &types[i];
  if (t && parent && strcmp(t->parent, parent)) {
    lua_pushfstring(L, "node type %s derives from %s: a reload cannot change that to %s (restart the game)", name, t->parent, parent);
    return false;
  }
  if (!t) {
    const cw_node_type *have = cw_node_type_find(name);
    if (have && !cw_node_type_withdrawn(have)) {
      lua_pushfstring(L, "node type %s is the engine's: pick another name", name);
      return false;
    }
    if (!parent || !cw_node_type_find(parent)) {
      lua_pushfstring(L, "node type %s: no parent type %s", name, parent ? parent : "(none)");
      return false;
    }
    if (type_count == TYPES_MAX || strlen(name) >= sizeof t->name || strlen(parent) >= sizeof t->parent) {
      lua_pushfstring(L, "node type %s: too many Lua node types (%d) or a name too long", name, TYPES_MAX);
      return false;
    }
    t = &types[type_count++];
    strcpy(t->name, name);
    strcpy(t->parent, parent);
    for (int i = 0; i < CB_COUNT; i++) t->ref[i] = LUA_NOREF;
    t->t = (cw_node_type){ .name = t->name, .parent = t->parent, .data_size = sizeof(node_data), .doc = "a node type written in Lua" };
  }
  for (int i = 0; i < CB_COUNT; i++) {
    luaL_unref(L, LUA_REGISTRYINDEX, t->ref[i]);
    t->ref[i] = LUA_NOREF;
    if (lua_getfield(L, idx, cb_names[i]) == LUA_TFUNCTION) t->ref[i] = luaL_ref(L, LUA_REGISTRYINDEX);
    else lua_pop(L, 1);
  }
#define HAS(i) (t->ref[i] != LUA_NOREF)
  t->t.init = t_init; /* always: it records which type the data belongs to */
  t->t.destroy = t_destroy; /* always: self goes with the node */
  t->t.enter_tree = HAS(CB_ENTER_TREE) ? t_enter_tree : NULL;
  t->t.ready = HAS(CB_READY) ? t_ready : NULL;
  t->t.exit_tree = HAS(CB_EXIT_TREE) ? t_exit_tree : NULL;
  t->t.fixed_update = HAS(CB_FIXED_UPDATE) ? t_fixed_update : NULL;
  t->t.update = HAS(CB_UPDATE) ? t_update : NULL;
  t->t.pre_render = HAS(CB_PRE_RENDER) ? t_pre_render : NULL;
  t->t.children_changed = HAS(CB_CHILDREN_CHANGED) ? t_children_changed : NULL;
#undef HAS
  cw_node_type_register(&t->t);
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.types"); /* name -> the table: what a failed reload puts back */
  lua_pushvalue(L, idx);
  lua_setfield(L, -2, name);
  lua_pop(L, 1);
  return true;
}

/* cw.node_type(name, parent, functions) */
static int l_node_type(lua_State *L) {
  const char *name = luaL_checkstring(L, 1), *parent = luaL_checkstring(L, 2);
  luaL_checktype(L, 3, LUA_TTABLE);
  if (!define(L, name, parent, 3)) return lua_error(L);
  return 0;
}

/* cw.node_self(node): the node's self table (the one its type's functions get), for code outside them */
static int l_node_self(lua_State *L) {
  push_self(L, cwl_to_node(L, 1));
  return 1;
}

void cwl_nodetype_snapshot(lua_State *L) {
  lua_getfield(L, LUA_REGISTRYINDEX, "cwl.types");
  lua_newtable(L);
  lua_pushnil(L);
  while (lua_next(L, -3)) {
    lua_pushvalue(L, -2);
    lua_insert(L, -2);
    lua_rawset(L, -4);
  }
  lua_remove(L, -2);
}

void cwl_nodetype_restore(lua_State *L) {
  int snap = lua_absindex(L, -1);
  /* types the failed code added stay registered (nodes of them may exist) but lose their functions */
  for (int i = 0; i < type_count; i++) {
    if (lua_getfield(L, snap, types[i].name) != LUA_TTABLE) {
      lua_pop(L, 1);
      lua_newtable(L);
    }
    if (!define(L, types[i].name, NULL, -1)) lua_pop(L, 1);
    lua_pop(L, 1);
  }
  lua_pop(L, 1);
}

void cwl_open_nodetype(lua_State *L) {
  lua_newtable(L);
  lua_setfield(L, LUA_REGISTRYINDEX, "cwl.types");
  lua_newtable(L);
  ref_selves = luaL_ref(L, LUA_REGISTRYINDEX);
  lua_pushcfunction(L, l_node_type);
  lua_setfield(L, -2, "node_type");
  lua_pushcfunction(L, l_node_self);
  lua_setfield(L, -2, "node_self");
}
