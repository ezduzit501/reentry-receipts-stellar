# Reentry Receipts submission copy

Status: Submitted. DoraHacks build 57480

## Name

Reentry Receipts

## Tagline

Proof without handing over the file.

## Short description

Reentry Receipts keeps the private document off chain and anchors only a SHA-256 hash on Stellar testnet. A participant can share the proof. A verifier can recompute the hash from the document the participant chooses to reveal.

## Problem

People on supervision or rebuilding after incarceration often must prove check-ins, classes, and work-search steps to multiple offices. Every proof request can mean handing a private document to one more desk.

## Solution

Reentry Receipts keeps the private document off chain and anchors only a SHA-256 hash on Stellar testnet. A participant can share the proof. A verifier can recompute the hash from the document the participant chooses to reveal. Categories: class-attendance, check-in, work-search.

## How Stellar is used

The private record stays off chain. The app hashes subject ID, category, timestamp, and record text with SHA-256 (`src/receipt.js`), then anchors only that hash on Stellar testnet with a ManageData entry named `reentry_receipt` and a hash memo (`src/demo-testnet.js`). A verifier recomputes the hash from the record the owner chooses to reveal. No personal data or document text is stored on chain. There is no Soroban contract in this build, and none is claimed.

## Proof

- Network: Stellar testnet
- Category: `class-attendance`
- Issued at: `2026-12-25T18:13:35.404Z`
- Receipt hash: `994e57942afb65af5a65b406ffc6ed7572f44ca3cf38f576fcc9badf74967ce2`
- Issuer: `GCC5CAUFAQ4QK3TKUMEO5T5NVLMOTP7MJ3DQBDAKYUKIN5MOVLIPPIS2` (https://stellar.expert/explorer/testnet/account/GCC5CAUFAQ4QK3TKUMEO5T5NVLMOTP7MJ3DQBDAKYUKIN5MOVLIPPIS2)
- Transaction: `6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0` (https://stellar.expert/explorer/testnet/tx/6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0)

## Judge quickstart

```bash
npm install
npm test
npm start
# open http://localhost:4173
```

Create a receipt hash on the page, paste it into the verify box, change one character in the record, and create again to see the mismatch. Then open the transaction link above. Note: `npm run demo` anchors a fresh hash from a new Friendbot-funded testnet account and overwrites `proof.json`, so verify the committed proof first.

## 60 second video script

0:00 to 0:10. "Proof without handing over the file. People on supervision or rebuilding after incarceration often must prove check-ins, classes, and work-search steps to multiple offices. Every proof request can mean handing a private document to one more desk."
0:10 to 0:30. Show the page. Create a receipt hash. Point out the record text never leaves the browser in this step.
0:30 to 0:45. Paste the hash into the verify box, change one character, create again, show the no match verdict.
0:45 to 0:60. Open the Stellar Expert transaction. Show the hash memo and the `reentry_receipt` entry. Close with the honest scope line below.

## Honest scope

Working testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. Sponsor countersignature, production identity, and mainnet deployment are not claimed.

## Still needed before submitting or updating

- Public repo URL pasted into the submission form (no repo URL is recorded in this folder).
- Live demo URL, or a clear note that judges run it locally with the quickstart above.
- 60 second video recorded from the script above.
- Logo from `public/logo.png` where present.
