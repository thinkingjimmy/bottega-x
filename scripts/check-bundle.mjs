/**
 * [INPUT]: The ZIP and checksums produced by pack-release.mjs.
 * [OUTPUT]: A failing check for corrupt archives, unexpected access, or missing runtime assets.
 * [POS]: Local and CI verification of the packaged X App before release.
 * [PROTOCOL]: Update this header when making changes.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { SourceTextModule } from "node:vm";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const metadata = JSON.parse(readFileSync("dist/checksums.json", "utf8"));
assert.equal(metadata.version, version);
assert.equal(metadata.assetName, `x-reader-v${version}.zip`);
const archive = `dist/${metadata.assetName}`;
const bytes = readFileSync(archive);
assert.equal(metadata.assetSize, bytes.length);
assert.equal(metadata.sha256, createHash("sha256").update(bytes).digest("hex"));

const unzip = (...args) => execFileSync("unzip", args, { encoding: "utf8" });
const files = unzip("-Z1", archive).trimEnd().split("\n").sort();
assert.deepEqual(files, metadata.files.toSorted());
const used = new Set();
function read(name) {
  assert.match(name, /^[\w-][\w.-]*$/, `Expected a top-level bundle file, got ${name}`);
  assert.ok(files.includes(name), `Missing ${name} in ${archive}`);
  used.add(name);
  return unzip("-p", archive, name);
}

// Keep the App identity and observation scope aligned with Bottega's official catalog.
const manifest = JSON.parse(read("app.json"));
assert.equal(manifest.id, "x-reader");
assert.equal(metadata.packageId, manifest.id);
assert.equal(manifest.browser.origin, "https://x.com");
assert.deepEqual(manifest.browser.observe.paths, ["/home"]);
assert.equal(manifest.browser.observe.thumbnails.origin, "https://pbs.twimg.com");
read("LICENSE.txt");

// Link the shipped modules without running browser code or resolving imports from the checkout.
const modules = new Map();
function link(specifier) {
  assert.ok(specifier.startsWith("./"), `Expected a local module, got ${specifier}`);
  if (!modules.has(specifier)) {
    modules.set(specifier, new SourceTextModule(read(specifier.slice(2)), { identifier: specifier }));
  }
  return modules.get(specifier);
}

const html = read(manifest.entry);
for (const [, href] of html.matchAll(/<link\b[^>]*\shref\s*=\s*["']([^"']+)["']/gi)) {
  read(href.replace(/^\.\//, ""));
}
const entries = html.match(/<script\b[^>]*\ssrc\s*=[^>]*>/gi) ?? [];
assert.equal(entries.length, 1, "Expected exactly one App entry script");
const [entry] = entries;
assert.match(entry, /\stype\s*=\s*["']module["']/i, "The App entry must be a module script");
const src = entry.match(/\ssrc\s*=\s*["']([^"']+)["']/i)?.[1];
assert.ok(src, "Missing App script path");
await link(src).link(link);
assert.deepEqual(files, [...used].sort(), "Unexpected files in the release ZIP");
console.log(`Verified ${metadata.assetName} and linked ${modules.size} modules.`);
