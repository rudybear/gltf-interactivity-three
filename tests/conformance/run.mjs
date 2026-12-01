#!/usr/bin/env node
// M3 conformance-gate runner: builds apps/demo (if needed), serves its
// dist/ statically, opens `?conformance=1` in real (headless) Chrome via
// puppeteer-core, and drives `window.__conformance.runTest(glbB64,
// testJsonString)` (apps/demo/src/conformance.ts) once per test named in
// subset.json. `runTest` runs the verbatim judge (tests/conformance/protocol.ts's
// judgeTest, synchronous by design) *inside the page* over a real
// GLTFLoader.parse -> ThreeInteractivityHost -> ThreeSceneAdapter pipeline
// — this file only orchestrates: resolve GLB+oracle paths (assets.ts, ported
// from the sibling monorepo's packages/conformance/src/assets.ts), read+
// base64-encode the GLB, read the oracle JSON as a string, hand both to
// page.evaluate, and collect the {ok, failures, unhandledPointers} result.
//
// CHROME_PATH resolution + vite-preview-as-static-server pattern copied
// from scripts/demo-smoke.mjs (same rationale: renderer-less GPU-free path,
// see that file's header for the sandbox headless-GPU writeup this avoids).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { isUserInteractionTestName, loadTestAssetsByName, loadUserInteractionAssets } from "./assets.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = dirname(dirname(__dirname));
const demoDir = join(repoRoot, "apps", "demo");
const reportsDir = join(repoRoot, "reports");
const PORT = Number(process.env.CONFORMANCE_PORT ?? 4393);
const PER_TEST_TIMEOUT_MS = Number(process.env.CONFORMANCE_TEST_TIMEOUT_MS ?? 30000);

