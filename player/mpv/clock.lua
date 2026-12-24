-- Klok over de video. De agent zet hem aan of uit met:
--   script-message signage-clock on|off <plek> [clips] [scherm] [verborgen]
-- <plek> is top-left, top-right, bottom-left, bottom-right of footer. [clips] is een kommalijst
-- met de sha's van de clips die de balk onderin hebben. Bij footer staat de klok midden in die
-- balk (op een dia zonder balk rechtsonder); bij een hoek onderin staat hij net boven de balk.
-- [scherm] is liggend (standaard), klein (zoals een Smart Clock: alles anderhalf keer zo groot),
-- staand-rechtsom of staand-linksom. Bij een staand scherm
-- staat de dia (1080x1920) gedraaid in de clip; de klok draait dan mee.
-- [verborgen] is een kommalijst met sha's van clips waarop de klok uit staat.

local overlay = mp.create_osd_overlay("ass-events")
overlay.res_x = 1920
overlay.res_y = 1080
local enabled = false
local position = "top-right"
local footer_clips = ""
local footer_set = {}
local hidden_clips = ""
local hidden_set = {}
local screen = "liggend"
local timer = nil

-- ASS-uitlijning: 7 = linksboven, 9 = rechtsboven, 1 = linksonder, 3 = rechtsonder.
local align = { ["top-left"] = 7, ["top-right"] = 9, ["bottom-left"] = 1, ["bottom-right"] = 3 }
-- Plek van de tekst bij die uitlijning (marge 40 opzij, 32 boven/onder).
local anchor = { [7] = { 40, 32 }, [9] = { 1880, 32 }, [1] = { 40, 1048 }, [3] = { 1880, 1048 } }

-- Balk onderin is 120 px hoog (server/src/templates.ts, FOOTER_H): midden op y = 1020.
local BAR_Y = 1020
local BAR_H = 120
-- Klein scherm: zoveel groter staat alles op de dia (server/src/templates.ts, SMALL_WIDTHS).
local SMALL = 1.5

local function current_sha()
    local path = mp.get_property("path") or ""
    return path:match("([0-9a-f]+)%.mp4$")
end

local function current_in_bar()
    local sha = current_sha()
    return sha ~= nil and footer_set[sha] == true
end

local function current_hidden()
    local sha = current_sha()
    return sha ~= nil and hidden_set[sha] == true
end

local function to_set(list)
    local set = {}
    for sha in list:gmatch("[0-9a-f]+") do
        set[sha] = true
    end
    return set
end

-- Staand: plek op de staande dia (1080x1920) naar het scherm (1920x1080), plus draaiing (ASS \frz).
local function portrait_point(px, py)
    if screen == "staand-rechtsom" then
        -- Beeld linksom gedraaid in de clip (tv hangt rechtsom).
        return py, 1080 - px, 90
    end
    return 1920 - py, px, -90
end

-- Midden van de klok op een staande dia, per hoek (tekst ongeveer 170 x 64 px).
local portrait_center = {
    ["top-left"] = { 125, 64 }, ["top-right"] = { 955, 64 },
    ["bottom-left"] = { 125, 1856 }, ["bottom-right"] = { 955, 1856 },
}

local function draw_portrait(now)
    local x, y, rot
    if position == "footer" and current_in_bar() then
        -- Rechts in de balk (de dia laat daar ruimte vrij).
        x, y, rot = portrait_point(955, 1860)
        overlay.data = string.format("{\\an5\\pos(%d,%d)\\frz%d\\fs56\\b1\\bord0\\shad0\\1c&HFFFFFF&\\fnInter}%s", x, y, rot, now)
    else
        local c = portrait_center[position] or portrait_center["bottom-right"]
        local cy = c[2]
        -- Hoek onderin op een dia met balk: net boven de balk.
        if cy > 960 and current_in_bar() then
            cy = cy - BAR_H
        end
        x, y, rot = portrait_point(c[1], cy)
        overlay.data = string.format("{\\an5\\pos(%d,%d)\\frz%d\\fs64\\b1\\bord4\\3c&H000000&\\1c&HFFFFFF&\\shad0\\fnInter}%s", x, y, rot, now)
    end
    overlay:update()
end

local function draw()
    if not enabled or current_hidden() then
        overlay:remove()
        return
    end
    local now = os.date("%H:%M")
    if screen ~= "liggend" and screen ~= "klein" then
        draw_portrait(now)
        return
    end
    local k = screen == "klein" and SMALL or 1
    if position == "footer" and current_in_bar() then
        -- Wit op de hoofdkleur van de balk, net als de naam ernaast; geen rand nodig.
        overlay.data = string.format("{\\an5\\pos(960,%d)\\fs%d\\b1\\bord0\\shad0\\1c&HFFFFFF&\\fnInter}%s", 1080 - (1080 - BAR_Y) * k, 56 * k, now)
    else
        local a = align[position] or 3
        local p = anchor[a]
        -- Klein scherm: ook de marge tot de rand en de balk zijn groter.
        local x = p[1] > 960 and 1920 - (1920 - p[1]) * k or p[1] * k
        local y = p[2] > 540 and 1080 - (1080 - p[2]) * k or p[2] * k
        -- Hoek onderin op een dia met balk: net boven de balk, niet over de naam erin.
        if a <= 3 and current_in_bar() then
            y = y - BAR_H * k
        end
        -- Witte tijd met een donkere rand, zodat hij op elke achtergrond leesbaar is.
        overlay.data = string.format("{\\an%d\\pos(%d,%d)\\fs%d\\b1\\bord4\\3c&H000000&\\1c&HFFFFFF&\\shad0\\fnInter}%s", a, x, y, 64 * k, now)
    end
    overlay:update()
end

mp.register_script_message("signage-clock", function(state, pos, clips, scr, hidden)
    local new_enabled = state == "on"
    local new_position = pos or position
    local new_clips = clips or ""
    local new_screen = scr or "liggend"
    local new_hidden = hidden or ""
    if new_screen ~= "staand-rechtsom" and new_screen ~= "staand-linksom" and new_screen ~= "klein" then
        new_screen = "liggend"
    end
    if new_enabled == enabled and new_position == position and new_clips == footer_clips and new_screen == screen and new_hidden == hidden_clips then
        return
    end
    enabled = new_enabled
    position = new_position
    screen = new_screen
    footer_clips = new_clips
    footer_set = to_set(new_clips)
    hidden_clips = new_hidden
    hidden_set = to_set(new_hidden)
    if timer then
        timer:kill()
        timer = nil
    end
    if enabled then
        timer = mp.add_periodic_timer(5, draw)
    end
    draw()
end)

-- Andere clip: meteen op de goede plek zetten (balk of hoek), of weghalen als hij daar uit staat.
mp.observe_property("path", "string", function()
    if enabled then
        draw()
    end
end)
