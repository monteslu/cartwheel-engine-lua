// What a signature alone does not say. Keep this short: every entry is a fact about one function
// that the generator would otherwise have to guess.
export default {
  // 'fn.param': 'inout' (read and written), 'out', 'in', 'array', 'ptr' (pass a pointer through), 'nullable', 'required'
  params: {
    'cw_noise_warp_2d.x': 'inout', 'cw_noise_warp_2d.y': 'inout',
    'cw_noise_warp_3d.x': 'inout', 'cw_noise_warp_3d.y': 'inout', 'cw_noise_warp_3d.z': 'inout',
    't3_skeleton_new.inverses': 'array',
    // two arrays that share one count
    'cw_ui_draw_triangles.pos': 'array',
    // arrays the function reads and rewrites in place: a pointer (cw.new("t3_vec3", count))
    'cw_foot_plant.left': 'ptr', 'cw_foot_plant.right': 'ptr',
    // a count that is not the array's length (triangles, vertices of three numbers): the count stays an argument
    'cw_mesh3d_create.indices': 'in', 'cw_nav_geom_add_tris.verts': 'in', 'cw_nav_geom_add_tris.idx': 'in',
  },
  // the vectors: structs that go in and out as plain numbers, never as tables (bind.h, "vectors"). A struct of
  // numbers that is not listed here is a table of its fields.
  vectors: ['cw_vec2', 'cw_color', 'cw_rect', 'cw_axial', 'cw_axialf', 'cw_pos2', 'cw_rot2', 'cw_xform2', 'cw_wxform2', 'cw_aabb2', 'cw_xform3',
    'cw_xform2d', 'cw_dvec3', 'cw_ray2d', 'cw_ray3d', 'cwl_pick3d_ray3d', 'cw_bone_xform', 'cw_frame_point', 't3_vec2', 't3_vec3', 't3_vec4', 't3_quat',
    't3_color', 't3_mat4', 't3_mat3', 't3_euler', 't3_sphere', 't3_box3', 't3_plane', 't3_ray'],
  // a type that two headers define differently: its name inside one of them (family -> { type: new name }).
  // pick3d.h and physics3d.h both define cw_ray3d (origin + direction against origin + translation), so the two
  // cannot be read as they are in one file.
  renameTypes: { pick3d: { cw_ray3d: 'cwl_pick3d_ray3d' } },
  // callbacks the engine runs on a worker or audio thread: Lua runs on the main thread only
  threadCallbacks: {
    cw_range_fn: 'its callback runs on worker threads; Lua runs on the main thread only',
    cw_single_fn: 'its callback runs on a worker thread; Lua runs on the main thread only',
    cw_each_fn: 'its callback runs on worker threads; Lua runs on the main thread only',
    cw_audio_fill_fn: 'its callback runs on the audio thread; Lua runs on the main thread only',
  },
  // callbacks that run only while the call does (a walk, a filter): the Lua function is not kept after it
  syncCallbacks: { cw_vfs_walk: true, cw_hex_reachable: true, cw_cursor_hop_select: true, t3_raycaster_intersect_objects_ex: true },
  // strings the engine keeps a pointer to after the call returns: 'fn.param' or the whole function
  // (the engine's own copy is passed: cw_intern)
  retain: {},
  retainFn: { cw_profile_counter: true, cw_profile_begin: true },
  // char * results the caller frees: the function that frees them
  freeString: {
    cw_a11y_json: 'cw_free', cw_anim_to_text: 'cw_free', cw_animtree_to_text: 'cw_free', cw_base64_encode: 'cw_free', cw_bone_map_to_text: 'cw_free',
    cw_debug_run: 'cw_free', cw_l10n_catalog_to_po: 'cw_free', cw_l10n_po_to_catalog: 'cw_free', cw_profile_trace_json: 'cw_free', cw_scene_save: 'cw_free',
    cw_theme_save: 'cw_free', cw_strdup: 'cw_free', cw_project_text_set: 'free', cw_remote_json_string: 'free',
    cw_frame_printf: '', // frame scratch: nothing to free
  },
};
