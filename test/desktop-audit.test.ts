import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error standalone JavaScript entry point
import { blockingFindings } from "../scripts/audit-desktop.mjs";

const lock = { packages: { "node_modules/plist": { version: "3.1.1", dev: true, integrity: "sha512-ZIfcLJC+7E7FBFnDxm9MPmt7D+DidyQ26lewieO75AdhA2ayMtsJSES0iWzqJQbcVRSrTufQoy0DR94xHue0oA==" } } };
const xml = { severity: "high", nodes: ["node_modules/plist"], via: [{ url: "https://github.com/advisories/GHSA-rwwr-mcmf-whxp" }] };
const packaging = { severity: "high", via: ["plist"] };
const report = { auditReportVersion: 2, vulnerabilities: { plist: xml, packaging } };

test("desktop audit: only the reviewed XML artifact and its indirect reports pass", () => {
  assert.deepEqual(blockingFindings(report, lock), []);
  assert.deepEqual(blockingFindings(report, { packages: {} }), ["plist", "packaging"]);
  const other = { url: "https://example.org/different-advisory" };
  assert.deepEqual(blockingFindings({ ...report, vulnerabilities: { plist: { ...xml, via: [...xml.via, other] }, packaging } }, lock), ["plist", "packaging"]);
  assert.deepEqual(blockingFindings({ ...report, vulnerabilities: { ...report.vulnerabilities, electron: { severity: "critical", via: [other] } } }, lock), ["electron"]);
  assert.throws(() => blockingFindings({ error: {} }, lock));
});
