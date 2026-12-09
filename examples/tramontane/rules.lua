-- Tramontane: the rules, pure and headless (the C game's rules.h and rules.c, line for line).
--
-- Two fleets on a five by five chart, Crimson (seat 0, the near edge) and Cobalt (seat 1, the far edge). Each has a
-- flagship in the middle of its home row, on its harbour, and four cutters beside it. Five wind cards are dealt from
-- sixteen: two to each fleet and one waiting at the side. On a turn a fleet picks one of its two winds and sails one
-- of its ships by one of that wind's arrows (forward is toward the other fleet), onto an empty square or onto an
-- enemy ship, which sinks. The wind used goes to the waiting place, and the fleet takes the wind that was waiting,
-- so a wind just used is the next one the other fleet gets.
--
-- A fleet wins by sinking the other flagship, or by sailing its own flagship into the other fleet's harbour (the
-- square that flagship started on). A fleet with no legal sail still gives up one of its winds (a pass). The fleet
-- whose pennant colour is on the first waiting wind moves first. The same position (ships, winds, side to move)
-- coming up a third time is a draw, and so is reaching MAX_PLY plies.
--
-- Squares are 0..24, index y * 5 + x, x 0..4 left to right as Crimson sees it, y 0 Crimson's home row to 4 Cobalt's.
-- A wind's arrows (dx, dy) are as the fleet holding it sees them: Crimson sails (x + dx, y + dy), Cobalt
-- (x - dx, y - dy).
--
-- The state is a table with the C struct's fields: cell[1..25] (square i at cell[i + 1]), hand[1..4] (fleet p's two
-- winds at hand[p * 2 + 1] and hand[p * 2 + 2], lower card number first), side (the waiting wind), dealt (0..5),
-- to_move, result, reps, first, ply, irrev, key (the 64-bit position key) and hist[1..201] (the key's low 32 bits
-- after each ply, ply p at hist[p + 1]). Every number is the one the C rules hold, so a move, a key and a value are
-- the same in both games.
local bk = require "boardkit.bk_game"
-- A control for the checks only (tramontane_rulectl_auto packs tests/fixtures/rule_control.lua): one rule changed,
-- which a comparison with the C game must catch
local RULE_CONTROL = pcall(require, "tests.fixtures.rule_control")

local R = {}
local N, CELLS, CARDS, MAX_PLY, MAX_MOVES = 5, 25, 16, 200, 48
R.N, R.CELLS, R.CARDS, R.MAX_PLY, R.MAX_MOVES = N, CELLS, CARDS, MAX_PLY, MAX_MOVES

-- a square's contents
local EMPTY, CUTTER0, FLAG0, CUTTER1, FLAG1 = 0, 1, 2, 3, 4
R.EMPTY, R.CUTTER0, R.FLAG0, R.CUTTER1, R.FLAG1 = EMPTY, CUTTER0, FLAG0, CUTTER1, FLAG1
local OWN = { -1, 0, 0, 1, 1 } -- the owner of a square's contents c at OWN[c + 1]
function R.owner(c) return OWN[c + 1] end
function R.is_flag(c) return c == FLAG0 or c == FLAG1 end

local ONGOING, WIN0, WIN1, DRAW = 0, 1, 2, 3
R.ONGOING, R.WIN0, R.WIN1, R.DRAW = ONGOING, WIN0, WIN1, DRAW
local MOVE_SAIL, MOVE_PASS, MOVE_DEAL = 1, 2, 3
R.MOVE_SAIL, R.MOVE_PASS, R.MOVE_DEAL = MOVE_SAIL, MOVE_PASS, MOVE_DEAL

-- the harbour of a side: where its flagship starts
function R.harbour(side) return side == 0 and 2 or 22 end

