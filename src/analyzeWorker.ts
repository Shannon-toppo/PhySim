// Long-lived compiler worker for live static analysis, property discovery and
// fast character-count estimates. Keeping one compiler WASM instance avoids
// re-instantiating WASM on every edit/save while keeping the extension host
// completely unblocked.

import { parentPort } from "worker_threads";
import { readFileSync, statSync } from "fs";
import type { Compiler } from "@stormcat-works/storm-lua-engine/compiler" with { "resolution-mode": "import" };
import { analyzeProject, AnalyzeOutcome, AnalyzeRequest } from "./analyze";

if (!parentPort) throw new Error("analyzeWorker must be started as a worker thread");
const port = parentPort;

const COMPILER_WASM = "@stormcat-works/storm-lua-engine/compiler-wasm/compiler_bg.wasm";

export interface AnalyzeWorkerMessage {
  id: number;
  request: AnalyzeRequest;
}

export interface AnalyzeWorkerResponse {
  id: number;
  outcome: AnalyzeOutcome;
}

let compilerPromise: Promise<Compiler> | null = null;

function getCompiler(): Promise<Compiler> {
  if (!compilerPromise) {
    compilerPromise = (async () => {
      const { loadCompiler } = await import("@stormcat-works/storm-lua-engine/compiler");
      const wasm = require.resolve(COMPILER_WASM);
      return loadCompiler({ wasmBinary: readFileSync(wasm) });
    })().catch(err => {
      // Allow subsequent requests to retry if loading failed transiently.
      compilerPromise = null;
      throw err;
    });
  }
  return compilerPromise;
}

const files = {
  isFile: (f: string) => { try { return statSync(f).isFile(); } catch { return false; } },
  read: (f: string) => readFileSync(f)
};

port.on("message", (msg: AnalyzeWorkerMessage) => {
  void (async () => {
    try {
      const compiler = await getCompiler();
      const outcome = analyzeProject(compiler, msg.request, files);
      port.postMessage({ id: msg.id, outcome } satisfies AnalyzeWorkerResponse);
    } catch (err) {
      port.postMessage({
        id: msg.id,
        outcome: {
          ok: false,
          problems: [{ severity: "error", message: err instanceof Error ? err.message : String(err) }],
          properties: [],
          usedFiles: []
        }
      } satisfies AnalyzeWorkerResponse);
    }
  })();
});
