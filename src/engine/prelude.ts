// The Lua that runs before the user's script: LifeBoatAPI's `simulator` object,
// rebuilt on the engine's host controls.
//
// Derived from Stormworks Lua with LifeBoatAPI by Nameous Changey
// (Boost Software License 1.0; see THIRD_PARTY_NOTICES.md).
//
// Scripts written for LifeBoatAPI's simulator configure it through a global
// `simulator` (`simulator:setScreen(1, "3x3")`, `simulator:setProperty(...)`)
// and feed inputs from `onLBSimulatorTick(simulator, ticks)`. Keeping that
// surface is what lets an existing project run unchanged.
//
// Two tables come from the host (see runner.ts):
//   __physim       the engine's control namespace: setInputNumber/Bool,
//                  getInputNumber/Bool, setProperty. Changes are visible to
//                  input.* / property.* immediately, within the same tick.
//   __physim_host  PhySim's own synchronous callbacks: screens, touch, pose.
//
// Behaviour kept from LifeBoatAPI's Simulator.lua:
//   - every tick, monitor 1's touch state is written to bool 1-2 / number 1-6
//     first, then onLBSimulatorTick runs, then onTick;
//   - a channel the script has set itself is never overwritten by those
//     defaults again (the override is sticky for the whole run);
//   - setInput* with nil is ignored; an index outside 1..32 is an error.
//
// One thing LifeBoatAPI had no counterpart for: inputs held by the host (the
// AI tools set composite channels from outside the script). They are written
// after the touch defaults and before onLBSimulatorTick, and like the defaults
// they never touch a channel the script has set itself — the script wins.
//
// The buttons, toggles and sliders of STORMWORKS_Simulator.exe's window are
// kept as state the host holds (engine/controls.ts): the three getters ask the
// host, which is also how the panel learns which controls a script uses.

export const PRELUDE_CHUNK = "@physim:prelude";

/** Called by the host once per tick, before onTick. */
export const PRELUDE_TICK = "__physim_tick";

