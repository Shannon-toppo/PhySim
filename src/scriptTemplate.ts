// Starter Stormworks microcontroller Lua script templates for PhySim.
// Pure, vscode-free module so tests and commands can share the same source.

export type ScriptTemplateKind = "physics-hud" | "minimal";

const PHYSICS_HUD_TEMPLATE = `-- Stormworks Physics Sensor HUD
-- Press F6 to run in PhySim, F7 to build for Stormworks.

---@section __LB_SIMULATOR_ONLY__
do
    require("PhySim")
    local phys = PhySim:new()
    simulator:setScreen(1, "3x3")

    function onLBSimulatorTick(simulator, ticks)
        phys:update()
        phys:injectAsInputs(simulator, 1)
    end
end
---@endsection

local heading = 0
local speed = 0
local altitude = 0
local pitch = 0
local roll = 0

function onTick()
    -- Physics Sensor channels (CH1-17):
    -- CH1-3: position X/Y/Z [m], CH13: speed [m/s]
    -- CH15: pitch tilt [rot], CH16: roll tilt [rot], CH17: compass [rot]
    altitude = input.getNumber(2)
    speed = input.getNumber(13)
    pitch = input.getNumber(15) * 360
    roll = input.getNumber(16) * 360
    heading = (-input.getNumber(17) * 360) % 360
end

function onDraw()
    local w, h = screen.getWidth(), screen.getHeight()

    screen.setColor(10, 14, 20)
    screen.drawClear()

    -- Header bar
    screen.setColor(20, 34, 52)
    screen.drawRectF(0, 0, w, 10)
    screen.setColor(90, 220, 255)
    screen.drawText(4, 2, "PHYSIM HUD")

    -- Attitude horizon indicator
    local boxX, boxY = 6, 14
    local boxW, boxH = w - 12, 28
    local cx, cy = boxX + boxW / 2, boxY + boxH / 2
    local rad = math.rad(roll)
    local dx = math.cos(rad) * 16
    local dy = math.sin(rad) * 16
    local offsetY = math.max(-10, math.min(10, pitch * 0.25))

    screen.setColor(16, 24, 34)
    screen.drawRectF(boxX, boxY, boxW, boxH)
    screen.setColor(45, 70, 95)
    screen.drawRect(boxX, boxY, boxW - 1, boxH - 1)

    screen.setColor(70, 220, 150)
    screen.drawLine(cx - dx, cy + offsetY - dy, cx + dx, cy + offsetY + dy)

    screen.setColor(255, 200, 60)
    screen.drawLine(cx - 4, cy, cx - 1, cy)
    screen.drawLine(cx + 2, cy, cx + 5, cy)
    screen.drawRectF(cx, cy, 1, 1)

    -- Numeric telemetry readouts
    local hdgDeg = math.floor(heading + 0.5) % 360
    screen.setColor(220, 235, 245)
    screen.drawText(6, 48, string.format("HDG %03d", hdgDeg))
    screen.setColor(110, 235, 160)
    screen.drawText(6, 58, string.format("SPD %5.1f m/s", speed))
    screen.setColor(255, 210, 110)
    screen.drawText(6, 68, string.format("ALT %5.1f m", altitude))
    screen.setColor(150, 175, 200)
    screen.drawText(6, 78, string.format("PIT %+4.0f ROL %+4.0f", pitch, roll))
end
`;

const MINIMAL_TEMPLATE = `-- Stormworks Microcontroller Script
-- Press F6 to run in PhySim, F7 to build for Stormworks.

---@section __LB_SIMULATOR_ONLY__
do
    require("PhySim")
    local phys = PhySim:new()
    simulator:setScreen(1, "3x3")

    function onLBSimulatorTick(simulator, ticks)
        phys:update()
        phys:injectAsInputs(simulator, 1)
    end
end
---@endsection

function onTick()
    -- Read Physics Sensor channels via input.getNumber(1..17)
    -- and write outputs via output.setNumber / output.setBool.
end

function onDraw()
    local w, h = screen.getWidth(), screen.getHeight()
    screen.setColor(12, 16, 22)
    screen.drawClear()
    screen.setColor(220, 230, 240)
    screen.drawTextBox(0, 0, w, h, "READY", 0, 0)
end
`;

/**
 * Return a clean, ready-to-run, ASCII-only Stormworks Lua starter script.
 * Defaults to `"physics-hud"`.
 */
export function createMicrocontrollerScript(kind: ScriptTemplateKind = "physics-hud"): string {
  switch (kind) {
    case "physics-hud":
      return PHYSICS_HUD_TEMPLATE;
    case "minimal":
      return MINIMAL_TEMPLATE;
  }
}
