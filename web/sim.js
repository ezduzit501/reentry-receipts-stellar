// Reentry Receipts: a pure JavaScript model of the reentry-attest contract.
//
// The web app uses it in simulation mode (no deployment yet), the tests in
// test/sim.test.mjs check it, and scripts/deploy-and-seed.mjs reads the
// fictional demo story from it so the live seed and the simulation match.
// Every rule here mirrors contracts/reentry-attest/src/lib.rs. Signatures
// are modeled as a `signers` list: the contract gets them from Stellar auth.

export const CATEGORIES = ["CheckIn", "Class", "Treatment", "WorkSearch", "Employment", "Housing"];
export const CATEGORY_LABELS = {
  CheckIn: "Check-in",
  Class: "Class",
  Treatment: "Treatment",
  WorkSearch: "Work search",
  Employment: "Employment",
  Housing: "Housing",
};
export const ISSUER_KINDS = [
  "Program",
  "Employer",
  "ClassProvider",
  "SupervisionOffice",
  "TreatmentProvider",
  "HousingProvider",
];
export const ISSUER_KIND_LABELS = {
  Program: "Program",
  Employer: "Employer",
  ClassProvider: "Class provider",
  SupervisionOffice: "Supervision office",
  TreatmentProvider: "Treatment provider",
  HousingProvider: "Housing provider",
};
export const STATUSES = ["Valid", "Mismatch", "Revoked", "Expired", "IssuerSuspended"];

export const MAX_PAGE = 20;
export const MAX_SCAN = 50;
export const SUMMARY_SCAN = 60;
export const MAX_PER_SUBJECT = 500;
export const MAX_NAME_LEN = 64;
export const DAY = 86_400;

/** Contract error codes, same numbers as `enum Error` in the contract. */
export const ERRORS = {
  IssuerExists: 1,
  IssuerNotFound: 2,
  IssuerSuspended: 3,
  IssuerActive: 4,
  CategoryNotAllowed: 5,
  InvalidName: 6,
  InvalidCategories: 7,
  InvalidHash: 8,
  InvalidExpiry: 9,
  SelfAttestation: 10,
  DuplicateDocument: 11,
  NotFound: 12,
  AlreadyRevoked: 13,
  VisibilityUnchanged: 14,
  SubjectLimitReached: 15,
  Overflow: 16,
  SameAdmin: 17,
};
export const ERROR_NAMES = Object.fromEntries(Object.entries(ERRORS).map(([k, v]) => [v, k]));

export const ERROR_TEXT = {
  IssuerExists: "That issuer is already registered.",
  IssuerNotFound: "That issuer is not registered.",
  IssuerSuspended: "That issuer is suspended.",
  IssuerActive: "That issuer is not suspended.",
  CategoryNotAllowed: "That issuer may not attest this category.",
  InvalidName: "The name must be 1 to 64 bytes.",
  InvalidCategories: "Pick 1 to 6 categories, no repeats.",
  InvalidHash: "The document hash is empty.",
  InvalidExpiry: "The expiry must be in the future.",
  SelfAttestation: "An issuer cannot attest about itself.",
  DuplicateDocument: "This exact document was already attested.",
  NotFound: "No attestation with that id.",
  AlreadyRevoked: "Already revoked.",
  VisibilityUnchanged: "Nothing to change.",
  SubjectLimitReached: "This address has reached the attestation limit.",
  Overflow: "Counter overflow.",
  SameAdmin: "That address is already the admin.",
  Unauthorized: "A required signature is missing.",
};

export class ContractError extends Error {
  constructor(name) {
    super(ERROR_TEXT[name] || name);
    this.name = "ContractError";
    this.code = ERRORS[name] ?? 0;
    this.errorName = name;
  }
}

const fail = (name) => {
  throw new ContractError(name);
};

const ZERO_HASH = "0".repeat(64);
const isHex32 = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
const byteLen = (s) => new TextEncoder().encode(s).length;

function requireAuth(signers, who) {
  if (!signers.includes(who)) fail("Unauthorized");
}

/** Status of an attestation against its own hash. Same order as the contract. */
export function statusOf(att, issuerActive, now) {
  if (att.revoked) return "Revoked";
  if (att.validUntil != null && now >= att.validUntil) return "Expired";
  if (!issuerActive) return "IssuerSuspended";
  return "Valid";
}

/** An in-memory registry with the contract's rules. */
export class Registry {
  constructor(admin) {
    this.admin = admin;
    this.issuers = new Map(); // address -> issuer
    this.issuerOrder = [];
    this.atts = new Map(); // id -> attestation
    this.subjects = new Map(); // address -> [ids]
    this.docs = new Map(); // hash -> id
    this.attCount = 0;
    this.events = [];
  }

