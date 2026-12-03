// Spec_Hook runner: validate-graphs, then the property suites that prove the Skeleton Crew invariants,
// always running every step, each limited to 180 s. Exits non-zero if any step failed.
//
//   core-tests            FSM anti-jailbreak gate, FSRS, schemas, and the GLSL uniform bounds [0,1],
//                         barge-in flush within one tick, scheduler monotonicity (packages/avatar-os-core)
//   avatar-gl-tests       locked 60 FPS limiter and the uniform contract
//   exorcism-tests        App 1 (interviewer, Monaco mutations, rubric gate)
//   browser-buddy-tests   reminder/timezone never NaN or past, DOM sanitization, deterministic routing
//   mcp-tests             Scaffolder_MCP tools
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = 180_000;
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

const vitest = (pkg) => ["--filter", pkg, "exec", "vitest", "--run"];

const graphs = await runStep("validate-graphs", ["--filter", "@avatar-flow/core", "run", "validate-graphs"]);
const testSteps = [
  await runStep("core-tests", vitest("@avatar-flow/core")),
  await runStep("avatar-gl-tests", vitest("@avatar-flow/avatar-gl")),
  await runStep("exorcism-tests", vitest("@avatar-flow/app-exorcism-interview")),
  await runStep("browser-buddy-tests", vitest("@avatar-flow/app-browser-buddy")),
  await runStep("mcp-tests", vitest("@avatar-flow/scenario-scaffolder-mcp")),
];

const ok = (r) => r.code === 0 && !r.timedOut;
const passed = (r) => /Tests\s+(?:\d+ failed \| )?(\d+) passed/.exec(r.out)?.[1] ?? "?";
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
