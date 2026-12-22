// Electron ships with the app although npm classifies it as a dev dependency.
// Audit the entire Mac tree. The locked plist 3.1.1 only handles XML. The
// cited advisory concerns parseBinary, absent from this exact package.
// Keep reporting it until upstream moves the packager to a patched version.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const xmlOnly = "sha512-ZIfcLJC+7E7FBFnDxm9MPmt7D+DidyQ26lewieO75AdhA2ayMtsJSES0iWzqJQbcVRSrTufQoy0DR94xHue0oA==";
const binaryAdvisory = "https://github.com/advisories/GHSA-rwwr-mcmf-whxp";

export function blockingFindings(report, lock) {
  if (report.error || !report.vulnerabilities || report.auditReportVersion !== 2)
    throw new Error("npm audit did not return a valid dependency report");
  const findings = report.vulnerabilities;
  function reviewed(name, seen = new Set()) {
    const entry = findings[name];
    if (!entry?.via?.length || seen.has(name)) return false;
    const path = new Set(seen).add(name);
    return entry.via.every((source) => {
      if (typeof source === "string") return reviewed(source, path);
      if (name !== "plist" || source.url !== binaryAdvisory || !entry.nodes?.length) return false;
      return entry.nodes.every((node) => {
        const dep = lock.packages[node];
        return dep?.dev === true && dep.version === "3.1.1" && dep.integrity === xmlOnly;
      });
    });
  }
  return Object.keys(findings).filter((name) => ["high", "critical"].includes(findings[name].severity) && !reviewed(name));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cwd = new URL("../desktop/", import.meta.url);
  const result = spawnSync("npm", ["audit", "--package-lock-only", "--include=dev", "--json"], { cwd, encoding: "utf8" });
  if (![0, 1].includes(result.status)) throw new Error("Could not complete the desktop dependency audit");
  const report = JSON.parse(result.stdout);
  const blocked = blockingFindings(report, JSON.parse(readFileSync(new URL("package-lock.json", cwd), "utf8")));
  if (result.status && !Object.keys(report.vulnerabilities).length) throw new Error("npm audit failed without findings");
  for (const [name, entry] of Object.entries(report.vulnerabilities)) {
    console.log(name, entry.severity, entry.via.map((s) => typeof s === "string" ? s : s.url).join(", "));
  }
  if (report.vulnerabilities.plist && !blocked.includes("plist")) console.log("Reviewed XML-only plist dependency. See scripts/audit-desktop.mjs.");
  if (blocked.length) throw new Error("Update desktop dependencies: " + blocked.join(", "));
}
