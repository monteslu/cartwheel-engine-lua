-- Lantern Trail in Lua: the cartwheel starter game, line for line the game its C source is
-- (cartwheel-starter's src/main.c), on the Lua player.
--
-- One or two players (split screen) climb a cliff trail, find three lanterns in order and then light the beacon
-- at the top. Falling into the chasm puts a player back at the last lantern found.
--
-- The shape of a Lua game:
--   init()            once: the input map, the shell, the sounds, the debug fields the checks read
--   start(players)    the shell's Play: the world as authored, for n players
--   fixed_update(dt)  one tick (60 a second), only while cw.shell_update() says play is on
--   render(alpha)     the HUD in each player's view while cw.shell_hud_shown(), then cw.shell_draw()
--
-- Rules this file keeps, and a game should:
--   * Nothing here makes garbage in a tick or a frame: nodes are looked up once in start(), vectors are plain
--     numbers, HUD strings are rebuilt only when their numbers change, text styles are tables kept and reused.
--   * State lives in the table `persist.game` and in nodes, so running this file again (a reload) keeps the game
--     where it was.
--   * The simulation runs only in fixed_update, from the input snapshot; never the wall clock. Arithmetic that
--     feeds the simulation is rounded to 32-bit floats (math.fround) where the C game holds a float, so the Lua
--     game and the C game walk the same trail tick for tick (the debug field game.hash is the same in both).
--
-- Debug fields: game.ticks, game.players, game.lanterns, game.done, game.finish_ticks, game.respawns, game.hash,
-- cue.arrow, cue.jump, cue.goal.
local cw = cw
local f = math.fround
local sqrt, atan, sin, min, max, floor = math.sqrt, math.atan, math.sin, math.min, math.max, math.floor
local flash = require "flash_meter"
require "grounding"
local AUTOPILOT = pcall(require, "autopilot") -- lanterntrail_auto packs autopilot.lua: straight into play, steered by the cues

-- a control for the measurements only (lanterntrail_alloc_auto packs alloc_control.lua): garbage every tick, which
-- a game must never make
local ALLOC_CONTROL = pcall(require, "alloc_control")

local MAX_PLAYERS, LANTERNS = 2, 3
local BURST_TICKS, FADE_TICKS = 18, 36

-- everything a reload must keep
local S = persist.game
if not S then
  S = { best = 0, snd = {}, act = {}, G = nil }
  persist.game = S
end

local function new_game(players)
  local G = {
    ticks = 0, players = players, lanterns = 0, done = 0, finish_ticks = 0, respawns = 0, goal = 0, hash = 0,
    arrow = { 0, 0, 0, 0 },      -- the HUD arrow per player: screen direction to the next goal
    jump_cue = { 0, 0 },         -- 1 while the {jump} prompt shows in that player's view
    in_hint = { 0, 0 },          -- jump-hint areas the player is inside
    fade = { 0, 0 },             -- ticks left of the respawn fade (in over 6, hold 6, out over 24)
    burst = 0, burst_node = nil, -- ticks left of a found lantern's burst of light, then it goes
    air = { 0, 0 },              -- ticks since the player left the ground (coyote time)
    buffered = { 0, 0 },         -- ticks left of a jump pressed just before landing (jump buffer)
    facing = { 0, 0 },
    clip = { 0, 0 },
    tx = { 0, 0, 0, 0 }, ty = { 0, 0, 0, 0 }, tz = { 0, 0, 0, 0 }, -- the lanterns in order, then the beacon
    cx = 0, cy = 0, cz = 0,      -- the checkpoint
    beacon = 0,                  -- 0..1: the beacon's flame swelling once every lantern is found
    fade_drawn = 0,              -- the respawn dip as drawn (through its flash meter)
    -- the nodes a tick touches, looked up once
    player = {}, camera = {}, rig = {}, anim = {}, level = nil, flame = nil, light = nil,
  }
  return G
end
local G = S.G or new_game(0)
S.G = G

local function level() return cw.node_get(cw.tree_root(cw.scene_app_tree()), "Level") end

local function player_of(body)
  for i = 1, G.players do
    if body == G.player[i] then return i end
  end
  return nil
end

-- sounds: a few sine sweeps so the game needs no audio files
local pcm = {}
local function tone(hz, seconds, hz_end, gain)
  local RATE = 48000
  local n = min(floor(seconds * RATE), RATE * 2)
  local phase = 0.0
  for i = 0, n - 1 do
    local t = i / n
    phase = phase + 2 * 3.14159265358979 * (hz + (hz_end - hz) * t) / RATE
    pcm[i + 1] = sin(phase) * gain * (1 - t) * min(1, t * 40)
  end
  return cw.sound_from_pcm(pcm, n, 1, RATE)
end
local sfx_desc, music_desc = { bus = 0 }, { bus = 0, loop = true }
local function play(s)
  sfx_desc.bus = cw.shell_sfx_bus()
  cw.audio_play(s, sfx_desc)
end

-- a found lantern swells to three times its glow over 6 ticks, then fades out over 12 and goes
local function burst_value()
  local t = BURST_TICKS - G.burst
  if G.burst <= 0 then return 0 end
  if t < 6 then return (1 + 2 * t / 6.0) / 3 end
  return (BURST_TICKS - t) / 12.0
end
-- the dip to dark after a fall: in over 6 ticks, held 6, out over 24
local function fade_value(i)
  local fade = G.fade[i]
  local t = FADE_TICKS - fade
  if fade <= 0 then return 0 end
  if t < 6 then return 0.7 * t / 6.0 end
  if t < 12 then return 0.7 end
  return 0.7 * (FADE_TICKS - t) / 24.0
end

-- signals from the level's areas
local function lantern_found(lantern, idx, body)
  local p = player_of(body)
  if not p or idx ~= G.lanterns then return end -- in order: the arrow only ever shows the next one
  G.lanterns = G.lanterns + 1
  G.goal = G.lanterns
  G.cx, G.cy, G.cz = G.tx[idx + 1], f(G.ty[idx + 1] + f(0.2)), f(G.tz[idx + 1] + f(1.3))
  if G.burst_node then cw.node_free(G.burst_node) end
  G.burst_node = lantern -- it bursts, then goes (fixed_update)
  G.burst_glow, G.burst_glass = cw.node_get(lantern, "Glow"), cw.node_get(lantern, "Glass")
  G.burst = BURST_TICKS
  play(G.lanterns == LANTERNS and S.snd.beacon or S.snd.lantern)
  cw.input_rumble(p - 1, 0.25, 0.45, 140) -- felt in the pad: no camera shake, ever
end

local function goal_entered(_, body)
  if not player_of(body) or G.lanterns < LANTERNS or G.done ~= 0 then return end
  G.done = 1
  G.finish_ticks = G.ticks
  if S.best == 0 or G.ticks < S.best then
    S.best = G.ticks
    cw.shell_game_save_i32(0, S.best)
    cw.shell_save_commit()
  end
end

local function hint_entered(_, body)
  local p = player_of(body)
  if p then G.in_hint[p] = G.in_hint[p] + 1 end
end
local function hint_exited(_, body)
  local p = player_of(body)
  if p and G.in_hint[p] > 0 then G.in_hint[p] = G.in_hint[p] - 1 end
end

-- models: tools/make-art.mjs writes them; a node in the group named by a model's path shows that model
local MODELS = { "models/trail.glb", "models/scatter.glb", "models/scatter_detail.glb", "models/clouds.glb", "models/tree.glb", "models/crate.glb" }

-- A graphics setting of the game's own (Settings > Graphics, saved with the rest, set by the presets): the extra
-- grass and pebbles of models/scatter_detail.glb from Medium up. Render-only: nothing in the simulation reads it.
local function apply_quality()
  local n = cw.node_get(level(), "ScatterDetail")
  if n then n.visible = cw.gfx_get(S.scenery_lever) > 0 end
end

local function shadows_on(o)
  cw.t3_object_set(o, "cast_shadow", true)
  cw.t3_object_set(o, "receive_shadow", true)
end

local function dress_models()
  local tree = cw.scene_app_tree()
  for _, model in ipairs(MODELS) do
    local res = cw.res_load(model, cw.RES_GLTF) -- loaded once, then shared
    for _, node in ipairs(cw.tree_group(tree, model)) do
      local o = cw.gltf_instantiate(res)
      if not o then
        cw.error(model .. " did not load: run node tools/make-art.mjs, and list it in roots.txt")
        return
      end
      if not cw.node_in_group(node, "airborne") then cw.t3_object_traverse(o, shadows_on) end -- not the sky's clouds
      cw.t3_object_add(cw.node3d_object(node), o)
      cw.t3_release(o) -- the node's object keeps it
    end
  end
end

-- the players' bodies: skinned characters with their clips
local CLIP_NAMES = { "idle", "walk", "run", "jump" }
local CLIP_IDLE, CLIP_WALK, CLIP_RUN, CLIP_JUMP = 1, 2, 3, 4
-- the ground speed each clip covers at speed 1: the playback speed follows the body's, so the planted foot stays put
local CLIP_SPEED = { 0, f(1.5), f(3.4), 0 }

local function dress_player(i)
  local rig = G.rig[i]
  local model, anim = cw.node_get(rig, "Model"), G.anim[i]
  local res = cw.res_load(i == 1 and "models/hiker.glb" or "models/hiker_blue.glb", cw.RES_GLTF)
  local count = cw.res_gltf_animation_count(res)
  local o = count and cw.gltf_instantiate(res)
  if not o then
    cw.error("models/hiker.glb did not load: run node tools/characters/make-characters.mjs, and list it in roots.txt")
    return
  end
  cw.t3_object_traverse(o, shadows_on)
  cw.t3_object_add(cw.node3d_object(model), o)
  cw.t3_release(o)
  for k = 0, count - 1 do -- the clips, bound to the bones under Model
    local clip, name = cw.res_gltf_animation(res, k)
    local a = cw.anim_from_t3_clip(clip, "Model")
    cw.anim_set_stored(a, false)
    cw.anim_player_add(anim, name, a)
    cw.anim_release(a)
  end
  cw.anim_player_play(anim, "idle", 0)
  G.clip[i] = CLIP_IDLE
end

-- the clip for what the body does now, and its playback speed
local F24, F03, F008, F02 = f(2.4), f(0.3), f(0.08), f(0.2)
local function animate_player(i, on_floor, speed)
  local anim = G.anim[i]
  local want = not on_floor and CLIP_JUMP or speed > F24 and CLIP_RUN or speed > F03 and CLIP_WALK or CLIP_IDLE
  if want ~= G.clip[i] then
    cw.anim_player_play(anim, CLIP_NAMES[want], want == CLIP_JUMP and F008 or F02)
    G.clip[i] = want
  end
  local k = CLIP_SPEED[want] > 0 and f(speed / CLIP_SPEED[want]) or 1.0
  anim.speed_scale = k
end

local publish

-- the shell's Play: the world as authored, for n players
local function start(players)
  cw.scene_app_change_scene("main.cwscene", false)
  dress_models()
  apply_quality()
  G = new_game(players)
  S.G = G
  local lv = level()
  G.level = lv
  for i = 1, MAX_PLAYERS do
    local p, c = cw.node_get(lv, "Player" .. i), cw.node_get(lv, "Camera" .. i)
    if i > players then -- nobody plays these
      cw.node_free(p)
      cw.node_free(c)
    else
      G.player[i], G.camera[i] = p, c
      G.rig[i] = cw.node_get(p, "Rig")
      G.anim[i] = cw.node_get(G.rig[i], "Anim")
    end
  end
  for i = 0, LANTERNS - 1 do
    local l = cw.node_get(lv, "Lantern" .. (i + 1))
    G.tx[i + 1], G.ty[i + 1], G.tz[i + 1] = cw.node3d_position(l)
    cw.connect(l, "body_entered", function(lantern, body) lantern_found(lantern, i, body) end)
  end
  local goal = cw.node_get(lv, "Goal")
  G.tx[LANTERNS + 1], G.ty[LANTERNS + 1], G.tz[LANTERNS + 1] = cw.node3d_position(goal)
  cw.connect(goal, "body_entered", goal_entered)
  for _, hint in ipairs(cw.tree_group(cw.scene_app_tree(), "jump_hints")) do
    cw.connect(hint, "body_entered", hint_entered)
    cw.connect(hint, "body_exited", hint_exited)
  end
  local beacon = cw.node_get(lv, "Beacon")
  G.flame, G.light = cw.node_get(beacon, "Flame"), cw.node_get(beacon, "Light")
  G.cx, G.cy, G.cz = cw.node3d_position(G.player[1])
  for i = 1, players do dress_player(i) end
  cw.shell_split(G.camera) -- one view per player
  publish()
end

S.start = start

-- the debug fields the checks read
local cells
function publish()
  local c = cells
  cw.debug_set(c.ticks, G.ticks)
  cw.debug_set(c.players, G.players)
  cw.debug_set(c.lanterns, G.lanterns)
  cw.debug_set(c.done, G.done)
  cw.debug_set(c.finish_ticks, G.finish_ticks)
  cw.debug_set(c.respawns, G.respawns)
  cw.debug_set(c.hash, G.hash)
  cw.debug_set(c.goal, G.goal)
  for i = 0, MAX_PLAYERS * 2 - 1 do cw.debug_set(c.arrow, G.arrow[i + 1], i) end
  for i = 0, MAX_PLAYERS - 1 do cw.debug_set(c.jump, G.jump_cue[i + 1], i) end
end

function init()
  cw.project_load_input()
  local act = S.act
  act.left, act.right = cw.action_find("move_left"), cw.action_find("move_right")
  act.forward, act.back = cw.action_find("move_forward"), cw.action_find("move_back")
  act.jump = cw.action_find("jump")
  -- Graphics: Auto is the first choice (a saved choice wins): it steps the preset down, Very Low at the bottom,
  -- until the frame fits, and never lowers the resolution.
  cw.quality_auto(true, 0)
  cw.shell_init{
    title = "Lantern Trail",
    subtitle = "light the beacon",
    max_players = MAX_PLAYERS,
    game_save_size = 4, -- one 32-bit slot: the fastest trail, in ticks (0: never finished)
    game_save_version = 1,
    start = function(players) S.start(players) end, -- through S: a reload replaces start
    sound = function(s)
      play(s == cw.SHELL_SND_MOVE and S.snd.move or s == cw.SHELL_SND_BACK and S.snd.back or S.snd.select)
    end,
    screen_changed = function(_, to)
      local want = to == cw.SHELL_TITLE or to == cw.SHELL_PLAY
      local playing = S.music and cw.voice_is_playing(S.music)
      if want and not playing then
        music_desc.bus = cw.shell_music_bus()
        S.music = cw.audio_play(S.snd.music or 0, music_desc) -- before init made the sounds: the null sound, as in C
      end
      if not want and playing then cw.voice_stop(S.music, 0.3) end
    end,
  }
  act.accept = cw.action_find("ui_accept") -- the shell defines it
  S.scenery_lever = cw.quality_lever_add("Scenery", { "Sparse", "Full" }, { very_low = 0, low = 0, medium = 1, high = 1, ultra = 1 })
  cw.quality_on_change(function() apply_quality() end)
  local snd = S.snd
  snd.lantern = tone(660, 0.35, 1320, 0.35) -- sounds after the shell, which starts the mixer
  snd.beacon = tone(440, 1.2, 880, 0.35)
  snd.fall = tone(400, 0.4, 120, 0.3)
  snd.move = tone(660, 0.05, 660, 0.2)
  snd.select = tone(520, 0.12, 1040, 0.25)
  snd.back = tone(520, 0.12, 260, 0.25)
  snd.music = tone(110, 2.0, 110, 0.1) -- a drone: replace it with your music
  pcm = {}
  S.best = cw.shell_game_save_i32(0)
  S.cells = {
    ticks = cw.debug_field("game.ticks", "i32"), players = cw.debug_field("game.players", "i32"),
    lanterns = cw.debug_field("game.lanterns", "i32"), done = cw.debug_field("game.done", "i32"),
    finish_ticks = cw.debug_field("game.finish_ticks", "i32"), respawns = cw.debug_field("game.respawns", "i32"),
    hash = cw.debug_field("game.hash", "u32"), arrow = cw.debug_field("cue.arrow", "f32", MAX_PLAYERS * 2),
    jump = cw.debug_field("cue.jump", "i32", MAX_PLAYERS), goal = cw.debug_field("cue.goal", "i32"),
  }
  cells = S.cells
  S.fl_lantern, S.fl_beacon, S.fl_respawn = flash.new("lantern"), flash.new("beacon"), flash.new("respawn")
  if AUTOPILOT then cw.shell_start(1) end -- straight into play, no menus
end
cells = S.cells

-- one tick

local SPEED, ACCEL, GRAVITY, JUMP_SPEED = f(5.5), f(45), f(20), f(7.5)
local PI, TAU, QUARTER = f(3.14159), f(6.28318), f(0.25)
local CAM_UP, CAM_BACK, EASE, STEP = f(4.2), f(7), f(0.12), f(0.8)
local F001, F1000 = f(0.01), f(1000)

local function move_player(i, dt)
  local p = G.player[i]
  local vx, vy, vz = cw.node_get_prop(p, "velocity")
  local on_floor = cw.node_get_prop(p, "on_floor")
  -- where the player wants to go: the actions, or (autopilot) the player's own on-screen cues
  local sx, sz, jumping
  if AUTOPILOT then
    sx, sz = G.arrow[i * 2 - 1], -G.arrow[i * 2] -- screen up is forward, -z
    jumping = G.jump_cue[i] ~= 0
  else
    local act = S.act
    sx, sz = cw.input_axis(i - 1, act.left, act.right), cw.input_axis(i - 1, act.forward, act.back)
    jumping = cw.action_just_pressed(i - 1, act.jump)
  end
  local len = f(sqrt(f(f(sx * sx) + f(sz * sz))))
  if len > 1 then sx, sz = f(sx / len), f(sz / len) end -- a diagonal is no faster
  local k = f(ACCEL * dt)
  local d = f(f(sx * SPEED) - vx)
  vx = f(vx + (d < -k and -k or d > k and k or d))
  d = f(f(sz * SPEED) - vz)
  vz = f(vz + (d < -k and -k or d > k and k or d))
  -- forgiving jumps: a press a few ticks before landing still jumps (buffer), and so does one a few ticks after
  -- running off an edge (coyote time). A newcomer's late or early press should not cost a life.
  G.air[i] = on_floor and 0 or G.air[i] + 1
  G.buffered[i] = jumping and 8 or G.buffered[i] > 0 and G.buffered[i] - 1 or 0
  if G.buffered[i] ~= 0 and G.air[i] < 9 then
    vy = JUMP_SPEED
    G.buffered[i] = 0
    G.air[i] = 9
    play(S.snd.move)
  end
  vy = f(vy - f(GRAVITY * dt))
  cw.node_set_vec3(p, "velocity", vx, vy, vz)
  cw.character3d_move_and_slide(p, dt)
  local px, py, pz = cw.node3d_position(p)
  if py < -4 then -- into the chasm: back to the last lantern found
    px, py, pz = f(G.cx + f((i - 1) * STEP)), G.cy, G.cz
    cw.node3d_set_position(p, px, py, pz)
    cw.node_set_vec3(p, "velocity", 0, 0, 0)
    G.respawns = G.respawns + 1
    G.fade[i] = FADE_TICKS
    play(S.snd.fall)
  end
  if G.fade[i] ~= 0 then G.fade[i] = G.fade[i] - 1 end

  -- the body: face the way it moves; the clip follows what it does
  local hs = f(sqrt(f(f(vx * vx) + f(vz * vz))))
  if hs > F03 then
    local want = f(atan(-vx, -vz))
    local dd = f(want - G.facing[i])
    while dd > PI do dd = f(dd - TAU) end
    while dd < -PI do dd = f(dd + TAU) end
    G.facing[i] = f(G.facing[i] + f(dd * QUARTER))
  end
  cw.node_set_vec3(G.rig[i], "rotation", 0, G.facing[i], 0)
  animate_player(i, cw.node_get_prop(p, "on_floor") or G.air[i] < 6, hs)

  -- the camera follows from behind and above (eased, so it never jerks)
  local cam = G.camera[i]
  local cx, cy, cz = cw.node3d_position(cam)
  local wx, wy, wz = px, f(py + CAM_UP), f(pz + CAM_BACK)
  local e = (G.ticks == 0 or G.fade[i] == FADE_TICKS - 6) and 1.0 or EASE -- snaps while the view is dark
  cw.node3d_set_position(cam, f(cx + f(f(wx - cx) * e)), f(cy + f(f(wy - cy) * e)), f(cz + f(f(wz - cz) * e)))

  -- the cues this player's view shows: the arrow to the next goal, the jump prompt
  local goal = G.goal + 1
  local dx, dz = f(G.tx[goal] - px), f(G.tz[goal] - pz)
  local dist = f(sqrt(f(f(dx * dx) + f(dz * dz))))
  G.arrow[i * 2 - 1] = dist > F001 and f(dx / dist) or 0.0
  G.arrow[i * 2] = dist > F001 and f(-dz / dist) or 0.0
  G.jump_cue[i] = G.in_hint[i] > 0 and 1 or 0

  -- positions and progress folded every tick: GL and WebGPU must agree (FNV-1a over four 32-bit integers)
  local h = G.hash
  for j = 1, 4 do
    local q = j == 1 and px or j == 2 and py or j == 3 and pz or nil
    if q then
      q = f(q * F1000)
      q = (q >= 0 and floor(q) or -floor(-q)) & 0xffffffff
    else
      q = G.lanterns
    end
    h = ((h ~ (q & 0xff)) * 16777619) & 0xffffffff
    h = ((h ~ ((q >> 8) & 0xff)) * 16777619) & 0xffffffff
    h = ((h ~ ((q >> 16) & 0xff)) * 16777619) & 0xffffffff
    h = ((h ~ ((q >> 24) & 0xff)) * 16777619) & 0xffffffff
  end
  G.hash = h
end

function fixed_update(dt)
  if not cw.shell_update() then return end -- a menu is up: the world holds still
  if G.done ~= 0 then -- the trail is finished: accept plays it again
    if AUTOPILOT and G.ticks - G.finish_ticks > 240 then -- the autopilot goes round again
      start(G.players)
      return
    end
    for i = 1, G.players do
      if cw.action_just_pressed(i - 1, S.act.accept) and G.ticks - G.finish_ticks > 60 then
        start(G.players)
        return
      end
    end
  end
  local fdt = f(dt)
  if G.done == 0 then
    for i = 1, G.players do move_player(i, fdt) end
  end
  -- the found lantern's burst: its light drawn through the flash meter
  local b = flash.feed(S.fl_lantern, burst_value())
  if G.burst_node then
    G.burst_glow.energy = 18 * b
    cw.node_set_color(G.burst_glass, "emissive", 3.2 * 3 * b, 1.7 * 3 * b, 0.55 * 3 * b, 1)
    G.burst = G.burst - 1
    if G.burst <= 0 then
      cw.node_free(G.burst_node)
      G.burst_node = nil
    end
  end
  local dark = 0
  for i = 1, G.players do dark = max(dark, fade_value(i)) end
  G.fade_drawn = flash.feed(S.fl_respawn, dark)
  -- the beacon's flame swells over a second once every lantern is found (a swell, never a flash)
  if G.lanterns == LANTERNS and G.beacon < 1 then G.beacon = min(1, G.beacon + fdt) end
  local k = flash.feed(S.fl_beacon, G.beacon * G.beacon * (3 - 2 * G.beacon))
  if k > 0 or S.fl_beacon.strobe ~= 0 then
    cw.node_set_color(G.flame, "emissive", 6.0 * k, 2.0 * k, 0.35 * k, 1)
    G.light.energy = 40 * k
  end
  if ALLOC_CONTROL then
    local junk = {}
    for i = 1, 4000 do junk[i] = { x = i, y = i, z = i } end
  end
  G.ticks = G.ticks + 1
  publish()
end

-- the HUD in each player's view, then the shell's menus

local st, st_small, st_big, st_plain = { size = 0, outline_width = 0 }, { size = 0, outline_width = 0 }, { size = 0 }, { size = 0 }

-- text centred on x (cw.r2d_text draws from its left edge)
local function text_centered(font, s, x, y, style)
  local w = cw.font_measure(font, s, style)
  cw.r2d_text(font, s, x - w * 0.5, y, style)
end

-- HUD lines are rebuilt only when their numbers change
local lanterns_text, lanterns_n = "", -1
local arrow_pts = { 0, 0, 0, 0, 0, 0, 0, 0 }
local time_text, time_t, time_b = "", -1, -1

local function hud(i, font, size)
  local rx, ry, rw, rh = cw.shell_player_rect(i - 1)
  st.size, st.outline_width = size, size * 0.08
  if G.lanterns ~= lanterns_n then
    lanterns_n = G.lanterns
    lanterns_text = string.format("Lanterns %d / %d", G.lanterns, LANTERNS)
  end
  cw.r2d_text(font, lanterns_text, rx + size * 0.7, ry + size * 0.5, st)
  if G.done == 0 then
    -- the arrow to the next goal, top centre
    local cx, cy = rx + rw * 0.5, ry + size * 1.6
    local ax, ay, L = G.arrow[i * 2 - 1], -G.arrow[i * 2], size * 1.1 -- canvas y grows down
    cw.r2d_circle(cx, cy, L * 1.25, 32, 0, 0, 0, 0.45)
    local p = arrow_pts -- one table, filled in place: no garbage
    p[1], p[2] = cx + ax * L, cy + ay * L
    p[3], p[4] = cx - ay * L * 0.55 - ax * L * 0.5, cy + ax * L * 0.55 - ay * L * 0.5
    p[5], p[6] = cx, cy
    p[7], p[8] = cx + ay * L * 0.55 - ax * L * 0.5, cy - ax * L * 0.55 - ay * L * 0.5
    cw.r2d_polygon(p, 1, 0.78, 0.35, 1)
    st_small.size, st_small.outline_width = size * 0.85, size * 0.07
    text_centered(font, G.goal < LANTERNS and "find the lantern" or "light the beacon", cx, cy + L * 1.4, st_small)
    if G.jump_cue[i] ~= 0 then cw.prompt_text(font, "{jump} jump", i - 1, rx + rw * 0.5, ry + rh * 0.62, size * 1.1, 0, 0, 0, 0, cw.ALIGN_CENTER) end
    if G.ticks < 60 * 12 then -- the controls, for the first seconds
      cw.prompt_text(font, "{move_left|move_right|move_forward|move_back} move    {jump} jump", i - 1, rx + rw * 0.5, ry + rh - size * 2.0, size, 0, 0, 0, 0, cw.ALIGN_CENTER)
    end
  else
    local px, py, pw, ph = rx + rw * 0.5 - size * 9, ry + rh * 0.58, size * 18, size * 6.2
    cw.r2d_round_rect(px, py, pw, ph, size * 0.5, 8, 0, 0, 0, 0.6)
    st_big.size = size * 1.6
    text_centered(font, "The beacon is lit!", px + pw * 0.5, py + size * 0.7, st_big)
    local t, b = G.finish_ticks, S.best
    if t ~= time_t or b ~= time_b then
      time_t, time_b = t, b
      time_text = string.format("time %d:%02d   best %d:%02d", t // 3600, t // 60 % 60, b // 3600, b // 60 % 60)
    end
    st_plain.size = size
    text_centered(font, time_text, px + pw * 0.5, py + size * 2.8, st_plain)
    cw.prompt_text(font, "{ui_accept} play again", i - 1, px + pw * 0.5, py + size * 4.4, size, 0, 0, 0, 0, cw.ALIGN_CENTER)
  end
  if G.fade[i] ~= 0 or S.fl_respawn.strobe ~= 0 then -- the dip to dark after a fall, as its flash meter passed it
    cw.r2d_rect(rx, ry, rw, rh, 0, 0, 0, G.fade_drawn)
  end
end

function render()
  local shown = cw.shell_hud_shown()
  cw.quality_auto_measure(shown) -- Auto times play only, not the menus
  if shown then -- not under the pause menu or settings
    cw.r2d_begin()
    local _, h = cw.r2d_canvas_size()
    local size = h * 0.036 -- body text: over the 2.4% floor (cartwheel/render2d.h)
    local font = cw.ui_font_sans()
    for i = 1, G.players do hud(i, font, size) end
    cw.r2d_end()
  end
  cw.shell_draw()
end