-- the sixteen winds (our names; arrows as the holder sees them, forward +dy)
local WINDS = {
  { name = "Tramontane", n = 2, d = { { 0, 2 }, { 0, -1 } }, pennant = 1 },
  { name = "Sirocco", n = 4, d = { { -2, 1 }, { 2, 1 }, { -1, -1 }, { 1, -1 } }, pennant = 1 },
  { name = "Levant", n = 3, d = { { 2, 0 }, { 1, 1 }, { -1, -1 } }, pennant = 0 },
  { name = "Ponent", n = 3, d = { { -2, 0 }, { -1, 1 }, { 1, -1 } }, pennant = 1 },
  { name = "Squall", n = 3, d = { { 0, 1 }, { -2, 0 }, { 2, 0 } }, pennant = 0 },
  { name = "Trade Wind", n = 4, d = { { -1, 1 }, { 1, 1 }, { -1, 0 }, { 1, 0 } }, pennant = 0 },
  { name = "Gregale", n = 4, d = { { -1, 1 }, { -1, 0 }, { 1, 0 }, { 1, -1 } }, pennant = 0 },
  { name = "Libeccio", n = 4, d = { { 1, 1 }, { 1, 0 }, { -1, 0 }, { -1, -1 } }, pennant = 1 },
  { name = "Eddy", n = 4, d = { { -1, 1 }, { 1, 1 }, { -1, -1 }, { 1, -1 } }, pennant = 1 },
  { name = "Bora", n = 3, d = { { -1, 1 }, { 1, 1 }, { 0, -1 } }, pennant = 0 },
  { name = "Port Tack", n = 3, d = { { 0, 1 }, { -1, 0 }, { 0, -1 } }, pennant = 1 },
  { name = "Starboard Tack", n = 3, d = { { 0, 1 }, { 1, 0 }, { 0, -1 } }, pennant = 0 },
  { name = "Ebb", n = 3, d = { { 0, 1 }, { -1, -1 }, { 1, -1 } }, pennant = 1 },
  { name = "Zephyr", n = 4, d = { { 0, 1 }, { -1, 0 }, { 1, 0 }, { 0, -1 } }, pennant = 0 },
  { name = "Foehn", n = 3, d = { { -1, 2 }, { 1, 0 }, { 0, -1 } }, pennant = 1 },
  { name = "Chinook", n = 3, d = { { 1, 2 }, { -1, 0 }, { 0, -1 } }, pennant = 0 },
}

function R.wind_def(card)
  if card < 0 or card >= CARDS then error("tramontane: no wind " .. tostring(card)) end
  return WINDS[card + 1]
end

-- where a wind sends a ship of `side` from `from`: the destination square or -1 off the chart
local function target(side, card, arrow, from)
  local w = WINDS[card + 1]
  local dx, dy = w.d[arrow + 1][1], w.d[arrow + 1][2]
  if side ~= 0 then dx, dy = -dx, -dy end
  local x, y = from % N + dx, from // N + dy
  if x < 0 or x >= N or y < 0 or y >= N then return -1 end
  return y * N + x
end
R.target = target

-- The same answers as tables, worked out once (the C game computes them at every call, which costs it little; a
-- table read is what is cheap in Lua). For a wind held by a side and a square, index (side * 16 + card) * 25 + from:
--   RSQ[index * 4 + a]  the a-th square that wind takes a ship of that side to from that square, in the wind's arrow
--                       order, the arrows that leave the chart left out (the rest of the four are 0)
--   RM[index + 1]       those squares as bits (bit = square), with how many there are from bit 32 up
-- The rules below walk these where the C rules loop over a wind's arrows and skip the ones off the chart: the same
-- squares in the same order. Both are plain arrays with no holes, which is what compiled code reads without a call.
local RSQ, RM = {}, {}
for side = 0, 1 do
  for card = 0, CARDS - 1 do
    for from = 0, CELLS - 1 do
      local index, n, mask = (side * 16 + card) * 25 + from, 0, 0
      for arrow = 0, WINDS[card + 1].n - 1 do
        local to = target(side, card, arrow, from)
        if to >= 0 then
          n = n + 1
          RSQ[index * 4 + n] = to
          mask = mask | 1 << to
        end
      end
      for a = n + 1, 4 do RSQ[index * 4 + a] = 0 end
      RM[index + 1] = mask | n << 32
    end
  end
end
local CHART = (1 << CELLS) - 1 -- every square's bit

-- the position key

local function mix64(z)
  z = z + 0x9e3779b97f4a7c15
  z = (z ~ (z >> 30)) * 0xbf58476d1ce4e5b9
  z = (z ~ (z >> 27)) * 0x94d049bb133111eb
  return z ~ (z >> 31)
end
-- a fixed random number per (what, where): the C game computes each one when it needs it; here they are computed once,
-- by the same arithmetic, into ZOB[row * 256 + where + 1] (where is a square, or a wind, 0xff for one not dealt yet).
-- The C game's seven kinds of "what" (a square's contents 1..4, Crimson's hand 10, Cobalt's hand 11, the waiting wind
-- 20) are rows 0..6 here, so the table is one array with no holes: a ship c is row c - 1, fleet p's hand row 4 + p,
-- the waiting wind row 6.
local ZOB = {}
for row, what in ipairs{ 1, 2, 3, 4, 10, 11, 20 } do
  for where = 0, 255 do ZOB[(row - 1) * 256 + where + 1] = mix64(what * 977 + where * 31 + 12345) end
end
local Z_HAND, Z_SIDE = 4 * 256 + 1, 6 * 256 + 1 -- ZOB[Z_HAND + p * 256 + wind], ZOB[Z_SIDE + wind]

