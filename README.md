# Reentry Receipts

Proof without handing over the file.

People on supervision or rebuilding after incarceration often must prove check-ins, classes, and work-search steps to multiple offices. Reentry Receipts keeps the private document off chain and anchors only a SHA-256 hash on Stellar testnet. A participant can share the proof; a verifier can recompute the hash from the document the participant chooses to reveal.

## Stellar testnet proof

- Network: Stellar testnet
- Issuer: `GCC5CAUFAQ4QK3TKUMEO5T5NVLMOTP7MJ3DQBDAKYUKIN5MOVLIPPIS2`
- Transaction: `6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0`
- Receipt hash: `994e57942afb65af5a65b406ffc6ed7572f44ca3cf38f576fcc9badf74967ce2`
- Explorer: https://stellar.expert/explorer/testnet/tx/6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0

No personal data or document text is stored on chain. The demo key is a throwaway testnet key generated in memory and never saved or printed.

## Run

```bash
npm install
npm test
npm run demo
npm start
```

Open http://localhost:4173 after `npm start`. `npm run demo` creates a fresh Friendbot-funded testnet account, anchors a new receipt hash with ManageData and a hash memo, and writes `proof.json`.

## Honest scope

Working testnet proof of concept built during Stellar Hacks: Full Orbit. Sponsor countersignature, production identity, and mainnet deployment are not claimed.
