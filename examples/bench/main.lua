-- The binding benchmarks, in Lua. c/bench.c is the same in C.
--
-- Debug requests:
--   bench <name> <iterations>   time a loop now; the reply is {"name", "n", "ns"} (nanoseconds an iteration)
--       empty      the loop alone
--       nop        cw.nop(): into C and back, nothing else
--       pos_get    cw.node3d_position(n)
--       pos_set    cw.node3d_set_position(n, x, y, z)
--       prop_get   cw.node_get_prop(n, "position")
--       prop_set   cw.node_set_vec3(n, "position", x, y, z)
--       sugar_get  n.visible
--       sugar_set  n.visible = true
--       node_get   cw.node_get(level, "N1")
--       struct     cw.hex_to_point(layout, q, r): a struct argument as a table (three fields, two of them vectors)
--       struct_out cw.font_measure(font, text, style): a style table in, a struct of six numbers out
--       math       a numeric loop with no calls (what the JIT is for)
--   bench_all <iterations> <rounds>   every loop above, each the best of 5 x rounds timings, in one reply:
--       {"nop": ns, "pos_get": ns, ...} (the numeric and empty loops run ten times the iterations)
--   mode <name> <n>             what every tick does from now on
--       idle
--       callbacks  n nodes, a Lua function called for each: read its position, move it, write it back
--       alloc      n new tables a tick (garbage: what a game must not do)
-- Debug fields: bench.us_total (time inside the mode's work, microseconds), bench.ticks, bench.n.
local cw = cw
local sin = math.sin
local level, node
local nodes, fns, phase = {}, {}, {}
local mode, count = "idle", 0
local us_total, ticks = 0.0, 0
local f_us, f_ticks, f_n
-- tables kept and reused, as a game keeps its styles and descs
local layout = { orientation = 0, size = { x = 0.5, y = 0.5 }, origin = { x = 1, y = 2 } }
local style = { size = 24, outline_width = 2, wrap_width = 0, align = 0, color = { r = 1, g = 1, b = 1, a = 1 } }

local function make_nodes(n)
  for i = #nodes + 1, n do
    local nd = cw.node_new("Node3D", "N" .. i)
    cw.node_add_child(level, nd)
    cw.node3d_set_position(nd, i % 40, 0, -(i // 40))
    nodes[i] = nd
    phase[i] = i * 0.1
    -- a function per node, as a game with a behaviour per object has
    fns[i] = function(self, dt, k)
      local x, y, z = cw.node3d_position(self)
      phase[k] = phase[k] + dt
      cw.node3d_set_position(self, x, sin(phase[k]) * 0.5, z)
    end
  end
end

local benches = {
  empty = function(n) for _ = 1, n do end end,
  nop = function(n) local nop = cw.nop for _ = 1, n do nop() end end,
  pos_get = function(n) local g = cw.node3d_position local nd = node for _ = 1, n do g(nd) end end,
  pos_set = function(n) local s = cw.node3d_set_position local nd = node for i = 1, n do s(nd, 1.0, 2.0, 3.0) end end,
  prop_get = function(n) local g = cw.node_get_prop local nd = node for _ = 1, n do g(nd, "position") end end,
  prop_set = function(n) local s = cw.node_set_vec3 local nd = node for _ = 1, n do s(nd, "position", 1.0, 2.0, 3.0) end end,
  sugar_get = function(n) local nd = node local v for _ = 1, n do v = nd.visible end return v end,
  sugar_set = function(n) local nd = node for _ = 1, n do nd.visible = true end end,
  node_get = function(n) local g = cw.node_get local lv = level for _ = 1, n do g(lv, "N1") end end,
  struct = function(n) local f = cw.hex_to_point local lay = layout local x for _ = 1, n do x = f(lay, 3, 4) end return x end,
  struct_out = function(n) local f = cw.font_measure local st, font = style, cw.ui_font_sans() local w for _ = 1, n do w = f(font, "", st) end return w end,
  math = function(n)
    local x, y = 0.0, 0.0
    for i = 1, n do
      x = x + (i % 7) * 0.5 - y * 0.001
      y = y + x * 0.25
      if y > 1000.0 then y = y - 1000.0 end
    end
    return x + y
  end,
}

local ORDER = { "empty", "nop", "pos_get", "pos_set", "prop_get", "prop_set", "sugar_get", "sugar_set", "node_get", "struct", "struct_out", "math" }

-- luabench_self packs selfrun.lua: with no debug channel to ask (a player that reports no state), the benches run
-- by themselves at tick 120 and the results go to the log as one line: BENCH {...}
local SELFRUN = pcall(require, "selfrun")
local function time_best(fn, n)
  fn(1000) -- once, so a compile is not in the time
  local best = math.huge
  for _ = 1, 5 do
    local t0 = cw.clock()
    fn(n)
    local t = cw.clock() - t0
    if t < best then best = t end
  end
  return best * 1e9 / n
end
local function selfrun()
  make_nodes(1000)
  benches.callbacks = function(n) -- n rounds of the 1000 per-node functions (ns a round)
    for _ = 1, n do
      for i = 1, 1000 do fns[i](nodes[i], 1 / 60, i) end
    end
  end
  local out = {}
  for _, name in ipairs{ "empty", "nop", "pos_get", "pos_set", "prop_get", "prop_set", "sugar_get", "sugar_set", "node_get", "struct", "struct_out", "math", "callbacks" } do
    local n = name == "callbacks" and 200 or (name == "math" or name == "empty") and 2000000 or 200000
    out[#out + 1] = string.format('"%s":%.2f', name, time_best(benches[name], n))
  end
  local js = cw.jit and cw.jit.stats() or {}
  out[#out + 1] = string.format('"jit_compiled":%d,"jit_specialized":%d,"jit_failed":%d', js.compiled or 0, js.specialized or 0, js.failed or 0)
  cw.info("BENCH {" .. table.concat(out, ",") .. "}")
end

function init()
  level = cw.node_get(cw.tree_root(cw.scene_app_tree()), "Level")
  make_nodes(1)
  node = nodes[1]
  f_us, f_ticks, f_n = cw.debug_field("bench.us_total", "f64"), cw.debug_field("bench.ticks", "u32"), cw.debug_field("bench.n", "i32")
  cw.debug_command("bench", "bench <name> <iterations>: time a loop; ns an iteration", function(name, n)
    local fn = benches[name]
    n = tonumber(n) or 100000
    if not fn then return nil, "no such bench" end
    fn(1000) -- once, so a compile is not in the time
    local best = math.huge
    for _ = 1, 5 do
      local t0 = cw.clock()
      fn(n)
      local t = cw.clock() - t0
      if t < best then best = t end
    end
    return string.format('{"name":"%s","n":%d,"ns":%.2f}', name, n, best * 1e9 / n)
  end)
  cw.debug_command("bench_all", "bench_all <iterations> <rounds>: every loop, the best of 5 x rounds; ns an iteration each", function(n, rounds)
    n, rounds = tonumber(n) or 100000, tonumber(rounds) or 3
    local out = {}
    for _, name in ipairs(ORDER) do
      local fn, k = benches[name], (name == "math" or name == "empty") and n * 10 or n
      fn(1000)
      local best = math.huge
      for _ = 1, 5 * rounds do
        local t0 = cw.clock()
        fn(k)
        local t = cw.clock() - t0
        if t < best then best = t end
      end
      out[#out + 1] = string.format('"%s":%.3f', name, best * 1e9 / k)
    end
    return "{" .. table.concat(out, ",") .. "}"
  end)
  cw.debug_command("mode", "mode <idle|callbacks|alloc> <n>: what every tick does", function(name, n)
    mode, count = name, math.tointeger(tonumber(n) or 0) or 0
    if mode == "callbacks" then make_nodes(count) end
    us_total, ticks = 0.0, 0
    cw.debug_set(f_n, count)
    return string.format('{"mode":"%s","n":%d}', mode, count)
  end)
end

function fixed_update(dt)
  if SELFRUN and ticks == 120 then selfrun() end
  local t0 = cw.clock()
  if mode == "callbacks" then
    for i = 1, count do fns[i](nodes[i], dt, i) end
  elseif mode == "alloc" then
    local junk = {}
    for i = 1, count do junk[i] = { x = i, y = i, z = i } end
  end
  us_total = us_total + (cw.clock() - t0) * 1e6
  ticks = ticks + 1
  cw.debug_set(f_us, us_total)
  cw.debug_set(f_ticks, ticks)
end
