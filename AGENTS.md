# AGENTS.md: Reentry Receipts

Commands for judges and coding agents. Environment variables: none required. Testnet only.
Never add secrets, seed phrases or private keys to this repo.

## Check everything

```bash
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test                      # 26 contract tests
sha256sum -c artifacts/SHA256SUMS
npm ci --prefix scripts         # deploy script deps, also used by one test
npm test                        # 18 node --test tests
npm start                       # http://localhost:4173 (serves web/)
```

## Deploy your own copy to testnet

```bash
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs
```

Writes `deployments/testnet.json` and `web/deployment.json`. Uses fresh friendbot accounts and
fictional demo data. Prints and stores no secret.

## Rebuild the wasm

```bash
cargo install --locked stellar-cli@30.1.0 --no-default-features
stellar contract build --package reentry-attest
```

## Facts

- New contract `reentry-attest`: pending deploy. No contract ID is claimed until `deployments/testnet.json` exists.
- Earlier v1 proof, made by the earlier version of this code: classic testnet transaction
  `6a77f73a6adb9be6734df66ea10b669b7214d5b1f6075f449512d18b00a8adf0`, record in `proofs/v1-2026-12-25.json`.
- Demo data is fictional. Not legal advice.
