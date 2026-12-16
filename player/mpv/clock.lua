-- Klok over de video. De agent zet hem aan of uit met:
--   script-message signage-clock on|off top-left|top-right|bottom-left|bottom-right

local overlay = mp.create_osd_overlay("ass-events")
local enabled = false
local position = "top-right"
local timer = nil

-- ASS-uitlijning: 7 = linksboven, 9 = rechtsboven, 1 = linksonder, 3 = rechtsonder.
local align = { ["top-left"] = 7, ["top-right"] = 9, ["bottom-left"] = 1, ["bottom-right"] = 3 }

local function draw()
    if not enabled then
        overlay:remove()
        return
    end
    overlay.res_x = 1920
    overlay.res_y = 1080
    local a = align[position] or 9
    -- Witte tijd met een donkere rand, zodat hij op elke achtergrond leesbaar is.
    overlay.data = string.format("{\\an%d\\fs64\\b1\\bord4\\3c&H000000&\\1c&HFFFFFF&\\shad0\\fnInter}%s", a, os.date("%H:%M"))
    overlay:update()
end

mp.register_script_message("signage-clock", function(state, pos)
    local new_enabled = state == "on"
    local new_position = pos or position
    if new_enabled == enabled and new_position == position then
        return
    end
    enabled = new_enabled
    position = new_position
    if timer then
        timer:kill()
        timer = nil
    end
    if enabled then
        timer = mp.add_periodic_timer(5, draw)
    end
    draw()
end)
