-- Glow Yard: carry a wisp of light around a dark yard and wake its five statues.
--
-- A whole game in one Lua file and one scene file, with no models, textures or compile step. The scene
-- (main.cwscene) is built-in shapes with different surfaces (metal, lacquer, velvet, pearl, a toon-shaded
-- block, a glass pane) under a spot light; this file adds the wisp (a point light made here, in code) and
-- wakes a statue's own lamp when the wisp has rested beside it.
--
--   init()            once: the input map, the debug fields
--   fixed_update(dt)  one tick, 60 a second: the wisp moves, statues wake, lamps swell
--   render()          the HUD
--
-- Rules it keeps, as a game should:
--   * State lives in persist.yard and in nodes, so saving this file while the game runs (the dev loop)
--     keeps the game where it was.
--   * A tick makes no garbage: nodes are found once, text is rebuilt only when its number changes.
--   * Light swells and settles over a second; nothing flashes, and nothing shakes (a wake is felt in the pad).
local cw = cw
local sqrt, min, max, sin, floor = math.sqrt, math.min, math.max, math.sin, math.floor
local AUTOPILOT = pcall(require, "autopilot") -- glowyard_auto packs autopilot.lua: the wisp steers itself

local STATUES = 5
local SPEED, REACH, REST_TICKS, SWELL_TICKS = 4.2, 1.9, 40, 70
local LAMP_ENERGY, HALF_W, HALF_D = 9, 7.2, 4.8

local Y = persist.yard
if not Y then
  Y = {
    ticks = 0, awake = 0, done = 0, x = 0, z = 3.4, finale = 0,
    rest = { 0, 0, 0, 0, 0 }, glow = { 0, 0, 0, 0, 0 }, woke = { false, false, false, false, false },
    act = {}, fields = {}, -- the input actions and debug fields init() made: a reload does not run init again
  }
  persist.yard = Y
end
local N = {} -- nodes: this file's own, so a reload finds them again
local act, fields = Y.act, Y.fields
local hud = { awake = -1, text = "" }
local style = { size = 0, outline_width = 2, wrap_width = 0, align = 0, color = { r = 1, g = 1, b = 1, a = 1 } }
local panel_title = { size = 0, outline_width = 0, wrap_width = 0, align = 0, color = { r = 1, g = 0.84, b = 0.4, a = 1 } }

local function find_nodes()
  local yard = cw.node_get(cw.tree_root(cw.scene_app_tree()), "Yard")
  N.yard, N.moon = yard, cw.node_get(yard, "Moon")
  N.statue, N.lamp, N.sx, N.sz = {}, {}, {}, {}
  for i = 1, STATUES do
    N.statue[i], N.lamp[i] = cw.node_get(yard, "Statue" .. i), cw.node_get(yard, "Lamp" .. i)
    local x, _, z = cw.node3d_position(N.statue[i])
    N.sx[i], N.sz[i] = x, z
  end
  -- the wisp: a point light and a small glowing ball, made in code (once: a reload finds them again)
  N.wisp = cw.node_get(yard, "Wisp")
  if not N.wisp then
    local wisp = cw.node_new("OmniLight3D", "Wisp")
    cw.node_set_color(wisp, "color", 1, 0.86, 0.55, 1)
    wisp.energy, wisp.range = 7, 6
    cw.node_add_child(yard, wisp)
    local ball = cw.node_new("MeshInstance3D", "Ball")
    ball.primitive = "SPHERE"
    cw.node_set_vec3(ball, "size", 0.32, 0.32, 0.32)
    cw.node_set_color(ball, "color", 1, 0.8, 0.45, 1)
    cw.node_set_color(ball, "emissive", 3, 2.2, 1, 1)
    cw.node_add_child(wisp, ball)
    N.wisp = wisp
  end
end

local function restart()
  Y.ticks, Y.awake, Y.done, Y.x, Y.z, Y.finale = 0, 0, 0, 0, 3.4, 0
  for i = 1, STATUES do Y.rest[i], Y.glow[i], Y.woke[i] = 0, 0, false end
end

function init()
  cw.project_load_input()
  act.left, act.right = cw.action_find("move_left"), cw.action_find("move_right")
  act.forward, act.back = cw.action_find("move_forward"), cw.action_find("move_back")
  act.accept = cw.action_find("ui_accept")
  fields.ticks, fields.awake = cw.debug_field("glow.ticks", "i32"), cw.debug_field("glow.awake", "i32")
  fields.done, fields.hash = cw.debug_field("glow.done", "i32"), cw.debug_field("glow.hash", "u32")
  fields.target = cw.debug_field("cue.target", "i32")
end

