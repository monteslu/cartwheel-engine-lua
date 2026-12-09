-- A starting point: push a block around and collect three gems. Change anything; with the dev loop running
-- (cartwheel-lua run ., or node scripts/cwl.mjs dev . on romdev) a save shows in the running game, where it was.
--
--   init()            once, when the engine is up
--   fixed_update(dt)  one tick of the game, 60 a second: all game logic goes here
--   render()          one drawn frame: the HUD
--
-- Three habits worth keeping:
--   * Keep state in `persist` (and in nodes): a save of this file runs it again from the top, and only
--     `persist` and the nodes are still there afterwards.
--   * Make no garbage in a tick: look nodes up once, keep tables and reuse them, build a string only when
--     its number changes. Vectors come and go as plain numbers (x, y, z), not tables.
--   * Every screen must be playable on a pad alone, and prompts name actions ("{ui_accept}"), never keys.
local cw = cw
local sqrt, min, max = math.sqrt, math.min, math.max

local GEMS, SPEED, HALF_W, HALF_D = 3, 5, 5.4, 3.9

local G = persist.game
if not G then
  G = { x = 0, z = 2.5, found = 0, taken = { false, false, false }, act = {}, fields = {} }
  persist.game = G
end
local act, fields = G.act, G.fields
local N = nil -- nodes: looked up on the first tick, and again after a reload
local hud = { found = -1, text = "" }
local style = { size = 0, outline_width = 2, wrap_width = 0, align = 0, color = { r = 1, g = 1, b = 1, a = 1 } }

local function find_nodes()
  local main = cw.node_get(cw.tree_root(cw.scene_app_tree()), "Main")
  N = { player = cw.node_get(main, "Player"), gem = {}, gx = {}, gz = {} }
  for i = 1, GEMS do
    N.gem[i] = cw.node_get(main, "Gem" .. i)
    local x, _, z = cw.node3d_position(N.gem[i])
    N.gx[i], N.gz[i] = x, z
    N.gem[i].visible = not G.taken[i]
  end
end

function init()
  cw.project_load_input() -- the input map of project.cwproj
  act.left, act.right = cw.action_find("move_left"), cw.action_find("move_right")
  act.forward, act.back = cw.action_find("move_forward"), cw.action_find("move_back")
  act.accept = cw.action_find("ui_accept")
  -- what the checks read (tests/check.mjs): the same numbers the HUD and the world show
  fields.found, fields.x = cw.debug_field("game.found", "i32"), cw.debug_field("game.x_cm", "i32")
end

function fixed_update(dt)
  if not N then find_nodes() end
  if G.found == GEMS and cw.action_just_pressed(0, act.accept) then -- play again
    G.x, G.z, G.found = 0, 2.5, 0
    for i = 1, GEMS do G.taken[i] = false; N.gem[i].visible = true end
  end
  local sx, sz = cw.input_axis(0, act.left, act.right), cw.input_axis(0, act.forward, act.back)
  local len = sqrt(sx * sx + sz * sz)
  if len > 1 then sx, sz = sx / len, sz / len end -- a diagonal is no faster
  G.x = max(-HALF_W, min(HALF_W, G.x + sx * SPEED * dt))
  G.z = max(-HALF_D, min(HALF_D, G.z + sz * SPEED * dt))
  cw.node3d_set_position(N.player, G.x, 0.5, G.z)
  for i = 1, GEMS do
    if not G.taken[i] then
      local dx, dz = N.gx[i] - G.x, N.gz[i] - G.z
      if dx * dx + dz * dz < 0.8 then
        G.taken[i], G.found = true, G.found + 1
        N.gem[i].visible = false
        cw.input_rumble(0, 0.2, 0.4, 120) -- felt in the pad
      end
    end
  end
  cw.debug_set(fields.found, G.found)
  cw.debug_set(fields.x, math.floor(G.x * 100 + 0.5))
end

function render()
  cw.r2d_begin()
  local w, h = cw.r2d_canvas_size()
  local font = cw.ui_font_sans()
  local size = h * 0.04
  style.size = size
  if hud.found ~= G.found then
    hud.found, hud.text = G.found, "Gems " .. G.found .. " / " .. GEMS
  end
  cw.r2d_text(font, hud.text, size * 0.7, size * 0.5, style)
  if G.found < GEMS then
    cw.prompt_text(font, "{move_left|move_right|move_forward|move_back} move", 0, w * 0.5, h - size * 2, size, 0, 0, 0, 0, cw.ALIGN_CENTER)
  else
    cw.prompt_text(font, "All found!    {ui_accept} play again", 0, w * 0.5, h - size * 2, size, 0, 0, 0, 0, cw.ALIGN_CENTER)
  end
  cw.r2d_end()
end
