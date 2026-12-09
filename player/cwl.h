/* The Lua player's internals, shared by main.c and the binding files. */
#ifndef CWL_H
#define CWL_H
#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"

/* the one Lua state (main thread only: engine jobs never call game code) */
extern lua_State *cwl_L;

/* Call the function on top of the stack (under its nargs arguments) with a
 * traceback; an error is logged once per message and counted, never thrown.
 * Returns true when it ran to its end; nresults are left on the stack then. */
bool cwl_call(int nargs, int nresults, const char *what);

/* bind.c: the `cw` table (the engine's calls) on top of the stack */
int cwl_open_cw(lua_State *L);
/* bind.c: a node as its Lua value (one userdata per live node), pushed; and back */
#include "cartwheel/scene.h"
void cwl_push_node(lua_State *L, cw_node n);
cw_node cwl_to_node(lua_State *L, int idx);

/* nodetype.c: cw.node_type and cw.node_self into the `cw` table on top of the stack; the types' functions as a
 * table (pushed), and put back from such a table (popped) */
void cwl_open_nodetype(lua_State *L);
void cwl_nodetype_snapshot(lua_State *L);
void cwl_nodetype_restore(lua_State *L);

/* overlay.c: the error panel, drawn over the frame (its own 2D pass) */
void cwl_overlay_draw(const char *title, const char *text, const char *note);

/* 1 in a dev cart (and a native build): errors show on screen. A release cart logs them. */
#ifndef CWL_DEV
#define CWL_DEV 1
#endif

/* counters the player publishes as debug fields (main.c) */
typedef struct cwl_stats {
  double lua_us_total;   /* time inside the game's fixed_update and render, microseconds */
  double gc_us_total;    /* time inside the collector steps the player runs */
  float lua_us_frame;    /* the last frame's share of lua_us_total */
  float gc_us_max;       /* the longest single collector step */
  float gc_us_last;
  float heap_kb;
  uint32_t frames, gc_steps, alloc_frames, errors, calls;
  int32_t jit_on, jit_compiled, jit_failed, jit_rejected, jit_specialized, jit_bails, jit_bytes;
} cwl_stats;
extern cwl_stats cwl_st;

/* signals.c: the Lua functions of live signal connections, released when a connection's emitter is freed */
#include "cartwheel/scene.h"
void *cwl_signal_keep(lua_State *L, cw_node emitter);      /* takes the function on top of the stack; the connection's user pointer */
void cwl_signal_bound(void *user, uint64_t connection);    /* the id cw_connect gave (0: refused, the function is released) */
void cwl_signal_push(lua_State *L, void *user);            /* the function, for the call */
void cwl_signal_disconnected(lua_State *L, uint64_t connection);
void cwl_signals_touch(void);                              /* nodes were freed: look through the connections at the frame's end */
void cwl_signals_frame(lua_State *L);                      /* the end of a frame */
extern uint32_t cwl_signals_live;

/* search.c: the engine's game-tree search over rules written in Lua (the cw.search_* calls bound by hand) */
int l_search_new(lua_State *L);
int l_search_free(lua_State *L);
int l_search_start(lua_State *L);
int l_search_step(lua_State *L);
int l_search_run(lua_State *L);
int l_search_start_background(lua_State *L);

/* programs.c (a player with its own programs, CWL_FULL_PLAYER): its debug fields */
void cwl_programs_fields(void);

/* arena.c: the Lua state's private memory (a lua_Alloc), and how much of it is in use */
void *cwl_arena_alloc(void *ud, void *ptr, size_t osize, size_t nsize);
typedef struct cwl_arena_stats {
  size_t used, peak;  /* bytes in live blocks now, and the most there were */
  uint32_t size;      /* the static region, bytes */
  uint32_t reach;     /* how far into it blocks have been placed */
  uint32_t overflow;  /* pieces taken from the cart's heap after it filled (0: every address is the arena's) */
} cwl_arena_stats;
extern cwl_arena_stats cwl_arena;
void cwl_arena_measure(void); /* fills size and reach */
#endif
