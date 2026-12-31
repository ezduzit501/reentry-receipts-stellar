// Boots web/app.js in live mode against a fake Soroban RPC. The fake answers
// each simulated call from the JavaScript model (web/sim.js) and encodes the
// result with the committed wasm's own contract spec, so this checks the
// page's real encode and decode path without touching the network.
// Needs: npm ci --prefix scripts (skipped otherwise).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { installDom, settle, dropDemoFile } from "./helpers/dom.mjs";

const sdkFile = new URL("../scripts/node_modules/@stellar/stellar-sdk/lib/esm/index.js", import.meta.url);
const ready = existsSync(sdkFile);
const skip = ready ? false : "run npm ci --prefix scripts first";

let els;
if (ready) {
  const mod = await import(sdkFile);
  const sdk = mod.rpc ? mod : mod.default;
  const sim = await import("../web/sim.js");
  const { DEMO_HASHES } = await import("../web/demo-hashes.js");
  const spec = sdk.contract.Spec.fromWasm(readFileSync(new URL("../artifacts/reentry_attest.wasm", import.meta.url)));
  const demo = await sim.buildDemoRegistry(DEMO_HASHES);
  const reg = demo.registry;
  const now = demo.now;

  // Fictional ids in the model get real-looking G addresses on the wire.
  const toG = new Map();
  const g = (a) => (toG.has(a) ? toG.get(a) : (toG.set(a, sdk.Keypair.random().publicKey()), toG.get(a)));
  const fromG = (x) => [...toG].find(([, v]) => v === x)?.[0] ?? x;
  const b = (hex) => Buffer.from(hex, "hex");
  const hex = (u8) => Buffer.from(u8).toString("hex");
  const att = (v) => ({
    id: BigInt(v.id),
    issuer: g(v.issuer),
    subject: g(v.subject),
    category: sim.CATEGORIES.indexOf(v.category),
    doc_hash: b(v.docHash),
    issued_at: BigInt(v.issuedAt),
    valid_until: v.validUntil == null ? undefined : BigInt(v.validUntil),
    revoked: v.revoked,
    revoked_at: BigInt(v.revokedAt),
    revoke_reason: b(v.revokeReason),
    hidden: v.hidden,
  });
  const view = (v) => ({
    attestation: att(v),
    status: sim.STATUSES.indexOf(v.status),
    issuer_name: v.issuerName,
    issuer_kind: sim.ISSUER_KINDS.indexOf(v.issuerKind),
  });
  const handlers = {
    issuers: ([s, l]) =>
      reg.issuersPage(s, l).map((i) => ({
        address: g(i.address),
        name: i.name,
        kind: sim.ISSUER_KINDS.indexOf(i.kind),
        categories: i.categories.map((c) => sim.CATEGORIES.indexOf(c)),
        active: i.active,
        registered_at: BigInt(i.registeredAt),
        suspended_at: BigInt(i.suspendedAt),
        suspend_reason: b(i.suspendReason),
        attestations: i.attestations,
      })),
    packet: ([subj, cat, s, l]) => {
      const p = reg.packet(fromG(subj), cat == null ? null : sim.CATEGORIES[cat], s, l, now);
      return { items: p.items.map(view), next: p.next, done: p.done };
    },
    summary: ([subj]) => {
      const s = reg.summary(fromG(subj), now);
      return {
        ...s,
        subject: g(s.subject),
        categories: s.categories.map((c) => ({ ...c, category: sim.CATEGORIES.indexOf(c.category), latest: BigInt(c.latest) })),
      };
    },
    find_by_hash: ([h]) => {
      const r = reg.findByHash(hex(h));
      return r == null ? undefined : BigInt(r);
    },
    verify: ([id, h]) => sim.STATUSES.indexOf(reg.verify(Number(id), hex(h), now)),
    get: ([id]) => view(reg.get(Number(id), now)),
  };
  const calls = [];
  sdk.rpc.Server.prototype.simulateTransaction = async function (tx) {
    const ic = tx.operations[0].func.invokeContract();
    const name = ic.functionName().toString();
    calls.push(name);
    try {
      const out = handlers[name](ic.args().map((a) => sdk.scValToNative(a)));
      let ty = spec.getFunc(name).outputs()[0];
      if (ty.switch().name === "scSpecTypeResult") ty = ty.result().okType();
      return { result: { retval: spec.nativeToScVal(out, ty) } };
    } catch (e) {
      if (e instanceof sim.ContractError) return { error: `HostError: Error(Contract, #${e.code})` };
      throw e;
    }
  };
  globalThis.StellarSdk = sdk;
  const deployment = {
    contractId: sdk.StrKey.encodeContract(Buffer.alloc(32, 9)),
    network: "testnet",
    protocolVersion: 30,
    wasmSha256: "test",
    deployedAt: "test",
    admin: sdk.Keypair.random().publicKey(),
    subject: { label: sim.DEMO_SUBJECT_LABEL, address: g(demo.subject) },
    attestations: sim.DEMO_DOCS.map((d) => ({ docSha256: DEMO_HASHES[d.file], txHash: "ab".repeat(32) })),
    transactions: [{ label: "deploy contract", hash: "cd".repeat(32) }],
  };
  els = installDom(deployment);
  await import("../web/app.js");
  await settle(600);
  test.after(() => assert.ok(calls.includes("summary") && calls.includes("packet")));
}

test("live banner and wallet decoded from contract values", { skip }, () => {
  assert.match(els["#mode-banner"].textContent, /^Live: reading contract C/);
  assert.match(els["#totals"].textContent, /7valid/);
  assert.match(els["#tiles"].children[0].textContent, /4 in a row/);
  assert.equal(els["#timeline"].children.length, 10);
  assert.match(els["#timeline"].children[0].textContent, /attest tx/);
  assert.equal(els["#issuers"].children.length, 6);
  assert.match(els["#issuers"].children[5].textContent, /Suspended/);
  assert.match(els["#contract-line"].textContent, /^Contract C/);
});

test("live verifier", { skip }, async () => {
  for (const [file, id, want] of [
    ["employment-offer-letter.txt", "", "r-Valid"],
    ["class-financial-basics.txt", "", "r-Revoked"],
    ["work-search-log-oct.txt", "", "r-Expired"],
    ["housing-residency-letter.txt", "", "r-IssuerSuspended"],
    ["employment-offer-letter-EDITED.txt", "", "r-NotFound"],
    ["employment-offer-letter-EDITED.txt", "10", "r-Mismatch"],
    ["checkin-2026-10-06.txt", "99", "r-NotFound"],
  ]) {
    const r = await dropDemoFile(els, readFileSync, file, id);
    assert.ok(r.cls.includes(want), `${file} id=${id}: ${r.cls}`);
  }
});
