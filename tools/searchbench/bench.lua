-- What a call from the engine's game-tree search into Tramontane's Lua rules costs, piece by piece, beside the C
-- rules under the same search (tools/searchbench.mjs runs this; tools/searchbench/main.c says what `sb` and `old` are).
--
--   node tools/searchbench.mjs [tools/searchbench/bench.lua] [quick] [rulectl] [json]
--     plain     the search given the rules' plain table (moves in the rules' order, a priority function) where the
--               full run gives it the game's `search` table when it has one (moves already in priority order)
--     quick     the Normal level's search (30,000 positions) where the full run uses Hard's 1,500,000
--     rulectl   a control: the Lua rules give each fleet the other's value of a position, which the C rules do not:
--               the comparison with C must fail
--     json      one JSON line at the end (tests read it)
--     game=/repo/<dir>/   the rules of another directory (rules.lua and boardkit/ of an earlier commit, to compare)
-- Every search here is checked against the C rules' search of the same position: the same move after the same number
-- of positions and steps, or the run fails.
local args = {}
for i = 1, #arg do
  local k, v = arg[i]:match("^(%w+)=(.*)$")
  if k then args[k] = v else args[arg[i]] = true end
end
local GAME = args.game or "/repo/examples/tramontane/" -- game=<dir>/: another copy of the rules (an earlier commit's, to compare)
local loaded = {}
function require(name)
  if loaded[name] ~= nil then return loaded[name] end
  if name == "tests.fixtures.rule_control" then error("no rule control") end
  local f = assert(loadfile(GAME .. name:gsub("%.", "/") .. ".lua"))
  local v = f(name)
  loaded[name] = v == nil and true or v
  return loaded[name]
end
local R = require "rules"
if args.rulectl then
  local evaluate = R.game.evaluate
  local function changed(s, sc)
    evaluate(s, sc)
    sc[1], sc[2] = sc[2], sc[1]
  end
  R.game.evaluate = changed
  if R.game.search then R.game.search.evaluate = changed end
end
local clock, jit = sb.clock, sb.jit
local fmt = string.format
local out = {}
local function say(...) print(fmt(...)) end

-- the rules glue as it was before player/search.c took states as tables: a block's address looked up in a table, the
-- results written with cw.poke (boardkit/bk_game.lua's search_game at 8ea1617)
local function old_search_game(g)
  local poke = cw.poke
  local mirror, pool, root = {}, {}, nil
  local mv, wt, sc = {}, {}, {}
  for i = 1, g.players do sc[i] = 0 end
  local moves, apply, undo, turn, terminal, evaluate, hash, priority, outcomes, copy =
    g.moves, g.apply, g.undo, g.turn, g.terminal, g.evaluate, g.hash, g.priority, g.outcomes, g.copy
  local players = g.players
  local sg = {
    players = players, state_size = 8,
    copy = function(dst, src)
      local d = mirror[dst]
      if not d then
        local k = #pool
        if k > 0 then d, pool[k] = pool[k], nil else d = g.new_state() end
        mirror[dst] = d
      end
      copy(d, mirror[src] or root)
    end,
    moves = function(p, o, cap)
      local n = moves(mirror[p] or root, mv)
      poke(o, "i64", 0, mv, n)
      return n
    end,
    apply = function(p, m) apply(mirror[p] or root, m) end,
    turn = function(p) return turn(mirror[p] or root) end,
    terminal = function(p) return terminal(mirror[p] or root) end,
    evaluate = function(p, score)
      evaluate(mirror[p] or root, sc)
      poke(score, "f32", 0, sc, players)
    end,
    hash = function(p) return hash(mirror[p] or root) end,
    undo = function(p, m) undo(mirror[p] or root, m) end,
    priority = function(p, m) return priority(mirror[p] or root, m) end,
    outcomes = function(p, o, weight, cap)
      local n = outcomes(mirror[p] or root, mv, wt)
      poke(o, "i64", 0, mv, n)
      poke(weight, "u32", 0, wt, n)
      return n
    end,
  }
  return sg, function(state) root = state end
end

-- positions: a fixed deal, then moves picked from the legal ones by a fixed sequence
local CARDS = { 3, 7, 1, 12, 5 }
local function position(plies)
  local s = R.new_state()
  R.init_dealt(s, CARDS[1], CARDS[2], CARDS[3], CARDS[4], CARDS[5])
  local played, mv, x = {}, {}, 12345
  for _ = 1, plies do
    local n = R.moves(s, mv)
    if n == 0 then break end
    x = (x * 1103515245 + 12345) & 0x7fffffff
    local m = mv[(x >> 8) % n + 1]
    R.apply(s, m)
    if R.terminal(s) then R.undo(s, m) break end
    played[#played + 1] = m
  end
  local c = sb.c_new(CARDS, played)
  if sb.c_key(c) ~= s.key then error(fmt("the C and Lua rules disagree on the position after %d plies", #played)) end
  return s, c
end
local PLIES = { 3, 6, 10, 15 }

local function median(t)
  local s = {}
  for i = 1, #t do s[i] = t[i] end
  table.sort(s)
  return s[(#s + 1) // 2]
end
local function best(f, rounds)
  local b = math.huge
  for _ = 1, rounds or 5 do
    local t = f()
    if t < b then b = t end
  end
  return b
end

-- 1. a call from C into Lua and back, nothing else
do
  local function nothing(s, m) end
  local N = args.quick and 200000 or 2000000
  for _ = 1, 3 do sb.calls(nothing, 2000, "direct") end
  out.call = {}
  say("a call from C into a Lua function that does nothing (ns):")
  for _, how in ipairs{ "old", "pcall", "call", "direct" } do
    local ns = best(function() return sb.calls(nothing, N, how) end) / N * 1e9
    out.call[how] = ns
    say("  %-7s %6.1f", how, ns)
  end
end

-- 2. each rule by itself, in Lua (called from Lua) and in C (called through the game's function pointers)
local g = R.game
do
  local N = args.quick and 20000 or 200000
  local mv, sc = {}, { 0, 0 }
  local moves, apply, undo, evaluate, hash, terminal, turn, priority = g.moves, g.apply, g.undo, g.evaluate, g.hash, g.terminal, g.turn, g.priority
  local lua = {
    moves = function(s, n) local t0 = clock() for _ = 1, n do moves(s, mv) end return clock() - t0, n end,
    apply_undo = function(s, n)
      local k = moves(s, mv)
      local t0 = clock()
      for _ = 1, n do for j = 1, k do local m = mv[j] apply(s, m) undo(s, m) end end
      return clock() - t0, n * k * 2
    end,
    evaluate = function(s, n) local t0 = clock() for _ = 1, n do evaluate(s, sc) end return clock() - t0, n end,
    hash = function(s, n) local t0 = clock() for _ = 1, n do hash(s) end return clock() - t0, n end,
    terminal = function(s, n) local t0 = clock() for _ = 1, n do terminal(s) end return clock() - t0, n end,
    turn = function(s, n) local t0 = clock() for _ = 1, n do turn(s) end return clock() - t0, n end,
    priority = function(s, n)
      local k = moves(s, mv)
      local t0 = clock()
      for _ = 1, n do for j = 1, k do priority(s, mv[j]) end end
      return clock() - t0, n * k
    end,
    leaf = function(s, n) -- what a leaf costs the search: apply, terminal, turn, evaluate, undo
      local k = moves(s, mv)
      local t0 = clock()
      for _ = 1, n do
        for j = 1, k do
          local m = mv[j]
          apply(s, m)
          if not terminal(s) then turn(s) end
          evaluate(s, sc)
          undo(s, m)
        end
      end
      return clock() - t0, n * k * 5
    end,
  }
  out.rule = {}
  say("\none rule, ns a call (best of 5 over %d positions): Lua called from Lua, C called through its pointer", #PLIES)
  for _, what in ipairs{ "terminal", "turn", "hash", "priority", "moves", "apply_undo", "evaluate", "leaf" } do
    local tl, tc, k = 0, 0, 0
    for _, plies in ipairs(PLIES) do
      local s, c = position(plies)
      local n = (what == "apply_undo" or what == "priority" or what == "leaf") and N // 10 or N
      lua[what](s, n // 10 + 600) -- warm: compiled, and specialized
      local bl, bc, calls = math.huge, math.huge, 1
      for _ = 1, 5 do
        local t, cl = lua[what](s, n)
        if t / cl < bl then bl = t / cl end
        local t2, cc = sb.c_micro(c, what, n)
        if t2 / cc < bc then bc = t2 / cc end
      end
      tl, tc, k = tl + bl, tc + bc, k + 1
    end
    out.rule[what] = { lua = tl / k * 1e9, c = tc / k * 1e9 }
    say("  %-11s Lua %7.1f   C %6.1f   %5.1fx", what, tl / k * 1e9, tc / k * 1e9, tl / tc)
  end
end

-- 3. the search itself, a step at a time as a seat thinks: C rules, Lua rules through the generated shape, Lua rules
-- through the player's binding
local LEVEL = args.quick and 1 or 2
local UNITS = 6000
local function lua_search(new, start, step, free, game, root)
  local o = R.level_options(LEVEL, cw.search_level_options(LEVEL, cw.SEARCH_MINIMAX))
  o.seed = 7
  local s = new(game, o)
  if not s then error("search_new refused the game") end
  local t0 = clock()
  if not start(s, root) then error("search_start refused the position") end
  local steps, t = {}, t0
  while true do
    local done = step(s, 0, UNITS)
    local t1 = clock()
    steps[#steps + 1] = t1 - t
    t = t1
    if done then break end
  end
  local total = clock() - t0
  local ok, move = cw.search_result(s)
  local st = cw.search_get_stats(s)
  free(s)
  return move, st.nodes, #steps, total, steps
end
do
  out.search = {}
  local osg, obegin = old_search_game(g)
  local oroot = cw.buffer(8)
  local plies = args.quick and PLIES or { PLIES[2], PLIES[3] }
  say("\nthe search, level %d, %d positions a step (ms a step: median of the full steps; ns a call into the rules)", LEVEL, UNITS)
  for _, p in ipairs(plies) do
    local s, c = position(p)
    local counts = sb.c_counts(c, LEVEL, 7)
    local calls = 0
    for _, k in ipairs{ "copy", "moves", "apply", "undo", "turn", "terminal", "evaluate", "hash", "priority", "outcomes" } do calls = calls + counts[k] end
    -- each search several times, the fastest kept (a short search on a shared machine)
    local REPS = args.quick and 7 or 2
    local cm, cn, cs, ct, csteps
    for _ = 1, REPS do
      local m, n, k, t, st = sb.c_search(c, LEVEL, UNITS, 7)
      if not ct or t < ct then cm, cn, cs, ct, csteps = m, n, k, t, st end
    end
    local row = { plies = p, nodes = cn, steps = cs, calls = calls, counts = counts, c_ms = ct * 1e3 }
    obegin(s)
    local om, on, os_, ot, osteps
    for _ = 1, REPS do
      local m, n, k, t, st = lua_search(old.search_new, old.search_start, old.search_step, old.search_free, osg, oroot)
      if not ot or t < ot then om, on, os_, ot, osteps = m, n, k, t, st end
    end
    local nm, nn, ns, nt, nsteps
    for _ = 1, REPS do
      local m, n, k, t, st = lua_search(cw.search_new, cw.search_start, cw.search_step, cw.search_free, not args.plain and g.search or g, s)
      if not nt or t < nt then nm, nn, ns, nt, nsteps = m, n, k, t, st end
    end
    local same_old = om == cm and on == cn and os_ == cs
    local same_new = nm == cm and nn == cn and ns == cs
    row.same_old, row.same_new = same_old, same_new
    row.old_ms, row.new_ms = ot * 1e3, nt * 1e3
    local function full(t) local f = {} for i = 1, #t - 1 do f[i] = t[i] end return #f > 0 and median(f) or t[1] end
    row.c_step, row.old_step, row.new_step = full(csteps) * 1e3, full(osteps) * 1e3, full(nsteps) * 1e3
    row.c_ns, row.old_ns, row.new_ns = ct / calls * 1e9, ot / calls * 1e9, nt / calls * 1e9
    out.search[#out.search + 1] = row
    say("  after %2d plies: %d positions, %d steps, %d calls (%.2f a position)", p, cn, cs, calls, calls / cn)
    say("    C rules              %7.3f ms a step  %6.1f ns a call", row.c_step, row.c_ns)
    say("    Lua, generated shape %7.3f ms a step  %6.1f ns a call  %5.2fx C  %s", row.old_step, row.old_ns, ot / ct, same_old and "same move, positions and steps" or "DIFFERS from C")
    say("    Lua, player binding  %7.3f ms a step  %6.1f ns a call  %5.2fx C  %s", row.new_step, row.new_ns, nt / ct, same_new and "same move, positions and steps" or "DIFFERS from C")
    local parts = {}
    for _, k in ipairs{ "apply", "undo", "terminal", "turn", "evaluate", "hash", "moves", "priority", "copy" } do parts[#parts + 1] = fmt("%s %.2f", k, counts[k] / cn) end
    say("    calls a position: %s", table.concat(parts, ", "))
    if not (same_old and same_new) then out.failed = true end
  end
end

-- 4. what the JIT did with the rules
do
  local st = jit.stats()
  out.jit = { compiled = st.compiled, failed = st.failed, rejected = st.rejected, specialized = st.specialized, bails = st.bails + st.specbails, enabled = jit.enabled() }
  say("\nJIT: %s, %d functions compiled (%d specialized), %d failed, %d rejected, %d bails", jit.enabled() and "on" or "OFF (the interpreter alone)", st.compiled, st.specialized, st.failed, st.rejected, st.bails + st.specbails)
  local parts = {}
  out.jit.rules = {}
  for _, k in ipairs{ "moves", "apply", "undo", "turn", "terminal", "evaluate", "hash", "priority", "copy" } do
    local s = jit.status(g[k])
    out.jit.rules[k] = s
    parts[#parts + 1] = k .. " " .. s
  end
  say("  %s", table.concat(parts, ", "))
end

if args.json then
  local function enc(v)
    local t = type(v)
    if t == "table" then
      local p = {}
      if #v > 0 then for i = 1, #v do p[i] = enc(v[i]) end return "[" .. table.concat(p, ",") .. "]" end
      local keys = {}
      for k in pairs(v) do keys[#keys + 1] = k end
      table.sort(keys)
      for _, k in ipairs(keys) do p[#p + 1] = fmt("%q:%s", k, enc(v[k])) end
      return "{" .. table.concat(p, ",") .. "}"
    elseif t == "string" then return fmt("%q", v)
    elseif t == "number" then return math.type(v) == "integer" and tostring(v) or fmt("%.4f", v)
    else return tostring(v) end
  end
  print("JSON " .. enc(out))
end
if out.failed then error("a Lua search did not match the C search") end
