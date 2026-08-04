#!/usr/bin/env node
// Puppeteer smoke test for apps/demo's `?conformance=1` mode: builds the
// demo, serves the static `dist/` via `vite preview`, opens the page in
// real (headless) Chrome, and calls window.__conformance.smokeTrafficLight()
// — which itself does a full fetch -> GLTFLoader.parse -> registerInteractivity
// -> ThreeInteractivityHost -> programmatic host.select() -> 2s of
// host.tick() -> "did a tracked material's color change" check, entirely
// renderer-less (bare THREE.Scene, no canvas/WebGPU/WebGL context anywhere
// in the loop — see apps/demo/src/conformance.ts). This deliberately avoids
// GPU entirely, sidestepping the sandbox's headless-GPU flakiness documented
// in the sibling monorepo's scripts/render-verify.mjs (its own header
// comment has the full writeup) — CHROME_PATH resolution below is copied
// from that same script.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = dirname(__dirname);
const demoDir = join(repoRoot, "apps", "demo");
const PORT = Number(process.env.DEMO_SMOKE_PORT ?? 4392);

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

async function main() {
  const modelPath = join(demoDir, "public", "models", "TrafficLight.glb");
  if (!existsSync(modelPath)) {
    console.error(`demo-smoke: FAILED — ${modelPath} not found.`);
    console.error("demo-smoke: run `pnpm sync:models` first.");
    process.exit(1);
  }

  const chrome = resolveChrome();
  console.log(`Using Chrome: ${chrome}`);

  const vite = join(demoDir, "node_modules", ".bin", "vite");
  console.log("demo-smoke: building apps/demo...");
  await run(vite, ["build"], demoDir);

  console.log(`demo-smoke: starting preview server on :${PORT}...`);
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
      await page.waitForFunction(() => Boolean(window.__conformance && window.__conformance.smokeTrafficLight), {
        timeout: 15000
      });

      const result = await page.evaluate(() => window.__conformance.smokeTrafficLight());

      console.log(`demo-smoke: smokeTrafficLight() -> ${JSON.stringify(result)}`);
      console.log(`demo-smoke: page console errors captured: ${consoleErrors.length}`);
      consoleErrors.slice(0, 10).forEach((e) => console.log(`  - ${e}`));

      if (!result.ok) {
        console.error("demo-smoke: FAILED — smokeTrafficLight() reported ok:false");
        process.exitCode = 1;
        return;
      }
      if (consoleErrors.length > 0) {
        console.error("demo-smoke: FAILED — page produced console errors");
        process.exitCode = 1;
        return;
      }
      console.log("demo-smoke: PASSED");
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