  emit(type, data) {
    this.events.push({ type, ...data });
  }

  setAdmin(signers, newAdmin) {
    if (newAdmin === this.admin) fail("SameAdmin");
    requireAuth(signers, this.admin);
    requireAuth(signers, newAdmin);
    const old = this.admin;
    this.admin = newAdmin;
    this.emit("admin_changed", { old, new: newAdmin });
  }

  #validate(name, categories) {
    const len = byteLen(name || "");
    if (len === 0 || len > MAX_NAME_LEN) fail("InvalidName");
    if (!Array.isArray(categories) || categories.length === 0 || categories.length > CATEGORIES.length) {
      fail("InvalidCategories");
    }
    const seen = new Set();
    for (const c of categories) {
      if (!CATEGORIES.includes(c) || seen.has(c)) fail("InvalidCategories");
      seen.add(c);
    }
  }

  registerIssuer(signers, now, address, name, kind, categories) {
    requireAuth(signers, this.admin);
    this.#validate(name, categories);
    if (this.issuers.has(address)) fail("IssuerExists");
    const rec = {
      address,
      name,
      kind,
      categories: [...categories],
      active: true,
      registeredAt: now,
      suspendedAt: 0,
      suspendReason: ZERO_HASH,
      attestations: 0,
    };
    this.issuers.set(address, rec);
    this.issuerOrder.push(address);
    this.emit("issuer_registered", { issuer: address, name, kind, categories: [...categories] });
    return rec;
  }

  updateIssuer(signers, address, name, kind, categories) {
    requireAuth(signers, this.admin);
    this.#validate(name, categories);
    const rec = this.issuer(address);
    Object.assign(rec, { name, kind, categories: [...categories] });
    this.emit("issuer_updated", { issuer: address, name, kind, categories: [...categories] });
  }

  suspendIssuer(signers, now, address, reasonHash) {
    requireAuth(signers, this.admin);
    const rec = this.issuer(address);
    if (!rec.active) fail("IssuerSuspended");
    Object.assign(rec, { active: false, suspendedAt: now, suspendReason: reasonHash });
    this.emit("issuer_suspended", { issuer: address, reasonHash, at: now });
  }

  reinstateIssuer(signers, now, address) {
    requireAuth(signers, this.admin);
    const rec = this.issuer(address);
    if (rec.active) fail("IssuerActive");
    Object.assign(rec, { active: true, suspendedAt: 0, suspendReason: ZERO_HASH });
    this.emit("issuer_reinstated", { issuer: address, at: now });
  }

  attest(signers, now, issuer, subject, category, docHash, validUntil = null) {
    if (issuer === subject) fail("SelfAttestation");
    requireAuth(signers, issuer);
    requireAuth(signers, subject);
    const rec = this.issuer(issuer);
    if (!rec.active) fail("IssuerSuspended");
    if (!rec.categories.includes(category)) fail("CategoryNotAllowed");
    if (!isHex32(docHash) || docHash === ZERO_HASH) fail("InvalidHash");
    if (validUntil != null && validUntil <= now) fail("InvalidExpiry");
    if (this.docs.has(docHash)) fail("DuplicateDocument");
    const ids = this.subjects.get(subject) || [];
    if (ids.length >= MAX_PER_SUBJECT) fail("SubjectLimitReached");

    const id = ++this.attCount;
    rec.attestations += 1;
    const att = {
      id,
      issuer,
      subject,
      category,
      docHash,
      issuedAt: now,
      validUntil: validUntil ?? null,
      revoked: false,
      revokedAt: 0,
      revokeReason: ZERO_HASH,
      hidden: false,
    };
    this.atts.set(id, att);
    ids.push(id);
    this.subjects.set(subject, ids);
    this.docs.set(docHash, id);
    this.emit("attested", { id, subject, issuer, category, docHash, validUntil: att.validUntil });
    return id;
  }

  revoke(signers, now, id, reasonHash) {
    const att = this.#att(id);
    requireAuth(signers, att.issuer);
    if (att.revoked) fail("AlreadyRevoked");
    Object.assign(att, { revoked: true, revokedAt: now, revokeReason: reasonHash });
    this.emit("revoked", { id, issuer: att.issuer, reasonHash, at: now });
  }

  setHidden(signers, id, hidden) {
    const att = this.#att(id);
    requireAuth(signers, att.subject);
    if (att.hidden === hidden) fail("VisibilityUnchanged");
    att.hidden = hidden;
    this.emit("visibility", { id, subject: att.subject, hidden });
  }

  #att(id) {
    const att = this.atts.get(Number(id));
    if (!att) fail("NotFound");
    return att;
  }

  issuer(address) {
    const rec = this.issuers.get(address);
    if (!rec) fail("IssuerNotFound");
    return rec;
  }

  issuersPage(start = 0, limit = MAX_PAGE) {
    const l = Math.min(Math.max(limit, 1), MAX_PAGE);
    return this.issuerOrder.slice(start, start + l).map((a) => ({ ...this.issuers.get(a) }));
  }

  view(att, now) {
    const iss = this.issuers.get(att.issuer);
    return {
      ...att,
      status: statusOf(att, iss.active, now),
      issuerName: iss.name,
      issuerKind: iss.kind,
    };
  }

  get(id, now) {
    return this.view(this.#att(id), now);
  }

  verify(id, docHash, now) {
    const att = this.#att(id);
    if (att.docHash !== docHash) return "Mismatch";
    return statusOf(att, this.issuer(att.issuer).active, now);
  }

  findByHash(docHash) {
    return this.docs.get(docHash) ?? null;
  }

  subjectCount(subject) {
    return (this.subjects.get(subject) || []).length;
  }

  packet(subject, category, start, limit, now) {
    const l = Math.min(Math.max(limit, 1), MAX_PAGE);
    const ids = this.subjects.get(subject) || [];
    const items = [];
    let i = start;
    const scanEnd = Math.min(start + MAX_SCAN, ids.length);
    while (i < scanEnd && items.length < l) {
      const att = this.atts.get(ids[i]);
      i += 1;
      if (!att || att.hidden) continue;
      if (category && att.category !== category) continue;
      items.push(this.view(att, now));
    }
    return { items, next: i, done: i >= ids.length };
  }

  /** Every visible attestation, following `next` until done. */
  packetAll(subject, category, now) {
    const out = [];
    let start = 0;
    for (;;) {
      const page = this.packet(subject, category, start, MAX_PAGE, now);
      out.push(...page.items);
      if (page.done) return out;
      start = page.next;
    }
  }

  summary(subject, now) {
    const ids = this.subjects.get(subject) || [];
    const total = ids.length;
    const scanned = Math.min(total, SUMMARY_SCAN);
    const rows = Object.fromEntries(CATEGORIES.map((c) => [c, { category: c, valid: 0, streak: 0, latest: 0, broken: false }]));
    const out = { subject, total, scanned, truncated: total > scanned, hidden: 0, valid: 0, revoked: 0, expired: 0, suspended: 0 };
    for (let k = 0; k < scanned; k++) {
      const att = this.atts.get(ids[total - 1 - k]);
      if (!att) continue;
      if (att.hidden) {
        out.hidden += 1;
        continue;
      }
      const row = rows[att.category];
      const st = statusOf(att, this.issuers.get(att.issuer).active, now);
      if (st === "Valid") {
        row.valid += 1;
        if (!row.broken) row.streak += 1;
        if (row.latest === 0) row.latest = att.issuedAt;
      } else {
        row.broken = true;
        if (st === "Revoked") out.revoked += 1;
        if (st === "Expired") out.expired += 1;
        if (st === "IssuerSuspended") out.suspended += 1;
      }
    }
    out.categories = CATEGORIES.map((c) => {
      const { broken, ...r } = rows[c];
      out.valid += r.valid;
      return r;
    });
    return out;
  }
}

