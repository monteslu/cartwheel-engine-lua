-- The player with no game packed onto it: one still screen that says what it is and how a game gets here.
-- tools/pack.mjs replaces this pack with a game's.
local cw = cw
local title = { size = 0, outline_width = 0, wrap_width = 0, align = 0, color = { r = 1, g = 0.84, b = 0.40, a = 1 } }
local body = { size = 0, outline_width = 0, wrap_width = 0, align = 0, color = { r = 0.96, g = 0.96, b = 0.96, a = 1 } }

function render()
  cw.r2d_begin()
  local w, h = cw.r2d_canvas_size()
  local font = cw.ui_font_sans()
  local size = h * 0.045
  title.size, body.size = size * 1.4, size
  title.wrap_width, body.wrap_width = w * 0.8, w * 0.8
  local x, y = w * 0.1, h * 0.3
  cw.r2d_text(font, "cartwheel Lua player", x, y, title)
  cw.r2d_text(font, "No game is packed onto this player.", x, y + size * 2.6, body)
  cw.r2d_text(font, "Pack one with:  node tools/pack.mjs <game directory>", x, y + size * 4.2, body)
  cw.r2d_end()
end
