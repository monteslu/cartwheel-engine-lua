/* The binding test, in C: the calls of ../main.lua against the engine directly, case for case, answering the same
 * debug request (bindtest <page>) with the same text. tests/bindings.mjs compares the two carts' answers. */
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* pick3d.h and physics3d.h both define cw_ray3d: pick3d's is renamed here so the two can be read together */
#define cw_ray3d cw_pick3d_ray3d
#include "cartwheel/pick3d.h"
#undef cw_ray3d
#include "cartwheel/a11y.h"
#include "cartwheel/aim.h"
#include "cartwheel/anim.h"
#include "cartwheel/audio.h"
#include "cartwheel/audio_nodes.h"
#include "cartwheel/backdrop.h"
#include "cartwheel/cloth.h"
#include "cartwheel/coplanar.h"
#include "cartwheel/core.h"
#include "cartwheel/csg.h"
#include "cartwheel/cursor.h"
#include "cartwheel/curve.h"
#include "cartwheel/debug.h"
#include "cartwheel/decals.h"
#include "cartwheel/director.h"
#include "cartwheel/environment.h"
#include "cartwheel/explosions.h"
#include "cartwheel/foliage.h"
#include "cartwheel/framing.h"
#include "cartwheel/froxel.h"
#include "cartwheel/gameplay.h"
#include "cartwheel/gi.h"
#include "cartwheel/gpu.h"
#include "cartwheel/hex.h"
#include "cartwheel/ik.h"
#include "cartwheel/input.h"
#include "cartwheel/jobs.h"
#include "cartwheel/l10n.h"
#include "cartwheel/lighting.h"
#include "cartwheel/lightmap.h"
#include "cartwheel/look.h"
#include "cartwheel/math.h"
#include "cartwheel/morph.h"
#include "cartwheel/motion.h"
#include "cartwheel/multimesh.h"
#include "cartwheel/nav.h"
#include "cartwheel/nav2d.h"
#include "cartwheel/net.h"
#include "cartwheel/noise.h"
#include "cartwheel/particles.h"
#include "cartwheel/physics.h"
#include "cartwheel/physics2d.h"
#include "cartwheel/physics3d.h"
#include "cartwheel/physics_nodes.h"
#include "cartwheel/physics_tasks.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/platformer2d.h"
#include "cartwheel/plugin.h"
#include "cartwheel/process.h"
#include "cartwheel/profile.h"
#include "cartwheel/project.h"
#include "cartwheel/prompt.h"
#include "cartwheel/quality.h"
#include "cartwheel/quality_menu.h"
#include "cartwheel/ragdoll.h"
#include "cartwheel/remote.h"
#include "cartwheel/render2d.h"
#include "cartwheel/render3d.h"
#include "cartwheel/resource.h"
#include "cartwheel/retarget.h"
#include "cartwheel/rim_light.h"
#include "cartwheel/save.h"
#include "cartwheel/scene.h"
#include "cartwheel/scene2d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/search.h"
#include "cartwheel/shading.h"
#include "cartwheel/shell.h"
#include "cartwheel/skeleton.h"
#include "cartwheel/skin_shading.h"
#include "cartwheel/speech.h"
#include "cartwheel/splats.h"
#include "cartwheel/static_batch.h"
#include "cartwheel/story.h"
#include "cartwheel/stream.h"
#include "cartwheel/subviewport.h"
#include "cartwheel/surface.h"
#include "cartwheel/terrain.h"
#include "cartwheel/toon.h"
#include "cartwheel/triggers.h"
#include "cartwheel/ui.h"
#include "cartwheel/vehicle3d.h"
#include "cartwheel/vfs.h"
#include "cartwheel/video.h"
#include "cartwheel/visibility.h"
#include "cartwheel/water.h"
#include "cartwheel/waterline.h"

/* ── the answers: "name":["value",...] per case, the values as text ── */
#define MAX_CASES 128
static char *results[MAX_CASES];
static int n_results;
static char line[4096];
static int line_len, line_values;

