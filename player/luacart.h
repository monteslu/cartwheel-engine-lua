/* Force-included into every Lua translation unit (-include luacart.h), before
 * lauxlib.h's `#if !defined` guards: Lua's own output goes to the engine's log,
 * and the string hash seed is a constant, so a run is the same on every host. */
#ifndef CWL_LUACART_H
#define CWL_LUACART_H
#include <stddef.h>
void cwl_write(const char *s, size_t len);
void cwl_writef(const char *fmt, const char *arg);
#define lua_writestring(s, l) cwl_write((s), (size_t)(l))
#define lua_writeline() cwl_write("\n", 1)
#define lua_writestringerror(s, p) cwl_writef((s), (const char *)(p))
#define luai_makeseed(L) ((unsigned int)0x9E3779B9u)
/* no signals in a cart (lstate.h would include signal.h for sig_atomic_t) */
#define l_signalT int
/* table.sort picks its pivot the same way every run (stock Lua mixes in the clock) */
#define l_randomizePivot() 0u
#endif
