#!/usr/bin/env node
// M4 item 1's "all-13-Models sweep": builds the demo, serves dist/ via
// `vite preview`, opens `?conformance=1` in real (headless) Chrome, and
// calls window.__conformance.sweepUnhandledPointers() (apps/demo/src/conformance.ts)
// — loads every showcase Model, starts its host, ticks 3 simulated seconds,
// and reports host.diagnostics().unknownPointers per model. Renderer-less,
// same puppeteer/CHROME_PATH/vite-preview pattern as demo-smoke.mjs,
// tests/conformance/run.mjs, and scripts/perf-flocking.mjs.
//
// This is the CI-checkable replacement for INTEGRATION-NOTES.md's A6
// finding (an ad hoc, not-checked-in puppeteer gallery-mode sweep from M2) —
// exits nonzero if ANY model reports a nonzero unhandled-pointer count,
// making "unhandled-pointer diagnostics at/near zero across the 13
// showcase Models" a real, reproducible gate rather than a one-off finding.
// Writes reports/pointer-sweep.json (gitignored).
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
const PORT = Number(process.env.POINTER_SWEEP_PORT ?? 4395);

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
  const modelsDir = join(demoDir, "public", "models");
  if (!existsSync(modelsDir)) {
    console.error(`pointer-sweep: FAILED — ${modelsDir} not found.`);
    console.error("pointer-sweep: run `pnpm sync:models` first.");
    process.exit(1);
  }

  const chrome = resolveChrome();
  console.log(`Using Chrome: ${chrome}`);

  const distDir = join(demoDir, "dist");
  const vite = join(demoDir, "node_modules", ".bin", "vite");
  if (forceBuild || !existsSync(distDir)) {
    console.log("pointer-sweep: building apps/demo...");
    await run(vite, ["build"], demoDir);
  } else {
    console.log("pointer-sweep: apps/demo/dist already present, skipping build (pass --build to force).");
  }

  console.log(`pointer-sweep: starting preview server on :${PORT}...`);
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
      await page.waitForFunction(() => Boolean(window.__conformance && window.__conformance.sweepUnhandledPointers), {
        timeout: 15000
      });

      const results = await page.evaluate(() => window.__conformance.sweepUnhandledPointers());

      console.log("");
      console.log("model".padEnd(20) + "status".padEnd(10) + "unhandled families");
      console.log("-".repeat(64));
      let totalUnhandled = 0;
      let anyLoadFailed = false;
      for (const r of results) {
        if (!r.ok) {
          anyLoadFailed = true;
        }
        const familyCount = r.unhandledPointers.length;
        totalUnhandled += familyCount;
        console.log(r.id.padEnd(20) + (r.ok ? "loaded" : "FAILED").padEnd(10) + String(familyCount));
        for (const entry of r.unhandledPointers) {
          console.log(`    - ${entry.family} (x${entry.count}, e.g. ${entry.example})`);
        }
        if (!r.ok) {
          console.log(`    ! ${r.message}`);
        }
      }
      console.log("-".repeat(64));
      console.log(`pointer-sweep: ${results.length} model(s), ${totalUnhandled} unhandled-pointer famil${totalUnhandled === 1 ? "y" : "ies"} total`);

      if (!existsSync(reportsDir)) {
        mkdirSync(reportsDir, { recursive: true });
      }
      writeFileSync(
        join(reportsDir, "pointer-sweep.json"),
        JSON.stringify({ generatedAt: new Date().toISOString(), results, totalUnhandled, consoleErrorCount: consoleErrors.length }, null, 2)
      );
      console.log(`pointer-sweep: report written to ${join(reportsDir, "pointer-sweep.json")}`);

      if (anyLoadFailed) {
        console.error("pointer-sweep: FAILED — one or more models failed to load");
        process.exitCode = 1;
        return;
      }
      if (totalUnhandled > 0) {
        console.error(`pointer-sweep: FAILED — ${totalUnhandled} unhandled-pointer famil${totalUnhandled === 1 ? "y" : "ies"} across the 13 showcase Models`);
        process.exitCode = 1;
        return;
      }
      console.log("pointer-sweep: PASSED — zero unhandled pointer families across all 13 showcase Models.");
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
