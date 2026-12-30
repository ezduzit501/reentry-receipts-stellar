// ScVal builders for reentry-attest arguments. Shared by deploy-and-seed.mjs
// and checked against the contract spec in test/scval.test.mjs.
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { CATEGORIES, ISSUER_KINDS } from "../web/sim.js";

export const u32 = (v) => nativeToScVal(Number(v), { type: "u32" });
export const u64 = (v) => nativeToScVal(BigInt(v), { type: "u64" });
export const str = (v) => nativeToScVal(String(v), { type: "string" });
export const bool = (v) => xdr.ScVal.scvBool(Boolean(v));
/** Address from a G... or C... string, or from a Keypair. */
export const addr = (a) => new Address(typeof a === "string" ? a : a.publicKey()).toScVal();
export const bytes32 = (buf) => {
  const b = Buffer.from(buf);
  if (b.length !== 32) throw new Error(`expected 32 bytes, got ${b.length}`);
  return nativeToScVal(b);
};
/** Category and IssuerKind are u32 enums in the contract. */
export const category = (c) => {
  const i = CATEGORIES.indexOf(c);
  if (i < 0) throw new Error(`unknown category ${c}`);
  return u32(i);
};
export const categories = (list) => xdr.ScVal.scvVec(list.map(category));
export const kind = (k) => {
  const i = ISSUER_KINDS.indexOf(k);
  if (i < 0) throw new Error(`unknown issuer kind ${k}`);
  return u32(i);
};
/** Option<u64>: void for None. */
export const optU64 = (v) => (v == null ? xdr.ScVal.scvVoid() : u64(v));
/** Option<Category>: void for None. */
export const optCategory = (c) => (c == null ? xdr.ScVal.scvVoid() : category(c));
