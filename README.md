# Reentry Receipts

**Proof without handing over the file.** A Soroban attestation registry for reentry milestones. The office that
wrote a document anchors its SHA-256 hash on Stellar, co-signed by the participant. A verifier checks the file
the participant chooses to share, in their own browser, and gets one answer: Valid, Mismatch, Revoked, Expired
or Issuer suspended.

DoraHacks build 57480, Stellar Hacks: Full Orbit. Contract: `contracts/reentry-attest`.

## Who it is for

- **People on probation, parole or supervised release, and people coming home**, who are asked to prove the same
  check-ins, classes, treatment sessions, work search and jobs to several offices.
- **Issuers**: reentry programs, class providers, treatment providers, employers, housing providers and
  supervision offices that already produce these documents.
- **Verifiers**: a housing office, an employer, a caseworker or a court clerk who needs to know one fact is true
  without collecting a stack of private paper.

## The problem

Every proof request means handing the whole document to one more desk. A treatment letter or a check-in note
can carry far more than the one fact the desk needs. Paper is also easy to fake and hard to check: the verifier
has to call the issuer, and the participant waits. And when an issuer withdraws a document, nobody downstream
finds out.

## How it works

```mermaid
sequenceDiagram
    participant I as Issuer (program, employer, office)
    participant P as Participant (pseudonymous Stellar address)
    participant C as reentry-attest contract
    participant V as Verifier
    Note over C: Admin registers issuers and the categories each may attest
    I->>P: Gives the participant the document (stays off chain)
    I->>C: attest(issuer, subject, category, sha256(doc), valid_until)
    P-->>C: Co-signs the same call (consent)
    C-->>C: Stores hash, category, dates. Emits "attested"
    P->>V: Shares only the one file they choose
    V->>V: SHA-256 of the file, in the browser (SubtleCrypto)
    V->>C: find_by_hash(hash) then verify(id, hash)
    C-->>V: Valid | Mismatch | Revoked | Expired | IssuerSuspended
```

1. **Registry.** An admin registers each issuer with a display name, a kind and the categories it may attest
   (`CheckIn`, `Class`, `Treatment`, `WorkSearch`, `Employment`, `Housing`). An employer cannot write a check-in.
2. **Consent.** `attest` requires both the issuer's and the participant's signature. Nobody gets a record
   written about them without signing. Nobody can attest their own milestones.
3. **Hash only.** On chain: issuer address, participant address, category, SHA-256 of the document, issue time,
   optional valid-until time. No names. No document text.
4. **Withdrawal.** The issuer can revoke its own attestation with a reason hash. The participant can hide an
   attestation from their public packet, but cannot delete or edit the issuer's record.
5. **Verify.** The verifier hashes the shared file locally and asks the contract. One changed character gives a
   different hash and reads Mismatch.
6. **Packet and summary.** `packet` pages through the participant's visible attestations, optionally one category.
   `summary` counts valid attestations per category and the current unbroken streak, for "12 check-ins in a row"
   style proof without showing any file.

### Statuses

| Status | Meaning |
| --- | --- |
| `Valid` | Hash matches, not revoked, not expired, issuer in good standing |
| `Mismatch` | The file shown is not the one attested |
| `Revoked` | The issuer withdrew it (reason hash on chain) |
| `Expired` | `valid_until` has passed |
| `IssuerSuspended` | The admin suspended the issuer. Reinstating restores it |

Checks run in that order: a wrong file is always Mismatch, and a revoked record stays Revoked even if its issuer
is later reinstated.

## Contract API

| Function | Who signs | Effect |
| --- | --- | --- |
| `__constructor(admin)` | deployer | Sets the registry admin |
| `set_admin(new_admin)` | current admin and new admin | Hands over the admin role |
| `register_issuer(issuer, name, kind, categories)` | admin | Adds an issuer (name 1 to 64 bytes, 1 to 6 unique categories) |
| `update_issuer(issuer, name, kind, categories)` | admin | Changes name, kind or allowed categories |
| `suspend_issuer(issuer, reason_hash)` | admin | Blocks new attestations, existing ones read `IssuerSuspended` |
| `reinstate_issuer(issuer)` | admin | Lifts a suspension |
| `attest(issuer, subject, category, doc_hash, valid_until) -> u64` | issuer **and** subject | Writes an attestation, returns its id |
| `revoke(id, reason_hash)` | the issuer that wrote it | Marks it revoked (works while suspended) |
| `set_hidden(id, hidden)` | the subject | Hides or shows it in `packet` and `summary` |
| `verify(id, doc_hash) -> Status` | none | The verifier check |
| `find_by_hash(doc_hash) -> Option<u64>` | none | Finds the record for a file |
| `get(id) -> AttestationView` | none | Record plus status and issuer name |
| `packet(subject, category?, start, limit) -> Page` | none | Visible attestations, oldest first, 20 per page |
| `summary(subject) -> Summary` | none | Per-category valid count, streak, latest date |
| `issuer(addr)`, `issuers(start, limit)`, `issuer_count()`, `count()`, `subject_count(subject)`, `admin()` | none | Reads |

