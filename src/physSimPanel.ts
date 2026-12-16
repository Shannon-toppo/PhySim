import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import { PhysState, Triple, ZERO_STATE, sanitizePhysState, sanitizeTimeScale } from "./engine/physState";
import { ScreenRequest, sanitizeScreenRequest } from "./engine/screens";
import { Simulation } from "./simulation";
import type { ControlsInfo } from "./engine/controls";
import type { ScreenFrame } from "./engine/runner";
import { CsvLogger, defaultLogPath } from "./csvLogger";
import { log } from "./log";
import { Page, PageValues, substituteTemplate } from "./template";

interface StateMsg {
  type: "state";
  position: Triple;
  rotation: Triple;
  velocity: Triple;
  angularVelocity: Triple;
}
interface PresetSaveMsg { type: "presetSave"; name: string; state: PhysState; }
interface PresetLoadMsg { type: "presetLoad"; name: string; }
interface PresetDeleteMsg { type: "presetDelete"; name: string; }
interface PresetListRequestMsg { type: "presetListRequest"; }
/** Pointer input on a rendered monitor. */
interface TouchMsg {
  type: "touch";
  screen: number;
  isTouched: number;
  isTouchedAlt: number;
  x: number;
  y: number;
  xAlt: number;
  yAlt: number;
}
/** Webview asking for a repaint of the monitors it may have missed. */
interface ScreenRequestMsg { type: "screenRequest"; }
/** Panel's monitor controls: declare/reconfigure one screen, or drop one. */
interface ScreenSetMsg {
  type: "screenSet";
  screen: number;
  size: string;
  poweredOn?: boolean;
  portrait?: boolean;
}
interface ScreenRemoveMsg { type: "screenRemove"; screen: number; }
/** CSV logging: start asks for a file, rows carry pre-formatted lines. */
interface CsvStartMsg { type: "csvStart"; }
interface CsvRowsMsg { type: "csvRows"; rows: unknown; }
interface CsvStopMsg { type: "csvStop"; samples?: unknown; }
/** Simulation speed picked in the toolbar (one of TIME_SCALES). */
interface TimeScaleMsg { type: "timeScale"; scale: unknown; }
/** Everything the monitor section posts — from the panel or the monitor window. */
/** The simulator's buttons and sliders, shown below the monitors. */
interface ControlButtonMsg { type: "controlButton"; number: unknown; pressed: unknown; }
interface ControlSliderMsg { type: "controlSlider"; number: unknown; value: unknown; }
type MonitorMsg = TouchMsg | ScreenRequestMsg | ScreenSetMsg | ScreenRemoveMsg | ControlButtonMsg | ControlSliderMsg;
type FromWebview =
  StateMsg | PresetSaveMsg | PresetLoadMsg | PresetDeleteMsg | PresetListRequestMsg
  | MonitorMsg
  | CsvStartMsg | CsvRowsMsg | CsvStopMsg | TimeScaleMsg;

type PresetMap = { [name: string]: PhysState };
const PRESETS_KEY = "physim.presets";
/**
 * Monitor layout. Workspace-scoped, not global: how many screens a
 * microcontroller drives is a property of the project being debugged.
 */
const MONITORS_KEY = "physim.monitors";
/**
 * Simulation speed. Workspace-scoped like the monitors, and kept across
 * sessions — slow motion is for watching the same behaviour again and again.
 * The toolbar marks anything but ×1 so a leftover setting can't pass for slow
 * user code.
 */
const TIME_SCALE_KEY = "physim.timeScale";
const MAX_PRESET_NAME_LEN = 64;

type OpenLocation = "beside" | "newWindow";

interface PanelSettings {
  openLocation: OpenLocation;
}

function readPanelSettings(): PanelSettings {
  const cfg = vscode.workspace.getConfiguration();
  const raw = cfg.get<string>("physim.panel.openLocation", "beside");
  const openLocation: OpenLocation = raw === "newWindow" ? "newWindow" : "beside";
  return { openLocation };
}