const args = process.argv.slice(2);
const forceBuild = args.includes("--build");
// `--gltf21`: run the glTF 2.1 pointer/gating/animation suite (vendored from
// the interpreter's conformance/gltf21, same layout + judge protocol as the
// Khronos corpus) instead of the Khronos subset.
const gltf21 = args.includes("--gltf21");
const gltf21Root = join(__dirname, "gltf21", "Tests", "Interactivity");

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

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function loadJsonArray(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

async function main() {
  const subsetPath = join(__dirname, "subset.json");
  const expectedFailuresPath = join(__dirname, "expected-failures.json");
  const subsetNames = gltf21
    ? loadJsonArray(join(gltf21Root, "test-index.json")).map((e) => e.name)
    : loadJsonArray(subsetPath);
  const expectedFailures = gltf21 ? [] : loadJsonArray(expectedFailuresPath);
  const expectedFailureNames = new Set(expectedFailures.map((e) => e.name));

  console.log(`conformance: subset size ${subsetNames.length}, ${expectedFailures.length} expected-failure(s)`);

  // M4: UserInteractions/eventOnSelect + eventOnHover have no entry in
  // test-index.json/mathtests-index.json at all (see assets.ts's
  // isUserInteractionTestName/loadUserInteractionAssets doc comments), so
  // they're resolved separately and driven through
  // window.__conformance.runInteractionTest instead of .runTest below —
  // everything else in subset.json still goes through the regular
  // index-driven loadTestAssetsByName + runTest path unchanged.
  const regularNames = subsetNames.filter((name) => !isUserInteractionTestName(name));
  const userInteractionNames = subsetNames.filter((name) => isUserInteractionTestName(name));
  const assetsByName = new Map(
    (gltf21
      ? loadTestAssetsByName(regularNames, gltf21Root)
      : [...loadTestAssetsByName(regularNames), ...loadUserInteractionAssets()]
    ).map((a) => [a.name, a])
  );
  const assets = subsetNames.map((name) => assetsByName.get(name)).filter(Boolean);
  if (assets.length !== subsetNames.length) {
    throw new Error(`subset.json name resolved to no asset: expected ${subsetNames.length}, resolved ${assets.length}`);
  }
  if (userInteractionNames.length > 0) {
    console.log(`conformance: ${userInteractionNames.length} UserInteractions test(s) will be driven via runInteractionTest: ${userInteractionNames.join(", ")}`);
  }

  const distDir = join(demoDir, "dist");
  if (forceBuild || !existsSync(distDir)) {
    const vite = join(demoDir, "node_modules", ".bin", "vite");
    console.log("conformance: building apps/demo...");
    await run(vite, ["build"], demoDir);
  } else {
    console.log("conformance: apps/demo/dist already present, skipping build (pass --build to force).");
  }

  const chrome = resolveChrome();
  console.log(`conformance: using Chrome: ${chrome}`);

  const vite = join(demoDir, "node_modules", ".bin", "vite");
  console.log(`conformance: starting preview server on :${PORT}...`);
  const preview = spawnServer(vite, ["preview", "--port", String(PORT), "--strictPort"], demoDir);
  const baseUrl = `http://localhost:${PORT}`;

  const results = [];
  let browser;
  try {
    await waitForServer(`${baseUrl}/`, 30000);

    browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      args: ["--window-size=1280,800", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
    });

    const page = await browser.newPage();
    const consoleErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text().slice(0, 300));
      }
    });
    page.on("pageerror", (err) => consoleErrors.push(String(err).slice(0, 300)));

    await page.goto(`${baseUrl}/?conformance=1`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__conformance && window.__conformance.runTest), {
      timeout: 15000
    });

    for (const asset of assets) {
      const startedAt = Date.now();
      try {
        const glbBuffer = readFileSync(asset.glbPath);
        const glbB64 = glbBuffer.toString("base64");
        const testJsonString = readFileSync(asset.testPath, "utf8");

        const runner = isUserInteractionTestName(asset.name) ? "runInteractionTest" : "runTest";
        const result = await withTimeout(
          page.evaluate(
            (runnerArg, glbB64Arg, testJsonStringArg) => window.__conformance[runnerArg](glbB64Arg, testJsonStringArg),
            runner,
            glbB64,
            testJsonString
          ),
          PER_TEST_TIMEOUT_MS,
          asset.name
        );

        results.push({
          name: asset.name,
          ok: result.ok,
          failures: result.failures,
          ms: Date.now() - startedAt,
          unhandledPointers: result.unhandledPointers
        });
      } catch (error) {
        results.push({
          name: asset.name,
          ok: false,
          failures: [`runner crash: ${error instanceof Error ? error.message : String(error)}`],
          ms: Date.now() - startedAt,
          unhandledPointers: []
        });
      }
    }

    if (consoleErrors.length > 0) {
      console.log(`conformance: page produced ${consoleErrors.length} console error(s) during the run:`);
      consoleErrors.slice(0, 20).forEach((e) => console.log(`  - ${e}`));
    }
  } finally {
    if (browser) {
      await browser.close();
    }
    preview.kill();
  }

  // --- Summary table + verdict -------------------------------------------------
  const unexpectedFailures = results.filter((r) => !r.ok && !expectedFailureNames.has(r.name));
  const unexpectedPasses = results.filter((r) => r.ok && expectedFailureNames.has(r.name));
  const expectedAndFailed = results.filter((r) => !r.ok && expectedFailureNames.has(r.name));

  const totalMs = results.reduce((sum, r) => sum + r.ms, 0);
  const passCount = results.filter((r) => r.ok).length;

  console.log("");
  console.log("name".padEnd(48) + "result".padEnd(10) + "ms");
  console.log("-".repeat(64));
  for (const r of results) {
    const tag = r.ok ? "PASS" : expectedFailureNames.has(r.name) ? "FAIL(exp)" : "FAIL";
    console.log(r.name.padEnd(48) + tag.padEnd(10) + String(r.ms));
    if (!r.ok) {
      for (const f of r.failures) {
        console.log(`    - ${f}`);
      }
    }
  }
  console.log("-".repeat(64));
  console.log(
    `conformance: ${passCount}/${results.length} passed, ${unexpectedFailures.length} unexpected failure(s), ` +
      `${expectedAndFailed.length} expected failure(s) confirmed, ${unexpectedPasses.length} expected-failure(s) now passing, ` +
      `total ${(totalMs / 1000).toFixed(1)}s`
  );

  if (!existsSync(reportsDir)) {
    mkdirSync(reportsDir, { recursive: true });
  }
  const report = {
    generatedAt: new Date().toISOString(),
    subsetSize: subsetNames.length,
    results,
    unexpectedFailures: unexpectedFailures.map((r) => r.name),
    unexpectedPasses: unexpectedPasses.map((r) => r.name)
  };
  writeFileSync(join(reportsDir, gltf21 ? "conformance-three-gltf21.json" : "conformance-three.json"), JSON.stringify(report, null, 2));
  console.log(`conformance: report written to ${join(reportsDir, gltf21 ? "conformance-three-gltf21.json" : "conformance-three.json")}`);

  if (unexpectedFailures.length > 0) {
    console.error(`conformance: FAILED — ${unexpectedFailures.length} unexpected failure(s): ${unexpectedFailures.map((r) => r.name).join(", ")}`);
    process.exitCode = 1;
    return;
  }
  if (unexpectedPasses.length > 0) {
    console.error(
      `conformance: FAILED — ${unexpectedPasses.length} expected-failure(s) are now passing (remove from expected-failures.json): ${unexpectedPasses
        .map((r) => r.name)
        .join(", ")}`
    );
    process.exitCode = 1;
    return;
  }
  console.log("conformance: PASSED — zero unexpected failures.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