17 typed errors (`#[contracterror]`), for example `CategoryNotAllowed`, `DuplicateDocument`, `SelfAttestation`,
`InvalidExpiry`, `AlreadyRevoked`. Every state change emits a typed `#[contractevent]`: `issuer_registered`,
`issuer_updated`, `issuer_suspended`, `issuer_reinstated`, `attested` (topics: id and subject), `revoked`,
`visibility`, `admin_changed`.

Design notes:

- Each document hash can be attested once, by anyone, so one file cannot be counted twice.
- The participant's id list is capped at 500, `packet` reads at most 50 entries per call and `summary` reads the
  60 most recent. Read cost stays bounded. `summary.truncated` says when older ones were not counted.
- Counters use checked math and the release profile keeps overflow checks on. Every persistent entry gets a TTL
  bump when it is read or written.

## Stellar technology used

- **Soroban smart contract** in Rust, `soroban-sdk` 30.1.0, built for `wasm32v1-none`.
- **Multi-party Soroban auth.** `attest` calls `require_auth` on two addresses. The seed script signs the
  participant's auth entry with `authorizeEntry` while the issuer signs the transaction.
- **Contract constructor** sets the admin at deploy time, so there is no init call to front-run.
- **Typed events and errors** for indexers and clear front-end messages.
- **Soroban RPC simulation** for every read in the web app. No wallet, no signing in the browser.
- **`@stellar/stellar-sdk` 16.4** in the deploy script and, loaded from a CDN, in the web app.

## How to run

Environment variables: none required. Testnet only. No secrets are needed or stored.

```bash
cargo test          # 28 contract tests, including one that runs the committed wasm
npm test            # 23 node --test tests: simulation, demo files, normalizer, wasm spec, app
npm start           # serves web/ at http://localhost:4173 (python3; or: npx --yes serve web -l 4173)
```

**Deploy from GitHub, no local setup:** open this repo's **Actions** tab, pick **Deploy to testnet**, press **Run workflow**. It runs `scripts/deploy-and-seed.mjs` on GitHub's machines with fresh throwaway testnet accounts and commits `deployments/testnet.json` and `web/deployment.json` back to `main`.


`npm test` also boots the web app in Node (a tiny DOM stand-in) in both modes. The live-mode test answers RPC
simulations from the JavaScript model and encodes them with the committed wasm's own contract spec, and another
test checks the deploy script's arguments against that spec. Those two need `npm ci --prefix scripts` first and
are skipped with a message otherwise.

The web app opens in **simulation mode** with fictional data until `web/deployment.json` exists. Open the
**Verify a file** tab, download a sample file from the list, and drop it on the box. Then try the edited offer
letter: it reads Not found by hash, and Mismatch against its record id.

Deploy your own copy to testnet and seed the same fictional story:

```bash
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs
```

The script makes fresh friendbot-funded throwaway accounts (admin, six fictional issuers, one participant),
uploads `artifacts/reentry_attest.wasm`, deploys it, registers the issuers, writes 11 attestations each co-signed
by the participant, then hides one, revokes one, suspends one issuer and waits for one to expire. It reads every
status back and writes `deployments/testnet.json` and `web/deployment.json` with the contract ID, wasm hash and
every transaction hash with its stellar.expert link. It never writes or prints a secret key. It needs testnet on
protocol 30 or later (soroban-sdk 30) and stops with a clear message otherwise. The same steps run
from GitHub Actions with the **Deploy testnet** workflow (manual trigger).

Rebuild the wasm (soroban-sdk 30 builds go through the Stellar CLI):

```bash
cargo install --locked stellar-cli@30.1.0 --no-default-features
stellar contract build --package reentry-attest
sha256sum target/wasm32v1-none/release/reentry_attest.wasm   # compare with artifacts/SHA256SUMS
```

The committed wasm was built with stellar-cli 30.1.0 and rustc 1.100.1. Another toolchain can produce a
different hash. CI checks the committed file against `artifacts/SHA256SUMS` and runs it in a test.

