# Reentry Receipts

**Proof without handing over the file.**

DoraHacks build 57480. Stellar testnet proof of concept, built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures.

Built for people on supervision, reentry programs, and the offices that ask them for proof.

## The problem

People on supervision or rebuilding after incarceration often must prove check-ins, classes, and work-search steps to multiple offices. Every proof request can mean handing a private document to one more desk.

## The build

Reentry Receipts keeps the private document off chain and anchors only a SHA-256 hash on Stellar testnet. A participant can share the proof. A verifier can recompute the hash from the document the participant chooses to reveal.

Categories: class-attendance, check-in, work-search.

## Judge quickstart (about a minute)

```bash
npm install
npm test
npm start
# open http://localhost:4173
```

1. On the page, click **Create receipt hash**.
2. Paste that hash into the verify box, change one character in the record text, and create again. The verdict flips to no match. That is the tamper check.
3. Open the transaction link below and confirm the hash memo and the `reentry_receipt` ManageData entry on Stellar testnet.

Verify the committed proof first. `npm run demo` creates a fresh Friendbot-funded testnet account, anchors a new hash, and **overwrites `proof.json`**. Run it last, or copy `proof.json` first.

## Stellar testnet proof

Source: `proof.json` in this repo.

| Field | Value |
|---|---|
| Network | Stellar testnet |
| Category | `class-attendance` |
| Issued at | `2026-12-25T18:13:35.404Z` |
| Receipt hash | `994e57942afb65af5a65b406ffc6ed7572f44ca3cf38f576fcc9badf74967ce2` |
| Issuer | [`GCC5CAUFAQ4QK3TKUMEO5T5NVLMOTP7MJ3DQBDAKYUKIN5MOVLIPPIS2`](https://stellar.expert/explorer/testnet/account/GCC5CAUFAQ4QK3TKUMEO5T5NVLMOTP7MJ3DQBDAKYUKIN5MOVLIPPIS2) |
| Transaction | [`6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0`](https://stellar.expert/explorer/testnet/tx/6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0) |
| Personal data on chain | None. Hash only. |

## How it works

1. The private record stays off chain with its owner.
2. The app creates a SHA-256 hash from subject ID, category, timestamp, and record text (`src/receipt.js`).
3. `npm run demo` anchors that hash on Stellar testnet with ManageData (`reentry_receipt`) and a hash memo (`src/demo-testnet.js`).
4. A verifier recomputes the hash from the record the owner chooses to reveal, and compares it with the anchored hash.

There is no Soroban contract in this build. The anchor is a classic Stellar transaction. The demo key is a throwaway testnet key generated in memory and never saved or printed, so the issuer above proves the anchor happened, not a production identity.

## What is on chain, and what is not

On chain: receipt hash, ManageData entry name, issuer account, transaction timestamp.

Never on chain: record text, names, addresses, amounts, or document contents.

## Honest scope

Working testnet proof of concept. Sponsor countersignature, production identity, and mainnet deployment are not claimed.
