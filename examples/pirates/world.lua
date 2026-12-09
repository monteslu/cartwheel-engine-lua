-- stub (the view agent replaces it): bare nodes, enough for the simulation to run
local cw = cw
local st = require "state"
local G, E = st.G, st.eruption
local sim = require "sim"
local M = {}
function M.build_map()
  if G.environment then cw.node_free(G.environment) end
  G.environment = cw.node_new("Node3D", "Environment"); cw.node_add_child(G.world, G.environment)
  sim.prepare_ports(); sim.navigation_init()
  for i = 0, st.ROCKFALLS - 1 do
    local n = cw.node_new("Node3D", "VolcanicRock"); cw.node_add_child(G.environment, n); E.rocks[i] = n
  end
end
function M.setup()
  G.world = cw.node_get(cw.tree_root(cw.scene_app_tree()), "Root")
  G.water = cw.node_get(G.world, "Water")
  G.camera = cw.node_get(G.world, "Camera")
  cw.node3d_look_at(G.camera, 0, 0, 2, 0, 1, 0)
  M.build_map()
  local function bare(name) local n = cw.node_new("Node3D", name); cw.node_add_child(G.world, n); return n end
  for i = 0, st.SHIPS - 1 do
    local s = G.ships[i]
    s.root = bare("Ship"); s.sail_b = bare("a"); s.flag = bare("b"); s.gun_left = bare("c"); s.gun_right = bare("d"); s.hull_upgrade = bare("e")
  end
  for i = 0, st.GOODS - 1 do sim.position_good(i); G.goods[i].node = bare("Cargo") end
  for i = 0, st.SHOTS - 1 do G.shots[i].node = bare("Cannonball") end
end
function M.apply_graphics() end
function M.sync_visuals() end
return M
