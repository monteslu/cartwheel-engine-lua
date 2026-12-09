/* Signal callbacks: the Lua function of each connection made with cw.connect,
 * kept until the connection is gone.
 *
 * The engine drops a connection when its emitter is freed (or cw.disconnect
 * is called) and gives no notice of it, so the functions cannot be released
 * from a callback. They live in a table of the player's own (not in the
 * registry's reference list), one slot per connection with the emitter's
 * handle beside it, and the player looks through the slots at the end of a
 * frame: a slot whose emitter is no longer a live node gives its function
 * up, and the collector takes the closure and what it held. The look runs
 * the frame after game code freed a node or changed the scene, and every
 * SWEEP_EVERY frames besides (for nodes the engine freed by itself); it
 * costs one handle check per live connection.
 *
 * lua.signals is the number of connections holding a function now. */
#include <stdlib.h>

#include "cartwheel/scene.h"

#include "cwl.h"

#define SWEEP_EVERY 64

typedef struct slot {
  cw_node emitter; /* null: free, and `conn` is the next free slot */
  uint64_t conn;
} slot;
static slot *slots; /* 1-based, as the table's indices */
static int cap, first_free, touched, since_sweep;
static int ref_table = LUA_NOREF;
uint32_t cwl_signals_live;

static void table(lua_State *L) {
  if (ref_table == LUA_NOREF) {
    lua_newtable(L);
    ref_table = luaL_ref(L, LUA_REGISTRYINDEX);
  }
  lua_rawgeti(L, LUA_REGISTRYINDEX, ref_table);
}

static void give_up(lua_State *L, int i) { /* the table is on top of the stack */
  lua_pushnil(L);
  lua_rawseti(L, -2, i);
  slots[i].emitter = (cw_node){ 0 };
  slots[i].conn = (uint64_t)first_free;
  first_free = i;
  cwl_signals_live--;
}

void *cwl_signal_keep(lua_State *L, cw_node emitter) {
  int i = first_free;
  if (i) first_free = (int)slots[i].conn;
  else {
    i = cap + 1;
    slots = realloc(slots, (size_t)(i + 1) * sizeof *slots);
    cap = i;
  }
  slots[i].emitter = emitter;
  slots[i].conn = 0;
  table(L);
  lua_insert(L, -2);
  lua_rawseti(L, -2, i);
  lua_pop(L, 1);
  cwl_signals_live++;
  return (void *)(intptr_t)i;
}

void cwl_signal_bound(void *user, uint64_t connection) {
  int i = (int)(intptr_t)user;
  if (connection) slots[i].conn = connection;
  else { /* the engine refused the connection (an unknown signal): nothing will ever call it */
    table(cwl_L);
    give_up(cwl_L, i);
    lua_pop(cwl_L, 1);
  }
}

void cwl_signal_push(lua_State *L, void *user) {
  table(L);
  lua_rawgeti(L, -1, (lua_Integer)(intptr_t)user);
  lua_remove(L, -2);
}

void cwl_signal_disconnected(lua_State *L, uint64_t connection) {
  for (int i = 1; connection && i <= cap; i++)
    if (slots[i].emitter.id && slots[i].conn == connection) {
      table(L);
      give_up(L, i);
      lua_pop(L, 1);
      return;
    }
}

void cwl_signals_touch(void) { touched = 2; } /* this frame's end and the next: a free can be deferred */

void cwl_signals_frame(lua_State *L) {
#ifdef CWL_SIGNALS_KEEP
  (void)L;
  return; /* the control build: functions are kept for good, as before */
#endif
  if (!cwl_signals_live || (!touched && ++since_sweep < SWEEP_EVERY)) return;
  if (touched) touched--;
  since_sweep = 0;
  table(L);
  for (int i = 1; i <= cap; i++)
    if (slots[i].emitter.id && !cw_node_valid(slots[i].emitter)) give_up(L, i);
  lua_pop(L, 1);
}
