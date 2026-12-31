// Reentry Receipts web app. Plain ES module, no build step, read-only.
//
// If web/deployment.json exists (written by scripts/deploy-and-seed.mjs), the
// page reads live contract state from Stellar testnet through Soroban RPC
// simulation. No wallet, no signing. If it does not exist, the page runs the
// same rules locally (web/sim.js) on fictional demo data and says so.
//
// Files dropped in the verifier are hashed in this browser with SubtleCrypto.
// The file is never uploaded. Only its 32-byte hash is used.

import {
  CATEGORIES,
  CATEGORY_LABELS,
  ISSUER_KIND_LABELS,
  DEMO_DOCS,
  DEMO_EDITED_FILE,
  DEMO_SUBJECT_LABEL,
  ERROR_NAMES,
  ContractError,
  buildDemoRegistry,
  sha256Hex,
  fromHex,
} from "./sim.js";
import { DEMO_HASHES } from "./demo-hashes.js";
import {
  normalizeView,
  normalizePage,
  normalizeIssuer,
  normalizeSummary,
  normalizeStatus,
  STATUS_TEXT,
  STATUS_LABEL,
  shortAddress,
  formatDate,
} from "./normalize.js";

const RPC_URL_DEFAULT = "https://soroban-testnet.stellar.org";
const EXPLORER = "https://stellar.expert/explorer/testnet";
// Tried in order. The UMD bundle is the browser build the SDK documents; the
// ES module builds are fallbacks.
const SDK_SOURCES = [
  { type: "umd", url: "https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@16.4.1/dist/stellar-sdk.min.js" },
  { type: "esm", url: "https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@16.4.1/+esm" },
  { type: "esm", url: "https://esm.sh/@stellar/stellar-sdk@16.4.1" },
];
const V1_PROOF = {
  txHash: "6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0",
  hash: "994e57942afb65af5a65b406ffc6ed7572f44ca3cf38f576fcc9badf74967ce2",
};

const state = {
  source: null, // data adapter (sim or live)
  filter: null, // category or null
  deployment: null,
};

/* ------------------------------------------------------------------ */
/* DOM helpers (all text goes through textContent)                      */
/* ------------------------------------------------------------------ */

const $ = (sel) => document.querySelector(sel);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const clear = (el) => {
  while (el.firstChild) el.firstChild.remove();
  return el;
};

const badge = (status) => h("span", { class: `badge s-${status}` }, STATUS_LABEL[status] || status);
const pill = (cat) => h("span", { class: `pill c-${cat}` }, CATEGORY_LABELS[cat] || cat);
const txLink = (hash, text) =>
  h("a", { href: `${EXPLORER}/tx/${hash}`, target: "_blank", rel: "noopener" }, text || `${hash.slice(0, 10)}...`);

/* ------------------------------------------------------------------ */
/* Data sources                                                         */
/* ------------------------------------------------------------------ */

/** Simulation: the contract rules from sim.js, fictional demo data. */
async function simSource() {
  const demo = await buildDemoRegistry(DEMO_HASHES);
  const reg = demo.registry;
  const now = demo.now;
  return {
    mode: "sim",
    subject: demo.subject,
    subjectLabel: DEMO_SUBJECT_LABEL,
    now,
    async issuers() {
      return reg.issuersPage(0, 20);
    },
    async timeline(category) {
      return reg.packetAll(demo.subject, category, now);
    },
    async summary() {
      return reg.summary(demo.subject, now);
    },
    async lookup(hashHex, id) {
      const found = id ?? reg.findByHash(hashHex);
      if (found == null) return { status: "NotFound" };
      try {
        const status = reg.verify(found, hashHex, now);
        return { id: found, status, view: reg.get(found, now) };
      } catch (e) {
        if (e instanceof ContractError && e.errorName === "NotFound") return { id: found, status: "NotFound" };
        throw e;
      }
    },
    txFor() {
      return null;
    },
  };
}

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.async = true;
    s.crossOrigin = "anonymous";
    s.onload = resolve;
    s.onerror = () => reject(new Error(`could not load ${url}`));
    document.head.append(s);
  });
}

const isSdk = (m) => !!(m && m.rpc && m.rpc.Server && m.Contract && m.scValToNative);