local TO_MOVE_KEY = 0x5bd1e9955bd1e995
local function compute_key(s)
  local k = s.to_move ~= 0 and TO_MOVE_KEY or 0
  local cell, hand = s.cell, s.hand
  for i = 1, CELLS do
    local c = cell[i]
    if c ~= 0 then k = k ~ ZOB[(c - 1) * 256 + i] end
  end
  k = k ~ ZOB[Z_HAND + hand[1]] ~ ZOB[Z_HAND + hand[2]] ~ ZOB[Z_HAND + 256 + hand[3]] ~ ZOB[Z_HAND + 256 + hand[4]]
  return k ~ ZOB[Z_SIDE + s.side]
end

local function count_reps(s)
  local hist = s.hist
  local p, irrev, c = s.ply, s.irrev, 0
  local now = hist[p + 1]
  while p >= irrev do
    if hist[p + 1] == now then c = c + 1 end
    p = p - 2
  end
  return c
end

-- setup

function R.new_state()
  local s = { cell = {}, hand = { 0, 0, 0, 0 }, side = 0, dealt = 0, to_move = 0, result = 0, reps = 0, first = 0, ply = 0, irrev = 0, key = 0, hist = {} }
  for i = 1, CELLS do s.cell[i] = 0 end
  for i = 1, MAX_PLY + 1 do s.hist[i] = 0 end
  return s
end

function R.copy(d, s)
  local dc, sc, dh, sh = d.cell, s.cell, d.hist, s.hist
  for i = 1, CELLS do dc[i] = sc[i] end
  d.hand[1], d.hand[2], d.hand[3], d.hand[4] = s.hand[1], s.hand[2], s.hand[3], s.hand[4]
  d.side, d.dealt, d.to_move, d.result, d.reps, d.first = s.side, s.dealt, s.to_move, s.result, s.reps, s.first
  d.ply, d.irrev, d.key = s.ply, s.irrev, s.key
  for i = 1, MAX_PLY + 1 do dh[i] = sh[i] end
end

function R.clear(s)
  for i = 1, CELLS do s.cell[i] = 0 end
end
function R.put(s, cell, what)
  if cell < 0 or cell >= CELLS then error("tramontane: no square " .. tostring(cell)) end
  s.cell[cell + 1] = what
end

-- the start position before the deal (the match deals through chance)
function R.init(s)
  for i = 1, CELLS do s.cell[i] = 0 end
  for i = 1, MAX_PLY + 1 do s.hist[i] = 0 end
  s.side, s.dealt, s.to_move, s.result, s.reps, s.first, s.ply, s.irrev, s.key = 0, 0, 0, 0, 0, 0, 0, 0, 0
  for x = 0, N - 1 do
    s.cell[x + 1] = x == 2 and FLAG0 or CUTTER0
    s.cell[20 + x + 1] = x == 2 and FLAG1 or CUTTER1
  end
  s.hand[1], s.hand[2], s.hand[3], s.hand[4], s.side = 0xff, 0xff, 0xff, 0xff, 0xff
end

local function sort_hand(h, at)
  if h[at] > h[at + 1] then h[at], h[at + 1] = h[at + 1], h[at] end
end

-- recompute the key and restart the history from this position (after a hand-made setup)
function R.refresh(s)
  s.key = compute_key(s)
  s.ply = 0
  s.irrev = 0
  for i = 1, MAX_PLY + 1 do s.hist[i] = 0 end
  s.hist[1] = s.key & 0xffffffff
  s.reps = 1
  s.result = ONGOING
end

-- a dealt position from chosen winds (tests, the how-to scenes, test setups): hands as given, `side` waiting
function R.init_dealt(s, c00, c01, c10, c11, side)
  R.init(s)
  s.hand[1], s.hand[2], s.hand[3], s.hand[4] = c00, c01, c10, c11
  sort_hand(s.hand, 1)
  sort_hand(s.hand, 3)
  s.side = side
  s.dealt = 5
  s.to_move = WINDS[side + 1].pennant
  s.first = s.to_move
  R.refresh(s)
end

function R.terminal(s) return s.result ~= ONGOING end
function R.dealing(s) return s.dealt < 5 end

-- moves: kind, the wind used, from, to, the wind taken in (the one that waited), what was on `to`, the irrev it
-- replaced; packed as the C game packs them (field 7 stays 0, so a move is never MOVE_NONE). A deal outcome is
-- (MOVE_DEAL, card). A pass has from = to = 0xfe.
function R.move_kind(m) return m & 0xff end
function R.move_card(m) return (m >> 8) & 0xff end
function R.move_from(m) return (m >> 16) & 0xff end
function R.move_to(m) return (m >> 24) & 0xff end
function R.move_took(m) return (m >> 32) & 0xff end
function R.move_captured(m) return (m >> 40) & 0xff end

