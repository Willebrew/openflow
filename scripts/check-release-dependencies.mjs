#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const requirementsPath = path.join(root, "requirements-release.txt");

function fail(message) {
  console.error(`release dependency audit failed: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(requirementsPath)) {
  fail("requirements-release.txt is missing");
}

const pins = fs.readFileSync(requirementsPath, "utf8")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => {
    const match = line.match(/^([A-Za-z0-9_.-]+)==([^\s#*]+)$/);
    if (!match) fail(`dependency is not an exact pin: ${line}`);
    return { name: match[1], version: match[2] };
  });

if (pins.length === 0) {
  fail("requirements-release.txt has no pinned dependencies");
}

for (const pin of pins) {
  const response = await fetch("https://api.osv.dev/v1/query", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      package: { name: pin.name, ecosystem: "PyPI" },
      version: pin.version
    })
  });
  if (!response.ok) {
    fail(`OSV query failed for ${pin.name}==${pin.version}: HTTP ${response.status}`);
  }
  const result = await response.json();
  const vulnerabilities = result.vulns ?? [];
  if (vulnerabilities.length > 0) {
    const ids = vulnerabilities.map((vulnerability) => vulnerability.id).join(", ");
    fail(`${pin.name}==${pin.version} has known vulnerabilities: ${ids}`);
  }
}

console.log(`release dependency audit passed (${pins.length} pinned package${pins.length === 1 ? "" : "s"})`);
