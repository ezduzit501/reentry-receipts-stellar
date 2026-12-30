// Tests for web/normalize.js: contract return values (as scValToNative gives
// them: BigInt for u64, Uint8Array for BytesN, numbers for u32 enums) become
// the same shapes web/sim.js produces.
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeView,
  normalizePage,
  normalizeIssuer,
  normalizeSummary,
  normalizeStatus,
  shortAddress,
  formatDate,
  STATUS_TEXT,
} from "../web/normalize.js";
import { STATUSES, Registry } from "../web/sim.js";

const bytes = (b) => new Uint8Array(32).fill(b);

const rawView = {
  attestation: {
    id: 7n,
    issuer: "GISSUER",
    subject: "GSUBJECT",
    category: 4,
    doc_hash: bytes(0xab),
    issued_at: 1_780_000_000n,
    valid_until: 1_790_000_000n,
    revoked: false,
    revoked_at: 0n,
    revoke_reason: bytes(0),
    hidden: false,
  },
  status: 3,
  issuer_name: "Riverside Fabrication (fictional)",
  issuer_kind: 1,
};

test("view from contract shape", () => {
  const v = normalizeView(rawView);
  assert.equal(v.id, 7);
  assert.equal(v.category, "Employment");
  assert.equal(v.docHash, "ab".repeat(32));
  assert.equal(v.issuedAt, 1_780_000_000);
  assert.equal(v.validUntil, 1_790_000_000);
  assert.equal(v.status, "Expired");
  assert.equal(v.issuerKind, "Employer");
  assert.equal(v.revokeReason, "0".repeat(64));
});

test("missing valid_until becomes null", () => {
  for (const vu of [null, undefined]) {
    const v = normalizeView({ ...rawView, attestation: { ...rawView.attestation, valid_until: vu } });
    assert.equal(v.validUntil, null);
  }
});

test("view keys match the simulation's view keys", () => {
  const r = new Registry("A");
  r.registerIssuer(["A"], 1, "GI", "Office (fictional)", "SupervisionOffice", ["CheckIn"]);
  const id = r.attest(["GI", "GS"], 1, "GI", "GS", "CheckIn", "ab".repeat(32));
  const simKeys = Object.keys(r.get(id, 2)).sort();
  assert.deepEqual(Object.keys(normalizeView(rawView)).sort(), simKeys);
});

test("page, issuer and summary", () => {
  const p = normalizePage({ items: [rawView], next: 1, done: true });
  assert.equal(p.items.length, 1);
  assert.equal(p.next, 1);
  assert.equal(p.done, true);

  const i = normalizeIssuer({
    address: "GI",
    name: "Office (fictional)",
    kind: 3,
    categories: [0, 1],
    active: false,
    registered_at: 5n,
    suspended_at: 9n,
    suspend_reason: bytes(1),
    attestations: 2,
  });
  assert.deepEqual(i.categories, ["CheckIn", "Class"]);
  assert.equal(i.kind, "SupervisionOffice");
  assert.equal(i.suspendedAt, 9);

  const s = normalizeSummary({
    subject: "GS",
    total: 3,
    scanned: 3,
    truncated: false,
    hidden: 1,
    valid: 2,
    revoked: 0,
    expired: 0,
    suspended: 0,
    categories: [{ category: 0, valid: 2, streak: 2, latest: 100n }],
  });
  assert.equal(s.categories[0].category, "CheckIn");
  assert.equal(s.categories[0].latest, 100);
});

test("status numbers and helper text", () => {
  STATUSES.forEach((name, i) => {
    assert.equal(normalizeStatus(i), name);
    assert.ok(STATUS_TEXT[name], name);
  });
  assert.equal(shortAddress("GABCDEFGHIJKLMNOP", 4), "GABC...MNOP");
  assert.equal(formatDate(Date.parse("2026-12-04T15:00:00Z") / 1000), "Dec 4, 2026");
  assert.equal(formatDate(0), "");
});