## Testnet proof

**`reentry-attest` is deployed on Stellar testnet** (December 31, 2026, protocol 30, by this repo's Deploy to testnet GitHub Action).

- Contract ID: `CCHIRDY422O3JLPDYPYQMHWMTD7DTOPSZPDKFK23O2MIDEZP2OETIF77` ([stellar.expert](https://stellar.expert/explorer/testnet/contract/CCHIRDY422O3JLPDYPYQMHWMTD7DTOPSZPDKFK23O2MIDEZP2OETIF77))
- Deploy transaction: `953b092ba10b434aeec08c924baa306b45d819b63eaa7f601b34a5058555bda4` ([stellar.expert](https://stellar.expert/explorer/testnet/tx/953b092ba10b434aeec08c924baa306b45d819b63eaa7f601b34a5058555bda4))
- Wasm SHA-256 on chain: `f8ff9d96b687586cf788faeeb3411aec362fea5fd8efa76df140c26e589b5fff`, the same as `artifacts/SHA256SUMS`.
- All 22 transactions (upload, deploy and demo seeding), each labeled with its explorer link: [`deployments/testnet.json`](deployments/testnet.json).

**Earlier v1 proof (real, made by the earlier version of this code).** On 2026-12-25 the first version of this
repo anchored one receipt hash with a classic Stellar transaction: a `manageData` entry named `reentry_receipt`
plus a hash memo. It is not a Soroban contract call and was not made by `reentry-attest`. The code that made it
has been removed. Record: [`proofs/v1-2026-12-25.json`](proofs/v1-2026-12-25.json).

| Field | Value |
| --- | --- |
| Transaction | [`6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0`](https://stellar.expert/explorer/testnet/tx/6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0) |
| Issuer account | `GCC5CAUFAQ4QK3TKUMEO5T5NVLMOTP7MJ3DQBDAKYUKIN5MOVLIPPIS2` (throwaway testnet key) |
| Receipt hash | `994e57942afb65af5a65b406ffc6ed7572f44ca3cf38f576fcc9badf74967ce2` |

## Privacy model

- On chain: addresses, categories, hashes, dates, revoke and suspend reason hashes. Never a name or a document.
- The participant's address is pseudonymous, not anonymous. Anyone who learns it can read its categories and
  dates. A participant can use a dedicated address for this and hide entries from the packet.
- A hash only protects a document that cannot be guessed. Issuers should put a unique receipt number in every
  document, as the sample files do.
- The web verifier hashes files with SubtleCrypto. The file is never uploaded. In live mode only the 32-byte hash
  is sent to the RPC inside a read-only simulation.

## Honest scope

- **Real:** the Soroban contract and its 28 tests, the committed wasm and its SHA-256, the deploy and seed script,
  the web app, the simulation that mirrors the contract rules and its tests, and the v1 classic transaction above.
- **Simulated:** the seeded issuers, participant and attestations are fictional. Without a network the web app runs the contract rules locally.
  Every issuer, participant, document and reason in the demo is fictional.
- **Not done:** no real issuer has signed on. There is no
  wallet flow in the web app for issuers or participants; attestations are written by the script. No mainnet. The
  admin is a single key in the demo; a production registry would use a multisig or a governance contract. No
  identity proofing of issuers beyond the admin's registration.
- Not legal advice. A Valid status means a registered issuer attested this exact file. It does not mean any court,
  agency or supervising officer must accept it.

## Code map

```
contracts/reentry-attest/src/lib.rs    Contract: types, errors, events, storage, all functions
contracts/reentry-attest/src/test.rs   28 tests: auth, errors, edge cases, full story, wasm smoke test
artifacts/reentry_attest.wasm          Release build, hash in artifacts/SHA256SUMS
scripts/deploy-and-seed.mjs            Testnet deploy and fictional seed, writes deployment records
scripts/hash-demo-docs.mjs             Regenerates web/demo-hashes.js
web/index.html, app.js, styles.css     Static app: proof wallet, verifier, issuers, on-chain proof
web/sim.js                             Contract rules in JavaScript, plus the fictional demo story
web/normalize.js                       Maps contract return values to the app's shapes
web/demo-docs/                         Fictional sample documents for the verifier
test/                                  node --test suites (sim, normalizer, wasm spec, app in both modes)
proofs/v1-2026-12-25.json              Earlier v1 proof (classic transaction)
.github/workflows/                     CI, and the manual testnet deploy
```

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.

## License

MIT. See [LICENSE](LICENSE).
