---@meta
-- Stormworks: Build and Rescue — Vehicle Microcontroller Lua & LifeBoatAPI Simulator
-- LuaLS (sumneko.lua) type definitions bundled with PhySim.

---Composite input channels (1..32). Only valid inside `onTick`.
---@class StormworksInput
input = {}

---Read a numeric value from composite input channel `index` (1..32).
---Only valid inside `onTick()`.
---@param index integer Channel index in 1..32
---@return number
function input.getNumber(index) end

---Read a boolean value from composite input channel `index` (1..32).
---Only valid inside `onTick()`.
---@param index integer Channel index in 1..32
---@return boolean
function input.getBool(index) end

---Composite output channels (1..32). Only valid inside `onTick`.
---@class StormworksOutput
output = {}

---Write a numeric value to composite output channel `index` (1..32).
---Only valid inside `onTick()`.
---@param index integer Channel index in 1..32
---@param value number
function output.setNumber(index, value) end

---Write a boolean value to composite output channel `index` (1..32).
---Only valid inside `onTick()`.
---@param index integer Channel index in 1..32
---@param value boolean
function output.setBool(index, value) end

---Microcontroller property readers. Valid in any phase.
---@class StormworksProperty
property = {}

---Read a numeric microcontroller property by label. Returns `0` if unset.
---@param label string Property name
---@return number
function property.getNumber(label) end

---Read a boolean microcontroller property by label. Returns `false` if unset.
---@param label string Property name
---@return boolean
function property.getBool(label) end

---Read a text microcontroller property by label. Returns `""` if unset.
---@param label string Property name
---@return string
function property.getText(label) end

---Monitor drawing API. Only valid inside `onDraw`.
---@class StormworksScreen
screen = {}

---Set the active drawing color (RGBA, 0..255). `a` defaults to 255.
---@param r number Red component (0..255)
---@param g number Green component (0..255)
---@param b number Blue component (0..255)
---@param a? number Alpha component (0..255, default 255)
function screen.setColor(r, g, b, a) end

---Fill the entire screen with the current drawing color.
function screen.drawClear() end

---Draw a 1px line from `(x1, y1)` to `(x2, y2)`.
---@param x1 number
---@param y1 number
---@param x2 number
---@param y2 number
function screen.drawLine(x1, y1, x2, y2) end

---Draw an outlined circle centered at `(x, y)` with the given radius.
---@param x number
---@param y number
---@param radius number
function screen.drawCircle(x, y, radius) end

---Draw a filled circle centered at `(x, y)` with the given radius.
---@param x number
---@param y number
---@param radius number
function screen.drawCircleF(x, y, radius) end

---Draw an outlined rectangle with top-left corner `(x, y)`.
---@param x number
---@param y number
---@param width number
---@param height number
function screen.drawRect(x, y, width, height) end

---Draw a filled rectangle with top-left corner `(x, y)`.
---@param x number
---@param y number
---@param width number
---@param height number
function screen.drawRectF(x, y, width, height) end

---Draw an outlined triangle with vertices `(x1, y1)`, `(x2, y2)`, `(x3, y3)`.
---@param x1 number
---@param y1 number
---@param x2 number
---@param y2 number
---@param x3 number
---@param y3 number
function screen.drawTriangle(x1, y1, x2, y2, x3, y3) end

---Draw a filled triangle with vertices `(x1, y1)`, `(x2, y2)`, `(x3, y3)`.
---@param x1 number
---@param y1 number
---@param x2 number
---@param y2 number
---@param x3 number
---@param y3 number
function screen.drawTriangleF(x1, y1, x2, y2, x3, y3) end

---Draw text using the Stormworks 4x5 bitmap font starting at `(x, y)`.
---@param x number
---@param y number
---@param text string
function screen.drawText(x, y, text) end

---Draw word-wrapped text inside the rectangle `(x, y, w, h)`.
---@param x number
---@param y number
---@param w number
---@param h number
---@param text string
---@param h_align? number Horizontal alignment: -1 = left, 0 = center, 1 = right
---@param v_align? number Vertical alignment: -1 = top, 0 = middle, 1 = bottom
function screen.drawTextBox(x, y, w, h, text, h_align, v_align) end

---Draw the world map centered at world coordinates `(x, y)` with zoom `zoom` (0.1..50 km).
---@param x number World X coordinate in meters
---@param y number World Z coordinate in meters
---@param zoom number Map zoom level in kilometers (0.1..50)
function screen.drawMap(x, y, zoom) end

---Set the map ocean color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorOcean(r, g, b, a) end

---Set the map shallows color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorShallows(r, g, b, a) end

---Set the map land color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorLand(r, g, b, a) end

---Set the map grass color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorGrass(r, g, b, a) end

---Set the map sand color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorSand(r, g, b, a) end

---Set the map snow color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorSnow(r, g, b, a) end

---Set the map rock color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorRock(r, g, b, a) end

---Set the map gravel color (RGBA, 0..255).
---@param r number
---@param g number
---@param b number
---@param a? number
function screen.setMapColorGravel(r, g, b, a) end

---Get the active monitor's width in pixels.
---@return number
function screen.getWidth() end

---Get the active monitor's height in pixels.
---@return number
function screen.getHeight() end

---Map coordinate conversion helpers. Valid in any phase.
---@class StormworksMap
map = {}

