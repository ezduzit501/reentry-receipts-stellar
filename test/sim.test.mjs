// Tests for web/sim.js, the JavaScript model of the reentry-attest contract.
// Run: npm test   (node --test, no dependencies)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  Registry,
  ContractError,
  ERRORS,
  CATEGORIES,
  MAX_PAGE,
  SUMMARY_SCAN,
  DAY,
  DEMO_DOCS,
  DEMO_ACTIONS,
  DEMO_ISSUERS,
  DEMO_EDITED_FILE,
  buildDemoRegistry,
  sha256Hex,
  statusOf,
} from "../web/sim.js";
import { DEMO_HASHES } from "../web/demo-hashes.js";

const T0 = 1_780_000_000;
const ADMIN = "GADMIN";
const OFFICE = "GOFFICE";
const PROGRAM = "GPROGRAM";
const SUBJECT = "GSUBJECT";
const hx = (n) => n.toString(16).padStart(64, "a");

function fresh() {
  const r = new Registry(ADMIN);
  r.registerIssuer([ADMIN], T0, OFFICE, "District 4 Office (fictional)", "SupervisionOffice", ["CheckIn"]);
  r.registerIssuer([ADMIN], T0, PROGRAM, "Second Step (fictional)", "Program", ["Class", "CheckIn"]);
  return r;
}
const both = (issuer) => [issuer, SUBJECT];

function throwsCode(fn, name) {
  assert.throws(fn, (e) => e instanceof ContractError && e.errorName === name, `expected ${name}`);
}

test("error codes match the contract enum", () => {
  assert.equal(ERRORS.IssuerExists, 1);
  assert.equal(ERRORS.NotFound, 12);
  assert.equal(ERRORS.SameAdmin, 17);
  assert.equal(CATEGORIES.indexOf("Housing"), 5);
});

test("attest needs both signatures", () => {
  const r = fresh();
  throwsCode(() => r.attest([OFFICE], T0, OFFICE, SUBJECT, "CheckIn", hx(1)), "Unauthorized");
  throwsCode(() => r.attest([SUBJECT], T0, OFFICE, SUBJECT, "CheckIn", hx(1)), "Unauthorized");
  assert.equal(r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(1)), 1);
});

test("attest validates issuer, category, hash, expiry and duplicates", () => {
  const r = fresh();
  throwsCode(() => r.attest(["GX", SUBJECT], T0, "GX", SUBJECT, "CheckIn", hx(1)), "IssuerNotFound");
  throwsCode(() => r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "Housing", hx(1)), "CategoryNotAllowed");
  throwsCode(() => r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", "0".repeat(64)), "InvalidHash");
  throwsCode(() => r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(1), T0), "InvalidExpiry");
  throwsCode(() => r.attest([OFFICE], T0, OFFICE, OFFICE, "CheckIn", hx(1)), "SelfAttestation");
  r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(1));
  throwsCode(() => r.attest(both(PROGRAM), T0, PROGRAM, SUBJECT, "CheckIn", hx(1)), "DuplicateDocument");
});

test("verify returns every status", () => {
  const r = fresh();
  const a = r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(1));
  const b = r.attest(both(PROGRAM), T0, PROGRAM, SUBJECT, "Class", hx(2), T0 + DAY);
  const c = r.attest(both(PROGRAM), T0, PROGRAM, SUBJECT, "Class", hx(3));
  assert.equal(r.verify(a, hx(1), T0), "Valid");
  assert.equal(r.verify(a, hx(9), T0), "Mismatch");
  assert.equal(r.verify(b, hx(2), T0 + DAY - 1), "Valid");
  assert.equal(r.verify(b, hx(2), T0 + DAY), "Expired");
  r.revoke([PROGRAM], T0, c, hx(7));
  assert.equal(r.verify(c, hx(3), T0), "Revoked");
  r.suspendIssuer([ADMIN], T0, OFFICE, hx(8));
  assert.equal(r.verify(a, hx(1), T0), "IssuerSuspended");
  r.reinstateIssuer([ADMIN], T0, OFFICE);
  assert.equal(r.verify(a, hx(1), T0), "Valid");
  throwsCode(() => r.verify(99, hx(1), T0), "NotFound");
});

test("status order: revoked, expired, then issuer suspended", () => {
  const att = { revoked: true, validUntil: 5 };
  assert.equal(statusOf(att, false, 10), "Revoked");
  assert.equal(statusOf({ revoked: false, validUntil: 5 }, false, 10), "Expired");
  assert.equal(statusOf({ revoked: false, validUntil: null }, false, 10), "IssuerSuspended");
  assert.equal(statusOf({ revoked: false, validUntil: null }, true, 10), "Valid");
});

test("only the writing issuer revokes; only the subject hides", () => {
  const r = fresh();
  const id = r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(1));
  throwsCode(() => r.revoke([PROGRAM, SUBJECT, ADMIN], T0, id, hx(2)), "Unauthorized");
  throwsCode(() => r.setHidden([OFFICE, ADMIN], id, true), "Unauthorized");
  r.setHidden([SUBJECT], id, true);
  throwsCode(() => r.setHidden([SUBJECT], id, true), "VisibilityUnchanged");
  r.revoke([OFFICE], T0, id, hx(2));
  throwsCode(() => r.revoke([OFFICE], T0, id, hx(2)), "AlreadyRevoked");
});

test("hidden records leave the packet but still verify", () => {
  const r = fresh();
  const a = r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(1));
  r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(2));
  r.setHidden([SUBJECT], a, true);
  const p = r.packet(SUBJECT, null, 0, 20, T0);
  assert.equal(p.items.length, 1);
  assert.equal(r.verify(a, hx(1), T0), "Valid");
  assert.equal(r.summary(SUBJECT, T0).hidden, 1);
});

