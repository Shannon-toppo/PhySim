// Host-side client for the persistent analyzer worker thread. No vscode import,
// so tests drive it directly in Node.

import { Worker } from "worker_threads";
import * as path from "path";
import type { AnalyzeOutcome, AnalyzeRequest } from "./analyze";
import type { AnalyzeWorkerMessage, AnalyzeWorkerResponse } from "./analyzeWorker";

interface Pending {
  resolve(outcome: AnalyzeOutcome): void;
  timer: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MS = 15_000;

export class AnalyzerClient {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private disposed = false;

  analyze(request: AnalyzeRequest, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<AnalyzeOutcome> {
    if (this.disposed) {
      return Promise.resolve({ ok: false, problems: [], properties: [], usedFiles: [] });
    }
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        // Recycle a hung worker so subsequent analyses can recover.
        if (this.worker === worker) {
          this.worker = null;
          void worker.terminate();
        }
        resolve({
          ok: false,
          problems: [{ severity: "error", message: "static analysis timed out" }],
          properties: [],
          usedFiles: []
        });
      }, Math.max(100, timeoutMs));
      this.pending.set(id, { resolve, timer });
      worker.postMessage({ id, request } satisfies AnalyzeWorkerMessage);
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const old = this.worker;
    this.worker = null;
    this.failPending("analyzer disposed");
    if (old) await old.terminate();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    // execArgv: [] keeps F5's --inspect-brk from stopping the worker (see engine/session.ts).
    const worker = new Worker(path.join(__dirname, "analyzeWorker.js"), { execArgv: [] });
    worker.on("message", (msg: AnalyzeWorkerResponse) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      p.resolve(msg.outcome);
    });
    worker.on("error", err => {
      if (this.worker === worker) this.worker = null;
      this.failPending(err.message);
    });
    worker.on("exit", code => {
      if (this.worker === worker) this.worker = null;
      this.failPending(`analyzer worker exited with code ${code}`);
    });
    this.worker = worker;
    return worker;
  }

  private failPending(message: string): void {
    const fallback: AnalyzeOutcome = {
      ok: false,
      problems: [{ severity: "error", message }],
      properties: [],
      usedFiles: []
    };
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve(fallback);
    }
    this.pending.clear();
  }
}
