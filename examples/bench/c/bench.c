/* The binding benchmarks, in C: the loops of ../main.lua against the engine directly. The same debug requests
 * (bench <name> <iterations>, bench_all <iterations> <rounds>, mode <idle|callbacks> <n>) and fields (bench.us_total, bench.ticks, bench.n). */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/hex.h"
#include "cartwheel/profile.h"
#include "cartwheel/project.h"
#include "cartwheel/render2d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/ui.h"

#define MAX_NODES 4096
static cw_node level, node, nodes[MAX_NODES];
static float phase[MAX_NODES];
typedef void (*update_fn)(cw_node self, float dt, int k);
static update_fn fns[MAX_NODES];
static int n_nodes, count;
static char mode[16] = "idle";
static double us_total;
static uint32_t ticks;
static int32_t f_n;
static volatile double sink;

__attribute__((noinline)) static void nop(void) { __asm__(""); }
static void (*volatile nop_ptr)(void) = nop;

static void node_update(cw_node self, float dt, int k) {
  t3_vec3 p = cw_node3d_position(self);
  phase[k] += dt;
  cw_node3d_set_position(self, (t3_vec3){ p.x, sinf(phase[k]) * 0.5f, p.z });
}

static void make_nodes(int n) {
  for (int i = n_nodes; i < n && i < MAX_NODES; i++) {
    char name[16];
    snprintf(name, sizeof name, "N%d", i + 1);
    nodes[i] = cw_node_new("Node3D", name);
    cw_node_add_child(level, nodes[i]);
    cw_node3d_set_position(nodes[i], (t3_vec3){ (float)((i + 1) % 40), 0, -(float)((i + 1) / 40) });
    phase[i] = (float)(i + 1) * 0.1f;
    fns[i] = node_update;
    n_nodes = i + 1;
  }
}

static void run(const char *name, int n) {
  cw_value v;
  if (!strcmp(name, "empty")) for (volatile int i = 0; i < n; i++) {}
  else if (!strcmp(name, "nop")) for (int i = 0; i < n; i++) nop_ptr();
  else if (!strcmp(name, "pos_get")) for (int i = 0; i < n; i++) sink = cw_node3d_position(node).x;
  else if (!strcmp(name, "pos_set")) for (int i = 0; i < n; i++) cw_node3d_set_position(node, (t3_vec3){ 1, 2, 3 });
  else if (!strcmp(name, "prop_get")) for (int i = 0; i < n; i++) { cw_node_get_prop(node, "position", &v); sink = v.v[0]; }
  else if (!strcmp(name, "prop_set")) for (int i = 0; i < n; i++) cw_node_set(node, "position", cw_val_vec3(1, 2, 3));
  else if (!strcmp(name, "sugar_get")) for (int i = 0; i < n; i++) { cw_node_get_prop(node, "visible", &v); sink = v.b; }
  else if (!strcmp(name, "sugar_set")) for (int i = 0; i < n; i++) cw_node_set(node, "visible", cw_val_bool(true));
  else if (!strcmp(name, "node_get")) for (int i = 0; i < n; i++) sink = (double)cw_node_get(level, "N1").id;
  else if (!strcmp(name, "struct")) {
    static volatile cw_hex_layout lay = { .orientation = 0, .size = { 0.5f, 0.5f }, .origin = { 1, 2 } };
    for (int i = 0; i < n; i++) { cw_hex_layout l = lay; sink = cw_hex_to_point(&l, (cw_axial){ 3, 4 }).x; }
  } else if (!strcmp(name, "struct_out")) {
    static volatile cw_text_style style = { .size = 24, .outline_width = 2, .color = { 1, 1, 1, 1 } };
    cw_font font = cw_ui_font_sans();
    for (int i = 0; i < n; i++) { cw_text_style st = style; sink = cw_font_measure(font, "", &st).width; }
  }
  else if (!strcmp(name, "math")) {
    double x = 0, y = 0;
    for (int i = 1; i <= n; i++) {
      x = x + (i % 7) * 0.5 - y * 0.001;
      y = y + x * 0.25;
      if (y > 1000.0) y = y - 1000.0;
    }
    sink = x + y;
  }
}

