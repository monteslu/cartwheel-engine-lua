/* Lua's own memory: a private arena, so that what Lua allocates lands at the
 * same addresses on every run.
 *
 * The cart's heap is shared with the engine's threads and with the host (it
 * allocates there too), so where malloc puts a block depends on what else
 * was allocated first: on the backend, on the timing of the threads. Lua
 * hashes tables, functions and userdata by address, so the order of pairs()
 * over a table keyed by such objects followed the heap, and so did anything
 * a game derived from that order. Here every block of the Lua state comes
 * from memory nothing else touches: a static region (at a fixed address in
 * the cart, CWL_ARENA_MB megabytes), and the same sequence of Lua
 * allocations gives the same addresses whatever the engine does. Light
 * userdata (three.c objects and other C pointers) are still engine
 * addresses: a table keyed by those still follows the engine's heap.
 *
 * When the static region is full the arena takes more from the cart's heap
 * in pieces of CWL_ARENA_GROW_MB; addresses past that point are the heap's
 * again (lua.arena_overflow counts the pieces, and the first is logged).
 *
 * The allocator: Lua tells the size of every block it frees or resizes, so
 * blocks carry no header. Sizes up to SMALL_MAX are rounded to 16 bytes and
 * kept on a free list per size (a freed block is reused for that size
 * only). Larger blocks come first-fit from one list of free ranges kept in
 * address order, where neighbours join again, or from the unused end of the
 * region. One thread only (the main thread, where the Lua state lives): no
 * lock. The JIT's own buffers stay on the cart's heap: when it compiles can
 * depend on the host, and nothing of that may move a Lua object. */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"

#include "cwl.h"

#ifndef CWL_ARENA_MB
#define CWL_ARENA_MB 32
#endif
#ifndef CWL_ARENA_GROW_MB
#define CWL_ARENA_GROW_MB 16
#endif
#define ALIGN 16u
#define SMALL_MAX 1024u
#define NCLASS (SMALL_MAX / ALIGN)
#define MAX_PIECES 64

typedef struct range { /* a free range: a small block on its size's list, or a large range in address order */
  struct range *next;
  size_t size;
} range;

static _Alignas(16) char region[(size_t)CWL_ARENA_MB << 20];
static char *top = region, *end = region + sizeof region; /* the unused end of the piece in use */
static range *small_free[NCLASS + 1];
static range *large_free;
static int pieces = 1;
cwl_arena_stats cwl_arena;

static inline size_t round_up(size_t n) { return (n + (ALIGN - 1)) & ~(size_t)(ALIGN - 1); }

static void large_release(char *p, size_t n);

/* n bytes (a multiple of 16) from the unused end, taking a new piece from the cart's heap when it is full */
static void *from_end(size_t n) {
  if ((size_t)(end - top) < n) {
    if (pieces >= MAX_PIECES) return NULL;
    size_t want = (size_t)CWL_ARENA_GROW_MB << 20;
    if (want < n) want = round_up(n);
    char *piece = malloc(want);
    if (!piece) return NULL;
    if (pieces++ == 1)
      cw_warn("lua: the Lua heap outgrew its %d MB arena (CWL_ARENA_MB): more comes from the cart's heap, where addresses, and so the order of "
              "pairs() over tables keyed by objects, can differ from run to run",
              CWL_ARENA_MB);
    cwl_arena.overflow++;
    if (end - top >= (ptrdiff_t)ALIGN) large_release(top, (size_t)(end - top)); /* what is left of the old piece stays usable */
    top = (char *)(((uintptr_t)piece + (ALIGN - 1)) & ~(uintptr_t)(ALIGN - 1));
    end = piece + want;
    end -= (uintptr_t)end & (ALIGN - 1);
    if ((size_t)(end - top) < n) return NULL;
  }
  void *p = top;
  top += n;
  return p;
}

/* a free range of at least n bytes from the address-ordered list, split when it is larger */
static void *large_take(size_t n) {
  for (range **at = &large_free; *at; at = &(*at)->next) {
    range *r = *at;
    if (r->size < n) continue;
    if (r->size - n >= ALIGN) {
      range *rest = (range *)((char *)r + n);
#ifdef CWL_ARENA_CONTROL /* a deliberate fault for scripts/test-arena.sh: the rest keeps the whole size */
      rest->size = r->size;
#else
      rest->size = r->size - n;
#endif
      rest->next = r->next;
      *at = rest;
    } else *at = r->next;
    return r;
  }
  return NULL;
}

/* a range becomes free: it joins its free neighbours, and goes back to the unused end when it is the last */
static void large_release(char *p, size_t n) {
  range **link = &large_free, **prev_link = NULL, *prev = NULL;
  while (*link && (char *)*link < p) {
    prev = *link;
    prev_link = link;
    link = &prev->next;
  }
  range *next = *link;
  if (next && p + n == (char *)next) { /* joins the range after it */
    n += next->size;
    next = next->next;
  }
  if (prev && (char *)prev + prev->size == p) { /* and the one before */
    p = (char *)prev;
    n += prev->size;
    link = prev_link;
  }
  if (p + n == top) {
    top = p;
    *link = next;
    return;
  }
  range *r = (range *)p;
  r->size = n;
  r->next = next;
  *link = r;
}

static void *take(size_t n) { /* n > 0 */
  n = round_up(n);
  void *p;
  if (n <= SMALL_MAX) {
    range *r = small_free[n / ALIGN];
    if (r) {
      small_free[n / ALIGN] = r->next;
      p = r;
    } else if (!(p = (size_t)(end - top) >= n ? from_end(n) : NULL) && !(p = large_take(n))) p = from_end(n);
  } else if (!(p = large_take(n))) p = from_end(n);
  if (p) {
    cwl_arena.used += n;
    if (cwl_arena.used > cwl_arena.peak) cwl_arena.peak = cwl_arena.used;
  }
  return p;
}

static void release(void *p, size_t n) {
  n = round_up(n);
  cwl_arena.used -= n;
  if (n <= SMALL_MAX) {
    range *r = p;
    r->next = small_free[n / ALIGN];
    small_free[n / ALIGN] = r;
  } else large_release(p, n);
}

/* lua_Alloc */
void *cwl_arena_alloc(void *ud, void *ptr, size_t osize, size_t nsize) {
  (void)ud;
  if (!ptr) return nsize ? take(nsize) : NULL; /* osize is the kind of object then, not a size */
  if (!nsize) {
    if (osize) release(ptr, osize);
    return NULL;
  }
  size_t o = round_up(osize), n = round_up(nsize);
  if (o == n) return ptr;
  if (o > SMALL_MAX && n > SMALL_MAX) {
    if (n < o) { /* shrinks in place: the tail is free again */
      cwl_arena.used -= o - n;
      large_release((char *)ptr + n, o - n);
      return ptr;
    }
    if ((char *)ptr + o == top && (size_t)(end - top) >= n - o) { /* the last block grows in place */
      top += n - o;
      cwl_arena.used += n - o;
      if (cwl_arena.used > cwl_arena.peak) cwl_arena.peak = cwl_arena.used;
      return ptr;
    }
  }
  void *p = take(nsize);
  if (!p) return NULL; /* the old block stays, as Lua expects */
  memcpy(p, ptr, osize < nsize ? osize : nsize);
  if (osize) release(ptr, osize);
  return p;
}

/* how far into the arena the Lua heap has reached, for the debug fields */
void cwl_arena_measure(void) {
  cwl_arena.size = (uint32_t)sizeof region;
  cwl_arena.reach = pieces == 1 ? (uint32_t)(top - region) : (uint32_t)sizeof region;
}
