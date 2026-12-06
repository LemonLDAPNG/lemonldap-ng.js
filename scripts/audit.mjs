#!/usr/bin/env node
/**
 * `npm audit --audit-level=high`, with an allowlist.
 *
 * Fails on a high or critical advisory, unless an entry of
 * .github/audit-allowlist.json covers it. An entry names the package npm
 * reports the advisory under, or the advisory's GHSA id, and `until`, the
 * last day (UTC) it applies. An entry past that day, one without a valid
 * day or a reason, and one matching no advisory fail too: none of them is a
 * decision anyone can rely on.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BLOCKING = ["high", "critical"];

const isDay = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

const allowlist = JSON.parse(
  fs.readFileSync(path.join(root, ".github", "audit-allowlist.json"), "utf8"),
);
const today = new Date().toISOString().slice(0, 10);
const errors = [];
const active = [];
for (const entry of allowlist) {
  if (
    typeof entry?.id !== "string" ||
    !isDay(entry.until) ||
    typeof entry.reason !== "string" ||
    !entry.reason
  )
    errors.push(`invalid allowlist entry: ${JSON.stringify(entry)}`);
  else if (entry.until < today)
    errors.push(`allowlist entry ${entry.id} expired on ${entry.until}`);
  else active.push(entry);
}

// npm audit exits non-zero when it finds anything: its report is on stdout
let output;
try {
  output = execFileSync("npm", ["audit", "--json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (e) {
  output = e.stdout;
}
const vulnerabilities = JSON.parse(output).vulnerabilities ?? {};

/**
 * The advisories a package is reported for, as [package, GHSA id] pairs: a
 * dependant names the vulnerable package instead of repeating its advisory.
 */
const sources = (name, seen = new Set()) => {
  if (seen.has(name)) return [];
  seen.add(name);
  const found = [];
  for (const via of vulnerabilities[name]?.via ?? []) {
    if (typeof via === "string") found.push(...sources(via, seen));
    else
      found.push([
        name,
        String(via.url ?? via.title)
          .split("/")
          .pop(),
      ]);
  }
  return found;
};

const used = new Set();
for (const [name, entry] of Object.entries(vulnerabilities)) {
  if (!BLOCKING.includes(entry.severity)) continue;
  for (const [pkg, id] of sources(name)) {
    const cover = active.find((a) => a.id === pkg || a.id === id);
    if (cover) used.add(cover.id);
    else errors.push(`${entry.severity}: ${name} (${pkg} ${id})`);
  }
}
for (const entry of active)
  if (!used.has(entry.id))
    errors.push(`allowlist entry ${entry.id} matches no advisory: remove it`);

for (const entry of active)
  if (used.has(entry.id))
    console.log(`allowed until ${entry.until}: ${entry.id}`);
if (errors.length) {
  console.error([...new Set(errors)].join("\n"));
  process.exit(1);
}
console.log("npm audit: no high or critical advisory left");
