-- A flash meter: does an effect strobe? Game-agnostic: copy it into any cartwheel Lua game.
--
-- Feed it, every tick, the value an effect draws (a light's strength, an overlay's opacity, 0..1). A transition is
-- a change of 0.1 or more from the last extreme the other way (changes the same way only stretch the extreme); a
-- flash is a pair of opposing transitions (WCAG 2.3.1 and the Harding test count them so). The meter publishes, as
-- debug fields:
--   fl.<name>_flashes   the most flashes in any one second (60 ticks) so far: at most 3 passes
--   fl.<name>_peak      the strongest value drawn so far (a meter that saw nothing proves nothing)
-- tests/flash.mjs reads them after a ranged romdev run. Its control is the `flash_strobe <name>` debug command,
-- which makes that effect switch on and off every 4 ticks for 2 seconds: the meter must then read more than 3.
local cw = cw
local RING = 32
local M = {}
local meters = {}

-- a meter (in init: it publishes its fields and joins the flash_strobe command)
function M.new(name)
  local m = { name = name, max_flashes = 0, peak = 0, ext = 0, dir = 0, n = 0, strobe = 0, clock = 0, started = false, times = {} }
  for i = 1, RING do m.times[i] = 0 end
  m.f_flashes = cw.debug_field("fl." .. name .. "_flashes", "i32")
  m.f_peak = cw.debug_field("fl." .. name .. "_peak", "f32")
  if #meters == 0 then
    cw.debug_command("flash_strobe", "flash_strobe <effect>: the flash check's control, that effect on and off every 4 ticks for 2 s (flash_meter.lua)",
      function(effect)
        for _, k in ipairs(meters) do
          if k.name == effect then
            k.strobe = 120
            return string.format('{"strobing":"%s","ticks":120}', effect)
          end
        end
        return nil, "usage: flash_strobe <effect> (a flash meter's name, flash_meter.lua)"
      end)
  end
  meters[#meters + 1] = m
  return m
end

-- the value the effect would draw this tick (call it once every tick); returns the value to draw (the control
-- replaces it while it strobes)
function M.feed(m, v)
  local tick = m.clock -- its own clock: one call a tick, never reset with the game
  m.clock = tick + 1
  if m.strobe > 0 then -- the control: the effect forced on and off every 4 ticks
    v = (m.strobe // 4) % 2 == 1 and 1.0 or 0.0
    m.strobe = m.strobe - 1
  end
  if v > m.peak then
    m.peak = v
    cw.debug_set(m.f_peak, v)
  end
  if not m.started then
    m.started = true
    m.ext = v
    m.dir = 0
    return v
  end
  local transition = false
  local dir, ext = m.dir, m.ext
  if dir > 0 and v > ext then m.ext = v -- still rising: the extreme stretches
  elseif dir < 0 and v < ext then m.ext = v -- still falling
  elseif dir <= 0 and v - ext >= 0.1 then m.dir = 1; m.ext = v; transition = true
  elseif dir >= 0 and ext - v >= 0.1 then m.dir = -1; m.ext = v; transition = true
  end
  local times = m.times
  if transition then
    times[m.n % RING + 1] = tick
    m.n = m.n + 1
  end
  local in_second, have = 0, m.n < RING and m.n or RING
  for i = 1, have do
    if tick - times[i] < 60 then in_second = in_second + 1 end
  end
  local flashes = in_second // 2
  if flashes > m.max_flashes then
    m.max_flashes = flashes
    cw.debug_set(m.f_flashes, flashes)
  end
  return v
end

return M
