---@meta
-- PhySim — Stormworks Physics Sensor Sim Lua module type definitions.
-- Coordinates are Stormworks left-handed: +X East, +Y Up, +Z North.
-- Rotations are intrinsic Euler XYZ in radians, normalized to [-pi, pi).
-- Linear velocities are in m/tick; angular velocities are in rad/tick (60 ticks/sec).

---Singleton bridge between the PhySim VS Code panel and a microcontroller script.
---Load with `require("PhySim")` inside a `---@section __LB_SIMULATOR_ONLY__` block.
---@class PhySim
---@field isAlive boolean True while the PhySim host session is active.
PhySim = {}

---Initialize (or reset) and return the PhySim singleton.
---`host` and `port` are accepted and ignored for backward compatibility with older versions.
---@param host? string Ignored legacy parameter
---@param port? integer Ignored legacy parameter
---@return PhySim
function PhySim:new(host, port) end

---Pull the latest pose, velocities, and tick rate from the PhySim host.
---Call once per tick inside `onLBSimulatorTick()` before reading or injecting values.
function PhySim:update() end

---Return the ticks per second the PhySim panel is currently running at (60 = real time).
---@return number tps
function PhySim:tickRate() end

---Return the current world position in meters (`+X` East, `+Y` Up, `+Z` North).
---@return number x
---@return number y
---@return number z
function PhySim:position() end

---Return the current intrinsic Euler XYZ rotation in radians, normalized to `[-pi, pi)`.
---@return number rx Pitch (rotation around X) in radians
---@return number ry Yaw (rotation around Y) in radians
---@return number rz Roll (rotation around Z) in radians
function PhySim:rotation() end

---Return the current linear velocity in meters per tick (`m/s = v * 60`).
---@return number vx
---@return number vy
---@return number vz
function PhySim:velocity() end

---Return the current angular velocity in radians per tick (`rad/s = a * 60`).
---@return number ax
---@return number ay
---@return number az
function PhySim:angularVelocity() end

---Write all 17 Stormworks Physics Sensor channels into the simulator's composite numeric inputs.
---
---Channel layout (relative to `startCh`, 1-based):
--- - `startCh + 0..2`  (CH 1-3):  Position X/Y/Z [m]
--- - `startCh + 3..5`  (CH 4-6):  Euler XYZ rotation X/Y/Z [rad, -pi..pi)
--- - `startCh + 6..8`  (CH 7-9):  Linear velocity X/Y/Z [m/tick]
--- - `startCh + 9..11` (CH 10-12): Angular velocity X/Y/Z [rad/tick]
--- - `startCh + 12`    (CH 13):   Absolute linear speed [m/s]
--- - `startCh + 13`    (CH 14):   Absolute angular speed [RPS]
--- - `startCh + 14`    (CH 15):   Forward tilt (+Z from horizontal) [rotations]
--- - `startCh + 15`    (CH 16):   Right tilt (+X from horizontal, roll-right positive) [rotations]
--- - `startCh + 16`    (CH 17):   Compass bearing of +Z (N=0, W=+0.25, S=+/-0.5, E=-0.25) [rotations]
---@param simulator Simulator The `simulator` object passed to `onLBSimulatorTick`
---@param startCh? integer Starting composite channel (default 1; writes `startCh..startCh+16`)
function PhySim:injectAsInputs(simulator, startCh) end

---No-op cleanup method retained for compatibility with scripts written for earlier versions.
function PhySim:close() end

---Write position (meters) and Euler XYZ rotation (radians) back to the PhySim gizmo.
---Useful for closed-loop plant simulation driven from `onLBSimulatorTick()`.
---@param px number Position X in meters (+X East)
---@param py number Position Y in meters (+Y Up)
---@param pz number Position Z in meters (+Z North)
---@param rx number Rotation X in radians
---@param ry number Rotation Y in radians
---@param rz number Rotation Z in radians
function PhySim:setPose(px, py, pz, rx, ry, rz) end

---Write world position in meters (`+X` East, `+Y` Up, `+Z` North) back to the PhySim gizmo.
---@param x number
---@param y number
---@param z number
function PhySim:setPosition(x, y, z) end

---Write intrinsic Euler XYZ rotation in radians back to the PhySim gizmo.
---@param rx number
---@param ry number
---@param rz number
function PhySim:setRotation(rx, ry, rz) end

---Write linear velocity (m/tick) and optional angular velocity (rad/tick) back to the PhySim gizmo.
---@param vx number Linear velocity X in m/tick
---@param vy number Linear velocity Y in m/tick
---@param vz number Linear velocity Z in m/tick
---@param ax? number Angular velocity X in rad/tick
---@param ay? number Angular velocity Y in rad/tick
---@param az? number Angular velocity Z in rad/tick
function PhySim:setVelocity(vx, vy, vz, ax, ay, az) end

---Add a delta linear velocity `(dvx, dvy, dvz)` in m/tick to the PhySim gizmo's current linear velocity.
---@param dvx number
---@param dvy number
---@param dvz number
function PhySim:addVelocity(dvx, dvy, dvz) end

---Add a delta angular velocity `(dax, day, daz)` in rad/tick to the PhySim gizmo's current angular velocity.
---@param dax number
---@param day number
---@param daz number
function PhySim:addAngularVelocity(dax, day, daz) end
