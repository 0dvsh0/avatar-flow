// Spec_Hook runner: validate-graphs, then Core_Package tests, explainer-buddy tests and custom-interviewer
// tests (vitest --run), always running every step, each limited to 120 s. Exits non-zero if any step failed.
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = 120_000;
const strip = (s) => s.replace(/\u001b\[[0-9;]*m/g, "");

function runStep(name, args) {
  return new Promise((done) => {
    console.log(`\n=== ${name} ===`);
    const child = spawn("pnpm", args, { cwd: ROOT, shell: true, env: { ...process.env, FORCE_COLOR: "0" } });
    let out = "";
    let timedOut = false;
    const onData = (d) => {
      out += d;
      process.stdout.write(d);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
      else child.kill("SIGKILL");
    }, TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) console.log(`\nTIMEOUT: step "${name}" exceeded ${TIMEOUT_MS / 1000} seconds and was stopped`);
      done({ name, code, timedOut, out: strip(out) });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      console.log(`\nERROR: step "${name}" could not start: ${e.message}`);
      done({ name, code: 1, timedOut: false, out: "" });
    });
  });
}

const graphs = await runStep("validate-graphs", ["--filter", "@avatar-flow/core", "run", "validate-graphs"]);
const tests = await runStep("core-tests", ["--filter", "@avatar-flow/core", "exec", "vitest", "--run"]);
// explainer-buddy Requirement 21.5: the app's tests (including its property tests) run in the Spec_Hook.
const explainer = await runStep("explainer-buddy-tests", ["--filter", "@avatar-flow/app-explainer-buddy", "exec", "vitest", "--run"]);
// skinwalker-interviewer Requirement 20.5: the app's tests (including its property tests) run in the Spec_Hook.
const interviewer = await runStep("custom-interviewer-tests", ["--filter", "@avatar-flow/app-custom-interviewer", "exec", "vitest", "--run"]);

const ok = (r) => r.code === 0 && !r.timedOut;
const passed = (r) => /Tests\s+(?:\d+ failed \| )?(\d+) passed/.exec(r.out)?.[1] ?? "?";
const testSteps = [tests, explainer, interviewer];
console.log("\n=== Spec_Hook summary ===");
if (ok(graphs) && testSteps.every(ok)) {
  const g = /(\d+) file\(s\) checked/.exec(graphs.out)?.[1] ?? "?";
  console.log(`OK: ${g} Scenario_Graph(s) validated, ${testSteps.map((r) => `${r.name} ${passed(r)} test(s) passed`).join(", ")}`);
} else {
  if (!ok(graphs)) console.log(`FAILED: validate-graphs${graphs.timedOut ? " (timeout)" : ""}; see "<file> <code> error <path>" lines above`);
  for (const r of testSteps) {
    if (!ok(r)) console.log(`FAILED: ${r.name}${r.timedOut ? " (timeout)" : ""}; see failing test names and "Counterexample" lines above`);
  }
}
process.exit(ok(graphs) && testSteps.every(ok) ? 0 : 1);