-- the nearest statue still asleep (the HUD's hint points at it, and the autopilot goes there)
local function next_statue()
  local best, bd = 0, 1e9
  for i = 1, STATUES do
    if not Y.woke[i] then
      local dx, dz = N.sx[i] - Y.x, N.sz[i] - Y.z
      local d = dx * dx + dz * dz
      if d < bd then best, bd = i, d end
    end
  end
  return best
end

local function ease(t) return t * t * (3 - 2 * t) end -- a smooth swell: no step, no flash

function fixed_update(dt)
  if not N.yard then find_nodes() end
  if Y.done ~= 0 and cw.action_just_pressed(0, act.accept) then restart() end
  Y.ticks = Y.ticks + 1
  local target = next_statue()
  -- the wisp: the stick or the d-pad, or (autopilot) straight at the next statue
  local sx, sz = 0, 0
  if AUTOPILOT then
    if target ~= 0 then
      local dx, dz = N.sx[target] - Y.x, N.sz[target] + 1.2 - Y.z
      local d = sqrt(dx * dx + dz * dz)
      if d > 0.15 then sx, sz = dx / d, dz / d end
    end
  else
    sx, sz = cw.input_axis(0, act.left, act.right), cw.input_axis(0, act.forward, act.back)
    local len = sqrt(sx * sx + sz * sz)
    if len > 1 then sx, sz = sx / len, sz / len end -- a diagonal is no faster
  end
  Y.x = max(-HALF_W, min(HALF_W, Y.x + sx * SPEED * dt))
  Y.z = max(-HALF_D, min(HALF_D, Y.z + sz * SPEED * dt))
  cw.node3d_set_position(N.wisp, Y.x, 0.9 + 0.08 * sin(Y.ticks * 0.05), Y.z)
  -- a statue wakes once the wisp has rested beside it; its lamp then swells over a second
  for i = 1, STATUES do
    if not Y.woke[i] then
      local dx, dz = N.sx[i] - Y.x, N.sz[i] - Y.z
      if dx * dx + dz * dz < REACH * REACH then
        Y.rest[i] = Y.rest[i] + 1
        if Y.rest[i] >= REST_TICKS then
          Y.woke[i] = true
          Y.awake = Y.awake + 1
          cw.input_rumble(0, 0.2, 0.4, 160) -- felt in the pad; the picture never shakes
          if Y.awake == STATUES then Y.done = 1 end
        end
      else
        Y.rest[i] = 0
      end
    elseif Y.glow[i] < SWELL_TICKS then
      Y.glow[i] = Y.glow[i] + 1
    end
    N.lamp[i].energy = LAMP_ENERGY * ease(Y.glow[i] / SWELL_TICKS)
  end
  -- every statue awake: the moonlight opens over the whole yard, as slowly
  if Y.done ~= 0 and Y.finale < 180 then Y.finale = Y.finale + 1 end
  local open = ease(Y.finale / 180)
  N.moon.angle = 0.5 + 0.35 * open
  N.moon.energy = 40 + 50 * open
  -- what the checks read: the state folded into one number
  local h = (Y.awake * 2654435761 + floor(Y.x * 1000) * 40503 + floor(Y.z * 1000) * 9973 + Y.ticks) % 4294967296
  cw.debug_set(fields.ticks, Y.ticks)
  cw.debug_set(fields.awake, Y.awake)
  cw.debug_set(fields.done, Y.done)
  cw.debug_set(fields.hash, h)
  cw.debug_set(fields.target, target)
end

local function centred(font, s, x, y, st)
  local w = cw.font_measure(font, s, st)
  cw.r2d_text(font, s, x - w * 0.5, y, st)
end

function render()
  cw.r2d_begin()
  local w, h = cw.r2d_canvas_size()
  local font = cw.ui_font_sans()
  local size = h * 0.04
  style.size = size
  if hud.awake ~= Y.awake then
    hud.awake, hud.text = Y.awake, "Statues " .. Y.awake .. " / " .. STATUES
  end
  cw.r2d_text(font, hud.text, size * 0.7, size * 0.5, style)
  if Y.done == 0 then
    cw.prompt_text(font, "{move_left|move_right|move_forward|move_back} move the wisp    rest beside a statue to wake it", 0,
      w * 0.5, h - size * 2.0, size, 0, 0, 0, 0, cw.ALIGN_CENTER)
  else
    local pw, ph = size * 16, size * 5
    local px, py = (w - pw) * 0.5, h - ph - size * 1.2 -- low on the screen: the statues stay in view
    cw.r2d_round_rect(px, py, pw, ph, size * 0.5, 8, 0, 0, 0, 0.6)
    panel_title.size = size * 1.3
    centred(font, "The yard is awake", w * 0.5, py + size * 0.8, panel_title)
    cw.prompt_text(font, "{ui_accept} play again", 0, w * 0.5, py + size * 3.2, size, 0, 0, 0, 0, cw.ALIGN_CENTER)
  end
  cw.r2d_end()
end