export const PRELUDE_SOURCE = String.raw`
local ctl, host = __physim, __physim_host
local overriddenNumbers, overriddenBools = {}, {}

local function checkIndex(index, kind)
    if type(index) ~= "number" then
        error("Input index must be a number, setting " .. kind, 3)
    end
    if index > 32 then error("Index > 32 for input " .. tostring(index) .. " setting " .. kind, 3) end
    if index < 1 then error("Index < 1 for input " .. tostring(index) .. " setting " .. kind, 3) end
end

local function touchScreen(screenNumber)
    screenNumber = screenNumber or 1
    local poweredOn, portrait, width, height, isTouched, isTouchedAlt, x, y, xAlt, yAlt = host.screen(screenNumber)
    return {
        screenNumber = screenNumber,
        poweredOn    = poweredOn,
        portrait     = portrait,
        width        = width,
        height       = height,
        isTouched    = isTouched,
        isTouchedAlt = isTouchedAlt,
        touchX       = x,
        touchY       = y,
        touchAltX    = xAlt,
        touchAltY    = yAlt,
    }
end

-- The game's map.* helpers, which the engine leaves to its host. The formulas
-- (and the rounding down to whole units) are LifeBoatAPI's, so a script reads
-- the same numbers here as it did in that simulator.
if map == nil then
    local function numbers(...)
        if select("#", ...) < 7 then return false end
        for i = 1, 7 do
            local v = select(i, ...)
            if type(v) ~= "number" or v ~= v then return false end
        end
        return true
    end
    map = {
        screenToMap = function(...)
            if not numbers(...) then return end
            local mapX, mapY, zoom, screenWidth, screenHeight, pixelX, pixelY = ...
            local metersPerPixel = (zoom * 1000) / screenWidth
            return math.floor(mapX + metersPerPixel * (pixelX - screenWidth / 2)),
                   math.floor(mapY + metersPerPixel * (pixelY - screenHeight / 2))
        end,
        mapToScreen = function(...)
            if not numbers(...) then return end
            local mapX, mapY, zoom, screenWidth, screenHeight, worldX, worldY = ...
            local pixelsPerMeter = screenWidth / (zoom * 1000)
            return math.floor(screenWidth / 2 + pixelsPerMeter * (worldX - mapX)),
                   math.floor(screenHeight / 2 + pixelsPerMeter * (worldY - mapY))
        end,
    }
end

simulator = {
    getTouchScreen = function(self, screenNumber) return touchScreen(screenNumber) end,
    getIsClicked   = function(self, buttonNumber) return host.control(0, buttonNumber) end,
    getIsToggled   = function(self, buttonNumber) return host.control(1, buttonNumber) end,
    getSlider      = function(self, sliderNumber) return host.control(2, sliderNumber) end,

    -- The tick rate belongs to the panel's speed control, and every tick is drawn.
    setFrameRate   = function(self, frameSkip, tickRate, sendOutputSkip) end,

    setInputBool = function(self, index, value)
        checkIndex(index, "bool")
        overriddenBools[index] = true
        if value ~= nil then ctl.setInputBool(index, value and true or false) end
    end,

    setInputNumber = function(self, index, value)
        checkIndex(index, "number")
        overriddenNumbers[index] = true
        if value ~= nil then
            if type(value) ~= "number" then
                error("Input " .. tostring(index) .. " must be set to a number, got " .. type(value), 2)
            end
            ctl.setInputNumber(index, value)
        end
    end,

    setProperty = function(self, label, value)
        local kind = type(value)
        if kind ~= "string" and kind ~= "boolean" and kind ~= "number" then
            error("Stormworks properties must be Numbers, Strings or Booleans, when you tried to set property: " .. tostring(label), 2)
        end
        ctl.setProperty(tostring(label), value)
        if host.propertyChanged then host.propertyChanged() end
    end,

    setScreen = function(self, screenNumber, screenSize, poweredOn, portrait)
        return host.setScreen(screenNumber or 1, tostring(screenSize), poweredOn ~= false, portrait and true or false)
    end,

    exit = function(self) host.exit() end,
}

-- Calls in the wrong phase (input.* / output.* outside onTick, screen.*
-- outside onDraw) are the engine's own Lua errors since 0.5.0, with the
-- game's messages (card H, doc/ingame-findings.md §11). Nothing to add here.

local function applyTickInputs(width, height, isTouched, isTouchedAlt, x, y, xAlt, yAlt, ...)
    if not overriddenBools[1] then ctl.setInputBool(1, isTouched) end
    if not overriddenBools[2] then ctl.setInputBool(2, isTouchedAlt) end
    if not overriddenNumbers[1] then ctl.setInputNumber(1, width) end
    if not overriddenNumbers[2] then ctl.setInputNumber(2, height) end
    if not overriddenNumbers[3] then ctl.setInputNumber(3, x) end
    if not overriddenNumbers[4] then ctl.setInputNumber(4, y) end
    if not overriddenNumbers[5] then ctl.setInputNumber(5, xAlt) end
    if not overriddenNumbers[6] then ctl.setInputNumber(6, yAlt) end

    -- Inputs the host holds: (isBool, index, value) triples.
    local n = select("#", ...)
    if n > 0 then
        local held = { ... }
        for i = 1, n, 3 do
            local index, value = held[i + 1], held[i + 2]
            if held[i] then
                if not overriddenBools[index] then ctl.setInputBool(index, value) end
            elseif not overriddenNumbers[index] then
                ctl.setInputNumber(index, value)
            end
        end
    end
end

function ${PRELUDE_TICK}(ticks)
    applyTickInputs(host.tickInputs())

    local onSimulate = onLBSimulatorTick
    if onSimulate then onSimulate(simulator, ticks) end
end
`;
