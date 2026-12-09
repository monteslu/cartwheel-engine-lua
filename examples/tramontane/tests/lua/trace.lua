-- The Lua rules played through seeded random games, one line a position: what examples/tramontane-c/tests/trace.c
-- prints from the C rules, which tests/rules.mjs compares line for line. Run with the plain interpreter
-- (node tools/luarun.mjs), no engine:
--
--   trace.lua <game dir> [games] [perft depth] [control]
--
-- `control` loads the rules with one rule changed (tests/fixtures/rule_control.lua): the lines must then differ.
local root, games, depth, control = arg[1], tonumber(arg[2] or "300"), tonumber(arg[3] or "0"), arg[4] == "control"

-- what the rules ask of the engine: the search's constants, nothing else
cw = { SEARCH_CHANCE = -1, SEARCH_MAX_MOVES = 512, SEARCH_MAX_PLAYERS = 4, SEARCH_WIN = 1e6, SEARCH_LOSS = -1e6 }
persist = {}
local loaded = {}
function require(name)
  if loaded[name] ~= nil then return loaded[name] end
  if name == "tests.fixtures.rule_control" and not control then error("rule_control is not in the pack") end
  local chunk, err = loadfile(root .. "/" .. name:gsub("%.", "/") .. ".lua")
  if not chunk then error(err) end
  local v = chunk(name)
  if v == nil then v = true end
  loaded[name] = v
  return v
end

local R = require "rules"
local g = R.game
local lcg = 12345
local function rnd()
  lcg = (lcg * 1664525 + 1013904223) & 0xffffffff
  return lcg >> 8
end
local out, w, mv, sc = {}, {}, {}, {}
local u, s = R.new_state(), R.new_state()
local lines, nl = {}, 0
local function emit(line)
  nl = nl + 1
  lines[nl] = line
  if nl == 500 then
    print(table.concat(lines, "\n"))
    nl = 0
  end
end
for _ = 1, games do
  R.init(s)
  while R.dealing(s) do
    local k = g.outcomes(s, out, w)
    emit(string.format("d %d %x", k, g.hash(s)))
    R.apply(s, out[rnd() % k + 1])
  end
  while not R.terminal(s) do
    local n = R.moves(s, mv)
    local mh, pr = 0, 0
    for i = 1, n do
      mh = mh * 1000003 + mv[i]
      pr = pr + R.priority(s, mv[i]) * i
    end
    R.evaluate(s, sc)
    emit(string.format("%d %d %x %x %x %.1f %.1f %.1f %d %d", s.ply, n, mh, s.key, g.hash(s), sc[1], sc[2], pr, s.reps, s.irrev))
    local m = mv[rnd() % n + 1]
    local bk, br, bi = s.key, s.reps, s.irrev
    R.apply(s, m)
    R.copy(u, s)
    R.undo(u, m)
    if u.key ~= bk or u.reps ~= br or u.irrev ~= bi then emit("UNDO MISMATCH") end
  end
  R.evaluate(s, sc)
  emit(string.format("end %d %d %d %.1f %.1f", s.result, R.end_reason(s), s.ply, sc[1], sc[2]))
end
if nl > 0 then print(table.concat(lines, "\n", 1, nl)) end

if depth > 0 then
  local stack = {}
  for d = 0, depth do stack[d] = {} end
  local moves, apply, undo, terminal = R.moves, R.apply, R.undo, R.terminal
  local function perft(d)
    if d == 0 or terminal(s) then return 1 end
    local list = stack[d]
    local n, c = moves(s, list), 0
    for i = 1, n do
      apply(s, list[i])
      c = c + perft(d - 1)
      undo(s, list[i])
    end
    return c
  end
  R.init_dealt(s, 0, 13, 2, 3, 4)
  local t0 = clock()
  local leaves = perft(depth)
  print(string.format("perft %d %d %.1f", depth, leaves, (clock() - t0) * 1000))
end
