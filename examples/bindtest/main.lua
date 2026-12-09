-- The binding test, in Lua: at least one generated binding from every header family (the name before the dot is the
-- header), with what each call returns. c/main.c makes the same calls in C; tests/bindings.mjs runs both carts on
-- GL and on WebGPU and compares the answers, value for value.
--
-- Debug request: bindtest <page>  the cases of that page (20 a page) as {"name":["value",...],...}; "{}" past the end.
-- Values are text: a number as %.9g, true/false, nil, ptr (a pointer that is not null), node, or the string itself.
-- (A 64-bit unsigned result is a signed integer in Lua: the cases mask such values, which reads the same either way.)
local cw = cw
local fmt = string.format
local results = {}

local function show(v)
  local t = type(v)
  if t == "number" then return fmt("%.9g", v) end
  if t == "boolean" or t == "nil" then return tostring(v) end
  if t == "string" then return v end
  if t == "userdata" then return pcall(cw.node_id, v) and "node" or "ptr" end
  return t
end
local function case(name, fn)
  local r = table.pack(pcall(fn))
  local parts = {}
  if not r[1] then parts[1] = "ERROR " .. tostring(r[2]) else
    for i = 2, r.n do parts[#parts + 1] = show(r[i]) end
  end
  for i = 1, #parts do parts[i] = '"' .. parts[i]:gsub('[\\"]', "'") .. '"' end
  results[#results + 1] = fmt('"%s":[%s]', name, table.concat(parts, ","))
end
-- a pointer or a node as the test shows it (so a case can return several)
local function ptr(p) return p ~= nil and "ptr" or "nil" end

function init()
  local tree = cw.scene_app_tree()
  local root = cw.tree_root(tree)
  local level = cw.node_get(root, "Level")
  local marker = cw.node_get(level, "Marker")
  local camera = cw.node_get(level, "Camera")

  case("a11y.captions", function() return cw.captions_enabled(), cw.captions_playing(0) end)
  case("aim.curve", function()
    local c = cw.aim_curve_default() -- a struct out as a table, changed, and in again
    local d0, p0 = c.deadzone, c.power
    c.deadzone = 0.25
    local x, y = cw.aim_step(cw.new("cw_aim_state"), c, 0.9, -0.4, 1 / 60, 0)
    return d0, p0, x, y
  end)
  case("anim.lod", function() return cw.anim_lod_divisor(30, 10), cw.anim_lod_divisor(5, 10) end)
  case("audio.rate", function() return cw.audio_sample_rate(), cw.bus_find("no-such-bus"), cw.audio_analyze({ 0.5, -0.25, 0.125, 0 }) end)
  case("audio_nodes.playing", function() return cw.audio_player_is_playing(marker), cw.audio_player_position(marker) end)
  case("backdrop.opacity", function() return cw.backdrop_opacity(marker), cw.backdrop_renders(marker) end)
  case("base.log", function()
    local seen = 0 -- a callback: the listener is a Lua function the engine calls
    local id = cw.log_add_listener(function(level, msg) if msg:find("bindtest%-marker") then seen = seen + level end end)
    cw.log(cw.LOG_INFO, "bindtest-marker")
    cw.log(cw.LOG_WARN, "bindtest-marker")
    cw.log_remove_listener(id)
    cw.log(cw.LOG_WARN, "bindtest-marker")
    return seen
  end)
  case("cloth.def", function() local d = cw.cloth_default_def() return d.vertex_count, d.triangle_count, ptr(d.positions) end)
  case("coplanar.moved", function() return cw.coplanar_moved_total() end)
  case("core.hash", function()
    local r = cw.new("cw_rng") -- a C struct owned by Lua, passed by pointer
    cw.rng_seed(r, 7)
    local a, b = cw.rng_u32(r), cw.rng_float(r)
    return cw.hash_str("lantern") & 0xffffff, cw.hash32("abc", 5), a, b, cw.rng_range(r, 10, 20)
  end)
  case("csg.fnv", function() return cw.csg_fnv1a("abc", 1469598103934665603) & 0xffffff, cw.csg_is_root(marker) end)
  case("cursor.points", function()
    local c = cw.cursors_new({ cone = 0.5 })
    cw.cursors_set_points(c, { 0, 0, 0, 1, 0, 0, 0, 0, 1 }) -- an array of vectors, flat
    local n, t = cw.cursors_count(c), cw.cursors_target(c, 0)
    cw.cursors_place(c, 0, 2)
    local t2 = cw.cursors_target(c, 0)
    cw.cursors_free(c)
    return n, t, t2
  end)
  case("curve.points", function()
    local c = cw.curve_new()
    cw.curve_add_point(c, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1)
    cw.curve_add_point(c, 4, 2, 0, 0, 0, 0, 0, 0, 0, -1)
    local n, len = cw.curve_point_count(c), cw.curve_length(c)
    local x, y, z = cw.curve_sample(c, 0, 0.5)
    cw.curve_free(c)
    return n, len, x, y, z
  end)
  case("debug.state", function() return cw.debug_paused(), cw.render_layers(), cw.debug_steps_left() end)
  case("decals.stats", function() local s = cw.decals_get_stats(tree) return s.decals, s.visible end)
  case("director.new", function()
    local d = cw.director_new({ aspect = 1.5 })
    local a, t = cw.director_active(d), cw.director_shot_time(d)
    cw.director_free(d)
    return a, t
  end)
  case("environment.sky", function() return cw.sky_transmittance(0, 1, 0, 1, 1) end)
  case("explosions.shake", function() return cw.shake_offset(0.5, 7, 1.0) end)
  case("foliage.count", function() local w = cw.wind_default() return cw.foliage_count(), cw.foliage_mover_count(), w.strength, w.frequency end)
  case("framing.fit", function()
    local ok, out = cw.frame_fit({ yaw = 0.3, pitch = 0.4, fov_y = 0.9, aspect = 1.6, margin = 0.1 }, { 0, 0, 0, 1, 4, 0, 0, 1, -3, 1, 2, 0.5 })
    return ok, out.dist, out.pos[1], out.pos[2], out.pos[3]
  end)
  case("froxel.grid", function()
    local g = cw.froxel_grid_new()
    local nx, ny, nz = cw.froxel_grid_dims(g) -- out parameters as results
    cw.froxel_grid_free(g)
    return nx, ny, nz
  end)
  case("gameplay.timer", function() return cw.timer_is_stopped(marker), cw.timer_time_left(marker), cw.spring_arm_length(marker) end)
  case("gi.pending", function() return cw.gi_pending(tree) end)
  case("gpu.backend", function() return cw.gpu_backend(), cw.gpu_reversed_depth(), cw.gpu_error_count() end)
  case("hex.layout", function()
    local lay = { orientation = cw.HEX_POINTY, size = { x = 0.5, y = 0.5 }, origin = { 1, 2 } } -- a struct in as a table
    local q, r = cw.hex_neighbor(1, 2, 3)
    local x, y = cw.hex_to_point(lay, 2, 3)
    local n, ring = cw.hex_ring(0, 0, 1, 16) -- an array out
    return q, r, x, y, n, #ring, ring[1], ring[2], ring[11], ring[12], cw.hex_distance(0, 0, 3, -1)
  end)
  case("ik.quat", function() return cw.quat_from_to(1, 0, 0, 0, 1, 0) end)
  case("input.actions", function() return cw.action_count(), cw.action_find("no-such-action"), cw.input_context_now() end)
  case("jobs.worker", function() return cw.jobs_worker_index() end)
  case("l10n.plural", function() return cw.l10n_plural(1, 0), cw.l10n_plural(5, 0), cw.l10n_is_rtl(), cw.l10n_locale_count() end)
  case("lighting.stats", function() local s = cw.lighting_get_stats(tree) return s.clustered, s.forward, s.dropped end)
  case("lightmap.settings", function() local s = cw.lightmap_settings_default() return s.texel_density, s.min_size, s.max_size, s.samples end)
  case("look.default", function() local d = cw.look_default(cw.LOOK_ASCII) return d.kind, d.stage, d.ascii.rows, d.ascii.neon end)
  case("math.v2", function()
    local x, y = cw.v2_lerp(0, 0, 2, 4, 0.25)
    local s, c = cw.sincos(0.5)
    return cw.v2_length(3, 4), x, y, s, c
  end)
  case("morph.get", function() return cw.morph_get(cw.node3d_object(marker), "smile"), cw.morph_reset(cw.node3d_object(marker)) end)
  case("motion.dir", function() return cw.cmd_dir(true, false, true, false, 1), cw.cmd_dir(false, true, false, false, -1) end)
  case("multimesh.count", function() return cw.multimesh_instance_count(marker) end)
  case("nav.filter", function() local f = cw.nav_filter_default() return f.exclude_areas, f.area_cost[1], f.area_cost[2] end)
  case("nav2d.params", function() local p = cw.crowd2d_agent_params_default() return p.radius, p.max_speed, p.max_neighbors end)
  case("net.sender", function() return cw.net_rpc_sender() end)
  case("noise.value", function()
    local n = cw.noise_default()
    n.seed, n.frequency = 1337, 0.05
    local x, y = cw.noise_warp_2d(n, 1.5, 2.5) -- parameters read and written
    return cw.noise_2d(n, 10.5, 20.25), cw.noise_3d(n, 1, 2, 3), x, y, cw.noise_type_from_name("perlin")
  end)
  case("particles.hash", function() return cw.particle_hash(12345), cw.particle_hash(0) end)
  case("physics.filter", function() local f = cw.phys_filter_layers(5) local m = cw.phys_material_default() return f.layers, f.sensors, m.friction, m.restitution end)
  case("physics2d.world", function()
    local c, s = cw.rot2_from_angle(0.5)
    local w = cw.world2d_create(cw.world2d_default_def())
    local bd = cw.body2d_default_def()
    bd.type = cw.BODY_DYNAMIC
    bd.position = { 3, 4 }
    local b = cw.body2d_create(w, bd)
    local x, y = cw.body2d_position(b)
    cw.world2d_step(w, 1 / 60)
    local x2, y2 = cw.body2d_position(b)
    cw.world2d_destroy(w)
    return c, s, x, y, x2, y2 < y
  end)
  case("physics3d.world", function()
    local w = cw.world3d_create(cw.world3d_default_def())
    local bd = cw.body3d_default_def()
    bd.type = cw.BODY_STATIC
    local b = cw.body3d_create(w, bd)
    local sh = cw.shape3d_box(b, cw.shape3d_default_def(), 5, 0.5, 5, { 0, 0, 0, 0, 0, 0, 1 })
    cw.world3d_step(w, 1 / 60)
    local ok, hit = cw.world3d_raycast(w, 0, 10, 0, 0, -20, 0, nil) -- a struct out as a table
    cw.world3d_destroy(w)
    return ok, hit.fraction, hit.point.y, hit.normal.y, sh ~= 0
  end)
  case("physics_nodes.ppm", function() return cw.physics2d_ppm(tree), cw.collision_object3d_body(marker) end)
  case("physics_tasks.workers", function() return cw.physics_workers(1) end)
  case("pick3d.screen", function()
    local x, y, depth = cw.camera3d_world_to_screen(camera, 0, 0, 960, 540, 0, 0, 0)
    return x, y, depth, cw.camera3d_screen_to_world(camera, 0, 0, 960, 540, 480, 270, 5)
  end)
  case("pipeline.builds", function() return cw.pipeline_pass_builds() >= 0 end)
  case("platform.sizes", function() local w, h = cw.design_size() return w, h, cw.pixel_ratio(), cw.is_deterministic_run(), cw.tick_index() end)
  case("platformer2d.def", function() local d = cw.platformer2d_default_def() return d.run_speed, d.gravity, d.ground_accel end)
  case("plugin.count", function() return cw.plugin_count() end)
  case("process.none", function() return cw.process_running(nil), cw.process_exit_code(nil) end)
  case("profile.state", function() return cw.profile_compiled(), cw.profile_enabled() end)
  case("project.keys", function() return cw.project_get_int("no.such.key", 7), cw.project_get_bool("no.such.key", true), cw.project_get("name") end)
  case("prompt.device", function() local w, h = cw.prompt_text_size(cw.ui_font_sans(), "plain text", 0, 24) return cw.prompt_two_colour(), w > 0, h > 0 end)
  case("quality.levers", function() return cw.gfx_count(), cw.quality_get(), cw.gfx_value_count(0), cw.quality_scope_count() end)
  case("quality_menu.open", function() return cw.quality_menu_is_open(), cw.quality_menu_changed() end)
  case("ragdoll.def", function() local d = cw.ragdoll_default_def({}) return d.count, d.density, d.friction end)
  case("remote.names", function() return cw.remote_state_name(0), cw.remote_state_name(1) end)
  case("render2d.math", function()
    local a, b, c, d, tx, ty = cw.xform2d_trs(1, 2, 0.5, 2, 3)
    local px, py = cw.xform2d_apply({ a, b, c, d, tx, ty }, 1, 1) -- a vector of more than four numbers in as one array
    local w, h, lines = cw.font_measure(cw.ui_font_sans(), "two\nlines", { size = 24 })
    return a, b, c, d, tx, ty, px, py, w > 0, h > 0, lines, cw.rgba(0.1, 0.2, 0.3, 0.4)
  end)
  case("render3d.scene", function() return ptr(cw.render3d_scene(tree)), cw.render3d_set_world_static(marker, false) end)
  case("resource.uid", function() return cw.res_path_uid("models/x.glb") & 0xffffff, cw.compression_of("a.bin"), cw.res_find("no/such.file"), cw.res_type_find("gltf") end)
  case("retarget.bones", function() return cw.humanoid_bone_find("hips"), cw.humanoid_bone_find("no-such-bone"), cw.humanoid_bone_name(0) end)
  case("rim_light.default", function() local d = cw.rim_light_default() return cw.rim_light_count(), d.strength, d.power, d.color.r end)
  case("save.store", function()
    local st = cw.new("cw_save_store")
    local opened = cw.save_open(st, 256)
    local wrote = cw.save_write(st, "slot", 3, "hello") -- bytes as a string
    local ok, version, size = cw.save_info(st, "slot")
    local res, bytes = cw.save_read(st, "slot", 3, 5)
    return opened, wrote, ok, version, size, cw.save_count(st), res, bytes
  end)
  case("scene.nodes", function()
    local n = cw.node_new("Node3D", "Made")
    cw.node_add_child(level, n)
    cw.node3d_set_position(n, 1.5, 2.5, 3.5)
    local x, y, z = cw.node3d_position(n)
    local len, path = cw.node_path(n, root) -- a string buffer as a result
    local count = cw.node_child_count(level)
    n.visible = false
    local vis = n.visible
    cw.node_free(n)
    return cw.node_name(marker), count, x, y, z, len, path, vis, cw.node_is(marker, "Node3D"), cw.node_type_count() > 10
  end)
  case("scene2d.canvas", function() return cw.canvas_get_stats(tree) end)
  case("scene_file.tree", function() return ptr(tree), cw.scene_app_current_scene()  end)
  case("search.options", function() local o = cw.search_level_options(3, cw.SEARCH_MINIMAX) return o.kind, o.max_depth, o.max_nodes, o.mistake end)
  case("shading.parts", function() return cw.shading_part_known("no-such-part"), cw.shading_part_traits_of("no-such-part") end)
  case("shell.state", function() return cw.shell_players(), cw.shell_turn(), cw.shell_seat_taken(0) end)
  case("skeleton.bones", function() return cw.skeleton3d_bone_count(marker), cw.skeleton3d_find_bone(marker, "hips") end)
  case("skin_shading.count", function() local d = cw.skin_shading_default() return cw.skin_shading_count(), cw.skin_shading_enabled(), d.wrap, d.translucency end)
  case("speech.key", function() return cw.speech_key("guide", "hello there"), cw.speech_volume_step(), cw.speech_subtitles_on() end)
  case("splats.count", function()
    local s = cw.splats_new(level, "Splats", cw.SPLATS_SHADOW, 8)
    cw.splats_begin(s)
    local added = cw.splats_add(s, 1, 0, 2, 1.5, 0.5, 0.3, 0, 0, 0, 0, 0.8)
    cw.splats_end(s)
    local n = cw.splats_count(s)
    cw.splats_free(s)
    return added, n
  end)
  case("static_batch.stats", function() return cw.static_batch_get_stats(tree) end)
  case("story.none", function() return cw.story_active(nil), cw.story_scene_index(nil, "intro") end)
  case("stream.desc", function() local d = cw.stream_default_desc() return d.cells_x, d.cells_z, d.cell_size, d.load_radius end)
  case("subviewport.find", function() return cw.subviewport_find("no-such-viewport"), cw.subviewport_renders(marker) end)
  case("surface.known", function() return cw.surface_known("no-such-surface"), cw.surface_material_count("no-such-surface") end)
  case("terrain.control", function() local d = cw.terrain_default_def() return cw.terrain_control(1, 2, 3, 4, 5, false), d.size_x, d.vertex_spacing end)
  case("three.objects", function()
    local o, child = cw.t3_object_new(), cw.t3_object_new()
    cw.t3_object_add(o, child)
    cw.t3_object_set_position(o, 1, 2, 3)
    cw.t3_object_set_position(child, 0, 1, 0)
    cw.t3_object_update_matrix_world(o, true)
    local x, y, z = cw.t3_object_get_world_position(child)
    cw.set(child, "t3_object", "visible", false) -- a struct field by name
    local vis, pos = cw.get(child, "t3_object", "visible"), cw.get(child, "t3_object", "position")
    local m = { cw.t3_mat4_compose(1, 2, 3, 0, 0, 0, 1, 2, 2, 2) } -- sixteen results, and in again as one array
    local px, py, pz = cw.t3_mat4_get_position(m)
    local cx, cy, cz = cw.t3_vec3_cross(1, 0, 0, 0, 1, 0)
    cw.t3_release(o)
    return x, y, z, vis, pos.y, px, py, pz, m[1], cx, cy, cz, cw.t3_color_hex(0x336699)
  end)
  case("toon.applied", function()
    local m = cw.t3_mesh_basic_material_new(0xffffff)
    local a = cw.toon_is_applied(m)
    cw.t3_release(m)
    return a
  end)
  case("triggers.fire", function() return cw.trigger_fire(marker, 1, "two") end) -- cw_value arguments
  case("ui.theme", function() return cw.ui_font_sans() ~= 0, cw.theme_default_dark() ~= 0, cw.ui_text_scale() end)
  case("vehicle3d.def", function() local d = cw.vehicle3d_default_def() local w = cw.wheel3d_default_def(1, 0, 2, 1) return d.wheel_count, d.sprung_mass, w.radius, w.axle end)
  case("vfs.files", function() return cw.vfs_exists("main.cwscene"), cw.vfs_exists("no/such.file"), cw.vfs_is_dir("no/such/dir") end)
  case("video.none", function() return cw.video_ended(0), cw.video_frame_hash(0) end)
  case("visibility.drawn", function() local s = cw.visibility_get_stats(tree) return cw.visibility_drawn(marker), s.meshes end)
  case("water.waves", function()
    local w = { count = 1, speed = 1, wave = { { direction_deg = 30, wavelength = 8, amplitude = 0.5, steepness = 0.4 } } } -- nested structs
    return cw.water_find(tree), cw.waves_height(w, 1.5, 2.5, 0.75)
  end)
  case("waterline.count", function() local d = cw.waterline_default() return cw.waterline_count(), d.wick, d.fall_rate end)
  -- the test's control: this case is NOT the call c/main.c makes (5 for 4), and the test must see the answers differ
  case("control.differs", function() return cw.v2_length(3, 5) end)

  cw.debug_command("bindtest", "bindtest <page>: the binding test's answers, 20 cases a page", function(page)
    local from = (tonumber(page) or 0) * 20
    local part = {}
    for i = from + 1, math.min(from + 20, #results) do part[#part + 1] = results[i] end
    return "{" .. table.concat(part, ",") .. "}"
  end)
end