local move_ships = {}
function R.moves(s, out)
  if s.result ~= ONGOING then return 0 end
  if s.dealt < 5 then error("tramontane: moves asked during the deal") end
  local n, me, cell, hand = 0, s.to_move, s.cell, s.hand
  local tail = s.side << 32 | (s.irrev & 0xff) << 48
  -- the fleet's ships, by square, found once for both winds, and their squares as bits
  local ships, k, own = move_ships, 0, 0
  local lo = me == 0 and CUTTER0 or CUTTER1 -- a fleet's ships are its cutter's number and the next
  local hi = lo + 1
  for i = 1, CELLS do
    local c = cell[i]
    if c >= lo and c <= hi then
      k = k + 1
      ships[k] = i - 1
      own = own | 1 << (i - 1)
    end
  end
  for j = 1, 2 do
    local card = hand[me * 2 + j]
    local base = (me * 16 + card) * 25
    local head = MOVE_SAIL | card << 8 | tail
    for i = 1, k do
      local from = ships[i]
      local index = base + from
      local q = index * 4
      for a = 1, RM[index + 1] >> 32 do
        local to = RSQ[q + a]
        if own >> to & 1 == 0 then
          if n >= MAX_MOVES then error("tramontane: more moves than " .. MAX_MOVES) end
          n = n + 1
          out[n] = head | from << 16 | to << 24 | cell[to + 1] << 40
        end
      end
    end
  end
  if n == 0 then
    for j = 1, 2 do
      n = n + 1
      out[n] = MOVE_PASS | hand[me * 2 + j] << 8 | 0xfe << 16 | 0xfe << 24 | tail
    end
  end
  return n
end

local legal_scratch = {}
function R.is_legal(s, m)
  local n = R.moves(s, legal_scratch)
  for i = 1, n do
    if legal_scratch[i] == m then return true end
  end
  return false
end

-- the flagship square of a side, -1 when sunk
local function flag_at(s, side)
  local f, cell = side ~= 0 and FLAG1 or FLAG0, s.cell
  for i = 1, CELLS do
    if cell[i] == f then return i - 1 end
  end
  return -1
end
R.flag_at = flag_at

-- ships afloat
function R.ships(s, side)
  local c, cell = 0, s.cell
  for i = 1, CELLS do
    if OWN[cell[i] + 1] == side then c = c + 1 end
  end
  return c
end

local function deal_apply(s, card)
  local d, hand = s.dealt, s.hand
  if d < 2 then hand[d + 1] = card
  elseif d < 4 then hand[d + 1] = card
  else s.side = card end
  s.dealt = d + 1
  if s.dealt == 2 then sort_hand(hand, 1) end
  if s.dealt == 4 then sort_hand(hand, 3) end
  if s.dealt == 5 then
    s.to_move = WINDS[s.side + 1].pennant
    s.first = s.to_move
    R.refresh(s)
  end
end

local function deal_undo(s, card)
  local hand = s.hand
  if s.dealt == 5 then
    s.key = 0
    s.hist[1] = 0
    s.reps = 0
    s.to_move, s.first = 0, 0
  end
  s.dealt = s.dealt - 1
  local d = s.dealt
  if d < 2 then
    -- the hand was sorted after its second card: take the card out wherever it went
    if hand[1] == card and d == 1 then hand[1] = hand[2] end
    hand[d + 1] = 0xff
  elseif d < 4 then
    if hand[3] == card and d == 3 then hand[3] = hand[4] end
    hand[d + 1] = 0xff
  else
    s.side = 0xff
  end
end

function R.apply(s, m)
  local kind = m & 0xff
  local card = (m >> 8) & 0xff
  if kind == MOVE_DEAL then
    deal_apply(s, card)
    return
  end
  -- The key is the C rules' key (compute_key above: every ship and wind's number XORed together). The C rules work it
  -- out again from the whole position after every move; here only what the move changed is XORed in and out, which
  -- gives the same number (tests/rules.mjs prints it for every position of both).
  local me, cell, key = s.to_move, s.cell, s.key ~ TO_MOVE_KEY
  local ply, irrev, result = s.ply + 1, s.irrev, s.result
  if kind == MOVE_SAIL then
    local from, to = (m >> 16) & 0xff, (m >> 24) & 0xff
    local cap, mover = cell[to + 1], cell[from + 1]
    cell[to + 1] = mover
    cell[from + 1] = EMPTY
    local zm = (mover - 1) * 256 + 1
    key = key ~ ZOB[zm + from] ~ ZOB[zm + to]
    if cap ~= 0 then
      key = key ~ ZOB[(cap - 1) * 256 + to + 1]
      irrev = RULE_CONTROL and ply - 1 or ply
      s.irrev = irrev
    end
    if cap == FLAG0 or cap == FLAG1 then result = me ~= 0 and WIN1 or WIN0
    elseif (mover == FLAG0 or mover == FLAG1) and to == (me == 0 and 22 or 2) then result = me ~= 0 and WIN1 or WIN0 end
  end
  -- the wind used waits at the side; the waiting one joins the hand
  local h, at, waited = s.hand, me * 2 + 1, s.side
  local a, b = h[at], h[at + 1]
  if a == card then a = waited else b = waited end
  if a > b then a, b = b, a end
  h[at], h[at + 1] = a, b
  local hk = Z_HAND + me * 256
  key = key ~ ZOB[hk + card] ~ ZOB[hk + waited] ~ ZOB[Z_SIDE + waited] ~ ZOB[Z_SIDE + card]
  s.side = card
  s.to_move = me ~ 1
  s.ply = ply
  s.key = key
  -- how many times this position has come up since the last sinking (count_reps, in place)
  local hist, now = s.hist, key & 0xffffffff
  hist[ply + 1] = now
  local reps, p = 0, ply
  while p >= irrev do
    if hist[p + 1] == now then reps = reps + 1 end
    p = p - 2
  end
  s.reps = reps & 0xff
  if result == ONGOING and (reps >= 3 or ply >= MAX_PLY) then result = DRAW end
  s.result = result