/* ------------------------------------------------------------------ */
/* Hashing                                                             */
/* ------------------------------------------------------------------ */

export function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** SHA-256 of bytes or a string, as lowercase hex. Runs locally. */
export async function sha256Hex(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return toHex(digest);
}

/* ------------------------------------------------------------------ */
/* The fictional demo story                                            */
/* ------------------------------------------------------------------ */

/** Every name, office and document below is fictional. */
export const DEMO_ISSUERS = [
  { key: "office", name: "District 4 Supervision Office (fictional)", kind: "SupervisionOffice", categories: ["CheckIn"] },
  { key: "program", name: "Second Step Reentry Program (fictional)", kind: "Program", categories: ["Class", "CheckIn"] },
  { key: "clinic", name: "Northgate Recovery Clinic (fictional)", kind: "TreatmentProvider", categories: ["Treatment"] },
  { key: "workforce", name: "Eastside Workforce Center (fictional)", kind: "Program", categories: ["WorkSearch"] },
  { key: "employer", name: "Riverside Fabrication (fictional)", kind: "Employer", categories: ["Employment"] },
  { key: "housing", name: "Hilltop Transitional Housing (fictional)", kind: "HousingProvider", categories: ["Housing"] },
];

export const DEMO_SUBJECT_LABEL = "Participant R-7 (fictional)";

