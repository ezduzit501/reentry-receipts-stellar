// Checks that the deploy script's hand-built ScVal arguments match what the
// committed wasm's own contract spec expects, function by function.
// Needs the deploy script's dependency: npm ci --prefix scripts
// (skipped, with a message, when it is not installed).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const sdkPath = new URL("../scripts/node_modules/@stellar/stellar-sdk/package.json", import.meta.url);
const wasmPath = new URL("../artifacts/reentry_attest.wasm", import.meta.url);
const ready = existsSync(sdkPath) && existsSync(wasmPath);

test("deploy script arguments match the wasm spec", { skip: ready ? false : "run npm ci --prefix scripts first" }, async () => {
  const { contract, Keypair, xdr } = await import("../scripts/node_modules/@stellar/stellar-sdk/lib/esm/index.js");
  const s = await import("../scripts/scval.mjs");
  const spec = contract.Spec.fromWasm(readFileSync(wasmPath));
  const a = Keypair.random().publicKey();
  const b = Keypair.random().publicKey();
  const hash = Buffer.alloc(32, 7);
  const same = (fn, native, ours) => {
    const want = spec.funcArgsToScVals(fn, native).map((v) => v.toXDR("base64"));
    assert.deepEqual(ours.map((v) => v.toXDR("base64")), want, fn);
  };

  same(
    "register_issuer",
    { issuer: a, name: "Office (fictional)", kind: 3, categories: [0, 1] },
    [s.addr(a), s.str("Office (fictional)"), s.kind("SupervisionOffice"), s.categories(["CheckIn", "Class"])],
  );
  same(
    "attest",
    { issuer: a, subject: b, category: 4, doc_hash: hash, valid_until: 1_790_000_000n },
    [s.addr(a), s.addr(b), s.category("Employment"), s.bytes32(hash), s.optU64(1_790_000_000)],
  );
  same(
    "attest",
    { issuer: a, subject: b, category: 0, doc_hash: hash, valid_until: undefined },
    [s.addr(a), s.addr(b), s.category("CheckIn"), s.bytes32(hash), s.optU64(null)],
  );
  same("revoke", { id: 3n, reason_hash: hash }, [s.u64(3), s.bytes32(hash)]);
  same("set_hidden", { id: 3n, hidden: true }, [s.u64(3), s.bool(true)]);
  same("suspend_issuer", { issuer: a, reason_hash: hash }, [s.addr(a), s.bytes32(hash)]);
  same("verify", { id: 1n, doc_hash: hash }, [s.u64(1), s.bytes32(hash)]);
  same(
    "packet",
    { subject: b, category: 1, start: 0, limit: 20 },
    [s.addr(b), s.optCategory("Class"), s.u32(0), s.u32(20)],
  );

  // verify returns Result<Status, Error>; Status is a plain u32 on the wire,
  // which web/normalize.js maps by index.
  const status = spec.funcResToNative("verify", xdr.ScVal.scvU32(3));
  assert.equal(status.value, 3);
  assert.throws(() => s.bytes32(Buffer.alloc(31)));
  assert.throws(() => s.category("Nope"));
});
