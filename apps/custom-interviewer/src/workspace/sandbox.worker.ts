/**
 * Code_Sandbox: a plain Web Worker (no DOM, no WebGL/Canvas) that runs Candidate_Code with
 * the network neutralized (Req 6.5, 10.8). Time limits are enforced by the main-thread
 * SandboxClient, which terminates and respawns this worker; after a failure the next run
 * always starts on a fresh or healthy worker (Req 10.9).
 */
import { executeRun, neutralizeNetwork, type SandboxRequest, type SandboxResponse } from "./sandboxCore.js";

const scope = self as unknown as {
  postMessage(m: unknown): void;
  console: Record<string, unknown>;
};

// Capture the channel before Candidate_Code can run, then hide it from the global scope.
const post = scope.postMessage.bind(scope) as (m: SandboxResponse) => void;

neutralizeNetwork(self);
try {
  Object.defineProperty(self, "postMessage", { value: () => undefined, writable: false, configurable: false });
} catch {
  /* ignore */
}

let queue: Promise<void> = Promise.resolve();

self.addEventListener("message", (e: Event) => {
  const req = (e as MessageEvent<SandboxRequest>).data;
  if (!req || req.type !== "run") return;
  queue = queue.then(() => executeRun(req, post, { console: scope.console }));
});
