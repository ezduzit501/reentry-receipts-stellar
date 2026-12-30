// Turns contract return values (after scValToNative) into the same plain
// shapes that web/sim.js produces, so the page renders live and simulated
// data with one code path. Pure functions, tested in test/normalize.test.mjs.

import { CATEGORIES, ISSUER_KINDS, STATUSES, toHex } from "./sim.js";

const num = (v) => (v == null ? 0 : Number(v));
const hex = (v) => (v == null ? "" : typeof v === "string" ? v : toHex(v));
const pick = (o, ...keys) => {
  for (const k of keys) if (o && o[k] !== undefined) return o[k];
  return undefined;
};

export function normalizeAttestation(a) {
  const until = pick(a, "valid_until", "validUntil");
  return {
    id: num(a.id),
    issuer: String(a.issuer),
    subject: String(a.subject),
    category: CATEGORIES[num(a.category)],
    docHash: hex(pick(a, "doc_hash", "docHash")),
    issuedAt: num(pick(a, "issued_at", "issuedAt")),
    validUntil: until == null ? null : Number(until),
    revoked: Boolean(a.revoked),
    revokedAt: num(pick(a, "revoked_at", "revokedAt")),
    revokeReason: hex(pick(a, "revoke_reason", "revokeReason")),
    hidden: Boolean(a.hidden),
  };
}

export function normalizeView(v) {
  return {
    ...normalizeAttestation(v.attestation),
    status: STATUSES[num(v.status)],
    issuerName: String(pick(v, "issuer_name", "issuerName") ?? ""),
    issuerKind: ISSUER_KINDS[num(pick(v, "issuer_kind", "issuerKind"))],
  };
}

export function normalizePage(p) {
  return {
    items: (p.items || []).map(normalizeView),
    next: num(p.next),
    done: Boolean(p.done),
  };
}

export function normalizeIssuer(i) {
  return {
    address: String(i.address),
    name: String(i.name),
    kind: ISSUER_KINDS[num(i.kind)],
    categories: (i.categories || []).map((c) => CATEGORIES[num(c)]),
    active: Boolean(i.active),
    registeredAt: num(pick(i, "registered_at", "registeredAt")),
    suspendedAt: num(pick(i, "suspended_at", "suspendedAt")),
    suspendReason: hex(pick(i, "suspend_reason", "suspendReason")),
    attestations: num(i.attestations),
  };
}

export function normalizeSummary(s) {
  return {
    subject: String(s.subject),
    total: num(s.total),
    scanned: num(s.scanned),
    truncated: Boolean(s.truncated),
    hidden: num(s.hidden),
    valid: num(s.valid),
    revoked: num(s.revoked),
    expired: num(s.expired),
    suspended: num(s.suspended),
    categories: (s.categories || []).map((c) => ({
      category: CATEGORIES[num(c.category)],
      valid: num(c.valid),
      streak: num(c.streak),
      latest: num(c.latest),
    })),
  };
}

export function normalizeStatus(v) {
  return STATUSES[num(v)];
}

/** Plain-language meaning of each verify result, for the verifier screen. */
export const STATUS_TEXT = {
  Valid: "This is the exact file the issuer attested. It is not revoked or expired, and the issuer is in good standing.",
  Mismatch: "This file is not the one that was attested. Even one changed character gives a different hash.",
  Revoked: "The issuer attested this file and later revoked it. The record and the reason hash stay on chain.",
  Expired: "The issuer attested this file, but its valid-until date has passed.",
  IssuerSuspended: "The file matches, but the registry admin has suspended the issuer. Treat it as unconfirmed for now.",
  NotFound: "No attestation exists for this exact file. It may be edited, or it was never attested.",
};

export const STATUS_LABEL = {
  Valid: "Valid",
  Mismatch: "Mismatch",
  Revoked: "Revoked",
  Expired: "Expired",
  IssuerSuspended: "Issuer suspended",
  NotFound: "Not found",
};

/** "GABC...WXYZ" */
export function shortAddress(a, n = 4) {
  const s = String(a || "");
  return s.length > 2 * n + 3 ? `${s.slice(0, n)}...${s.slice(-n)}` : s;
}

/** Seconds since epoch to "Dec 4, 2026" (UTC). */
export function formatDate(secs) {
  if (!secs) return "";
  return new Date(secs * 1000).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
