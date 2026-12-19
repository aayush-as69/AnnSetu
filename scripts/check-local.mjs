import "dotenv/config";
import { spawn } from "node:child_process";
const base = "http://127.0.0.1:3100";
if (!process.env.DATABASE_URL) throw Error("Set DATABASE_URL to a disposable PostgreSQL database first.");
const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3100"], {
  stdio: "inherit",
});
try {
  let ready = false;
  for (let i = 0; i < 50; i++) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (child.exitCode !== null) throw Error("Next failed to start");
    try {
      if ((await fetch(base + "/api/health", { signal: AbortSignal.timeout(2000) })).ok) {
        ready = true;
        break;
      }
    } catch {}
  }
  if (!ready) throw Error("Server or database unavailable");
  // COVERAGE=1 adds a coverage summary (CI sets it).
  const args = ["node_modules/vitest/vitest.mjs", "run", ...(process.env.COVERAGE === "1" ? ["--coverage"] : [])];
  const tests = spawn(process.execPath, args, {
    env: { ...process.env, TEST_BASE_URL: base },
    stdio: "inherit",
  });
  process.exitCode = await new Promise((resolve) => tests.on("exit", (code) => resolve(code ?? 1)));
} finally {
  child.kill();
}
