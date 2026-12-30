// Deploys the reentry-attest contract to Stellar testnet and seeds it with
// the fictional demo story from web/sim.js, so every status shows up on chain:
//   Valid, Revoked, Expired, IssuerSuspended (and Mismatch, which the
//   verifier gets for the edited copy of the offer letter).
//
// Every account is a fresh throwaway testnet keypair funded by friendbot.
// Secret keys live only in memory for this run. Nothing secret is printed or
// written. The public record (contract ID, wasm hash, every transaction hash)
// goes to deployments/testnet.json and web/deployment.json.
//
// Usage: npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   (Node 22+)
// Optional env: RPC_URL, FRIENDBOT_URL (defaults are the public testnet ones).

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  scValToNative,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { addr, bool, bytes32, categories, category, kind, optU64, str, u64 } from "./scval.mjs";
import {
  STATUSES,
  DEMO_ISSUERS,
  DEMO_DOCS,
  DEMO_ACTIONS,
  DEMO_EDITED_FILE,
  DEMO_SUBJECT_LABEL,
  buildDemoRegistry,
} from "../web/sim.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
const FRIENDBOT = process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const EXPLORER = "https://stellar.expert/explorer/testnet";
const WASM_FILE = "artifacts/reentry_attest.wasm";
const SOROBAN_SDK = "30.1.0";
const MIN_PROTOCOL = 30;

const server = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith("http://") });
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowSecs = () => Math.floor(Date.now() / 1000);
const sha256 = (buf) => createHash("sha256").update(buf).digest();
const txs = [];

// ---------- network helpers ----------

async function fund(label) {
  const kp = Keypair.random();
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(`${FRIENDBOT}?addr=${kp.publicKey()}`);
    if (res.ok) {
      log(`funded ${label}: ${kp.publicKey()}`);
      return kp;
    }
    log(`friendbot ${res.status} for ${label}, retry ${attempt}`);
    await sleep(3000 * attempt);
  }
  throw new Error(`friendbot failed for ${label}`);
}

function build(account, op) {
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(120)
    .build();
}

async function sendAndWait(prepared, label) {
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send failed ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  const hash = sent.hash;
  for (let i = 0; i < 60; i++) {
    const got = await server.getTransaction(hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const value = got.returnValue ? scValToNative(got.returnValue) : null;
      txs.push({ label, hash, url: `${EXPLORER}/tx/${hash}`, ledger: got.ledger });
      log(`ok ${label} ${hash}`);
      return { hash, value };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`${label}: transaction ${hash} failed`);
    }
    await sleep(1500);
  }
  throw new Error(`${label}: timed out waiting for ${hash}`);
}

/** Submits one operation signed by `source`. */
async function submit(source, op, label) {
  const tx = build(await server.getAccount(source.publicKey()), op);
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(source);
  return sendAndWait(prepared, label);
}

/**
 * Calls a contract method. `source` pays and signs the transaction. Each
 * keypair in `cosigners` signs its own Soroban auth entry (used by attest,
 * where the subject co-signs the issuer's call).
 */
