-- boardkit in Lua: a game's rules, as the kit and the engine's game-tree search take them (the C kit's bk_game.h).
--
-- The rules of a game are one table `g` of functions over a state, and the state is a Lua table the game makes:
--   g.players            1..4
--   g.new_state()        an empty state table (the kit copies into it)
--   g.copy(dst, src)     every field of src into dst (dst keeps its own sub-tables)
--   g.moves(s, out)      the legal moves of the seat to move into out[1..n], in a fixed order; returns n
--   g.apply(s, move)     plays a move (or a chance outcome) in place
--   g.undo(s, move)      optional: takes apply back exactly
--   g.turn(s)            who decides next: 0..players-1, or M.CHANCE
--   g.terminal(s)        true when the game is over
--   g.evaluate(s, sc)    every seat's value of the state into sc[1..players]
--   g.hash(s)            a 64-bit key of the state (whose turn it is included)
--   g.priority(s, move)  optional: move ordering for the search, higher first
--   g.outcomes(s, out, w) optional: the outcomes of a pending chance event into out[1..n] with weights w[1..n]
--   g.search             optional: the same game as the engine's search should be given it, a table of the functions
--                        above. The search sorts a position's moves by g.priority, one call a move: a game whose
--                        search.moves lists them already in that order (higher priority first, equal ones in g.moves'
--                        order) and has no priority is searched the same way with far fewer calls; its turn and
--                        terminal may be the names of state fields that hold the answer (cw.search_new reads them
--                        without a call)
-- A move is a 64-bit integer the game packs (M.move_pack, M.move_field), exactly as the C kit packs it, so a move
-- means the same number in both.
--
-- The engine's search takes such a table as it is: cw.search_new(g, options), cw.search_start(search, state). The
-- player keeps a state table for every block of bytes the search owns (it has copy and hash from the game), so the
-- search asks the Lua rules what it asks the C rules, in the same order, and gives the answer the C rules give.
local cw = cw
local M = {}

M.CHANCE = cw.SEARCH_CHANCE
M.MOVE_NONE = -1 -- UINT64_MAX as a Lua integer
M.MAX_MOVES = cw.SEARCH_MAX_MOVES
M.MAX_SEATS = cw.SEARCH_MAX_PLAYERS
M.WIN, M.LOSS = cw.SEARCH_WIN, cw.SEARCH_LOSS

-- up to eight 8-bit fields in a move (field 0 lowest), and one read back
function M.move_pack(f0, f1, f2, f3, f4, f5, f6, f7)
  return (f0 & 0xff) | (f1 & 0xff) << 8 | (f2 & 0xff) << 16 | (f3 & 0xff) << 24 | (f4 & 0xff) << 32 | (f5 & 0xff) << 40 |
         (f6 & 0xff) << 48 | (f7 & 0xff) << 56
end
function M.move_field(m, i) return (m >> (8 * i)) & 0xff end

function M.is_legal(g, s, move, scratch)
  if g.terminal(s) or g.turn(s) == M.CHANCE then return false end
  local n = g.moves(s, scratch)
  for i = 1, n do
    if scratch[i] == move then return true end
  end
  return false
end

-- a seed from two values (a match seed and a seat, a state hash): the engine's hash over both, as the C kit mixes them
function M.seed_mix(a, b) return cw.hash_bytes(string.pack("<i8i8", a, b), 0x6b6974) end

return M
