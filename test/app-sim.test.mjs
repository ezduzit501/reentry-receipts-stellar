// Boots web/app.js with no deployment.json and checks the simulation mode
// page: banner, totals, timeline, issuers and the verifier.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installDom, settle, dropDemoFile } from "./helpers/dom.mjs";

const els = installDom(null);
await import("../web/app.js");
await settle();

test("simulation banner and proof wallet", () => {
  assert.equal(els["#mode-banner"].textContent, "Not deployed yet. Simulation mode with fictional data.");
  const totals = els["#totals"].textContent;
  assert.match(totals, /7valid/);
  assert.match(totals, /1hidden by participant/);
  assert.match(els["#tiles"].children[0].textContent, /4 in a row/);
  // 11 attestations, one hidden by the participant.
  assert.equal(els["#timeline"].children.length, 10);
  assert.equal(els["#issuers"].children.length, 6);
  assert.match(els["#contract-line"].textContent, /pending deploy/);
});

test("category filter", async () => {
  const checkIn = els["#chips"].children.find((c) => c.textContent === "Check-in");
  await checkIn.listeners.click[0]();
  await settle(30);
  assert.equal(els["#timeline"].children.length, 4);
});

test("verifier gives every status for the sample files", async () => {
  const cases = [
    ["checkin-2026-10-06.txt", "", "r-Valid"],
    ["checkin-2026-11-17.txt", "", "r-Valid"], // hidden, still verifies
    ["class-financial-basics.txt", "", "r-Revoked"],
    ["work-search-log-oct.txt", "", "r-Expired"],
    ["housing-residency-letter.txt", "", "r-IssuerSuspended"],
    ["employment-offer-letter-EDITED.txt", "", "r-NotFound"],
    ["employment-offer-letter-EDITED.txt", "10", "r-Mismatch"],
    ["checkin-2026-10-06.txt", "99", "r-NotFound"],
  ];
  for (const [file, id, want] of cases) {
    const r = await dropDemoFile(els, readFileSync, file, id);
    assert.ok(r.cls.includes(want), `${file} id=${id}: ${r.cls}`);
  }
});
