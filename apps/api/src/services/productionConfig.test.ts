import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { productionDataDirSafety, requiredCloudflareAccessCheck } from "./productionConfig.js";

test("production preflight rejects a disabled Cloudflare Access boundary", () => {
  assert.deepEqual(requiredCloudflareAccessCheck(false), {
    ok: false,
    detail: "disabled; production requires Cloudflare Access"
  });
});

test("production data path must be absolute and disjoint from current release code", () => {
  const applicationRoot = path.resolve(path.sep, "Applications", "MWI", "releases", "v1.0.17");
  assert.equal(productionDataDirSafety("./storage", path.join(applicationRoot, "storage"), applicationRoot).ok, false);
  assert.equal(productionDataDirSafety(path.join(applicationRoot, "data"), path.join(applicationRoot, "data"), applicationRoot).ok, false);
  const persistent = path.resolve(path.sep, "Library", "Application Support", "Manufacturing Work Instructions", "data");
  assert.equal(productionDataDirSafety(persistent, persistent, applicationRoot).ok, true);
});

test("removing a release directory leaves persistent state intact", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-release-separation-"));
  const release = path.join(root, "Applications", "MWI", "releases", "v1.0.17");
  const data = path.join(root, "Library", "Application Support", "MWI", "data");
  fs.mkdirSync(release, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(release, "package.json"), "{}");
  fs.writeFileSync(path.join(data, "work_instructions.sqlite"), "persistent");
  fs.rmSync(release, { recursive: true });
  assert.equal(fs.readFileSync(path.join(data, "work_instructions.sqlite"), "utf8"), "persistent");
  fs.rmSync(root, { recursive: true, force: true });
});
