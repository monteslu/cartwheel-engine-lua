-- stub (the view agent replaces it)
local M = { IMPACT_WATER = 0, IMPACT_WOOD = 1, IMPACT_LAND = 2 }
function M.init(root) end
function M.reset(root) end
function M.cannon(x, y, z, dx, dz) end
function M.impact(kind, x, y, z, dx, dz) end
function M.damage_smoke(x, y, z) end
return M
