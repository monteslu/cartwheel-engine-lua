-- The player's search binding (player/search.c) and what Tramontane's rules hand it, checked with no GPU
-- (tools/searchbench.mjs tools/searchbench/check.lua [control ...]):
--   - a small game given three ways (states as tables; states as bytes; states as tables with turn and terminal as
--     the names of fields) is searched to the same move, the two table forms after the same number of positions;
--   - a rule that raises an error ends the cw.search_* call with that error, and the search can still be freed;
--   - a game's state tables are used again by its next search (no new ones are made);
--   - cw.search_start_background is refused;
--   - Tramontane's search_moves lists R.moves' moves in the order R.priority sorts them (higher first, equal ones in
--     R.moves' order), over random games.
-- Controls (each must make the run fail): `order` swaps two priority classes in the list checked; `bytes` makes the
-- bytes game's rule differ from the tables game's.
local args = {}
for i = 1, #arg do args[arg[i]] = true end
local GAME = "/repo/examples/tramontane/"
local loaded = {}
function require(name)
  if loaded[name] ~= nil then return loaded[name] end
  if name == "tests.fixtures.rule_control" then error("no rule control") end
  local v = assert(loadfile(GAME .. name:gsub("%.", "/") .. ".lua"))(name)
  loaded[name] = v == nil and true or v
  return loaded[name]
end
local failed = 0
local function say(ok, msg)
  print((ok and "ok   " or "FAIL ") .. msg)
  if not ok then failed = failed + 1 end
end

-- A take-away game: a pile, two seats, take 1 to 3, whoever takes the last one wins. State as a table { pile, turn,
-- taken } or as 12 bytes (three i32).
local made = 0
local T = {
  players = 2,
  new_state = function() made = made + 1 return { pile = 0, turn = 0, taken = 0 } end,
  copy = function(d, s) d.pile, d.turn, d.taken = s.pile, s.turn, s.taken end,
  moves = function(s, out) local n = s.pile < 3 and s.pile or 3 for i = 1, n do out[i] = i end return n end,
  apply = function(s, m) s.pile = s.pile - m s.turn = s.turn ~ 1 s.taken = s.taken + 1 end,
  undo = function(s, m) s.pile = s.pile + m s.turn = s.turn ~ 1 s.taken = s.taken - 1 end,
  turn = function(s) return s.turn end,
  terminal = function(s) return s.pile == 0 end,
  evaluate = function(s, sc)
    if s.pile == 0 then -- the seat that just moved took the last one
      local w = cw.SEARCH_WIN - s.taken
      if s.turn == 1 then sc[1], sc[2] = w, -w else sc[1], sc[2] = -w, w end
    else sc[1], sc[2] = 0, 0 end
  end,
  hash = function(s) return s.pile * 2 + s.turn end,
  priority = function(s, m) return m end,
}
local peek = function(p, i) return string.unpack("<i4", sb.bytes(p, 12), i * 4 + 1) end
local B = {
  players = 2, state_size = 12,
  moves = function(p, out, cap) local pile = peek(p, 0) local n = pile < 3 and pile or 3 local t = {} for i = 1, n do t[i] = i end cw.poke(out, "i64", 0, t, n) return n end,
  apply = function(p, m) cw.poke(p, "i32", 0, { peek(p, 0) - m, peek(p, 1) ~ 1, peek(p, 2) + 1 }, 3) end,
  undo = function(p, m) cw.poke(p, "i32", 0, { peek(p, 0) + m, peek(p, 1) ~ 1, peek(p, 2) - 1 }, 3) end,
  turn = function(p) return peek(p, 1) end,
  terminal = function(p) return peek(p, 0) == 0 end,
  evaluate = function(p, score)
    local t = { 0, 0 }
    if peek(p, 0) == 0 then
      local w = cw.SEARCH_WIN - peek(p, 2)
      if args.bytes then w = -w end -- the control: the bytes game scores a win as a loss
      if peek(p, 1) == 1 then t[1], t[2] = w, -w else t[1], t[2] = -w, w end
    end
    cw.poke(score, "f32", 0, t, 2)
  end,
  priority = function(p, m) return m end,
}
local function run(game, state, o)
  local s = cw.search_new(game, o)
  local ok, move = cw.search_run(s, state)
  local st = cw.search_get_stats(s)
  cw.search_free(s)
  return ok and move or nil, st.nodes
end
local o = cw.search_level_options(2, cw.SEARCH_MINIMAX)
o.max_depth, o.max_nodes, o.seed = 12, 200000, 3
do
  local same = true
  local first = {}
  for pile = 1, 17 do
    local m1, n1 = run(T, { pile = pile, turn = 0, taken = 0 }, o)
    local buf = cw.buffer(12)
    cw.poke(buf, "i32", 0, { pile, 0, 0 }, 3)
    local m2, n2 = run(B, buf, o)
    first[#first + 1] = tostring(m1)
    -- the bytes game has no hash, so the search hashes the bytes (pile, turn, taken): another table key, the same answer
    if m1 ~= m2 then same = false end
    -- and with turn and terminal as fields of the state (terminal: the game is over when the pile's "left" is 0)
    local F = {}
    for k, v in pairs(T) do F[k] = v end
    F.turn, F.terminal = "turn", "over"
    F.new_state = function() return { pile = 0, turn = 0, taken = 0, over = false } end
    F.copy = function(d, s) d.pile, d.turn, d.taken, d.over = s.pile, s.turn, s.taken, s.over end
    F.apply = function(s, m) T.apply(s, m) s.over = s.pile == 0 end
    F.undo = function(s, m) T.undo(s, m) s.over = false end
    local m3, n3 = run(F, { pile = pile, turn = 0, taken = 0, over = false }, o)
    if m3 ~= m1 or n3 ~= n1 then same = false end
    -- a pile of 4k loses whatever is taken; otherwise the move leaves a multiple of 4
    if pile % 4 ~= 0 and m1 ~= pile % 4 then same = false end
  end
  say(same, "a take-away game with its states as tables, as bytes, and with turn and terminal as fields: the same move from piles 1 to 17 (" .. table.concat(first, " ") .. "), the winning one where there is one")
end
do -- state tables are used again
  local before = made
  for _ = 1, 20 do run(T, { pile = 9, turn = 0, taken = 0 }, o) end
  say(made == before, string.format("twenty more searches of the game made %d new state tables (its first searches made %d)", made - before, before))
end
do -- an error in a rule
  local boom = {}
  for k, v in pairs(T) do boom[k] = v end
  local calls = 0
  boom.evaluate = function(s, sc) calls = calls + 1 if calls == 5 then error("the rule broke") end return T.evaluate(s, sc) end
  local s = cw.search_new(boom, o)
  local ok, err = pcall(cw.search_run, s, { pile = 9, turn = 0, taken = 0 })
  say(not ok and tostring(err):find("the rule broke", 1, true) ~= nil, "a rule that raises an error ends cw.search_run with it: " .. tostring(err))
  local ok2 = pcall(cw.search_free, s)
  local m = run(T, { pile = 9, turn = 0, taken = 0 }, o)
  say(ok2 and m == 1, "the search is freed after it, and the next search answers (take " .. tostring(m) .. " from 9)")
  local ok3, err3 = pcall(cw.search_start_background, 0, 0)
  say(not ok3 and tostring(err3):find("main thread", 1, true) ~= nil, "cw.search_start_background is refused: " .. tostring(err3))
  local ok4, err4 = pcall(cw.search_step, s, 0, 10)
  say(not ok4, "a freed search is refused: " .. tostring(err4))
end

-- Tramontane: the search's list is the rules' list in priority order
do
  local R = require "rules"
  local s, mv, sv, ref = R.new_state(), {}, {}, {}
  local x, positions, bad = 99, 0, nil
  local function rnd() x = (x * 1103515245 + 12345) & 0x7fffffff return x >> 8 end
  for game = 1, 200 do
    R.init_dealt(s, game % 16, (game + 3) % 16, (game + 5) % 16, (game + 9) % 16, (game + 11) % 16)
    while not R.terminal(s) do
      local n = R.moves(s, mv)
      local k = R.search_moves(s, sv)
      -- the reference: a stable sort of R.moves' list by priority, higher first
      for i = 1, n do ref[i] = { m = mv[i], p = R.priority(s, mv[i]), i = i } end
      for i = n + 1, #ref do ref[i] = nil end
      table.sort(ref, function(a, b) if a.p ~= b.p then return a.p > b.p end return a.i < b.i end)
      if args.order and n > 1 then ref[1], ref[n] = ref[n], ref[1] end -- the control
      positions = positions + 1
      if k ~= n then bad = bad or string.format("game %d ply %d: %d moves, the rules list %d", game, s.ply, k, n) end
      for i = 1, n do
        if not bad and sv[i] ~= ref[i].m then bad = string.format("game %d ply %d: move %d is 0x%x, sorted by priority it is 0x%x", game, s.ply, i, sv[i], ref[i].m) end
      end
      R.apply(s, mv[rnd() % n + 1])
    end
  end
  say(not bad and positions > 2000, bad or string.format("Tramontane's search_moves lists the rules' moves in priority order at every one of %d positions of 200 random games", positions))
end
print(failed == 0 and "search binding: all passed" or (failed .. " failed"))
if failed > 0 then error("failed") end
