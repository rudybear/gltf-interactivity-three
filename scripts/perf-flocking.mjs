#!/usr/bin/env node
// M4 Flocking perf note: builds the demo, serves the static dist/ via
// `vite preview`, opens `?conformance=1` in real (headless) Chrome, and
// calls window.__conformance.perfFlocking() (apps/demo/src/conformance.ts)
// — a renderer-less (bare THREE.Scene, no canvas/WebGPU/WebGL context, no
// requestAnimationFrame) measurement of ThreeInteractivityHost.tick()'s
// real wall-clock cost over a 600-tick / 10-simulated-second window against
// the Flocking showcase Model (1709 KHR_interactivity graph nodes — the
// corpus's densest by far, and this repo's own per-frame pointer-write
// stress test). Same puppeteer/CHROME_PATH/vite-preview-as-static-server
// pattern as demo-smoke.mjs and tests/conformance/run.mjs (see either for
// the underlying rationale — sidesteps the sandbox's headless-GPU
// limitations by never touching a GPU at all).
//
// Writes reports/perf-flocking.json (gitignored, like reports/conformance-three.json)
// alongside printing a one-line summary — INTEGRATION-NOTES.md/README.md
// record whatever this script prints as the point-in-time perf note; rerun
// it to refresh the number on different hardware.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = dirname(__dirname);
const demoDir = join(repoRoot, "apps", "demo");
const reportsDir = join(repoRoot, "reports");
const PORT = Number(process.env.PERF_FLOCKING_PORT ?? 4394);

function resolveChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `No Chrome/Chromium binary found. Tried: ${candidates.join(", ")}. Set CHROME_PATH to an existing browser executable.`
  );
}

function run(cmd, args, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn(cmd, args, { cwd, stdio: "inherit" });
    proc.on("exit", (code) => (code === 0 ? resolvePromise() : rejectPromise(new Error(`${cmd} ${args.join(" ")} exited ${code}`))));
    proc.on("error", rejectPromise);
  });
}

function spawnServer(cmd, args, cwd) {
  const proc = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  proc.stdout.on("data", () => {});
  proc.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return proc;
}

async function serverResponds(url) {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await serverResponds(url)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`server did not come up at ${url} within ${timeoutMs}ms`);
}

const args = process.argv.slice(2);
const forceBuild = args.includes("--build");

async function main() {
  const modelPath = join(demoDir, "public", "models", "Flocking.glb");
  if (!existsSync(modelPath)) {
    console.error(`perf-flocking: FAILED — ${modelPath} not found.`);
    console.error("perf-flocking: run `pnpm sync:models` first.");
    process.exit(1);
  }

  const chrome = resolveChrome();
  console.log(`Using Chrome: ${chrome}`);

  const distDir = join(demoDir, "dist");
  const vite = join(demoDir, "node_modules", ".bin", "vite");
  if (forceBuild || !existsSync(distDir)) {
    console.log("perf-flocking: building apps/demo...");
    await run(vite, ["build"], demoDir);
  } else {
    console.log("perf-flocking: apps/demo/dist already present, skipping build (pass --build to force).");
  }

  console.log(`perf-flocking: starting preview server on :${PORT}...`);
  const preview = spawnServer(vite, ["preview", "--port", String(PORT), "--strictPort"], demoDir);
  const baseUrl = `http://localhost:${PORT}`;

  try {
    await waitForServer(`${baseUrl}/`, 30000);

    const browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      args: ["--window-size=1280,800", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
    });
    try {
      const page = await browser.newPage();
      const consoleErrors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          consoleErrors.push(msg.text().slice(0, 300));
        }
      });
      page.on("pageerror", (err) => consoleErrors.push(String(err).slice(0, 300)));

      await page.goto(`${baseUrl}/?conformance=1`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => Boolean(window.__conformance && window.__conformance.perfFlocking), {
        timeout: 15000
      });

      const result = await page.evaluate(() => window.__conformance.perfFlocking());

      console.log(`perf-flocking: ${result.message}`);
      console.log(
        `perf-flocking: avg=${result.avgTickMs.toFixed(4)}ms  min=${result.minTickMs.toFixed(4)}ms  max=${result.maxTickMs.toFixed(4)}ms  ` +
          `total=${(result.totalWallMs / 1000).toFixed(3)}s over ${result.ticks} ticks`
      );
      if (consoleErrors.length > 0) {
        console.log(`perf-flocking: page produced ${consoleErrors.length} console error(s):`);
        consoleErrors.slice(0, 10).forEach((e) => console.log(`  - ${e}`));
      }

      if (!existsSync(reportsDir)) {
        mkdirSync(reportsDir, { recursive: true });
      }
      writeFileSync(
        join(reportsDir, "perf-flocking.json"),
        JSON.stringify({ generatedAt: new Date().toISOString(), ...result, consoleErrorCount: consoleErrors.length }, null, 2)
      );
      console.log(`perf-flocking: report written to ${join(reportsDir, "perf-flocking.json")}`);

      if (!result.ok) {
        console.error("perf-flocking: FAILED — perfFlocking() reported ok:false");
        process.exitCode = 1;
        return;
      }
      if (consoleErrors.length > 0) {
        console.error("perf-flocking: FAILED — page produced console errors");
        process.exitCode = 1;
        return;
      }
      console.log("perf-flocking: PASSED");
    } finally {
      await browser.close();
    }
  } finally {
    preview.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