const MONITOR_WINDOW_SETTING = "physim.monitors.openInNewWindow";

function monitorWindowEnabled(): boolean {
  return vscode.workspace.getConfiguration().get<boolean>(MONITOR_WINDOW_SETTING, false) === true;
}

/**
 * Move the active editor — the webview panel just created with focus — into
 * a new floating window. The command is VSCode 1.85+; on anything older the
 * panel simply stays a tab in the current window.
 */
async function moveActiveEditorToNewWindow(failed: (reason: string) => string): Promise<void> {
  try {
    await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
  } catch (err) {
    vscode.window.showWarningMessage(
      failed(err instanceof Error ? err.message : String(err))
    );
  }
}

export class PhysSimPanelManager {
  private panel: vscode.WebviewPanel | null = null;
  private panelLocation: OpenLocation | null = null;
  /**
   * The stand-alone monitor window. While it is open it owns the monitors:
   * screen messages go to it instead of the panel, whose own monitor section
   * is emptied (and with it hidden).
   */
  private monitorPanel: vscode.WebviewPanel | null = null;
  /**
   * The user closed the monitor window during this simulator session. The
   * monitors fall back into the panel, and the next screen config must not
   * pop the window straight back open. Cleared when a session starts.
   */
  private monitorWindowDismissed = false;
  /** Set while PhySim itself closes the window, so that isn't a dismissal. */
  private closingMonitorWindow = false;
  private disposables: vscode.Disposable[] = [];
  private csv = new CsvLogger();
  private csvDialogOpen = false;
  /** Latest unsent frame per monitor while a postMessage is already in flight. */
  private pendingFrames = new Map<number, ScreenFrame>();
  private postingFrames = false;

