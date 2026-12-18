-- Meldingenscherm van de speler met het Dialoop-logo (koppelcode, geen verbinding, geen dia's).
-- De agent stuurt:  script-message signage-screen <tekst> [code]
-- Met een code staat die groot in beeld (koppelen). Lege tekst en code: scherm weg.

local overlay = mp.create_osd_overlay("ass-events")
overlay.res_x = 1920
overlay.res_y = 1080

-- Beeldmerk: de D als lus met een pijl en een afspeelknop (64x64, tekenschaal \p3 = coordinaten x4).
-- 'm 0 0 m 256 256' geeft elk deel dezelfde omtrek, zodat de drie delen precies over elkaar vallen.
local BOX = "m 0 0 m 256 256 "
local D = "m 42 96 l 42 208 b 42 216 48 222 56 222 l 124 222 b 176 222 218 180 218 128 b 218 76 176 34 124 34 l 100 34 b 92 34 86 40 86 48 b 86 56 92 62 100 62 l 124 62 b 160 62 190 92 190 128 b 190 164 160 194 124 194 l 70 194 l 70 96 b 70 88 64 82 56 82 b 48 82 42 88 42 96"
local ARROW = "m 50 48 l 98 20 l 98 76"
local PLAY = "m 104 94 l 166 128 l 104 162"

-- ASS-kleuren zijn BGR: wit, koraal #ff6b4a, lichtgrijs #b9b9c2.
local WHITE, CORAL, GREY = "FFFFFF", "4A6BFF", "C2B9B9"

local function shape(x, y, size, color, path)
    local scale = math.floor(size / 64 * 100)
    return string.format("{\\an7\\pos(%d,%d)\\fscx%d\\fscy%d\\bord0\\shad0\\1c&H%s&\\p3}%s%s",
        x, y, scale, scale, color, BOX, path)
end

local function text(an, x, y, size, color, bold, s)
    return string.format("{\\an%d\\pos(%d,%d)\\fnInter\\fs%d\\b%d\\bord0\\shad0\\1c&H%s&}%s",
        an, x, y, size, bold and 1 or 0, color, s)
end

-- Tekst komt van de agent zelf; toch geen ASS-codes doorlaten.
local function plain(s)
    s = s:gsub("\\", "/"):gsub("{", "("):gsub("}", ")")
    return (s:gsub("\n", "\\N"))
end

local function logo(x, y, size)
    return {
        shape(x, y, size, WHITE, D),
        shape(x, y, size, CORAL, ARROW),
        shape(x, y, size, CORAL, PLAY),
    }
end

local function draw(msg, code)
    if msg == "" and code == "" then
        overlay:remove()
        return
    end
    local lines
    if code ~= "" then
        -- Koppelen: logo en naam bovenaan, de code groot in het midden.
        lines = logo(745, 150, 140)
        table.insert(lines, text(4, 915, 220, 92, WHITE, true, "Dialoop"))
        table.insert(lines, text(8, 960, 400, 44, GREY, false, "Koppelcode"))
        table.insert(lines, text(8, 960, 460, 190, WHITE, true, "{\\fsp12}" .. plain(code)))
        table.insert(lines, text(8, 960, 720, 42, WHITE, false, plain(msg)))
    else
        -- Andere meldingen: logo in het midden, de melding eronder.
        lines = logo(890, 250, 140)
        table.insert(lines, text(8, 960, 440, 46, WHITE, false, plain(msg)))
    end
    overlay.data = table.concat(lines, "\n")
    overlay:update()
end

mp.register_script_message("signage-screen", function(msg, code)
    draw(msg or "", code or "")
end)