end

function R.undo(s, m)
  local kind = m & 0xff
  local card = (m >> 8) & 0xff
  if kind == MOVE_DEAL then
    deal_undo(s, card)
    return
  end
  local hist, ply = s.hist, s.ply
  hist[ply + 1] = 0
  ply = ply - 1
  s.ply = ply
  local me, took = s.to_move ~ 1, (m >> 32) & 0xff
  s.to_move = me
  local h, at = s.hand, me * 2 + 1
  local a, b = h[at], h[at + 1]
  if a == took then a = card else b = card end
  if a > b then a, b = b, a end
  h[at], h[at + 1] = a, b
  s.side = took
  -- the key: what the move XORed in and out, XORed back (as in apply)
  local hk = Z_HAND + me * 256
  local key = s.key ~ TO_MOVE_KEY ~ ZOB[hk + card] ~ ZOB[hk + took] ~ ZOB[Z_SIDE + took] ~ ZOB[Z_SIDE + card]
  if kind == MOVE_SAIL then
    local from, to, cell = (m >> 16) & 0xff, (m >> 24) & 0xff, s.cell
    local mover, cap = cell[to + 1], (m >> 40) & 0xff
    cell[from + 1] = mover
    cell[to + 1] = cap
    local zm = (mover - 1) * 256 + 1
    key = key ~ ZOB[zm + from] ~ ZOB[zm + to]
    if cap ~= 0 then key = key ~ ZOB[(cap - 1) * 256 + to + 1] end
  end
  local irrev = (m >> 48) & 0xff
  s.irrev = irrev
  s.result = ONGOING
  s.key = key
  local now, reps, p = hist[ply + 1], 0, ply
  while p >= irrev do
    if hist[p + 1] == now then reps = reps + 1 end
    p = p - 2
  end
  s.reps = reps & 0xff
end

-- how a finished game was won: 1 the flagship sank, 2 a flagship reached the harbour, 3 a repetition draw, 4 the ply cap
function R.end_reason(s)
  if s.result == ONGOING then return 0 end
  if s.result == DRAW then return s.reps >= 3 and 3 or 4 end
  local loser = s.result == WIN0 and 1 or 0
  return flag_at(s, loser) < 0 and 1 or 2
end

-- the evaluation

-- The C rules scan the chart for each thing they ask (each fleet's sails, each ship's worth, where a flagship is). The
-- chart is scanned once here: each fleet's ships into a list and into bits, each ship's worth where it stands added
-- up on the way. A fleet's sails are then its winds' reach bits (RM) for each ship, less the squares its own ships
-- are on. The same sums of the same whole numbers, in another order.
local ships0, ships1 = {}, {}
-- what a ship is worth by where it stands (square i at [i + 1]): a cutter 100, 3 for each row forward and 6 in the
-- centre; a flagship 5 off for each step to the other fleet's harbour
local CUT0, CUT1, FLG0, FLG1 = {}, {}, {}, {}
local CENTRE = 0 -- the centre squares as bits
for i = 0, CELLS - 1 do
  local x, y = i % N, i // N
  local centre = x >= 1 and x <= 3 and y >= 1 and y <= 3
  if centre then CENTRE = CENTRE | 1 << i end
  local dx = 2 - x
  if dx < 0 then dx = -dx end
  CUT0[i + 1] = 100 + 3 * y + (centre and 6 or 0)
  CUT1[i + 1] = 100 + 3 * (4 - y) + (centre and 6 or 0)
  FLG0[i + 1] = -5 * (dx + 4 - y) -- to Cobalt's harbour, square 22
  FLG1[i + 1] = -5 * (dx + y) -- to Crimson's harbour, square 2