static void put(const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  line_len += vsnprintf(line + line_len, sizeof line - (size_t)line_len, fmt, ap);
  va_end(ap);
}
static void value(const char *text) {
  put("%s\"", line_values++ ? "," : "");
  for (const char *c = text; *c; c++) put("%c", *c == '"' || *c == '\\' ? '\'' : *c);
  put("\"");
}
static void N(double v) { char b[64]; snprintf(b, sizeof b, "%.9g", v); value(b); }
static void B(bool v) { value(v ? "true" : "false"); }
static void S(const char *s) { value(s ? s : "nil"); }
static void P(const void *p) { value(p ? "ptr" : "nil"); }
static void ND(cw_node n) { value(n.id ? "node" : "nil"); }
static void begin(const char *name) { line_len = 0, line_values = 0; put("\"%s\":[", name); }
static void end(void) { put("]"); if (n_results < MAX_CASES) results[n_results++] = strdup(line); }
#define CASE(name) for (int once_ = (begin(name), 1); once_; once_ = (end(), 0))

static int seen;
static void listener(cw_log_level level, const char *msg, void *user) {
  (void)user;
  if (strstr(msg, "bindtest-marker")) seen += (int)level;
}

static void cmd_bindtest(int argc, const char **argv, cw_reply *r) {
  static char out[65536];
  int from = (argc > 1 ? atoi(argv[1]) : 0) * 20, len = 0;
  len += snprintf(out + len, sizeof out - (size_t)len, "{");
  for (int i = from; i < from + 20 && i < n_results; i++) len += snprintf(out + len, sizeof out - (size_t)len, "%s%s", i > from ? "," : "", results[i]);
  snprintf(out + len, sizeof out - (size_t)len, "}");
  cw_reply_raw(r, out);
}