  constructor(
    private ctx: vscode.ExtensionContext,
    private sim: Simulation
  ) {
    // The simulation outlives any individual panel, so subscribe once here and
    // post into whichever panel happens to be open. What a panel opened later
    // needs to repaint lives in the simulation (getScreens / getFrames).
    //
    // Restore the saved monitor layout before anything runs; each run starts
    // from it.
    this.sim.setWantedScreens(this.getMonitorLayout());
    this.sim.onScreenConfig = screens => {
      // The window opens with the first monitor of a run rather than with the
      // panel. Once open it asks for a replay, which covers this config.
      if (!this.monitorPanel && this.shouldAutoOpenMonitorWindow()) {
        void this.openMonitorWindow();
        return;
      }
      this.pendingFrames.clear();
      this.screenTarget()?.webview.postMessage({ type: "screenConfig", screens });
    };
    this.sim.onFrames = frames => {
      const target = this.screenTarget();
      if (target) this.postFrames(target, frames);
    };
    // The buttons and sliders sit below the monitors and go where they go.
    this.sim.onControls = controls => {
      this.screenTarget()?.webview.postMessage(this.controlsMessage(controls));
    };
    ctx.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration(MONITOR_WINDOW_SETTING)) return;
      if (!monitorWindowEnabled()) {
        this.closeMonitorWindow();
        return;
      }
      this.monitorWindowDismissed = false;
      if (this.shouldAutoOpenMonitorWindow()) void this.openMonitorWindow();
    }));
    // A log file that dies mid-session can't be recovered; tell the user and
    // put the webview's button back where it belongs.
    this.csv.onError = err => {
      vscode.window.showErrorMessage(vscode.l10n.t("PhySim: CSV log write failed: {0}", err.message));
      log(`CSV log write failed: ${err.message}`);
      this.postCsvState(false);
    };
  }

  /** Whichever webview is showing the monitors right now, if any. */
  private screenTarget(): vscode.WebviewPanel | null {
    return this.monitorPanel ?? this.panel;
  }

  private shouldAutoOpenMonitorWindow(): boolean {
    return monitorWindowEnabled() && !this.monitorWindowDismissed
      && this.sim.getScreens().some(s => s.poweredOn);
  }

  /** A simulator session is starting: the monitor window may open again. */
  simulatorStarted(): void {
    this.monitorWindowDismissed = false;
  }

  /**
   * Show the monitors in their own window. Opened automatically by the
   * physim.monitors.openInNewWindow setting, or on demand by the
   * physim.openMonitors command whatever the setting says.
   */
  async openMonitorWindow(): Promise<void> {
    if (this.monitorPanel) {
      this.monitorPanel.reveal(undefined, true);
      return;
    }
    const mediaRoot = vscode.Uri.joinPath(this.ctx.extensionUri, "media");
    // Own viewType, so VSCode's remembered placement of the main panel never
    // lands on this one (see openOrReveal).
    const created = vscode.window.createWebviewPanel(
      "physim.monitors",
      "PhySim Monitors",
      // Created focused: moveEditorToNewWindow acts on the active editor.
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [mediaRoot]
      }
    );
    this.monitorPanel = created;
    this.pendingFrames.clear();
    created.webview.html = this.buildHtml(created.webview, "monitors.html", {
      monitorsJs: this.mediaUri(created.webview, "monitors.js")
    });
    // The window owns the monitors now; empty the panel's section, which
    // hides it and gives the 3D view the room back.
    if (this.panel) {
      this.panel.webview.postMessage({ type: "screenConfig", screens: [] });
      this.panel.webview.postMessage({ type: "controlsConfig", controls: { buttons: [], sliders: [] } });
    }

    const sub = created.webview.onDidReceiveMessage((msg: FromWebview) => {
      if (!msg || typeof (msg as { type?: unknown }).type !== "string") return;
      this.handleMonitorMessage(msg, created);
    });
    let monitorVisible = created.visible;
    const viewSub = created.onDidChangeViewState(e => {
      const nowVisible = e.webviewPanel.visible;
      if (nowVisible && !monitorVisible && e.webviewPanel === this.screenTarget()) {
        this.replayScreens(e.webviewPanel);
      } else if (!nowVisible && e.webviewPanel === this.screenTarget()) {
        this.pendingFrames.clear();
      }
      monitorVisible = nowVisible;
    });
    created.onDidDispose(() => {
      sub.dispose();
      viewSub.dispose();
      if (this.monitorPanel !== created) return;
      this.monitorPanel = null;
      this.pendingFrames.clear();
      if (!this.closingMonitorWindow) this.monitorWindowDismissed = true;
      // Back into the panel, so closing the window never loses the monitors.
      if (this.panel && this.panel.visible) this.replayScreens(this.panel);
    });

    await moveActiveEditorToNewWindow(reason =>
      vscode.l10n.t("PhySim: failed to move the monitors to a new window ({0}). Requires VSCode 1.85+.", reason)
    );
  }

  private closeMonitorWindow(): void {
    if (!this.monitorPanel) return;
    this.closingMonitorWindow = true;
    try {
      this.monitorPanel.dispose();
    } finally {
      this.closingMonitorWindow = false;
    }
  }

  /**
   * The monitor section's messages, from either webview. Returns false for
   * anything that isn't one. Only the webview showing the monitors gets a
   * replay — the panel asks too while the window has them.
   */
  private handleMonitorMessage(msg: FromWebview, source: vscode.WebviewPanel): boolean {
    if (msg.type === "screenRequest") {
      // Posted once by the webview at load: a panel opened mid-session
      // would otherwise sit blank until the next SCREENCONFIG.
      if (source === this.screenTarget()) this.replayScreens(source);
      return true;
    }
    if (msg.type === "screenSet" || msg.type === "screenRemove") {
      this.applyScreenMessage(msg);
      return true;
    }
    if (msg.type === "controlButton") {
      // Simulation checks the number; anything but a real boolean is a release.
      this.sim.setButton(msg.number, msg.pressed === true);
      return true;
    }
    if (msg.type === "controlSlider") {
      this.sim.setSlider(msg.number, msg.value);
      return true;
    }
    if (msg.type === "touch") {
      const screen = Math.round(Number(msg.screen));
      if (!Number.isFinite(screen)) return true;
      this.sim.setTouch(screen, {
        isTouched: Number(msg.isTouched) === 1,
        isTouchedAlt: Number(msg.isTouchedAlt) === 1,
        x: Number(msg.x) || 0,
        y: Number(msg.y) || 0,
        xAlt: Number(msg.xAlt) || 0,
        yAlt: Number(msg.yAlt) || 0
      });
      return true;
    }
    return false;
  }

  /**
   * The controls for a webview. An agent's run is only watched: its buttons
   * and sliders are shown as they stand, and cannot be worked from here.
   */
  private controlsMessage(controls: ControlsInfo): { type: "controlsConfig"; controls: ControlsInfo; readOnly: boolean } {
    return { type: "controlsConfig", controls, readOnly: this.sim.isShowingMirror() };
  }

  /**
   * Ship frames to the visible monitor webview with one-slot coalescing and
   * backpressure: a hidden tab receives nothing until it becomes visible again,
   * and while a postMessage is in flight newer frames replace older ones per
   * monitor instead of queuing up across the extension-host IPC boundary.
   */
  private postFrames(target: vscode.WebviewPanel, frames: readonly ScreenFrame[]): void {
    if (!target.visible || frames.length === 0) return;
    for (const f of frames) this.pendingFrames.set(f.screen, f);
    if (this.postingFrames) return;
    this.flushPendingFrames(target);
  }

  private flushPendingFrames(target: vscode.WebviewPanel): void {
    if (this.pendingFrames.size === 0 || target !== this.screenTarget() || !target.visible) {
      this.pendingFrames.clear();
      this.postingFrames = false;
      return;
    }
    const batch = Array.from(this.pendingFrames.values());
    this.pendingFrames.clear();
    this.postingFrames = true;
    const done = () => {
      this.postingFrames = false;
      const current = this.screenTarget();
      if (current && current.visible && this.pendingFrames.size > 0) {
        this.flushPendingFrames(current);
      } else if (!current || !current.visible) {
        this.pendingFrames.clear();
      }
    };
    void target.webview.postMessage({ type: "screenPixels", frames: batch }).then(done, done);
  }

  /** Repaint monitors in a freshly opened or re-shown panel from the simulation's current state. */
  private replayScreens(panel: vscode.WebviewPanel): void {
    this.pendingFrames.clear();
    panel.webview.postMessage(this.controlsMessage(this.sim.getControls()));
    const screens = this.sim.getScreens();
    if (screens.length === 0) return;
    panel.webview.postMessage({ type: "screenConfig", screens });
    const frames = this.sim.getFrames();
    if (frames.length > 0) this.postFrames(panel, frames);
  }

  async openOrReveal(): Promise<void> {
    const { openLocation } = readPanelSettings();

    // If the setting changed since the panel was opened, dispose it so the new value takes effect.
    // (A panel in an auxiliary window won't move back to the main window via reveal(Beside).)
    if (this.panel && this.panelLocation !== openLocation) {
      const old = this.panel;
      this.panel = null;
      this.panelLocation = null;
      old.dispose();
    }

    if (this.panel) {
      // Don't force a column when in a new window — reveal(Beside) would yank it back.
      if (openLocation === "newWindow") this.panel.reveal(undefined, true);
      else this.panel.reveal(vscode.ViewColumn.Beside, true);
      return;
    }

    const mediaRoot = vscode.Uri.joinPath(this.ctx.extensionUri, "media");
    // VSCode persists editor placement by viewType — a panel previously moved to an
    // auxiliary window is restored there on the next createWebviewPanel, even when we
    // request ViewColumn.Beside. Using a distinct viewType per mode keeps that state
    // from bleeding across modes.
    const viewType = openLocation === "newWindow" ? "physim.gizmo.newWindow" : "physim.gizmo.beside";
    // For newWindow we create with focus so the move-editor command targets this panel.
    // For beside we keep focus on the editor.
    const viewColumn = openLocation === "newWindow" ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside;
    const preserveFocus = openLocation !== "newWindow";
    const created = vscode.window.createWebviewPanel(
      viewType,
      "Physics Sensor",
      { viewColumn, preserveFocus },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [mediaRoot]
      }
    );
    this.panel = created;
    this.panelLocation = openLocation;
    // The tick rate follows the panel: slowed only while there is a panel
    // showing (and marking) the speed.
    this.sim.setTimeScale(this.getTimeScale());
    created.webview.html = this.buildPanelHtml(created.webview);

    if (openLocation === "newWindow") {
      await moveActiveEditorToNewWindow(reason =>
        vscode.l10n.t("PhySim: failed to move panel to a new window ({0}). Requires VSCode 1.85+.", reason)
      );
    }

    // Bind disposables to this specific panel instance so a subsequent dispose
    // can't wipe state belonging to a newer panel.
    const localDisposables: vscode.Disposable[] = [];
    localDisposables.push(
      created.webview.onDidReceiveMessage(async (msg: FromWebview) => {
        if (!msg || typeof (msg as { type?: unknown }).type !== "string") return;
        if (msg.type === "state") {
          // A webview message is untrusted: a NaN here would reach the script's inputs.
          const state = sanitizePhysState(msg);
          if (state) this.sim.setPhysState(state);
          return;
        }
        if (msg.type === "timeScale") {
          const scale = sanitizeTimeScale(msg.scale);
          this.sim.setTimeScale(scale);
          await this.ctx.workspaceState.update(TIME_SCALE_KEY, scale);
          return;
        }
        if (msg.type === "presetListRequest") {
          this.postPresetList(created);
          return;
        }
        if (this.handleMonitorMessage(msg, created)) return;
        if (msg.type === "csvStart") {
          await this.startCsvLog();
          return;
        }
        if (msg.type === "csvRows") {
          this.csv.write(msg.rows);
          return;
        }
        if (msg.type === "csvStop") {
          await this.stopCsvLog(true);
          return;
        }
        if (msg.type === "presetSave") {
          const name = typeof msg.name === "string" ? msg.name.trim().slice(0, MAX_PRESET_NAME_LEN) : "";
          const state = sanitizePhysState(msg.state);
          if (!name || !state) return;
          const presets = this.getPresets();
          presets[name] = state;
          await this.setPresets(presets);
          this.postPresetList(created);
          return;
        }
        if (msg.type === "presetLoad") {
          if (typeof msg.name !== "string") return;
          const entry = this.getPresets()[msg.name];
          if (entry) created.webview.postMessage({ type: "presetLoaded", state: entry });
          return;
        }
        if (msg.type === "presetDelete") {
          if (typeof msg.name !== "string") return;
          const presets = this.getPresets();
          if (!(msg.name in presets)) return;
          delete presets[msg.name];
          await this.setPresets(presets);
          this.postPresetList(created);
          return;
        }
      })
    );
    let panelVisible = created.visible;
    localDisposables.push(
      created.onDidChangeViewState(e => {
        const nowVisible = e.webviewPanel.visible;
        if (nowVisible && !panelVisible && e.webviewPanel === this.screenTarget()) {
          this.replayScreens(e.webviewPanel);
        } else if (!nowVisible && e.webviewPanel === this.screenTarget()) {
          this.pendingFrames.clear();
        }
        panelVisible = nowVisible;
      })
    );
    this.disposables.push(...localDisposables);

    created.onDidDispose(() => {
      localDisposables.forEach(d => d.dispose());
      if (this.panel === created) {
        this.panel = null;
        this.panelLocation = null;
        this.disposables = [];
        if (!this.monitorPanel) this.pendingFrames.clear();
      }
      // The panel was the only thing feeding the log; finish the file rather
      // than leaving a half-written one behind. After the clear above, so the
      // csvState it posts can't land on a disposed webview.
      this.stopCsvLog(false);
      // zero out the state so a running script doesn't keep stale values
      this.sim.setPhysState(ZERO_STATE);
      // Nothing left to show the speed, so don't leave the script running slow.
      this.sim.setTimeScale(1);
    });
  }

  reset(): void {
    if (this.panel) this.panel.webview.postMessage({ type: "reset" });
  }

  /**
   * Show the pose of an AI agent's run on the gizmo. The webview reports the
   * pose back as its own state, as it does for a loaded preset — harmless: it
   * reaches only this window's Simulation, never the agent's run.
   */
  showAgentPose(state: PhysState): void {
    if (this.panel) this.panel.webview.postMessage({ type: "mirrorPose", state });
  }

  isOpen(): boolean { return this.panel !== null; }

  close(): void {
    this.closeMonitorWindow();
    if (this.panel) this.panel.dispose();
  }

  /**
   * Where the save dialog starts. Must be an ABSOLUTE path: a URI built from a
   * bare file name resolves to a drive-relative `\name.csv` on Windows, which
   * the native dialog refuses to open — and the throw used to vanish into the
   * message handler, leaving the panel's button waiting forever.
   */
  private defaultCsvUri(): vscode.Uri {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    // fsPath, not the URI: CsvLogger writes with node fs on the extension
    // host, so a non-file scheme could not be logged to anyway.
    return vscode.Uri.file(defaultLogPath(folder?.fsPath, os.homedir()));
  }

  /**
   * Ask for a destination and open the log. The webview's button only lights
   * up on the csvState we post back, so cancelling the dialog simply leaves
   * logging off — but every exit from here MUST post one, or the panel is
   * stuck with no way to retry.
   */
  private async startCsvLog(): Promise<void> {
    if (this.csv.isLogging()) { this.postCsvState(true); return; }
    // A second click while the dialog is already up would stack another one.
    if (this.csvDialogOpen) {
      log("CSV log start ignored: the save dialog is already open.");
      return;
    }
    this.csvDialogOpen = true;
    try {
      const defaultUri = this.defaultCsvUri();
      log(`CSV log: opening the save dialog at ${defaultUri.fsPath}`);
      // Ack before the dialog blocks us. The panel cannot otherwise tell a
      // dialog waiting behind another window from an extension host that has
      // never heard of csvStart — which is exactly what a stale out/ is, and
      // what made this look like a dead button on Windows.
      if (this.panel) this.panel.webview.postMessage({ type: "csvDialog" });
      const target = await vscode.window.showSaveDialog({
        defaultUri,
        filters: { "CSV": ["csv"] },
        saveLabel: "Start logging",
        title: vscode.l10n.t("PhySim: log channel values to")
      });
      if (!target) {
        log("CSV log: the save dialog was dismissed.");
        this.postCsvState(false);
        return;
      }
      try {
        this.csv.start(target.fsPath);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(vscode.l10n.t("PhySim: could not open CSV log: {0}", message));
        log(`CSV log open failed for ${target.fsPath}: ${message}`);
        this.postCsvState(false);
        return;
      }
      log(`CSV log started: ${this.csv.getPath()}`);
      this.postCsvState(true);
    } catch (err) {
      // showSaveDialog itself failed. Without this the rejection is swallowed
      // by the webview message handler and the panel never hears back.
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(vscode.l10n.t("PhySim: could not open the save dialog: {0}", message));
      log(`CSV log: showSaveDialog failed: ${message}`);
      this.postCsvState(false);
    } finally {
      this.csvDialogOpen = false;
    }
  }

  /**
   * Close the log. `announce` is false when the panel is going away — the
   * notification would arrive with nothing left to click back to.
   */
  private async stopCsvLog(announce: boolean): Promise<void> {
    const wasLogging = this.csv.isLogging();
    const result = await this.csv.stop();
    this.postCsvState(false);
    if (!wasLogging || !result) return;
    log(`CSV log stopped: ${result.path} (${result.lines} lines)`);
    if (!announce) return;
    // lines includes the header row; report the data rows the user recorded.
    const rows = Math.max(0, result.lines - 1);
    const open = "Open";
    const choice = await vscode.window.showInformationMessage(
      vscode.l10n.t("PhySim: logged {0} rows to {1}", rows, result.path), open
    );
    if (choice === open) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(result.path));
      await vscode.window.showTextDocument(doc, { preview: false });
    }
  }

  private postCsvState(logging: boolean): void {
    if (this.panel) {
      this.panel.webview.postMessage({ type: "csvState", logging, path: this.csv.getPath() });
    }
  }

  /** Add, resize or drop one monitor, and remember the layout for the next run. */
  private applyScreenMessage(msg: ScreenSetMsg | ScreenRemoveMsg): void {
    if (msg.type === "screenRemove") {
      const n = Math.round(Number(msg.screen));
      if (!Number.isFinite(n)) return;
      this.sim.removeScreen(n);
    } else {
      const req = sanitizeScreenRequest({ ...msg, number: msg.screen });
      if (!req) {
        log(`Ignored a screen config for screen ${msg.screen} (size "${msg.size}").`);
        return;
      }
      this.sim.configureScreen(req);
    }
    this.setMonitorLayout(this.sim.getWantedScreens());
  }

  private getMonitorLayout(): ScreenRequest[] {
    const raw = this.ctx.workspaceState.get<unknown>(MONITORS_KEY, []);
    if (!Array.isArray(raw)) return [];
    const out: ScreenRequest[] = [];
    for (const entry of raw) {
      const req = sanitizeScreenRequest(entry);
      if (req) out.push(req);
    }
    return out;
  }

  private setMonitorLayout(list: ScreenRequest[]): Thenable<void> {
    return this.ctx.workspaceState.update(MONITORS_KEY, list);
  }

  private getTimeScale(): number {
    return sanitizeTimeScale(this.ctx.workspaceState.get<unknown>(TIME_SCALE_KEY, 1));
  }

  private getPresets(): PresetMap {
    const raw = this.ctx.globalState.get<PresetMap>(PRESETS_KEY, {});
    return raw && typeof raw === "object" ? { ...raw } : {};
  }

  private setPresets(presets: PresetMap): Thenable<void> {
    return this.ctx.globalState.update(PRESETS_KEY, presets);
  }

  private postPresetList(panel: vscode.WebviewPanel): void {
    const names = Object.keys(this.getPresets()).sort((a, b) => a.localeCompare(b));
    panel.webview.postMessage({ type: "presetList", names });
  }

  private mediaUri(webview: vscode.Webview, p: string): string {
    return webview.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, "media", ...p.split("/"))).toString();
  }

  private buildPanelHtml(webview: vscode.Webview): string {
    const mediaUri = (p: string) => this.mediaUri(webview, p);
    return this.buildHtml(webview, "panel.html", {
      threeUri: mediaUri("three/three.module.js"),
      orbitUri: mediaUri("three/addons/controls/OrbitControls.js"),
      tcUri: mediaUri("three/addons/controls/TransformControls.js"),
      panelJs: mediaUri("panel.js"),
      // Slider bounds: pi rad/tick (angular velocity), pi/10 rad/tick^2
      // (angular acceleration). toFixed(4) yields the historical literals
      // "3.1416" / "0.3142" byte-for-byte.
      piMax: Math.PI.toFixed(4),
      piTenthMax: (Math.PI / 10).toFixed(4),
      timeScale: String(this.getTimeScale())
    });
  }

  /**
   * Fill one of the media/*.html templates. Every page gets the CSP, the
   * nonce and the stylesheet; `values` carries the page's own placeholders.
   */
  private buildHtml<P extends Page>(webview: vscode.Webview, page: P, values: PageValues<P>): string {
    const nonce = makeNonce();
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`
    ].join("; ");

    // The markup lives in media/*.html (the authoritative templates).
    // Reading it with node fs keeps this extension desktop-only — which it
    // already is (worker threads, the engine's WASM read from disk).
    const templatePath = vscode.Uri.joinPath(this.ctx.extensionUri, "media", page).fsPath;
    const template = fs.readFileSync(templatePath, "utf8");
    return substituteTemplate(template, {
      csp,
      nonce,
      panelCss: this.mediaUri(webview, "panel.css"),
      ...values
    }, page);
  }
}

function makeNonce(): string {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let s = "";
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
