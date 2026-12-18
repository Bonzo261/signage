-- Klok over de video. De agent zet hem aan of uit met:
--   script-message signage-clock on|off <plek> [clips]
-- <plek> is top-left, top-right, bottom-left, bottom-right of footer. Bij footer staat de
-- klok midden in de balk onderin de dia; [clips] is dan een kommalijst met de sha's van de
-- clips die die balk hebben. Op een dia zonder balk staat hij rechtsonder.

local overlay = mp.create_osd_overlay("ass-events")
overlay.res_x = 1920
overlay.res_y = 1080
local enabled = false
local position = "top-right"
local footer_clips = ""
local footer_set = {}
local timer = nil

-- ASS-uitlijning: 7 = linksboven, 9 = rechtsboven, 1 = linksonder, 3 = rechtsonder.
local align = { ["top-left"] = 7, ["top-right"] = 9, ["bottom-left"] = 1, ["bottom-right"] = 3 }
-- Plek van de tekst bij die uitlijning (marge 40 opzij, 32 boven/onder).
local anchor = { [7] = { 40, 32 }, [9] = { 1880, 32 }, [1] = { 40, 1048 }, [3] = { 1880, 1048 } }

-- Balk onderin is 120 px hoog (server/src/templates.ts, FOOTER_H): midden op y = 1020.
local BAR_Y = 1020

local function current_in_bar()
    local path = mp.get_property("path") or ""
    local sha = path:match("([0-9a-f]+)%.mp4$")
    return sha ~= nil and footer_set[sha] == true
end

local function draw()
    if not enabled then
        overlay:remove()
        return
    end
    local now = os.date("%H:%M")
    if position == "footer" and current_in_bar() then
        -- Wit op de hoofdkleur van de balk, net als de naam ernaast; geen rand nodig.
        overlay.data = string.format("{\\an5\\pos(960,%d)\\fs56\\b1\\bord0\\shad0\\1c&HFFFFFF&\\fnInter}%s", BAR_Y, now)
    else
        local a = align[position] or 3
        local p = anchor[a]
        -- Witte tijd met een donkere rand, zodat hij op elke achtergrond leesbaar is.
        overlay.data = string.format("{\\an%d\\pos(%d,%d)\\fs64\\b1\\bord4\\3c&H000000&\\1c&HFFFFFF&\\shad0\\fnInter}%s", a, p[1], p[2], now)
    end
    overlay:update()
end

mp.register_script_message("signage-clock", function(state, pos, clips)
    local new_enabled = state == "on"
    local new_position = pos or position
    local new_clips = clips or ""
    if new_enabled == enabled and new_position == position and new_clips == footer_clips then
        return
    end
    enabled = new_enabled
    position = new_position
    footer_clips = new_clips
    footer_set = {}
    for sha in new_clips:gmatch("[0-9a-f]+") do
        footer_set[sha] = true
    end
    if timer then
        timer:kill()
        timer = nil
    end
    if enabled then
        timer = mp.add_periodic_timer(5, draw)
    end
    draw()
end)

-- Andere clip: meteen op de goede plek zetten (balk of hoek).
mp.observe_property("path", "string", function()
    if enabled and position == "footer" then
        draw()
    end
end)