end
local HARBOUR0, HARBOUR1 = 1 << 2, 1 << 22 -- each fleet's harbour as a bit

local WIN = 1000000 -- TM_WIN (1.0e6f)
R.WIN = WIN
-- sc[1], sc[2]: each fleet's value of the state. Every term is a whole number, as in C (where they are floats holding
-- whole numbers), so the values are the same to the last bit.
function R.evaluate(s, sc)
  local result = s.result
  if result ~= ONGOING then
    local w = WIN - s.ply
    if result == DRAW then sc[1], sc[2] = 0, 0
    elseif result == WIN0 then sc[1], sc[2] = w, -w
    else sc[1], sc[2] = -w, w end
    return
  end
  local me, cell, hand = s.to_move, s.cell, s.hand
  local n0, n1, f0, f1 = 0, 0, -1, -1
  local own0, own1, v0, v1 = 0, 0, 0, 0
  for i = 1, CELLS do
    local c = cell[i]
    if c ~= 0 then
      if c <= FLAG0 then
        n0 = n0 + 1
        ships0[n0] = i
        own0 = own0 | 1 << (i - 1)
        if c == FLAG0 then
          f0 = i - 1
          v0 = v0 + FLG0[i]
        else
          v0 = v0 + CUT0[i]
        end
      else
        n1 = n1 + 1
        ships1[n1] = i
        own1 = own1 | 1 << (i - 1)
        if c == FLAG1 then
          f1 = i - 1
          v1 = v1 + FLG1[i]
        else
          v1 = v1 + CUT1[i]
        end
      end
    end
  end
  -- the squares each fleet attacks with its two winds (bit per square) and how many sails it has: a wind's reach
  -- from each ship, the squares the fleet's own ships are on taken off
  local a0, b0, a1, b1 = hand[1] * 25, hand[2] * 25, (16 + hand[3]) * 25, (16 + hand[4]) * 25
  local att0, mob0, att1, mob1 = 0, 0, 0, 0
  for i = 1, n0 do
    local sq = ships0[i]
    local r = RM[a0 + sq]
    att0 = att0 | r
    mob0 = mob0 + (r >> 32)
    local x = r & own0
    while x ~= 0 do
      x = x & (x - 1)
      mob0 = mob0 - 1
    end
    r = RM[b0 + sq]
    att0 = att0 | r
    mob0 = mob0 + (r >> 32)
    x = r & own0
    while x ~= 0 do
      x = x & (x - 1)
      mob0 = mob0 - 1
    end
  end
  for i = 1, n1 do
    local sq = ships1[i]
    local r = RM[a1 + sq]
    att1 = att1 | r
    mob1 = mob1 + (r >> 32)
    local x = r & own1
    while x ~= 0 do
      x = x & (x - 1)
      mob1 = mob1 - 1
    end
    r = RM[b1 + sq]
    att1 = att1 | r
    mob1 = mob1 + (r >> 32)
    x = r & own1
    while x ~= 0 do
      x = x & (x - 1)
      mob1 = mob1 - 1
    end
  end
  att0, att1 = att0 & CHART & ~own0, att1 & CHART & ~own1
  v0, v1 = v0 + 3 * mob0, v1 + 3 * mob1
  -- a flagship in danger with the move to answer it; a cutter the other side can sink (the C rules also ask that
  -- nothing of ours covers the square, which is always so: a fleet's attacks leave out its own squares)
  local hang = own0 & att1
  if f0 >= 0 and hang >> f0 & 1 ~= 0 then
    if me == 0 then v0 = v0 - 45 end
    hang = hang ~ 1 << f0
  end
  if hang ~= 0 then
    local off = me == 0 and 12 or 40
    repeat
      hang = hang & (hang - 1)
      v0 = v0 - off
    until hang == 0
  end
  hang = own1 & att0
  if f1 >= 0 and hang >> f1 & 1 ~= 0 then
    if me == 1 then v1 = v1 - 45 end
    hang = hang ~ 1 << f1
  end
  if hang ~= 0 then
    local off = me == 1 and 12 or 40
    repeat
      hang = hang & (hang - 1)
      v1 = v1 - off
    until hang == 0
  end
  -- the side to move wins at once when it can sink the flagship or reach the harbour (a flagship afloat, the harbour
  -- not held by its own fleet, one of its winds reaching it)
  if me == 0 then
    if (f1 >= 0 and att0 >> f1 & 1 ~= 0) or (f0 >= 0 and own0 & HARBOUR1 == 0 and (RM[a0 + f0 + 1] | RM[b0 + f0 + 1]) & HARBOUR1 ~= 0) then v0 = v0 + 5000
    elseif f1 >= 0 and own1 & HARBOUR0 == 0 and (RM[a1 + f1 + 1] | RM[b1 + f1 + 1]) & HARBOUR0 ~= 0 then v1 = v1 + 120 end -- a threat that must be met
    v0 = v0 + 8 -- tempo
  else
    if (f0 >= 0 and att1 >> f0 & 1 ~= 0) or (f1 >= 0 and own1 & HARBOUR0 == 0 and (RM[a1 + f1 + 1] | RM[b1 + f1 + 1]) & HARBOUR0 ~= 0) then v1 = v1 + 5000
    elseif f0 >= 0 and own0 & HARBOUR1 == 0 and (RM[a0 + f0 + 1] | RM[b0 + f0 + 1]) & HARBOUR1 ~= 0 then v0 = v0 + 120 end
    v1 = v1 + 8
  end
  sc[1] = v0 - v1
  sc[2] = v1 - v0
end

function R.priority(s, m)
  if m & 0xff ~= MOVE_SAIL then return 0 end
  local cap, to = (m >> 40) & 0xff, (m >> 24) & 0xff
  local v = 0
  if cap == FLAG0 or cap == FLAG1 then v = 1000
  elseif cap ~= 0 then v = 100 end
  local mover = s.cell[((m >> 16) & 0xff) + 1]
  if (mover == FLAG0 or mover == FLAG1) and to == (s.to_move == 0 and 22 or 2) then v = v + 1000 end
  if CENTRE >> to & 1 ~= 0 then v = v + 2 end
  return v
end

function R.move_label(s, m)
  local kind, name = m & 0xff, WINDS[((m >> 8) & 0xff) + 1].name
  if kind == MOVE_DEAL then return "deal " .. name end
  if kind == MOVE_PASS then return "pass " .. name end
  return string.format("%s %d to %d%s", name, (m >> 16) & 0xff, (m >> 24) & 0xff, (m >> 40) & 0xff ~= 0 and " sinks" or "")
end

-- the kit's rules interface

local function turn(s) return s.dealt < 5 and bk.CHANCE or s.to_move end
-- the key, with the deal progress and the history-dependent repetition count mixed in
-- (after the deal what is mixed in depends on the repetition count alone: those 256 numbers are worked out once)
local HASH_REPS = {}
for reps = 0, 255 do HASH_REPS[reps + 1] = mix64(5 * 131 + reps * 7) end
local function hash(s)
  if s.dealt == 5 then return s.key ~ HASH_REPS[s.reps + 1] end
  local h = s.hand
  return s.key ~ mix64(s.dealt * 131 + s.reps * 7 + (h[1] << 8 | h[2] << 16 | h[3] << 24 | h[4] << 32))
end
local function outcomes(s, out, weight)
  local n, h, side = 0, s.hand, s.side
  for c = 0, CARDS - 1 do
    if not (c == side or c == h[1] or c == h[2] or c == h[3] or c == h[4]) then
      n = n + 1
      out[n] = MOVE_DEAL | c << 8
      weight[n] = 1
    end
  end
  return n
end

-- The moves as the search wants them: the legal moves of R.moves, in the order the search would put them in by
-- R.priority (higher first, equal ones in R.moves' order). The search sorts a position's moves by asking the game for
-- each one's priority, one call a move; a list that arrives sorted needs no priority function at all, and the search
-- then looks at the same moves in the same order. A move's priority is one of eight numbers, so the moves are dealt
-- into eight classes as they are found and written out class by class:
--   1: 2000 (the flagship sinks the other flagship in its harbour)  2: 1100 (it sinks a cutter there)
--   3: 1002, 4: 1000 (a flagship sunk, in the centre or not; or the harbour reached)
--   5: 102, 6: 100 (a cutter sunk)   7: 2, 8: 0 (a sail to the centre or not; a pass)
local sm, sclass, sat = {}, {}, { 0, 0, 0, 0, 0, 0, 0, 0 }
local function search_moves(s, out)
  if s.result ~= ONGOING then return 0 end
  if s.dealt < 5 then error("tramontane: moves asked during the deal") end
  local n, me, cell, hand = 0, s.to_move, s.cell, s.hand
  local tail = s.side << 32 | (s.irrev & 0xff) << 48
  local ships, k, own = move_ships, 0, 0
  local lo = me == 0 and CUTTER0 or CUTTER1
  local hi = lo + 1
  local harbour, flag = me == 0 and 22 or 2, me == 0 and FLAG1 or FLAG0 -- the other fleet's harbour and flagship
  for i = 1, CELLS do
    local c = cell[i]
    if c >= lo and c <= hi then
      k = k + 1
      ships[k] = i - 1
      own = own | 1 << (i - 1)
    end
  end
  local c1, c2, c3, c4, c5, c6, c7, c8 = 0, 0, 0, 0, 0, 0, 0, 0
  for j = 1, 2 do
    local card = hand[me * 2 + j]
    local base = (me * 16 + card) * 25
    local head = MOVE_SAIL | card << 8 | tail
    for i = 1, k do
      local from = ships[i]
      local index = base + from
      local q = index * 4
      local flagship = cell[from + 1] == hi
      for a = 1, RM[index + 1] >> 32 do
        local to = RSQ[q + a]
        if own >> to & 1 == 0 then
          if n >= MAX_MOVES then error("tramontane: more moves than " .. MAX_MOVES) end
          n = n + 1
          local c = cell[to + 1]
          sm[n] = head | from << 16 | to << 24 | c << 40
          if flagship and to == harbour then
            if c == 0 then sclass[n] = 4 c4 = c4 + 1
            elseif c == flag then sclass[n] = 1 c1 = c1 + 1
            else sclass[n] = 2 c2 = c2 + 1 end
          elseif CENTRE >> to & 1 ~= 0 then
            if c == 0 then sclass[n] = 7 c7 = c7 + 1
            elseif c == flag then sclass[n] = 3 c3 = c3 + 1
            else sclass[n] = 5 c5 = c5 + 1 end
          elseif c == 0 then sclass[n] = 8 c8 = c8 + 1
          elseif c == flag then sclass[n] = 4 c4 = c4 + 1
          else sclass[n] = 6 c6 = c6 + 1 end
        end
      end
    end
  end
  if n == 0 then
    for j = 1, 2 do out[j] = MOVE_PASS | hand[me * 2 + j] << 8 | 0xfe << 16 | 0xfe << 24 | tail end
    return 2
  end
  if c8 == n then -- nothing but sails outside the centre: the order found
    for i = 1, n do out[i] = sm[i] end
    return n
  end
  -- where each class starts in the list
  local at = sat
  at[1] = 1
  c2 = c2 + c1
  at[2] = c1 + 1
  c3 = c3 + c2
  at[3] = c2 + 1
  c4 = c4 + c3
  at[4] = c3 + 1
  c5 = c5 + c4
  at[5] = c4 + 1
  c6 = c6 + c5
  at[6] = c5 + 1
  c7 = c7 + c6
  at[7] = c6 + 1
  at[8] = c7 + 1
  for i = 1, n do
    local c = sclass[i]
    local to = at[c]
    out[to] = sm[i]
    at[c] = to + 1
  end
  return n
end
R.search_moves = search_moves

R.game = {
  players = 2,
  new_state = R.new_state,
  copy = R.copy,
  moves = R.moves,
  apply = R.apply,
  undo = R.undo,
  turn = turn,
  terminal = R.terminal,
  evaluate = R.evaluate,
  hash = hash,
  priority = R.priority,
  outcomes = outcomes,
}
-- the game as the engine's search is given it (boardkit/bk_cpu.lua): the same rules, the moves already in the
-- search's order, so no priority function; whose turn it is and whether the game is over as the state's own fields
-- (a search starts after the deal and no sail or pass leads back into it, so turn is to_move there; result is
-- ONGOING, 0, until the game ends), which the player reads without calling a function
R.game.search = {
  players = 2,
  new_state = R.new_state,
  copy = R.copy,
  moves = search_moves,
  apply = R.apply,
  undo = R.undo,
  turn = "to_move",
  terminal = "result",
  evaluate = R.evaluate,
  hash = hash,
  outcomes = outcomes,
}
-- With an engine whose search takes it (cw.SEARCH_VISIT_LEAF is there), a move the search will not look beyond is
-- played, valued and taken back in one call where there were five. No sail or pass leads to a chance event (the
-- deal is over before the first of them), so the state is the end of the game or a fleet's turn.
if cw.SEARCH_VISIT_LEAF then
  local apply, undo, evaluate = R.apply, R.undo, R.evaluate
  local LEAF, TERMINAL = cw.SEARCH_VISIT_LEAF, cw.SEARCH_VISIT_TERMINAL
  R.game.search.visit = function(s, m, sc)
    apply(s, m)
    local over = s.result ~= ONGOING
    evaluate(s, sc)
    undo(s, m)
    return over and TERMINAL or LEAF
  end
end

-- the search options of a CPU level, into the table cw.search_level_options gave
function R.level_options(level, o)
  local depth, mistake, nodes = { 1, 3, 9 }, { 0.40, 0.12, 0 }, { 2000, 30000, 1500000 }
  local l = level < 0 and 0 or level > 2 and 2 or level
  o.max_depth = depth[l + 1]
  o.mistake = mistake[l + 1]
  o.mistake_spread = l == 0 and 4 or 2
  o.max_nodes = nodes[l + 1]
  o.tt_entries = l == 2 and 1 << 18 or 1 << 15
  return o
end

return R
