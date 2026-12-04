import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const winVenvPython = resolve(rootDir, "runtime/.venv/Scripts/python.exe");
const posixVenvPython = resolve(rootDir, "runtime/.venv/bin/python");
const pythonBin = existsSync(winVenvPython)
  ? winVenvPython
  : existsSync(posixVenvPython)
    ? posixVenvPython
    : process.platform === "win32"
      ? "python"
      : "python3";

function prefixPipe(stream, label, target) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length > 0) target.write(`[${label}] ${line}\n`);
    }
  });
  stream.on("end", () => {
    if (buf.length > 0) target.write(`[${label}] ${buf}\n`);
  });
}

const runtimeProc = spawn(pythonBin, ["-u", "-m", "avatar_runtime.main"], {
  cwd: resolve(rootDir, "runtime"),
  env: { ...process.env, PYTHONUNBUFFERED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
prefixPipe(runtimeProc.stdout, "runtime", process.stdout);
prefixPipe(runtimeProc.stderr, "runtime", process.stderr);

const clientCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const clientProc = spawn(clientCmd, ["--filter", "@avatar-flow/client", "dev"], {
  cwd: rootDir,
  env: process.env,
  stdio: ["ignore", "pipe", "pipe"],
  shell: process.platform === "win32",
});
prefixPipe(clientProc.stdout, "client", process.stdout);
prefixPipe(clientProc.stderr, "client", process.stderr);

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of [clientProc, runtimeProc]) {
    if (!child.killed) child.kill();
  }
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

runtimeProc.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 1);
});
clientProc.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 1);
});
