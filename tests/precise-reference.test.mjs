// node --test tests/precise-reference.test.mjs
// Synthetic inputs only. The CLI runs from an isolated copy without credentials.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, after } from "node:test";
import { planReferences } from "../scripts/precise-reference.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nai-reference-test-"));
after(() => {
  if (path.dirname(tmp) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith("nai-reference-test-")) {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
for (const name of ["generate.mjs", "precise-reference.mjs", "prepare-reference.py"]) {
  fs.copyFileSync(new URL("../scripts/" + name, import.meta.url), path.join(tmp, name));
}
const sample = path.join(tmp, "测试 图片.png");
// A synthetic, single RGB pixel.
const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4UcEFAANWAUs1dA1OAAAAAElFTkSuQmCC", "base64");
fs.writeFileSync(sample, original);

// Freeze time to force filename collisions. Fail safely if a request goes to
// any network transport other than the stub.
function offline() {
  const fs = require("node:fs");
  const { syncBuiltinESMExports } = require("node:module");
  const dns = require("node:dns/promises");
  const assert = require("node:assert/strict");
  const RealDate = Date;
  global.Date = class extends RealDate { constructor() { super(1700000000000); } };
  require("node:http").request = require("node:https").request = () => { throw Error("network disabled"); };
  dns.lookup = async () => ({ address: "192.0.2.2", family: 4 });
  syncBuiltinESMExports();
  global.fetch = async (url, options) => {
    fs.appendFileSync("calls", "x");
    assert.equal(url, "https://image.novelai.net/ai/generate-image");
    assert.equal(options.redirect, "error");
    const payload = JSON.parse(options.body);
    assert.equal(payload.action, "generate");
    assert.equal(payload.parameters.n_samples, 1);
    if (process.env.FAIL_REQUEST === "network") throw new Error("mock disconnect");
    if (process.env.FAIL_REQUEST === "invalid") return new Response("do-not-log-image-echo");
    if (process.env.FAIL_REQUEST === "reject") return new Response("do-not-log-image-echo", { status: 422 });
    if (process.env.FAIL_REQUEST === "busy" && fs.statSync("calls").size === 1) {
      return new Response("busy", { status: 429 });
    }
    if (process.env.EXPECT_REFERENCE) {
      assert.equal(payload.parameters.director_reference_images.length, 2);
      assert.deepEqual(payload.parameters.director_reference_descriptions.map(v => v.caption.base_caption), ["character", "style"]);
      assert.deepEqual(payload.parameters.director_reference_strength_values, [0.9, 0.5]);
    } else {
      assert(!Object.keys(payload.parameters).some(k => k.startsWith("director_reference_")));
    }
    return new Response(fs.readFileSync("测试 图片.png"), { status: 200 });
  };
}
fs.writeFileSync(path.join(tmp, "offline.cjs"), `(${offline.toString()})();`);

function run(args, extraEnv = {}) {
  const env = { ...process.env, NAI_TOKEN: "offline-placeholder", NAI_PROXY: "", EXPECT_REFERENCE: "", FAIL_REQUEST: "", ...extraEnv };
  delete env.NAI_TOKEN_FILE;
  return spawnSync(process.execPath, ["--require", "./offline.cjs", "generate.mjs", ...args], {
    cwd: tmp, env, encoding: "utf8", timeout: 30000,
  });
}
function ok(args, env) {
  const res = run(args, env);
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout + res.stderr, /iVBORw0|offline-placeholder|director_reference_images/);
  return JSON.parse(res.stdout);
}

test("V4.5: three modes, aligned arrays, inverse fidelity, reference surcharge", () => {
  const { parameters: p, summary: s } = planReferences([
    { file: sample, mode: "character", strength: 0.75, fidelity: 0.25 },
    { file: sample, mode: "style", strength: 0 },
    { file: sample, mode: "both", secondary: 0.5 },
  ], "v4.5-full", 2, 30);
  assert.deepEqual(p.director_reference_descriptions.map(r => r.caption.base_caption), ["character", "style", "character&style"]);
  assert.ok(p.director_reference_descriptions.every(r => r.legacy_uc === false && !r.caption.char_captions.length));
  assert.deepEqual(p.director_reference_strength_values, [0.75, 0, 1]);
  assert.deepEqual(p.director_reference_information_extracted, [1, 1, 1]);
  assert.deepEqual(p.director_reference_secondary_strength_values, [0.75, 0, 0.5]);
  assert.equal(p.director_reference_images.length, 3);
  assert(p.director_reference_images.every(v => v.startsWith("iVBORw0")));
  assert(s.references.every(r => r.width === 1472 && r.height === 1472));
  assert.equal(s.reference_anlas_total, 30);
  assert.equal(s.warnings.length, 2);
  assert.deepEqual(fs.readFileSync(sample), original);
});

test("V5: strength, same-outfit encoding, no fidelity and 1 MP bucket", () => {
  const { parameters: p, summary: s } = planReferences([
    { file: sample, mode: "character", sameOutfit: "on", strength: 3 },
    { file: sample, mode: "character+style", sameOutfit: "off", strength: 5 },
    { file: sample, mode: "character&style" },
    { file: sample, mode: "style" },
  ], "v5-curated", 1);
  assert.deepEqual(p.director_reference_descriptions.map(r => r.caption.base_caption),
    ["character_mainoutfit", "character&style_anyoutfit", "character&style", "style"]);
  assert.deepEqual(p.director_reference_strength_values, [3, 5, 1, 1]);
  assert.deepEqual(p.director_reference_secondary_strength_values, [0, 0, 0, 0]);
  assert(s.references.every(r => r.width === 1024 && r.height === 1024 && r.fidelity === undefined));
});

test("dry run ignores credentials, preserves order, counts all prompt lines × n, no files", () => {
  fs.writeFileSync(path.join(tmp, "prompts.txt"), "first\n# skip\n\nsecond\n");
  const plan = ok(["--dry-run", "--prompts-file", "prompts.txt", "--n", "3", "--token-file", "nonexistent",
    "--char-ref-mode", "both", "--char-ref", sample, "--char-ref-secondary", "0.3",
    "--ref", sample, "--ref-mode", "style", "--max-ref-anlas", "60"]);
  assert.equal(plan.outputs, 6);
  assert.equal(plan.reference_anlas_total, 60);
  assert.equal(plan.references[0].fidelity, 0.7);
  assert.equal(plan.references[1].mode, "style");
  assert(!fs.existsSync(path.join(tmp, "nai-output")));
  assert(!fs.existsSync(path.join(tmp, "calls")));
});

test("reject invalid or incompatible options before network or credential changes", () => {
  const invalid = path.join(tmp, "not-an-image.png");
  fs.writeFileSync(invalid, "not a picture");
  for (const opts of [
    ["--ref", sample, "--ref-strength", "NaN"], ["--ref", sample, "--ref-strength", "1.1"],
    ["--ref", sample, "--ref-fidelity", "-1"], ["--ref", sample, "--ref-mode", "guess"],
    ["--ref", sample, "--ref-mode", "style", "--ref-mode", "both"],
    ["--ref", sample, "--ref-fidelity", "1", "--char-ref-secondary", "0"],
    ["--ref", sample, "--model", "v5-full", "--ref-fidelity", "0.5"],
    ["--ref", sample, "--model", "v5-full", "--ref-strength", "6"],
    ["--ref", sample, "--model", "v5-full", "--ref-mode", "style", "--ref-same-outfit", "on"],
    ["--ref", sample, "--ref-same-outfit", "on"], ["--ref", sample, "--model", "v4-full"],
    ["--ref", "https://example.org/a.png"], ["--ref", invalid], ["--ref", "missing"],
    ["--ref", sample, "--n", "2", "--max-ref-anlas", "5"], ["--ref", sample, "--check"],
    ["--dry-run", "--save-credential"], ["--ref-mode", "style"], ["--char-ref-mode", "style"],
    ["--ref", "--dry-run"], ["--ref", sample, "--ref-strength", "--dry-run"],
  ]) {
    const res = run(["--prompt", "sample", ...opts]);
    assert.notEqual(res.status, 0, JSON.stringify(opts));
    assert.match(res.stderr, /ERROR:/);
  }
  assert(!fs.existsSync(path.join(tmp, "calls")));
  assert(!fs.existsSync(path.join(tmp, "credentials")));
});

test("mock generation keeps images and auth out of logs and handles same-second saves", () => {
  const report = ok(["--prompt", "sample", "--n", "2", "--concurrency", "2",
    "--char-ref", sample, "--char-ref-strength", "0.9", "--ref", sample, "--ref-mode", "style",
    "--ref-strength", "0.5"], { EXPECT_REFERENCE: "1" });
  assert.equal(new Set(report.files).size, 2);
  assert(report.files.every(f => fs.readFileSync(f).equals(original)));
  const manifest = fs.readFileSync(report.manifest, "utf8");
  assert.doesNotMatch(manifest, /iVBORw0|offline-placeholder|director_reference_images/);
  for (const line of manifest.trim().split("\n")) {
    assert.deepEqual(JSON.parse(line).references.map(r => r.mode), ["character", "style"]);
  }
});

test("ambiguous or rejected reference requests never retry or log response bodies", () => {
  const calls = path.join(tmp, "calls");
  for (const [mode, reason] of [["reject", /422/], ["network", /结果未知/], ["invalid", /完整 PNG/]]) {
    fs.writeFileSync(calls, "");
    const res = run(["--prompt", "sample", "--ref", sample, "--fallback"], { FAIL_REQUEST: mode });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, reason);
    assert.doesNotMatch(res.stdout + res.stderr, /do-not-log-image-echo/);
    assert.equal(fs.readFileSync(calls, "utf8"), "x");
  }
});

test("explicit HTTP 429 is retried, references and maximum charge stay unchanged", () => {
  const calls = path.join(tmp, "calls");
  fs.writeFileSync(calls, "");
  const report = ok(["--prompt", "sample", "--ref", sample, "--ref-strength", "0.9", "--ref", sample,
    "--ref-mode", "style", "--ref-strength", "0.5", "--max-ref-anlas", "10", "--attempts", "2"],
    { FAIL_REQUEST: "busy", EXPECT_REFERENCE: "1" });
  assert.equal(report.records[0].attempts_used, 2);
  assert.equal(report.reference_anlas_total, 10);
  assert.equal(fs.readFileSync(calls, "utf8"), "xx");
});

test("plain generation remains reference-free and requires no Python", () => {
  const report = ok(["--prompt", "sample"], { NAI_PYTHON: "nonexistent" });
  assert.equal(report.files.length, 1);
  assert.equal(report.records[0].references, undefined);
});
