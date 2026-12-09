/* The engine calls tools/searchbench answers itself: the allocator and the job pool search.c.obj uses (the random
 * generator, the hash and the math it uses are the SDK library's own objects, misc.c.obj and dmath.c.obj), and what
 * misc.c.obj names besides and never reaches here. No engine header is included: these stand in for functions those
 * headers declare. */
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
void *cw_alloc(size_t n, int tag) { (void)tag; return malloc(n); }
void *cw_calloc(size_t a, size_t b, int tag) { (void)tag; return calloc(a, b); }
void cw_free(void *p) { free(p); }
void *cw_job_background(void (*fn)(void *), void *u) { fn(u); return NULL; }
bool cw_job_done(void *j) { (void)j; return true; }
void cw_job_wait(void *j) { (void)j; }
void cw_fatal(const char *file, int line, const char *fmt, ...) { fprintf(stderr, "fatal %s:%d %s\n", file, line, fmt); exit(3); }
static void never(const char *what) { fprintf(stderr, "searchbench: %s is not here\n", what); exit(3); }
void *cw_arena_alloc_aligned(void *a, size_t n, size_t al) { (void)a, (void)n, (void)al; never("cw_arena_alloc_aligned"); return NULL; }
void cw_arena_init(void *a, size_t n, int tag) { (void)a, (void)n, (void)tag; never("cw_arena_init"); }
void *cw_map_get(void *m, unsigned long long k, void *d) { (void)m, (void)k, (void)d; never("cw_map_get"); return NULL; }
void cw_map_init(void *m, int tag) { (void)m, (void)tag; never("cw_map_init"); }
bool cw_map_remove(void *m, unsigned long long k) { (void)m, (void)k; never("cw_map_remove"); return false; }
void cw_map_set(void *m, unsigned long long k, unsigned long long v) { (void)m, (void)k, (void)v; never("cw_map_set"); }