test("packet pages and filters like the contract", () => {
  const r = fresh();
  for (let n = 0; n < 25; n++) {
    r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(n + 1));
    if (n % 5 === 0) r.attest(both(PROGRAM), T0, PROGRAM, SUBJECT, "Class", hx(1000 + n));
  }
  const p1 = r.packet(SUBJECT, null, 0, 99, T0);
  assert.equal(p1.items.length, MAX_PAGE);
  assert.equal(p1.done, false);
  const p2 = r.packet(SUBJECT, null, p1.next, 99, T0);
  assert.equal(p2.items.length, 10);
  assert.equal(p2.done, true);
  assert.equal(r.packet(SUBJECT, "Class", 0, 20, T0).items.length, 5);
  assert.equal(r.packetAll(SUBJECT, null, T0).length, 30);
  assert.equal(r.packet(SUBJECT, null, 999, 20, T0).done, true);
});

test("summary counts, streak and truncation", () => {
  const r = fresh();
  for (let n = 0; n < SUMMARY_SCAN + 5; n++) r.attest(both(PROGRAM), T0, PROGRAM, SUBJECT, "CheckIn", hx(n + 1));
  const last = r.attest(both(OFFICE), T0, OFFICE, SUBJECT, "CheckIn", hx(500));
  let s = r.summary(SUBJECT, T0);
  assert.equal(s.truncated, true);
  assert.equal(s.scanned, SUMMARY_SCAN);
  assert.equal(s.categories[0].streak, SUMMARY_SCAN);
  r.revoke([OFFICE], T0, last, hx(9));
  s = r.summary(SUBJECT, T0);
  assert.equal(s.revoked, 1);
  assert.equal(s.categories[0].streak, 0);
  assert.equal(s.categories[0].valid, SUMMARY_SCAN - 1);
});

test("issuer validation and admin handoff", () => {
  const r = fresh();
  throwsCode(() => r.registerIssuer([ADMIN], T0, OFFICE, "x", "Program", ["Class"]), "IssuerExists");
  throwsCode(() => r.registerIssuer([ADMIN], T0, "GN", "", "Program", ["Class"]), "InvalidName");
  throwsCode(() => r.registerIssuer([ADMIN], T0, "GN", "x".repeat(65), "Program", ["Class"]), "InvalidName");
  throwsCode(() => r.registerIssuer([ADMIN], T0, "GN", "ok", "Program", []), "InvalidCategories");
  throwsCode(() => r.registerIssuer([ADMIN], T0, "GN", "ok", "Program", ["Class", "Class"]), "InvalidCategories");
  throwsCode(() => r.registerIssuer(["GN"], T0, "GN", "ok", "Program", ["Class"]), "Unauthorized");
  throwsCode(() => r.setAdmin([ADMIN], ADMIN), "SameAdmin");
  throwsCode(() => r.setAdmin([ADMIN], "GNEW"), "Unauthorized");
  r.setAdmin([ADMIN, "GNEW"], "GNEW");
  assert.equal(r.admin, "GNEW");
});

test("demo hashes match the committed demo files", async () => {
  const dir = new URL("../web/demo-docs/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".txt")).sort();
  assert.deepEqual(Object.keys(DEMO_HASHES).sort(), files);
  for (const f of files) {
    const bytes = readFileSync(new URL(f, dir));
    const nodeHex = createHash("sha256").update(bytes).digest("hex");
    assert.equal(DEMO_HASHES[f], nodeHex, f);
    // The browser path (SubtleCrypto) gives the same answer.
    assert.equal(await sha256Hex(new Uint8Array(bytes)), nodeHex, f);
  }
  for (const d of DEMO_DOCS) assert.ok(DEMO_HASHES[d.file], d.file);
  assert.ok(DEMO_HASHES[DEMO_EDITED_FILE]);
});

test("demo story reaches every status and stays fictional", async () => {
  const { registry, subject, ids, now } = await buildDemoRegistry(DEMO_HASHES);
  const statuses = new Set(DEMO_DOCS.map((d) => registry.get(ids[d.file], now).status));
  for (const s of ["Valid", "Revoked", "Expired", "IssuerSuspended"]) assert.ok(statuses.has(s), s);
  const edited = DEMO_HASHES[DEMO_EDITED_FILE];
  assert.equal(registry.findByHash(edited), null);
  assert.equal(registry.verify(ids["employment-offer-letter.txt"], edited, now), "Mismatch");
  assert.equal(registry.verify(ids["employment-offer-letter.txt"], DEMO_HASHES["employment-offer-letter.txt"], now), "Valid");

  const sum = registry.summary(subject, now);
  assert.equal(sum.total, DEMO_DOCS.length);
  assert.equal(sum.hidden, 1);
  assert.equal(sum.categories[0].streak, 4); // four visible check-ins in a row
  assert.equal(registry.packetAll(subject, null, now).length, DEMO_DOCS.length - 1);

  for (const i of DEMO_ISSUERS) assert.match(i.name, /\(fictional\)$/);
  for (const a of DEMO_ACTIONS) if (a.reason) assert.match(a.reason, /\(fictional\)$/);
  for (const d of DEMO_DOCS) {
    const text = readFileSync(new URL(`../web/demo-docs/${d.file}`, import.meta.url), "utf8");
    assert.match(text, /^FICTIONAL DEMO DOCUMENT/);
  }
});