static void cmd_bench(int argc, const char **argv, cw_reply *r) {
  if (argc < 2) { cw_reply_error(r, "usage: bench <name> <iterations>"); return; }
  int n = argc > 2 ? atoi(argv[2]) : 100000;
  run(argv[1], 1000);
  uint64_t best = ~0ull;
  for (int k = 0; k < 5; k++) {
    uint64_t t0 = cw_profile_now_ns();
    run(argv[1], n);
    uint64_t t = cw_profile_now_ns() - t0;
    if (t < best) best = t;
  }
  cw_reply_printf(r, "{\"name\":\"%s\",\"n\":%d,\"ns\":%.2f}", argv[1], n, (double)best / n);
}

static void cmd_bench_all(int argc, const char **argv, cw_reply *r) {
  static const char *const ORDER[] = { "empty", "nop", "pos_get", "pos_set", "prop_get", "prop_set", "sugar_get", "sugar_set", "node_get", "struct", "struct_out", "math" };
  static char out[1024];
  int n = argc > 1 ? atoi(argv[1]) : 100000, rounds = argc > 2 ? atoi(argv[2]) : 3, len = 0;
  for (size_t b = 0; b < sizeof ORDER / sizeof ORDER[0]; b++) {
    int k = !strcmp(ORDER[b], "math") || !strcmp(ORDER[b], "empty") ? n * 10 : n;
    run(ORDER[b], 1000);
    uint64_t best = ~0ull;
    for (int i = 0; i < 5 * rounds; i++) {
      uint64_t t0 = cw_profile_now_ns();
      run(ORDER[b], k);
      uint64_t t = cw_profile_now_ns() - t0;
      if (t < best) best = t;
    }
    len += snprintf(out + len, sizeof out - (size_t)len, "%s\"%s\":%.3f", b ? "," : "{", ORDER[b], (double)best / k);
  }
  snprintf(out + len, sizeof out - (size_t)len, "}");
  cw_reply_raw(r, out);
}

static void cmd_mode(int argc, const char **argv, cw_reply *r) {
  if (argc < 2) { cw_reply_error(r, "usage: mode <idle|callbacks> <n>"); return; }
  snprintf(mode, sizeof mode, "%s", argv[1]);
  count = argc > 2 ? atoi(argv[2]) : 0;
  if (count > MAX_NODES) count = MAX_NODES;
  if (!strcmp(mode, "callbacks")) make_nodes(count);
  us_total = 0, ticks = 0, f_n = count;
  cw_reply_printf(r, "{\"mode\":\"%s\",\"n\":%d}", mode, count);
}

static void init(void *user) {
  (void)user;
  level = cw_node_get(cw_tree_root(cw_scene_app_tree()), "Level");
  make_nodes(1);
  node = nodes[0];
  cw_debug_field("bench.us_total", &us_total, CW_DBG_F64, 1);
  cw_debug_u32("bench.ticks", &ticks);
  cw_debug_i32("bench.n", &f_n);
  cw_debug_command("bench", "bench <name> <iterations>: time a loop; ns an iteration", cmd_bench);
  cw_debug_command("bench_all", "bench_all <iterations> <rounds>: every loop, the best of 5 x rounds; ns an iteration each", cmd_bench_all);
  cw_debug_command("mode", "mode <idle|callbacks> <n>: what every tick does", cmd_mode);
}

static void fixed_update(void *user, double dt) {
  (void)user;
  uint64_t t0 = cw_profile_now_ns();
  if (!strcmp(mode, "callbacks"))
    for (int i = 0; i < count; i++) fns[i](nodes[i], (float)dt, i);
  us_total += (double)(cw_profile_now_ns() - t0) * 1e-3;
  ticks++;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width = 960, .height = 540, .debug = true, .init = init, .fixed_update = fixed_update };
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene", &app);
}
