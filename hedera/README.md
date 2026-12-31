# University Diplomas — Hedera Testnet

The B2 prototype uses Hedera Token Service (HTS) to represent each synthetic diploma as an NFT. The university controls minting, freezing and revocation. This folder runs independently of Fabric; it does not publish HCS anchors or automatically react to Fabric revocations.

- [Illustrated PDF](docs/hedera-guide.pdf) · [Editable LaTeX](docs/hedera-guide.tex)
- [Four-minute team presentation and rehearsal checklist](TEAM-DEMO.md)
- [Phase 3 lab: negative tests, burn and wipe](PHASE3.md)
- [Deployed UDIP collection](https://hashscan.io/testnet/token/0.0.12111353) · [Delivery of serial 1](https://hashscan.io/testnet/transaction/0.0.12034361@1798732973.540202863)

## Start here

Run commands in this `hedera` directory. Tested with Node.js 24.21.0 and `@hiero-ledger/sdk` 2.91.0. `npm.cmd` is for Windows PowerShell; use `npm` elsewhere.

```powershell
npm.cmd ci
npm.cmd test
```

Tests run offline without `.env`. Account IDs and `SUCCESS` lines in test output are simulated, not Testnet receipts. To view the deployed demo without credentials, use the public links above or the [Mirror Node record for serial 1](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.12111353/nfts/1).

## Run your own Testnet demo

Copy `.env.example` to `.env` **only if `.env` does not exist**. Keep `HEDERA_NETWORK=testnet`; set `OPERATOR_ID` and the local DER-encoded `OPERATOR_KEY` for your own funded Testnet account. Never commit or share `.env`. The commands save generated student keys, IDs, and relevant transaction markers there.

```powershell
npm.cmd run check
npm.cmd start -- preview
npm.cmd start -- create
```

`check` reads the account balance; `preview` builds locally; `create` submits a transaction using test HBAR. Save the returned `TOKEN_ID` in `.env`. If already configured, **skip creation**. To use an existing deployment for writes, the local operator must control its treasury and relevant token keys; a public token ID alone does not grant access.

For a fresh deployment, run each command once and check its result before continuing:

```powershell
npm.cmd start -- students
npm.cmd start -- associate
npm.cmd start -- mint DIPLOMA-001
npm.cmd start -- inspect DIPLOMA-001
npm.cmd start -- deliver DIPLOMA-001
npm.cmd start -- inspect DIPLOMA-001
```

`students` creates A, B and C. `associate` registers A and B with UDIP; C stays unassociated for testing. `mint` creates an NFT in the treasury, with only the synthetic diploma ID as metadata. `deliver` temporarily unfreezes A, transfers the NFT and freezes A again in one atomic batch. `inspect` reads ownership plus **A's collection balance** and freeze status, not Fabric validity. Wait for indexing and repeat the read if it shows an old state.

## Where things live

| File | What it does |
|---|---|
| `src/cli.js` | Routes `npm start` commands; configures the Testnet operator for writes. |
| `src/checkConnection.js` | Queries the operator's Testnet balance. |
| `src/tokenService.js` | Builds the UDIP collection with treasury, supply, freeze and wipe roles. |
| `src/accountService.js` | Creates student accounts, stores local state and associates A/B. |
| `src/diplomaService.js` | Mints NFTs and builds atomic delivery. |
| `src/mirrorService.js` | Reads public Testnet state, checks metadata and retries transient connection failures. |
| `src/phase3.js` | Runs the experiments and protects the original diploma from burn or wipe. |
| `test/*.test.js` | Tests token configuration, account setup, delivery, Mirror Node reads and Phase 3 guards offline. |
| `package.json` / `package-lock.json` | Define the commands and lock dependencies. |

## Status of the shared demo

- `DIPLOMA-001` (`0.0.12111353/1`) is the original demo NFT. It was delivered to Student A and verified frozen.
- The non-owner, unassociated recipient, frozen transfer and unauthorized mint experiments returned their expected rejections. `DIPLOMA-901` (serial 2) was burned.
- The [direct wipe of serial 3](https://hashscan.io/testnet/transaction/0.0.12034361@1798735578.223095639) failed with `ACCOUNT_FROZEN_FOR_TOKEN`. The [atomic retry](https://hashscan.io/testnet/transaction/0.0.12034361@1798744487.868013011) succeeded: unfreeze A, wipe `DIPLOMA-902` (serial 3), refreeze A. Supply and A's balance both fell from 2 to 1. Serial 1 remained with frozen A.
- **Shared demo: read only.** Serial 2 was burned and serial 3 was wiped. Do not replay these writes. This verifies HTS revocation, not automatic Fabric synchronization. A new linked revocation requires a separate disposable credential and a matching Fabric commit.

**Recovery:** Run writes sequentially in one terminal. Local markers are not a network-wide duplicate guard. After an uncertain result, check the saved transaction in HashScan before retrying. Never manually unfreeze Student A to get around a failed wipe.

## Rebuild the PDF in VS Code

Open the LaTeX source linked above in **LaTeX Workshop**. Install a TeX distribution that provides `pdflatex` on PATH, then select **LaTeX Workshop: Build with recipe** and choose `pdflatex` (or `latexmk` if installed). Alternatively, from `hedera/docs`, run `tectonic hedera-guide.tex`. The screenshot copies are in `docs/images`; no external screenshot folder is needed to build.