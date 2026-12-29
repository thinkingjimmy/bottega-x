/**
 * [INPUT]: Whitelisted static release files, app.json, and bundled license notices.
 * [OUTPUT]: Self-contained release archive `dist/x-reader-v<version>.zip` and verified `dist/checksums.json`, enforcing zero external CDN/script/style URLs and excluding all private/git/test files.
 * [POS]: Release packager executed locally and by GitHub Actions immutable release workflow.
 * [PROTOCOL]: Update this header when making changes.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");

const RELEASE_WHITELIST = [
  { source: "app.json", archiveName: "app.json" },
  { source: "LICENSE", archiveName: "LICENSE.txt" },
  { source: "src/index.html", archiveName: "index.html" },
  { source: "src/styles.css", archiveName: "styles.css" },
  { source: "src/app.mjs", archiveName: "app.mjs" },
  { source: "src/rewind.mjs", archiveName: "rewind.mjs" },
  { source: "src/strings.mjs", archiveName: "strings.mjs" },
  { source: "src/library.mjs", archiveName: "library.mjs" },
  { source: "src/parser.mjs", archiveName: "parser.mjs" },
  { source: "src/schema.mjs", archiveName: "schema.mjs" },
];

const FORBIDDEN_CDN_RE = /\b(?:esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)\b/i;
const EXTERNAL_HTML_SRC_RE = /<(?:script|link|iframe)\b[^>]*(?:src|href)\s*=\s*["'](?:https?:|\/\/)/i;
const EXTERNAL_JS_IMPORT_RE =
  /(?:(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?|import\s*\(\s*|importScripts\s*\(\s*)["'`](?:https?:|\/\/)/i;
const EXTERNAL_CSS_URL_RE = /@import\s+(?:url\(\s*)?["']?(?:https?:|\/\/)|url\(\s*["']?(?:https?:|\/\/)/i;

function computeObserveFingerprint(browser) {
  if (!browser) return null;
  const canonical = {
    origin: browser.origin,
    startPath: browser.startPath,
    detailPaths: browser.detailPaths ?? [],
    observe: browser.observe
      ? {
          paths: browser.observe.paths,
          scope: browser.observe.scope,
          items: browser.observe.items,
          exclude: browser.observe.exclude ?? [],
          allowedLinks: browser.observe.allowedLinks,
          nodeMarkers: (browser.observe.nodeMarkers ?? []).map((marker) => ({
            tag: marker.tag,
            attr: marker.attr,
            prefix: marker.prefix ?? null,
            suffix: marker.suffix ?? null,
          })),
          ...(browser.observe.interactions && { interactions: browser.observe.interactions }),
          maxSnapshotBytes: browser.observe.maxSnapshotBytes ?? 32768,
          ...(browser.observe.thumbnails && { thumbnails: browser.observe.thumbnails }),
        }
      : null,
  };
  return JSON.stringify(canonical);
}

function assertSelfContained(archiveName, bytes) {
  const text = bytes.toString("utf8");
  if (FORBIDDEN_CDN_RE.test(text)) {
    throw new Error(`Forbidden external CDN reference detected in ${archiveName}`);
  }
  if (archiveName.endsWith(".html") && EXTERNAL_HTML_SRC_RE.test(text)) {
    throw new Error(`Forbidden external script/link URL detected in ${archiveName}`);
  }
  if ((archiveName.endsWith(".js") || archiveName.endsWith(".mjs")) && EXTERNAL_JS_IMPORT_RE.test(text)) {
    throw new Error(`Forbidden external JS import URL detected in ${archiveName}`);
  }
  if (archiveName.endsWith(".css") && EXTERNAL_CSS_URL_RE.test(text)) {
    throw new Error(`Forbidden external CSS URL detected in ${archiveName}`);
  }
}

function buildDeterministicZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { archiveName, bytes } of files) {
    const nameBytes = Buffer.from(archiveName, "utf8");
    const compressed = zlib.deflateRawSync(bytes, { level: 9 });
    const crc = zlib.crc32(bytes) >>> 0;
    const externalAttrs = (0o100644 << 16) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.byteLength, 18);
    local.writeUInt32LE(bytes.byteLength, 22);
    local.writeUInt16LE(nameBytes.byteLength, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.byteLength, 20);
    central.writeUInt32LE(bytes.byteLength, 24);
    central.writeUInt16LE(nameBytes.byteLength, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(externalAttrs, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.byteLength + nameBytes.byteLength + compressed.byteLength;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirectory.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
const version = process.env.RELEASE_VERSION?.replace(/^v/, "") || pkg.version;

const entries = RELEASE_WHITELIST.map(({ source, archiveName }) => {
  const fullPath = path.join(ROOT, source);
  const bytes = fs.readFileSync(fullPath);
  assertSelfContained(archiveName, bytes);
  return { archiveName, bytes };
});

fs.mkdirSync(DIST, { recursive: true });
const assetName = `${manifest.id}-v${version}.zip`;
const zipBytes = buildDeterministicZip(entries);
const sha256 = crypto.createHash("sha256").update(zipBytes).digest("hex");

fs.writeFileSync(path.join(DIST, assetName), zipBytes);

const checksums = {
  packageId: manifest.id,
  version,
  assetName,
  assetSize: zipBytes.byteLength,
  sha256,
  minClientVersion: manifest.minClientVersion ?? "0.1.0",
  schemaVersion: manifest.schemaVersion ?? 1,
  browserOrigin: manifest.browser?.origin ?? null,
  observePaths: manifest.browser?.observe?.paths ?? [],
  observeFingerprint: computeObserveFingerprint(manifest.browser),
  files: entries.map((item) => item.archiveName),
};
fs.writeFileSync(path.join(DIST, "checksums.json"), JSON.stringify(checksums, null, 2) + "\n");

console.log(`Packed ${assetName} (${zipBytes.byteLength} bytes, sha256=${sha256})`);