async function invoke(contractId, source, method, args, label, cosigners = []) {
  if (cosigners.length === 0) {
    return submit(source, new Contract(contractId).call(method, ...args), label);
  }
  const draft = build(await server.getAccount(source.publicKey()), new Contract(contractId).call(method, ...args));
  const sim = await server.simulateTransaction(draft);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${label}: simulation failed ${sim.error}`);
  const { sequence } = await server.getLatestLedger();
  const auth = [];
  for (const entry of sim.result.auth) {
    const creds = entry.credentials();
    if (creds.switch() !== xdr.SorobanCredentialsType.sorobanCredentialsAddress()) {
      auth.push(entry); // the transaction source signs this one via the envelope
      continue;
    }
    const who = Address.fromScAddress(creds.address().address()).toString();
    const kp = cosigners.find((k) => k.publicKey() === who);
    if (!kp) throw new Error(`${label}: no co-signer for ${who}`);
    auth.push(await authorizeEntry(entry, kp, sequence + 200, PASSPHRASE));
  }
  const op = Operation.invokeContractFunction({ contract: contractId, function: method, args, auth });
  const tx = build(await server.getAccount(source.publicKey()), op);
  const prepared = await server.prepareTransaction(tx); // keeps the signed auth entries
  prepared.sign(source);
  return sendAndWait(prepared, label);
}

/** Read-only call through simulation. `reader` is any funded account. */
async function read(contractId, reader, method, args) {
  const source = await server.getAccount(reader.publicKey());
  const sim = await server.simulateTransaction(build(source, new Contract(contractId).call(method, ...args)));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`read ${method}: ${sim.error}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

// ---------- main ----------

async function main() {
  const latest = await server.getLatestLedger();
  const protocol = Number(latest.protocolVersion);
  log(`testnet ledger ${latest.sequence}, protocol ${protocol}`);
  if (protocol < MIN_PROTOCOL) {
    throw new Error(
      `testnet is on protocol ${protocol}. This wasm is built with soroban-sdk ${SOROBAN_SDK} and needs protocol ${MIN_PROTOCOL}+.`,
    );
  }

  const wasm = readFileSync(join(ROOT, WASM_FILE));
  const wasmHash = sha256(wasm);
  log(`using ${WASM_FILE}, sha256 ${wasmHash.toString("hex")}`);

  // Hash the fictional documents. Only these hashes go on chain.
  const docHash = {};
  for (const f of [...DEMO_DOCS.map((d) => d.file), DEMO_EDITED_FILE]) {
    docHash[f] = sha256(readFileSync(join(ROOT, "web/demo-docs", f)));
  }
  const hexHashes = Object.fromEntries(Object.entries(docHash).map(([k, v]) => [k, v.toString("hex")]));
  const expected = await buildDemoRegistry(hexHashes);

  // Throwaway roles. In real use the admin would be a multisig of the
  // agencies and programs that run the registry.
  const admin = await fund("admin (demo registry operator)");
  const subject = await fund("subject (fictional participant R-7)");
  const issuerKeys = {};
  for (const i of DEMO_ISSUERS) issuerKeys[i.key] = await fund(`issuer ${i.key}`);

  // 1. Upload wasm and deploy with the admin as constructor argument.
  await submit(admin, Operation.uploadContractWasm({ wasm }), "upload wasm");
  const created = await submit(
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash,
      salt: randomBytes(32),
      constructorArgs: [addr(admin)],
    }),
    "deploy contract (admin set by constructor)",
  );
  const contractId = created.value;
  log(`contract ${contractId}`);

  // 2. Register the fictional issuers.
  for (const i of DEMO_ISSUERS) {
    await invoke(
      contractId,
      admin,
      "register_issuer",
      [addr(issuerKeys[i.key]), str(i.name), kind(i.kind), categories(i.categories)],
      `admin registers issuer: ${i.name}`,
    );
  }

  // 3. Attest each document. Issuer signs the transaction, subject co-signs.
  const ids = {};
  const attTx = {};
  let latestExpiry = 0;
  for (const d of DEMO_DOCS) {
    const validUntil = d.liveValidSeconds
      ? nowSecs() + d.liveValidSeconds
      : d.validDays
        ? nowSecs() + d.validDays * 86_400
        : null;
    if (d.liveValidSeconds) latestExpiry = Math.max(latestExpiry, validUntil);
    const r = await invoke(
      contractId,
      issuerKeys[d.issuer],
      "attest",
      [addr(issuerKeys[d.issuer]), addr(subject), category(d.category), bytes32(docHash[d.file]), optU64(validUntil)],
      `attest #${DEMO_DOCS.indexOf(d) + 1}: ${d.label} (issuer + subject sign)`,
      [subject],
    );
    ids[d.file] = Number(r.value);
    attTx[d.file] = r.hash;
  }

  // 4. Later events: hide, revoke, suspend.
  for (const a of DEMO_ACTIONS) {
    if (a.type === "hide") {
      await invoke(contractId, subject, "set_hidden", [u64(ids[a.file]), bool(true)], a.label);
    } else if (a.type === "revoke") {
      const d = DEMO_DOCS.find((x) => x.file === a.file);
      await invoke(contractId, issuerKeys[d.issuer], "revoke", [u64(ids[a.file]), bytes32(sha256(a.reason))], a.label);
    } else if (a.type === "suspend") {
      await invoke(contractId, admin, "suspend_issuer", [addr(issuerKeys[a.issuer]), bytes32(sha256(a.reason))], a.label);
    }
  }

  // 5. Wait for the short-lived work search log to expire, then read every
  // status back from the chain and compare with the simulation.
  while (latestExpiry && nowSecs() < latestExpiry + 20) {
    log(`waiting for the work search log to expire (${latestExpiry + 20 - nowSecs()}s)`);
    await sleep(10_000);
  }
  const checks = [];
  for (const d of DEMO_DOCS) {
    const status = STATUSES[Number(await read(contractId, admin, "verify", [u64(ids[d.file]), bytes32(docHash[d.file])]))];
    const want = expected.registry.get(expected.ids[d.file], expected.now).status;
    checks.push({ id: ids[d.file], file: d.file, expected: want, observed: status });
    log(`check #${ids[d.file]} ${d.file}: ${status}${status === want ? "" : ` (expected ${want})`}`);
  }
  const offer = "employment-offer-letter.txt";
  const editedStatus =
    STATUSES[Number(await read(contractId, admin, "verify", [u64(ids[offer]), bytes32(docHash[DEMO_EDITED_FILE])]))];
  checks.push({ id: ids[offer], file: DEMO_EDITED_FILE, expected: "Mismatch", observed: editedStatus });

  const out = {
    project: "Reentry Receipts (reentry-attest)",
    note: "Seeded with fictional demo data. Every name, office and document is made up.",
    network: "testnet",
    networkPassphrase: PASSPHRASE,
    rpcUrl: RPC_URL,
    protocolVersion: protocol,
    sorobanSdk: SOROBAN_SDK,
    contractId,
    contractUrl: `${EXPLORER}/contract/${contractId}`,
    wasmFile: WASM_FILE,
    wasmSha256: wasmHash.toString("hex"),
    deployedAt: new Date().toISOString(),
    admin: admin.publicKey(),
    subject: { label: DEMO_SUBJECT_LABEL, address: subject.publicKey() },
    issuers: DEMO_ISSUERS.map((i) => ({ ...i, address: issuerKeys[i.key].publicKey() })),
    attestations: DEMO_DOCS.map((d) => ({
      id: ids[d.file],
      file: d.file,
      label: d.label,
      category: d.category,
      issuer: d.issuer,
      docSha256: docHash[d.file].toString("hex"),
      txHash: attTx[d.file],
      txUrl: `${EXPLORER}/tx/${attTx[d.file]}`,
    })),
    seedCheck: checks,
    transactions: txs,
  };
  mkdirSync(join(ROOT, "deployments"), { recursive: true });
  writeFileSync(join(ROOT, "deployments/testnet.json"), JSON.stringify(out, null, 2) + "\n");
  writeFileSync(join(ROOT, "web/deployment.json"), JSON.stringify(out, null, 2) + "\n");
  log("wrote deployments/testnet.json and web/deployment.json");
  const bad = checks.filter((c) => c.expected !== c.observed);
  if (bad.length) {
    console.error(`warning: ${bad.length} status checks differ from the simulation`, bad);
    process.exitCode = 2;
  }
}

// Run only when executed directly, so tests can import this file safely.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