async function loadSdk() {
  let last;
  for (const src of SDK_SOURCES) {
    try {
      let sdk;
      if (src.type === "umd") {
        if (!window.StellarSdk) await loadScript(src.url);
        sdk = window.StellarSdk;
      } else {
        sdk = await import(src.url);
      }
      if (sdk && !isSdk(sdk) && sdk.default) sdk = sdk.default;
      if (isSdk(sdk)) return sdk;
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error("Could not load @stellar/stellar-sdk");
}

/** Live: read-only Soroban RPC simulation against the deployed contract. */
async function liveSource(dep) {
  const sdk = await loadSdk();
  const server = new sdk.rpc.Server(dep.rpcUrl || RPC_URL_DEFAULT);
  const passphrase = dep.networkPassphrase || sdk.Networks.TESTNET;
  const contract = new sdk.Contract(dep.contractId);
  const readSource = /^G[A-Z2-7]{55}$/.test(dep.admin || "") ? dep.admin : sdk.Keypair.random().publicKey();

  async function read(method, ...args) {
    // Simulation only, never signed or sent. The demo admin account exists
    // on testnet, so it makes a safe source; a random key is the fallback.
    const source = new sdk.Account(readSource, "0");
    const tx = new sdk.TransactionBuilder(source, { fee: sdk.BASE_FEE, networkPassphrase: passphrase })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (sdk.rpc.Api.isSimulationError(sim)) {
      const m = String(sim.error).match(/Error\(Contract, #(\d+)\)/);
      if (m) throw new ContractError(ERROR_NAMES[Number(m[1])] || "NotFound");
      throw new Error(sim.error);
    }
    return sim.result?.retval ? sdk.scValToNative(sim.result.retval) : null;
  }

  const u32 = (n) => sdk.nativeToScVal(Number(n), { type: "u32" });
  const u64 = (n) => sdk.nativeToScVal(BigInt(n), { type: "u64" });
  const addr = (a) => new sdk.Address(a).toScVal();
  const bytes = (hex) => sdk.nativeToScVal(fromHex(hex));
  const optCat = (c) => (c ? u32(CATEGORIES.indexOf(c)) : sdk.xdr.ScVal.scvVoid());
  const subject = dep.subject.address;
  const txByHash = new Map((dep.attestations || []).map((a) => [a.docSha256, a.txHash]));

  return {
    mode: "live",
    subject,
    subjectLabel: dep.subject.label || "Participant",
    now: Math.floor(Date.now() / 1000),
    async issuers() {
      const out = [];
      for (let start = 0; start < 200; start += 20) {
        const page = (await read("issuers", u32(start), u32(20))) || [];
        out.push(...page.map(normalizeIssuer));
        if (page.length < 20) break;
      }
      return out;
    },
    async timeline(category) {
      const out = [];
      let start = 0;
      for (let guard = 0; guard < 50; guard++) {
        const page = normalizePage(await read("packet", addr(subject), optCat(category), u32(start), u32(20)));
        out.push(...page.items);
        if (page.done) break;
        start = page.next;
      }
      return out;
    },
    async summary() {
      return normalizeSummary(await read("summary", addr(subject)));
    },
    async lookup(hashHex, id) {
      let found = id;
      if (found == null) {
        const r = await read("find_by_hash", bytes(hashHex));
        if (r == null) return { status: "NotFound" };
        found = Number(r);
      }
      try {
        const status = normalizeStatus(await read("verify", u64(found), bytes(hashHex)));
        const view = normalizeView(await read("get", u64(found)));
        return { id: found, status, view };
      } catch (e) {
        if (e instanceof ContractError && e.errorName === "NotFound") return { id: found, status: "NotFound" };
        throw e;
      }
    },
    txFor(docHash) {
      return txByHash.get(docHash) || null;
    },
  };
}

async function loadDeployment() {
  try {
    const res = await fetch("./deployment.json", { cache: "no-store" });
    if (!res.ok) return null;
    const dep = await res.json();
    if (typeof dep.contractId !== "string" || !/^C[A-Z2-7]{55}$/.test(dep.contractId)) return null;
    if (!dep.subject?.address) return null;
    return dep;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Rendering                                                            */
/* ------------------------------------------------------------------ */

const labelByHash = new Map(DEMO_DOCS.map((d) => [DEMO_HASHES[d.file], d.label]));
const fileByHash = new Map(DEMO_DOCS.map((d) => [DEMO_HASHES[d.file], d.file]));

function setBanner(kind, text) {
  const el = $("#mode-banner");
  el.className = `banner ${kind}`;
  el.textContent = text;
}

async function renderWallet() {
  const src = state.source;
  $("#subject-label").textContent = src.subjectLabel;
  $("#subject-address").textContent = shortAddress(src.subject, 6);
  $("#subject-address").title = src.subject;

  const sum = await src.summary();
  const totals = clear($("#totals"));
  const stat = (n, label, cls) => h("div", { class: `stat ${cls || ""}` }, h("b", {}, String(n)), h("span", {}, label));
  totals.append(
    stat(sum.valid, "valid", "ok"),
    stat(sum.revoked, "revoked"),
    stat(sum.expired, "expired"),
    stat(sum.suspended, "issuer suspended"),
    stat(sum.hidden, "hidden by participant"),
  );

  const tiles = clear($("#tiles"));
  for (const row of sum.categories) {
    const empty = row.valid === 0;
    tiles.append(
      h(
        "button",
        {
          class: `tile c-${row.category}${empty ? " empty" : ""}${state.filter === row.category ? " on" : ""}`,
          type: "button",
          "aria-pressed": state.filter === row.category ? "true" : "false",
          onclick: () => setFilter(state.filter === row.category ? null : row.category),
        },
        h("span", { class: "tile-cat" }, CATEGORY_LABELS[row.category]),
        h("span", { class: "tile-num" }, String(row.valid)),
        h("span", { class: "tile-sub" }, empty ? "none valid" : row.streak > 1 ? `${row.streak} in a row` : row.streak === 1 ? "newest is valid" : "newest not valid"),
        h("span", { class: "tile-date" }, row.latest ? `latest ${formatDate(row.latest)}` : ""),
      ),
    );
  }
  $("#summary-note").textContent =
    `Counts come from the contract's summary() over the ${sum.scanned} most recent of ${sum.total} attestations` +
    `${sum.truncated ? " (older ones not counted)" : ""}. "In a row" counts back from the newest until one is revoked, expired or from a suspended issuer.`;

  const chips = clear($("#chips"));
  const chip = (cat, text) =>
    h("button", { type: "button", class: `chip${state.filter === cat ? " on" : ""}`, "aria-pressed": state.filter === cat ? "true" : "false", onclick: () => setFilter(cat) }, text);
  chips.append(chip(null, "All"), ...CATEGORIES.map((c) => chip(c, CATEGORY_LABELS[c])));

  const list = clear($("#timeline"));
  list.append(h("li", { class: "loading" }, "Loading..."));
  const items = (await src.timeline(state.filter)).slice().reverse();
  clear(list);
  if (!items.length) list.append(h("li", { class: "empty-row" }, "Nothing in this category yet."));
  for (const it of items) list.append(timelineItem(it));
}

function timelineItem(it) {
  const tx = state.source.txFor(it.docHash);
  const label = labelByHash.get(it.docHash) || `${CATEGORY_LABELS[it.category]} record`;
  const meta = [
    h("span", {}, `#${it.id}`),
    h("span", {}, formatDate(it.issuedAt)),
    it.validUntil ? h("span", {}, `${it.status === "Expired" ? "expired" : "valid until"} ${formatDate(it.validUntil)}`) : null,
    it.revoked ? h("span", {}, `revoked ${formatDate(it.revokedAt)}`) : null,
  ];
  return h(
    "li",
    { class: `item s-${it.status}` },
    h("span", { class: "dot", "aria-hidden": "true" }),
    h(
      "div",
      { class: "item-body" },
      h("div", { class: "item-top" }, pill(it.category), badge(it.status)),
      h("div", { class: "item-title" }, label),
      h("div", { class: "item-issuer" }, `${it.issuerName}, ${ISSUER_KIND_LABELS[it.issuerKind] || it.issuerKind}`),
      h("div", { class: "item-meta" }, ...meta),
      h(
        "div",
        { class: "item-actions" },
        h("code", { class: "hash", title: it.docHash }, `sha256 ${it.docHash.slice(0, 12)}...`),
        h("button", { type: "button", class: "link", onclick: () => openVerifier(it.id, fileByHash.get(it.docHash)) }, "Verify this"),
        tx ? txLink(tx, "attest tx") : null,
      ),
    ),
  );
}

function setFilter(cat) {
  state.filter = cat;
  renderWallet().catch(showError);
}

async function renderIssuers() {
  const box = clear($("#issuers"));
  const list = await state.source.issuers();
  for (const i of list) {
    box.append(
      h(
        "article",
        { class: `card issuer${i.active ? "" : " suspended"}` },
        h("div", { class: "issuer-top" }, h("span", { class: "eyebrow" }, ISSUER_KIND_LABELS[i.kind] || i.kind), i.active ? h("span", { class: "badge s-Valid" }, "Active") : h("span", { class: "badge s-IssuerSuspended" }, "Suspended")),
        h("h3", {}, i.name),
        h("div", { class: "pills" }, ...i.categories.map(pill)),
        h(
          "dl",
          { class: "facts" },
          h("dt", {}, "Attestations"),
          h("dd", {}, String(i.attestations)),
          h("dt", {}, "Address"),
          h("dd", {}, h("code", { title: i.address }, shortAddress(i.address, 6))),
          i.active ? null : h("dt", {}, "Suspended"),
          i.active ? null : h("dd", {}, formatDate(i.suspendedAt)),
          i.active ? null : h("dt", {}, "Reason hash"),
          i.active ? null : h("dd", {}, h("code", { title: i.suspendReason }, `${i.suspendReason.slice(0, 16)}...`)),
        ),
      ),
    );
  }
}

function renderProof() {
  const dep = state.deployment;
  const facts = clear($("#contract-facts"));
  const txs = clear($("#txs"));
  if (!dep) {
    $("#contract-line").textContent = "Contract ID: pending deploy";
    facts.append(
      h("dt", {}, "Status"),
      h("dd", {}, "Not deployed from this sandbox yet. Run scripts/deploy-and-seed.mjs, or the Deploy testnet workflow, to deploy and seed it."),
      h("dt", {}, "Wasm"),
      h("dd", {}, h("code", {}, "artifacts/reentry_attest.wasm"), " (SHA-256 in artifacts/SHA256SUMS)"),
    );
    return;
  }
  const idLink = h("a", { href: dep.contractUrl || `${EXPLORER}/contract/${dep.contractId}`, target: "_blank", rel: "noopener" }, dep.contractId);
  clear($("#contract-line")).append("Contract ", idLink);
  facts.append(
    h("dt", {}, "Network"),
    h("dd", {}, `Stellar ${dep.network}, protocol ${dep.protocolVersion}`),
    h("dt", {}, "Wasm SHA-256"),
    h("dd", {}, h("code", {}, dep.wasmSha256)),
    h("dt", {}, "Deployed"),
    h("dd", {}, dep.deployedAt),
  );
  for (const t of dep.transactions || []) txs.append(h("li", {}, h("span", {}, t.label), " ", txLink(t.hash)));
}

async function renderSamples() {
  const ul = clear($("#samples"));
  const demo = await buildDemoRegistry(DEMO_HASHES);
  const offerId = demo.ids["employment-offer-letter.txt"];
  for (const d of DEMO_DOCS) {
    const st = demo.registry.get(demo.ids[d.file], demo.now).status;
    ul.append(
      h("li", {}, h("a", { href: `demo-docs/${d.file}`, download: d.file }, d.label), " ", badge(st)),
    );
  }
  ul.append(
    h(
      "li",
      {},
      h("a", { href: `demo-docs/${DEMO_EDITED_FILE}`, download: DEMO_EDITED_FILE }, "Offer letter, edited copy (pay changed)"),
      " ",
      badge("NotFound"),
      h("span", { class: "muted small" }, ` by hash. Enter ID ${offerId} to see `),
      badge("Mismatch"),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Verifier                                                             */
/* ------------------------------------------------------------------ */

let lastHash = null;

async function handleFile(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  lastHash = await sha256Hex(new Uint8Array(buf));
  $("#hash-out").textContent = lastHash;
  await runVerify(file.name);
}

async function runVerify(name) {
  if (!lastHash) return;
  const box = clear($("#result"));
  box.append(h("div", { class: "eyebrow" }, "Result"), h("p", { class: "muted" }, "Checking..."));
  const raw = $("#att-id").value.trim();
  const id = raw === "" ? null : Number(raw);
  if (raw !== "" && (!Number.isInteger(id) || id < 1)) {
    clear(box).append(h("div", { class: "eyebrow" }, "Result"), h("p", {}, "The attestation ID must be a whole number, 1 or more."));
    return;
  }
  try {
    const r = await state.source.lookup(lastHash, id);
    renderResult(r, name);
  } catch (e) {
    clear(box).append(h("div", { class: "eyebrow" }, "Result"), h("p", { class: "error" }, `Could not check: ${e.message || e}`));
  }
}

function renderResult(r, name) {
  const box = clear($("#result"));
  box.className = `card result r-${r.status}`;
  box.append(
    h("div", { class: "eyebrow" }, "Result"),
    h("div", { class: "verdict" }, badge(r.status), name ? h("span", { class: "muted small" }, name) : null),
    h("p", {}, r.status === "NotFound" && r.id != null ? `No attestation has ID ${r.id}.` : STATUS_TEXT[r.status] || ""),
  );
  const v = r.view;
  if (v) {
    const tx = state.source.txFor(v.docHash);
    box.append(
      h(
        "dl",
        { class: "facts" },
        h("dt", {}, "Attestation"),
        h("dd", {}, `#${v.id}, ${CATEGORY_LABELS[v.category]}`),
        h("dt", {}, "Issuer"),
        h("dd", {}, `${v.issuerName} (${ISSUER_KIND_LABELS[v.issuerKind]})`),
        h("dt", {}, "Issued"),
        h("dd", {}, formatDate(v.issuedAt)),
        v.validUntil ? h("dt", {}, "Valid until") : null,
        v.validUntil ? h("dd", {}, formatDate(v.validUntil)) : null,
        v.revoked ? h("dt", {}, "Revoked") : null,
        v.revoked ? h("dd", {}, `${formatDate(v.revokedAt)}, reason hash ${v.revokeReason.slice(0, 16)}...`) : null,
        h("dt", {}, "Subject"),
        h("dd", {}, h("code", { title: v.subject }, shortAddress(v.subject, 6))),
        tx ? h("dt", {}, "On chain") : null,
        tx ? h("dd", {}, txLink(tx)) : null,
      ),
    );
    if (r.status === "Mismatch") {
      box.append(h("p", { class: "muted small" }, `Record #${v.id} exists, but its stored hash is ${v.docHash.slice(0, 16)}..., not the hash of this file.`));
    }
  }
}

function openVerifier(id, file) {
  $("#att-id").value = String(id);
  selectTab("verify");
  const box = clear($("#result"));
  box.className = "card result";
  box.append(
    h("div", { class: "eyebrow" }, "Result"),
    h("p", {}, `Attestation #${id} selected. Now drop the file the participant shared.`),
    file ? h("p", { class: "muted small" }, "Demo file for this record: ", h("a", { href: `demo-docs/${file}`, download: file }, file)) : null,
  );
}

/* ------------------------------------------------------------------ */
/* Tabs and boot                                                        */
/* ------------------------------------------------------------------ */

const TABS = ["wallet", "verify", "issuers", "proof"];

function selectTab(name) {
  if (!TABS.includes(name)) name = "wallet";
  for (const t of TABS) {
    const on = t === name;
    $(`#tab-${t}`).setAttribute("aria-selected", on ? "true" : "false");
    $(`#panel-${t}`).hidden = !on;
  }
  if (location.hash !== `#${name}`) history.replaceState(null, "", `#${name}`);
}

function showError(e) {
  console.error(e);
  setBanner("warn", `Something went wrong: ${e.message || e}`);
}

async function boot() {
  for (const t of TABS) $(`#tab-${t}`).addEventListener("click", () => selectTab(t));
  selectTab(location.hash.slice(1));

  const drop = $("#drop");
  $("#file").addEventListener("change", (e) => handleFile(e.target.files[0]).catch(showError));
  for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => (e.preventDefault(), drop.classList.add("over")));
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    handleFile(e.dataTransfer.files[0]).catch(showError);
  });
  $("#att-id").addEventListener("change", () => runVerify().catch(showError));

  $("#v1-tx").href = `${EXPLORER}/tx/${V1_PROOF.txHash}`;
  $("#v1-tx").textContent = V1_PROOF.txHash;
  $("#v1-hash").textContent = V1_PROOF.hash;
  renderSamples().catch(showError);

  const dep = await loadDeployment();
  state.deployment = dep;
  if (dep) {
    try {
      state.source = await liveSource(dep);
      setBanner("live", `Live: reading contract ${shortAddress(dep.contractId, 6)} on Stellar testnet. Read-only, no wallet. Demo data is fictional.`);
      $("#privacy-note").textContent =
        "Only the 32-byte hash is sent to the Stellar RPC, inside a read-only simulation. The file stays on your device.";
    } catch (e) {
      console.error(e);
      state.source = await simSource();
      setBanner("warn", "Could not reach Stellar testnet. Showing the local simulation with fictional data.");
    }
  } else {
    state.source = await simSource();
    setBanner("sim", "Not deployed yet. Simulation mode with fictional data.");
  }
  if (state.source.mode === "sim") {
    $("#privacy-note").textContent =
      "Simulation mode: the hash is checked against a local copy of the contract rules. Nothing leaves this page.";
  }
  renderProof();
  await Promise.all([renderWallet(), renderIssuers()]);
}

boot().catch(showError);