---Convert screen pixel coordinates `(pixelX, pixelY)` to world coordinates `(worldX, worldY)`.
---@param mapX number Map center world X in meters
---@param mapY number Map center world Z in meters
---@param zoom number Map zoom level in kilometers (0.1..50)
---@param screenW number Screen width in pixels
---@param screenH number Screen height in pixels
---@param pixelX number Screen X coordinate in pixels
---@param pixelY number Screen Y coordinate in pixels
---@return number worldX
---@return number worldY
function map.screenToMap(mapX, mapY, zoom, screenW, screenH, pixelX, pixelY) end

---Convert world coordinates `(worldX, worldY)` to screen pixel coordinates `(pixelX, pixelY)`.
---@param mapX number Map center world X in meters
---@param mapY number Map center world Z in meters
---@param zoom number Map zoom level in kilometers (0.1..50)
---@param screenW number Screen width in pixels
---@param screenH number Screen height in pixels
---@param worldX number World X coordinate in meters
---@param worldY number World Z coordinate in meters
---@return number pixelX
---@return number pixelY
function map.mapToScreen(mapX, mapY, zoom, screenW, screenH, worldX, worldY) end

---Asynchronous local HTTP helper.
---@class StormworksAsync
async = {}

---Issue an HTTP GET request to `http://localhost:<port><url>`.
---The reply is delivered to the global `httpReply(port, request_body, response_body)` callback.
---@param port integer Localhost port number
---@param url string Request path and query string (e.g. `"/status"`)
function async.httpGet(port, url) end

---Touch and layout state of a simulated monitor, returned by `simulator:getTouchScreen()`.
---@class SimulatorTouchScreen
---@field screenNumber integer 1-based monitor index
---@field poweredOn boolean Whether the monitor is powered on
---@field portrait boolean Whether the monitor is in portrait orientation
---@field width integer Monitor width in pixels
---@field height integer Monitor height in pixels
---@field isTouched boolean True while primary touch input is active
---@field isTouchedAlt boolean True while secondary (alt) touch input is active
---@field touchX number Primary touch X coordinate in pixels
---@field touchY number Primary touch Y coordinate in pixels
---@field touchAltX number Secondary touch X coordinate in pixels
---@field touchAltY number Secondary touch Y coordinate in pixels

---LifeBoatAPI-compatible simulator controller, available only inside simulator runs
---(wrap uses in `---@section __LB_SIMULATOR_ONLY__` ... `---@endsection`).
---@class Simulator
simulator = {}

---Configure a simulated monitor.
---@param screenNumber? integer 1-based monitor slot (default 1)
---@param screenSize? string Monitor size in blocks, e.g. `"1x1"`, `"2x2"`, `"3x3"`, `"5x3"`, `"9x5"`
---@param poweredOn? boolean Whether the monitor is powered on (default `true`)
---@param portrait? boolean Whether width and height are swapped (default `false`)
---@return integer screenNumber Assigned monitor number
function simulator:setScreen(screenNumber, screenSize, poweredOn, portrait) end

---Set a composite numeric input channel (1..32) before `onTick()`.
---Passing `nil` marks the channel as script-owned without writing a value.
---@param index integer Channel index in 1..32
---@param value? number
function simulator:setInputNumber(index, value) end

---Set a composite boolean input channel (1..32) before `onTick()`.
---Passing `nil` marks the channel as script-owned without writing a value.
---@param index integer Channel index in 1..32
---@param value? boolean
function simulator:setInputBool(index, value) end

---Set a microcontroller property value readable via `property.get*()`.
---@param label string Property name
---@param value number|boolean|string
function simulator:setProperty(label, value) end

---Read the current touch and layout state of monitor `screenNumber` (default 1).
---@param screenNumber? integer 1-based monitor index (default 1)
---@return SimulatorTouchScreen
function simulator:getTouchScreen(screenNumber) end

---Read the momentary push-button state for simulator button `buttonNumber`.
---@param buttonNumber integer 1-based button index
---@return boolean
function simulator:getIsClicked(buttonNumber) end

---Read the toggle-button state for simulator toggle `buttonNumber`.
---@param buttonNumber integer 1-based toggle index
---@return boolean
function simulator:getIsToggled(buttonNumber) end

---Read the slider value (`0..1`) for simulator slider `sliderNumber`.
---@param sliderNumber integer 1-based slider index
---@return number
function simulator:getSlider(sliderNumber) end

---Configure simulator frame pacing (accepted for LifeBoatAPI compatibility).
---@param frameSkip? integer
---@param tickRate? integer
---@param sendOutputSkip? integer
function simulator:setFrameRate(frameSkip, tickRate, sendOutputSkip) end

---Request clean termination of the current simulator run.
function simulator:exit() end

---Called once per simulation tick (60 Hz in-game).
---Read `input.*` and write `output.*` here.
function onTick() end

---Called once per frame for each powered monitor.
---Call `screen.*` drawing functions here.
function onDraw() end

---Called once per tick before `onTick()` in simulator runs only.
---Define inside a `---@section __LB_SIMULATOR_ONLY__` block.
---@param simulator Simulator The global simulator object
---@param ticks integer 1-based simulation tick counter
function onLBSimulatorTick(simulator, ticks) end

---Called when an `async.httpGet()` request completes.
---@param port integer Port passed to `async.httpGet`
---@param request_body string Request path passed to `async.httpGet`
---@param response_body string Response payload returned by the server
function httpReply(port, request_body, response_body) end
