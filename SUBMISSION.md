# Reentry Receipts: DoraHacks submission text

DoraHacks build 57480. Stellar Hacks: Full Orbit.

## Name

Reentry Receipts

## Tagline

Proof without handing over the file.

## Short description

A Soroban attestation registry for reentry milestones. The office that wrote a document anchors its SHA-256
hash on Stellar, co-signed by the participant. A verifier checks the one file the participant shares, in the
browser, and gets Valid, Mismatch, Revoked, Expired or Issuer suspended.

## Who it is for

People on probation, parole or supervised release and people coming home, who prove the same check-ins,
classes, treatment, work search and jobs to several offices. The programs, employers and offices that issue
those documents. The housing offices, employers and caseworkers who need to check one fact.

## Problem

Every proof request means handing the whole document to one more desk. The document often carries far more
than the one fact that desk needs. Paper is easy to fake and slow to check. When an issuer withdraws a document,
nobody downstream finds out.

## Solution

- An admin registers issuers and the categories each may attest (check-in, class, treatment, work search,
  employment, housing).
- `attest` needs both the issuer's and the participant's signature. No consent, no record.
- Only a hash, a category and dates go on chain. The participant is a pseudonymous Stellar address.
- The issuer can revoke with a reason hash. The participant can hide an entry from their packet but cannot
  delete the issuer's record.
- `verify(id, hash)` returns one status. `packet` pages the participant's visible milestones. `summary` gives
  per-category counts and the current streak, for "12 check-ins in a row" proof without any file.
- The web app has a proof wallet (timeline by category with status badges) and a verifier that hashes a dropped
  file with SubtleCrypto. The file is never uploaded.

## How Stellar is used

Soroban contract in Rust on soroban-sdk 30.1.0 with a constructor, two-party `require_auth` on `attest`,
17 typed errors, typed events on every state change, TTL bumps and bounded reads. The deploy script uses
`@stellar/stellar-sdk` 16.4 and signs the participant's Soroban auth entry with `authorizeEntry`. The web app
reads state through Soroban RPC simulation, read-only.

## Testnet proof

- New contract `reentry-attest` contract ID: `CCHIRDY422O3JLPDYPYQMHWMTD7DTOPSZPDKFK23O2MIDEZP2OETIF77` (https://stellar.expert/explorer/testnet/contract/CCHIRDY422O3JLPDYPYQMHWMTD7DTOPSZPDKFK23O2MIDEZP2OETIF77). Deploy transaction: `953b092ba10b434aeec08c924baa306b45d819b63eaa7f601b34a5058555bda4`. All 22 transactions are in `deployments/testnet.json`.
- Earlier v1 proof, made by the earlier version of this code (classic `manageData` transaction, not a Soroban
  call): `6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0`
  https://stellar.expert/explorer/testnet/tx/6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0

## How to run

```bash
cargo test
npm test
npm start            # http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy your own copy
```

Environment variables: none required.

## Honest scope

Real: contract, 28 contract tests, committed wasm and hash, deploy and seed script, web app, simulation that
mirrors the contract rules with its own tests, and the v1 transaction. Simulated: every issuer and participant in the
seeded demo is fictional. Not done: no real issuer has signed on, no wallet flow in the browser, no mainnet, the demo admin is a single key.
All demo data is fictional. Not legal advice.

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.

## Repository

https://github.com/ezduzit501/reentry-receipts-stellar