static void init(void *user) {
  (void)user;
  cw_tree *tree = cw_scene_app_tree();
  cw_node root = cw_tree_root(tree);
  cw_node level = cw_node_get(root, "Level");
  cw_node marker = cw_node_get(level, "Marker");
  cw_node camera = cw_node_get(level, "Camera");

  CASE("a11y.captions") { B(cw_captions_enabled()); B(cw_captions_playing(0)); }
  CASE("aim.curve") {
    cw_aim_curve c = cw_aim_curve_default();
    float d0 = c.deadzone, p0 = c.power;
    c.deadzone = 0.25f;
    cw_aim_state st = { 0 };
    cw_vec2 v = cw_aim_step(&st, &c, cw_v2(0.9f, -0.4f), 1.0f / 60, 0);
    N(d0); N(p0); N(v.x); N(v.y);
  }
  CASE("anim.lod") { N(cw_anim_lod_divisor(30, 10)); N(cw_anim_lod_divisor(5, 10)); }
  CASE("audio.rate") {
    static const float samples[] = { 0.5f, -0.25f, 0.125f, 0 };
    cw_audio_analysis a = cw_audio_analyze(samples, 4);
    N(cw_audio_sample_rate()); N(cw_bus_find("no-such-bus")); N(a.hash); N(a.peak); N(a.rms);
  }
  CASE("audio_nodes.playing") { B(cw_audio_player_is_playing(marker)); N(cw_audio_player_position(marker)); }
  CASE("backdrop.opacity") { N(cw_backdrop_opacity(marker)); N(cw_backdrop_renders(marker)); }
  CASE("base.log") {
    int id = cw_log_add_listener(listener, NULL);
    cw_log(CW_LOG_INFO, "%s", "bindtest-marker");
    cw_log(CW_LOG_WARN, "%s", "bindtest-marker");
    cw_log_remove_listener(id);
    cw_log(CW_LOG_WARN, "%s", "bindtest-marker");
    N(seen);
  }
  CASE("cloth.def") { cw_cloth_def d = cw_cloth_default_def(); N(d.vertex_count); N(d.triangle_count); P(d.positions); }
  CASE("coplanar.moved") { N(cw_coplanar_moved_total()); }
  CASE("core.hash") {
    cw_rng r = { 0 };
    cw_rng_seed(&r, 7);
    uint32_t a = cw_rng_u32(&r);
    float b = cw_rng_float(&r);
    N((double)(cw_hash_str("lantern") & 0xffffff)); N(cw_hash32("abc", 3, 5)); N(a); N(b); N(cw_rng_range(&r, 10, 20));
  }
  CASE("csg.fnv") { N((double)(cw_csg_fnv1a("abc", 3, 1469598103934665603ull) & 0xffffff)); B(cw_csg_is_root(marker)); }
  CASE("cursor.points") {
    cw_cursors *c = cw_cursors_new(&(cw_cursor_desc){ .cone = 0.5f });
    cw_cursors_set_points(c, (t3_vec3[]){ { 0, 0, 0 }, { 1, 0, 0 }, { 0, 0, 1 } }, 3);
    int n = cw_cursors_count(c), t = cw_cursors_target(c, 0);
    cw_cursors_place(c, 0, 2);
    int t2 = cw_cursors_target(c, 0);
    cw_cursors_free(c);
    N(n); N(t); N(t2);
  }
  CASE("curve.points") {
    cw_curve *c = cw_curve_new();
    t3_vec3 z = { 0, 0, 0 };
    cw_curve_add_point(c, z, z, z, -1);
    cw_curve_add_point(c, (t3_vec3){ 4, 2, 0 }, z, z, -1);
    int n = cw_curve_point_count(c);
    float len = cw_curve_length(c);
    t3_vec3 p = cw_curve_sample(c, 0, 0.5f);
    cw_curve_free(c);
    N(n); N(len); N(p.x); N(p.y); N(p.z);
  }
  CASE("debug.state") { B(cw_debug_paused()); N(cw_render_layers()); N(cw_debug_steps_left()); }
  CASE("decals.stats") { cw_decal_stats s = { 0 }; cw_decals_get_stats(tree, &s); N(s.decals); N(s.visible); }
  CASE("director.new") {
    cw_director *d = cw_director_new(&(cw_director_desc){ .aspect = 1.5f });
    bool a = cw_director_active(d);
    float t = cw_director_shot_time(d);
    cw_director_free(d);
    B(a); N(t);
  }
  CASE("environment.sky") { t3_color c = cw_sky_transmittance((t3_vec3){ 0, 1, 0 }, 1, 1); N(c.r); N(c.g); N(c.b); }
  CASE("explosions.shake") { t3_vec3 v = cw_shake_offset(0.5f, 7, 1.0f); N(v.x); N(v.y); N(v.z); }
  CASE("foliage.count") { cw_wind w = cw_wind_default(); N(cw_foliage_count()); N(cw_foliage_mover_count()); N(w.strength); N(w.frequency); }
  CASE("framing.fit") {
    cw_frame_result out = { 0 };
    bool ok = cw_frame_fit(&(cw_frame_params){ .yaw = 0.3f, .pitch = 0.4f, .fov_y = 0.9f, .aspect = 1.6f, .margin = 0.1f },
                           (cw_frame_point[]){ { 0, 0, 0, 1 }, { 4, 0, 0, 1 }, { -3, 1, 2, 0.5f } }, 3, &out);
    B(ok); N(out.dist); N(out.pos[0]); N(out.pos[1]); N(out.pos[2]);
  }
  CASE("froxel.grid") {
    cw_froxel_grid *g = cw_froxel_grid_new();
    int nx = 0, ny = 0, nz = 0;
    float zs = 0, zb = 0;
    cw_froxel_grid_dims(g, &nx, &ny, &nz, &zs, &zb);
    cw_froxel_grid_free(g);
    N(nx); N(ny); N(nz);
  }
  CASE("gameplay.timer") { B(cw_timer_is_stopped(marker)); N(cw_timer_time_left(marker)); N(cw_spring_arm_length(marker)); }
  CASE("gi.pending") { N(cw_gi_pending(tree)); }
  CASE("gpu.backend") { N(cw_gpu_backend()); B(cw_gpu_reversed_depth()); N(cw_gpu_error_count()); }
  CASE("hex.layout") {
    cw_hex_layout lay = { .orientation = CW_HEX_POINTY, .size = { 0.5f, 0.5f }, .origin = { 1, 2 } };
    cw_axial nb = cw_hex_neighbor((cw_axial){ 1, 2 }, 3);
    cw_vec2 p = cw_hex_to_point(&lay, (cw_axial){ 2, 3 });
    cw_axial ring[16];
    int n = cw_hex_ring((cw_axial){ 0, 0 }, 1, ring, 16);
    N(nb.q); N(nb.r); N(p.x); N(p.y); N(n); N(n * 2); N(ring[0].q); N(ring[0].r); N(ring[5].q); N(ring[5].r); N(cw_hex_distance((cw_axial){ 0, 0 }, (cw_axial){ 3, -1 }));
  }
  CASE("ik.quat") { t3_quat q = cw_quat_from_to((t3_vec3){ 1, 0, 0 }, (t3_vec3){ 0, 1, 0 }); N(q.x); N(q.y); N(q.z); N(q.w); }
  CASE("input.actions") { N(cw_action_count()); N(cw_action_find("no-such-action")); N(cw_input_context_now()); }
  CASE("jobs.worker") { N(cw_jobs_worker_index()); }
  CASE("l10n.plural") { N(cw_l10n_plural(1, 0)); N(cw_l10n_plural(5, 0)); B(cw_l10n_is_rtl()); N(cw_l10n_locale_count()); }
  CASE("lighting.stats") { cw_lighting_stats s = { 0 }; cw_lighting_get_stats(tree, &s); N(s.clustered); N(s.forward); N(s.dropped); }
  CASE("lightmap.settings") { cw_lightmap_settings s = cw_lightmap_settings_default(); N(s.texel_density); N(s.min_size); N(s.max_size); N(s.samples); }
  CASE("look.default") { cw_look_desc d = cw_look_default(CW_LOOK_ASCII); N(d.kind); N(d.stage); N(d.ascii.rows); N(d.ascii.neon); }
  CASE("math.v2") {
    cw_vec2 l = cw_v2_lerp(cw_v2(0, 0), cw_v2(2, 4), 0.25f);
    float s = 0, c = 0;
    cw_sincos(0.5f, &s, &c);
    N(cw_v2_length(cw_v2(3, 4))); N(l.x); N(l.y); N(s); N(c);
  }
  CASE("morph.get") { N(cw_morph_get(cw_node3d_object(marker), "smile")); N(cw_morph_reset(cw_node3d_object(marker))); }
  CASE("motion.dir") { N(cw_cmd_dir(true, false, true, false, 1)); N(cw_cmd_dir(false, true, false, false, -1)); }
  CASE("multimesh.count") { N(cw_multimesh_instance_count(marker)); }
  CASE("nav.filter") { cw_nav_filter f = cw_nav_filter_default(); N(f.exclude_areas); N(f.area_cost[0]); N(f.area_cost[1]); }
  CASE("nav2d.params") { cw_crowd2d_agent_params p = cw_crowd2d_agent_params_default(); N(p.radius); N(p.max_speed); N(p.max_neighbors); }
  CASE("net.sender") { N(cw_net_rpc_sender()); }
  CASE("noise.value") {
    cw_noise n = cw_noise_default();
    n.seed = 1337, n.frequency = 0.05f;
    float x = 1.5f, y = 2.5f;
    cw_noise_warp_2d(&n, &x, &y);
    N(cw_noise_2d(&n, 10.5f, 20.25f)); N(cw_noise_3d(&n, 1, 2, 3)); N(x); N(y); N(cw_noise_type_from_name("perlin"));
  }
  CASE("particles.hash") { N(cw_particle_hash(12345)); N(cw_particle_hash(0)); }
  CASE("physics.filter") { cw_phys_filter f = cw_phys_filter_layers(5); cw_phys_material m = cw_phys_material_default(); N(f.layers); B(f.sensors); N(m.friction); N(m.restitution); }
  CASE("physics2d.world") {
    cw_rot2 q = cw_rot2_from_angle(0.5f);
    cw_world2d_def wd = cw_world2d_default_def();
    cw_world2d w = cw_world2d_create(&wd);
    cw_body2d_def bd = cw_body2d_default_def();
    bd.type = CW_BODY_DYNAMIC;
    bd.position = (cw_pos2){ 3, 4 };
    cw_body2d b = cw_body2d_create(w, &bd);
    cw_pos2 p = cw_body2d_position(b);
    cw_world2d_step(w, 1.0f / 60);
    cw_pos2 p2 = cw_body2d_position(b);
    cw_world2d_destroy(w);
    N(q.c); N(q.s); N(p.x); N(p.y); N(p2.x); B(p2.y < p.y);
  }
  CASE("physics3d.world") {
    cw_world3d_def wd = cw_world3d_default_def();
    cw_world3d w = cw_world3d_create(&wd);
    cw_body3d_def bd = cw_body3d_default_def();
    bd.type = CW_BODY_STATIC;
    cw_body3d b = cw_body3d_create(w, &bd);
    cw_shape3d_def sd = cw_shape3d_default_def();
    cw_shape3d sh = cw_shape3d_box(b, &sd, (t3_vec3){ 5, 0.5f, 5 }, (cw_xform3){ { 0, 0, 0 }, { 0, 0, 0, 1 } });
    cw_world3d_step(w, 1.0f / 60);
    cw_ray_hit3d hit = { 0 };
    bool ok = cw_world3d_raycast(w, (t3_vec3){ 0, 10, 0 }, (t3_vec3){ 0, -20, 0 }, NULL, &hit);
    cw_world3d_destroy(w);
    B(ok); N(hit.fraction); N(hit.point.y); N(hit.normal.y); B(sh.id != 0);
  }
  CASE("physics_nodes.ppm") { N(cw_physics2d_ppm(tree)); N((double)cw_collision_object3d_body(marker).id); }
  CASE("physics_tasks.workers") { N(cw_physics_workers(1)); }
  CASE("pick3d.screen") {
    float depth = 0;
    cw_vec2 s = cw_camera3d_world_to_screen(camera, (cw_rect){ 0, 0, 960, 540 }, (t3_vec3){ 0, 0, 0 }, &depth);
    t3_vec3 w = cw_camera3d_screen_to_world(camera, (cw_rect){ 0, 0, 960, 540 }, cw_v2(480, 270), 5);
    N(s.x); N(s.y); N(depth); N(w.x); N(w.y); N(w.z);
  }
  CASE("pipeline.builds") { B(cw_pipeline_pass_builds() >= 0); }
  CASE("platform.sizes") { int w = 0, h = 0; cw_design_size(&w, &h); N(w); N(h); N(cw_pixel_ratio()); B(cw_is_deterministic_run()); N((double)cw_tick_index()); }
  CASE("platformer2d.def") { cw_platformer2d_def d = cw_platformer2d_default_def(); N(d.run_speed); N(d.gravity); N(d.ground_accel); }
  CASE("plugin.count") { N(cw_plugin_count()); }
  CASE("process.none") { B(cw_process_running(NULL)); N(cw_process_exit_code(NULL)); }
  CASE("profile.state") { B(cw_profile_compiled()); B(cw_profile_enabled()); }
  CASE("project.keys") { N(cw_project_get_int("no.such.key", 7)); B(cw_project_get_bool("no.such.key", true)); S(cw_project_get("name")); }
  CASE("prompt.device") { cw_vec2 s = cw_prompt_text_size(cw_ui_font_sans(), "plain text", 0, 24); B(cw_prompt_two_colour()); B(s.x > 0); B(s.y > 0); }
  CASE("quality.levers") { N(cw_gfx_count()); N(cw_quality_get()); N(cw_gfx_value_count(0)); N(cw_quality_scope_count()); }
  CASE("quality_menu.open") { B(cw_quality_menu_is_open()); B(cw_quality_menu_changed()); }
  CASE("ragdoll.def") { cw_ragdoll_def d = cw_ragdoll_default_def(NULL, 0); N(d.count); N(d.density); N(d.friction); }
  CASE("remote.names") { S(cw_remote_state_name(0)); S(cw_remote_state_name(1)); }
  CASE("render2d.math") {
    cw_xform2d m = cw_xform2d_trs(cw_v2(1, 2), 0.5f, cw_v2(2, 3));
    cw_vec2 p = cw_xform2d_apply(&m, cw_v2(1, 1));
    cw_text_metrics tm = cw_font_measure(cw_ui_font_sans(), "two\nlines", &(cw_text_style){ .size = 24 });
    cw_color c = cw_rgba(0.1f, 0.2f, 0.3f, 0.4f);
    N(m.a); N(m.b); N(m.c); N(m.d); N(m.tx); N(m.ty); N(p.x); N(p.y); B(tm.width > 0); B(tm.height > 0); N(tm.lines); N(c.r); N(c.g); N(c.b); N(c.a);
  }
  CASE("render3d.scene") { P(cw_render3d_scene(tree)); B(cw_render3d_set_world_static(marker, false)); }
  CASE("resource.uid") { N((double)(cw_res_path_uid("models/x.glb") & 0xffffff)); N(cw_compression_of("a.bin")); N((double)cw_res_find("no/such.file").id); N(cw_res_type_find("gltf")); }
  CASE("retarget.bones") { N(cw_humanoid_bone_find("hips")); N(cw_humanoid_bone_find("no-such-bone")); S(cw_humanoid_bone_name(0)); }
  CASE("rim_light.default") { cw_rim_light_desc d = cw_rim_light_default(); N(cw_rim_light_count()); N(d.strength); N(d.power); N(d.color.r); }
  CASE("save.store") {
    static uint8_t block[256];
    cw_save_store st = { 0 };
    bool opened = cw_save_open(&st, block, sizeof block, NULL, NULL);
    bool wrote = cw_save_write(&st, "slot", 3, "hello", 5);
    uint16_t version = 0;
    size_t size = 0;
    bool ok = cw_save_info(&st, "slot", &version, &size);
    char bytes[6] = { 0 };
    cw_save_result res = cw_save_read(&st, "slot", 3, bytes, 5, NULL, NULL);
    B(opened); B(wrote); B(ok); N(version); N((double)size); N(cw_save_count(&st)); N(res); S(bytes);
  }
  CASE("scene.nodes") {
    cw_node n = cw_node_new("Node3D", "Made");
    cw_node_add_child(level, n);
    cw_node3d_set_position(n, (t3_vec3){ 1.5f, 2.5f, 3.5f });
    t3_vec3 p = cw_node3d_position(n);
    char path[256];
    int len = cw_node_path(n, root, path, sizeof path);
    int count = cw_node_child_count(level);
    cw_node_set(n, "visible", cw_val_bool(false));
    cw_value vis = { 0 };
    cw_node_get_prop(n, "visible", &vis);
    cw_node_free(n);
    S(cw_node_name(marker)); N(count); N(p.x); N(p.y); N(p.z); N(len); S(path); B(vis.b); B(cw_node_is(marker, "Node3D")); B(cw_node_type_count() > 10);
  }
  CASE("scene2d.canvas") { cw_canvas_stats s = cw_canvas_get_stats(tree); N(s.items); N(s.layers); N(s.lights); N(s.occluders); }
  CASE("scene_file.tree") { P(tree); S(cw_scene_app_current_scene()); }
  CASE("search.options") { cw_search_options o = { 0 }; cw_search_level_options(3, CW_SEARCH_MINIMAX, &o); N(o.kind); N(o.max_depth); N((double)o.max_nodes); N(o.mistake); }
  CASE("shading.parts") { B(cw_shading_part_known("no-such-part")); N(cw_shading_part_traits_of("no-such-part")); }
  CASE("shell.state") { N(cw_shell_players()); N(cw_shell_turn()); B(cw_shell_seat_taken(0)); }
  CASE("skeleton.bones") { N(cw_skeleton3d_bone_count(marker)); N(cw_skeleton3d_find_bone(marker, "hips")); }
  CASE("skin_shading.count") { cw_skin_shading_desc d = cw_skin_shading_default(); N(cw_skin_shading_count()); B(cw_skin_shading_enabled()); N(d.wrap); N(d.translucency); }
  CASE("speech.key") { N(cw_speech_key("guide", "hello there")); N(cw_speech_volume_step()); B(cw_speech_subtitles_on()); }
  CASE("splats.count") {
    cw_splats *s = cw_splats_new(level, "Splats", CW_SPLATS_SHADOW, 8);
    cw_splats_begin(s);
    bool added = cw_splats_add(s, (t3_vec3){ 1, 0, 2 }, 1.5f, 0.5f, 0.3f, 0, (t3_color){ 0, 0, 0 }, 0.8f);
    cw_splats_end(s);
    int n = cw_splats_count(s);
    cw_splats_free(s);
    B(added); N(n);
  }
  CASE("static_batch.stats") { cw_static_batch_stats s = { 0 }; cw_static_batch_get_stats(tree, &s); N(s.batches); N(s.meshes); N(s.geometries); N(s.draws); N(s.drawn); }
  CASE("story.none") { B(cw_story_active(NULL)); N(cw_story_scene_index(NULL, "intro")); }
  CASE("stream.desc") { cw_stream_desc d = cw_stream_default_desc(); N(d.cells_x); N(d.cells_z); N(d.cell_size); N(d.load_radius); }
  CASE("subviewport.find") { ND(cw_subviewport_find("no-such-viewport")); N(cw_subviewport_renders(marker)); }
  CASE("surface.known") { B(cw_surface_known("no-such-surface")); N(cw_surface_material_count("no-such-surface")); }
  CASE("terrain.control") { cw_terrain_def d = cw_terrain_default_def(); N(cw_terrain_control(1, 2, 3, 4, 5, false)); N(d.size_x); N(d.vertex_spacing); }
  CASE("three.objects") {
    t3_object *o = t3_object_new(), *child = t3_object_new();
    t3_object_add(o, child);
    t3_object_set_position(o, 1, 2, 3);
    t3_object_set_position(child, 0, 1, 0);
    t3_object_update_matrix_world(o, true);
    t3_vec3 w = t3_object_get_world_position(child);
    child->visible = false;
    bool vis = child->visible;
    float posy = child->position.y;
    t3_mat4 m;
    t3_mat4_compose(&m, (t3_vec3){ 1, 2, 3 }, (t3_quat){ 0, 0, 0, 1 }, (t3_vec3){ 2, 2, 2 });
    t3_vec3 mp = t3_mat4_get_position(&m);
    t3_vec3 c = t3_vec3_cross((t3_vec3){ 1, 0, 0 }, (t3_vec3){ 0, 1, 0 });
    t3_color col = t3_color_hex(0x336699);
    t3_release(o);
    N(w.x); N(w.y); N(w.z); B(vis); N(posy); N(mp.x); N(mp.y); N(mp.z); N(m.e[0]); N(c.x); N(c.y); N(c.z); N(col.r); N(col.g); N(col.b);
  }
  CASE("toon.applied") {
    t3_material *m = t3_mesh_basic_material_new(0xffffff);
    bool a = cw_toon_is_applied(m);
    t3_release(m);
    B(a);
  }
  CASE("triggers.fire") { B(cw_trigger_fire(marker, (cw_value[]){ cw_val_float(1), cw_val_string("two") }, 2)); }
  CASE("ui.theme") { B(cw_ui_font_sans().id != 0); B(cw_theme_default_dark().id != 0); N(cw_ui_text_scale()); }
  CASE("vehicle3d.def") { cw_vehicle3d_def d = cw_vehicle3d_default_def(); cw_wheel3d_def w = cw_wheel3d_default_def((t3_vec3){ 1, 0, 2 }, 1); N(d.wheel_count); N(d.sprung_mass); N(w.radius); N(w.axle); }
  CASE("vfs.files") { B(cw_vfs_exists("main.cwscene")); B(cw_vfs_exists("no/such.file")); B(cw_vfs_is_dir("no/such/dir")); }
  CASE("video.none") { B(cw_video_ended((cw_video){ 0 })); N(cw_video_frame_hash((cw_video){ 0 })); }
  CASE("visibility.drawn") { cw_visibility_stats s = { 0 }; cw_visibility_get_stats(tree, &s); B(cw_visibility_drawn(marker)); N(s.meshes); }
  CASE("water.waves") {
    cw_waves w = { .count = 1, .speed = 1, .wave = { { .direction_deg = 30, .wavelength = 8, .amplitude = 0.5f, .steepness = 0.4f } } };
    ND(cw_water_find(tree)); N(cw_waves_height(&w, 1.5f, 2.5f, 0.75));
  }
  CASE("waterline.count") { cw_waterline_desc d = cw_waterline_default(); N(cw_waterline_count()); N(d.wick); N(d.fall_rate); }
  /* the test's control: ../main.lua makes another call here (5 for 4), and the test must see the answers differ */
  CASE("control.differs") { N(cw_v2_length(cw_v2(3, 4))); }

  cw_debug_command("bindtest", "bindtest <page>: the binding test's answers, 20 cases a page", cmd_bindtest);
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  cw_scene_register_builtin_types();
  static cw_app_desc app = { .width = 960, .height = 540, .debug = true, .init = init };
  cw_project_apply_app(&app);
  return cw_scene_app("main.cwscene", &app);
}
