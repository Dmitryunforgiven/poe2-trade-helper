// Run from any directory. Supply a published EXE to skip the offline rebuild.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const output = path.join(root, "dist", "test-build");
const host = process.argv[2] ? path.resolve(process.argv[2]) : path.join(output, "Poe2GridOverlay.exe");

function run(command, args, marker, timeout = 30000) {
  const result = spawnSync(command, args, { cwd: root, windowsHide: true, timeout, encoding: "utf8" });
  if (result.error) throw result.error;
  const log = result.stdout + result.stderr;
  assert.equal(result.status, 0, log || command + " exited with " + result.status);
  if (marker) assert.ok(result.stdout.includes(marker), "Missing completion message\n" + log);
}

require("./scenarios.test.cjs");
require("./races.test.cjs");
require("./focus.test.cjs");

test("R01 · Extension regression suite including popup, timing, tab recovery and focus", () => {
  run(process.execPath, ["tests/check-live-travel.cjs"], "Live Search behavior checks passed.");
});

test("R02 · Manifest scripts, popup bindings and release versions", () => {
  const folder = path.join(root, "extension");
  const read = file => fs.readFileSync(path.join(folder, file), "utf8");
  const manifest = JSON.parse(read("manifest.json"));
  const project = fs.readFileSync(path.join(root, "overlay", "Poe2GridOverlay.csproj"), "utf8");
  assert.equal(project.match(/<Version>(.*?)<\/Version>/)[1], manifest.version);
  for (const entry of manifest.content_scripts) {
    for (const file of [...entry.js, ...(entry.css || [])]) assert.ok(read(file).length, file);
  }
  const html = read(manifest.action.default_popup);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  for (const [, id] of read("popup.js").matchAll(/querySelector\("#([\w-]+)"\)/g)) assert.ok(ids.includes(id), id);
  for (const key of ["exalted", "chaos", "divine"]) assert.ok(ids.includes("limit-" + key));
});

test("W01 · Windows grid calibration, boundaries and wrong window", () => {
  if (!process.argv[2]) {
    const sdk = process.env.DOTNET_EXE || "dotnet";
    run(sdk, ["publish", "overlay", "--no-restore", "-c", "Release", "-r", "win-x64",
      "--self-contained", "true", "-p:PublishSingleFile=true", "-p:IncludeNativeLibrariesForSelfExtract=true",
      "-o", output], null, 120000);
  }
  run(host, ["--self-test"]);
});

test("W02 · Windows listing preview, hover tracking, sold and expired rows", () => {
  run(host, ["--test-hover"]);
});

test("W03 · Fetch bridge, item cards, native messaging and isolated display pipe", () => {
  run(process.execPath, ["tests/check-overlay.cjs", host], "Overlay bridge and native messaging checks passed.");
});