/**
 * Attestations in order. `date` is the simulated issue date. `validDays` sets
 * valid_until in simulation. `liveValidSeconds` overrides it for the testnet
 * seed, so the Expired state can be reached in a short script run.
 */
export const DEMO_DOCS = [
  { file: "checkin-2026-10-06.txt", issuer: "office", category: "CheckIn", date: "2026-10-06", label: "Check-in, Oct 6" },
  { file: "checkin-2026-10-20.txt", issuer: "office", category: "CheckIn", date: "2026-10-20", label: "Check-in, Oct 20" },
  { file: "checkin-2026-11-03.txt", issuer: "office", category: "CheckIn", date: "2026-11-03", label: "Check-in, Nov 3" },
  { file: "checkin-2026-11-17.txt", issuer: "office", category: "CheckIn", date: "2026-11-17", label: "Check-in, Nov 17" },
  { file: "checkin-2026-12-01.txt", issuer: "office", category: "CheckIn", date: "2026-12-01", label: "Check-in, Dec 1" },
  { file: "class-job-readiness.txt", issuer: "program", category: "Class", date: "2026-10-30", label: "Job readiness class certificate" },
  { file: "class-financial-basics.txt", issuer: "program", category: "Class", date: "2026-11-13", label: "Financial basics class certificate" },
  { file: "treatment-sessions-q4.txt", issuer: "clinic", category: "Treatment", date: "2026-12-04", label: "Treatment attendance letter" },
  { file: "work-search-log-oct.txt", issuer: "workforce", category: "WorkSearch", date: "2026-11-02", label: "Work search log, October", validDays: 30, liveValidSeconds: 75 },
  { file: "employment-offer-letter.txt", issuer: "employer", category: "Employment", date: "2026-12-08", label: "Employment offer letter", validDays: 180 },
  { file: "housing-residency-letter.txt", issuer: "housing", category: "Housing", date: "2026-12-10", label: "Housing residency letter" },
];

/** Changes after the attestations, applied in order. */
export const DEMO_ACTIONS = [
  { type: "hide", file: "checkin-2026-11-17.txt", date: "2026-12-12", label: "Participant hides the Nov 17 check-in from their packet" },
  { type: "revoke", file: "class-financial-basics.txt", date: "2026-12-14", reason: "Certificate issued in error: participant attended 3 of 6 sessions. (fictional)", label: "Program revokes the financial basics certificate" },
  { type: "suspend", issuer: "housing", date: "2026-12-18", reason: "Issuer suspended pending license review. (fictional)", label: "Admin suspends the housing issuer" },
];

/** A copy of the offer letter with one word changed. Never attested. */
export const DEMO_EDITED_FILE = "employment-offer-letter-EDITED.txt";

/** Simulated "today" for the demo. */
export const DEMO_NOW = Math.floor(Date.parse("2026-12-30T15:00:00Z") / 1000);

const ts = (date) => Math.floor(Date.parse(`${date}T15:00:00Z`) / 1000);

/**
 * Builds the demo registry from document hashes (`{file: hex}`). Addresses
 * are readable placeholders, not Stellar keys.
 */
export async function buildDemoRegistry(hashes, reasonHash = sha256Hex) {
  const admin = "ADMIN (fictional)";
  const subject = "GPARTICIPANT-R7-FICTIONAL";
  const reg = new Registry(admin);
  const addr = (key) => `G${key.toUpperCase()}-FICTIONAL`;
  const start = ts("2026-09-28");
  for (const i of DEMO_ISSUERS) {
    reg.registerIssuer([admin], start, addr(i.key), i.name, i.kind, i.categories);
  }
  const ids = {};
  for (const d of DEMO_DOCS) {
    const now = ts(d.date);
    const until = d.validDays ? now + d.validDays * DAY : null;
    ids[d.file] = reg.attest([addr(d.issuer), subject], now, addr(d.issuer), subject, d.category, hashes[d.file], until);
  }
  for (const a of DEMO_ACTIONS) {
    const now = ts(a.date);
    if (a.type === "hide") reg.setHidden([subject], ids[a.file], true);
    if (a.type === "revoke") {
      const att = reg.get(ids[a.file], now);
      reg.revoke([att.issuer], now, ids[a.file], await reasonHash(a.reason));
    }
    if (a.type === "suspend") reg.suspendIssuer([admin], now, addr(a.issuer), await reasonHash(a.reason));
  }
  return { registry: reg, subject, admin, ids, now: DEMO_NOW };
}
