# Phase 3 — B2 Testnet lab

Start from the [successful delivery of serial 1](https://hashscan.io/testnet/transaction/0.0.12034361@1798732973.540202863). Do not redeliver or revoke it. Use Node 24.21 and the same local configuration. 901 and 902 are disposable metadata IDs, not serial numbers. Reserve them with your team. Testnet fees apply even to some failed operations. No real student data.

**The shared deployment has completed all six experiments.** Serial 2 was burned and serial 3 was wiped. For the presentation use the [read-only team demo](TEAM-DEMO.md). The write commands below document the original procedure for a **fresh deployment only**. Do not repeat them on the shared collection.

Run one line at a time. Stop if any exit code is nonzero. After a write, allow Mirror Node indexing; repeat only read commands until state matches. Save actual output, not the offline test examples.

```powershell
npm.cmd test
npm.cmd run phase3 -- status
```

Baseline: supply 1, original owner A, balance 1 and FROZEN; B empty and FROZEN; C unassociated with zero automatic slots. The first line tests mocks only. If B has zero tinybars, send 2 test HBAR from the university once. B must pay for its own mint attempt because the university payer would also sign with the supply key.

```powershell
npm.cmd run phase3 -- fund-b
npm.cmd start -- mint DIPLOMA-901
npm.cmd start -- mint DIPLOMA-902
npm.cmd start -- inspect DIPLOMA-901
npm.cmd start -- inspect DIPLOMA-902
npm.cmd start -- deliver DIPLOMA-902
npm.cmd start -- inspect DIPLOMA-902
npm.cmd run phase3 -- status
```

Both before-delivery inspections should show treasury ownership. After delivery: 901 stays in treasury, 902 is with A, A holds 2 frozen NFTs, supply 3. Never manually enter serial numbers. If resuming, skip already confirmed writes.

## Four negative tests

```powershell
npm.cmd run phase3 -- nonowner
npm.cmd run phase3 -- status
npm.cmd run phase3 -- unassociated
npm.cmd run phase3 -- frozen
npm.cmd run phase3 -- unauthorized-mint
npm.cmd start -- inspect DIPLOMA-901
npm.cmd start -- inspect DIPLOMA-902
npm.cmd run phase3 -- status
```

1. Required: B signs as sender of treasury-owned 901 to the treasury. B is temporarily unfrozen to isolate ownership and refrozen in a finally block. Require PASS nonowner and PASS refreeze-b. If interrupted, check status and run `npm.cmd run phase3 -- refreeze-b` only if B is UNFROZEN. Do not proceed until frozen.
2. Required: university sends 901 to C. C must not be associated or have auto slots. Never associate C for this experiment.
3. A signs a transfer of its own 902 to the treasury, which is not frozen. University pays. The freeze should prevent sending.
4. Only B signs a mint. Invalid signature is expected; payer errors are not proof. No NFT should be added. Confirm unchanged owners and supply 3.

## Permanent cleanup — inspect before each removal

```powershell
npm.cmd start -- inspect DIPLOMA-901
npm.cmd run phase3 -- burn-901
npm.cmd run phase3 -- status
npm.cmd start -- inspect DIPLOMA-902
npm.cmd run phase3 -- wipe-902-atomic
npm.cmd run phase3 -- status
npm.cmd start -- inspect DIPLOMA-001
```

Burn only treasury-held 901 using the supply key (supply 3 to 2, A still has 2). Wipe only A-held 902 with the wipe key (supply 2 to 1, A back to 1). The direct wipe failed on Testnet with `ACCOUNT_FROZEN_FOR_TOKEN`. The replacement batch unfreezes A, wipes 902 and refreezes A atomically. It records a separate `PHASE3_WIPE_902_ATOMIC_TX`; keep the failed direct wipe record. Verify serial 1 still belongs to frozen A. A deleted NFT may fail ordinary inspect: that alone is not proof; use the receipt plus supply and balance changes. This demonstrates the Hedera side only, not Fabric synchronization. If using 902 for a linked revocation, coordinate the Fabric REVOKED event before wiping and never wipe twice.

## Recorded Testnet results — 31 December 2026

| Transaction | Observed status | Effect |
|---|---|---|
| [Non-owner](https://hashscan.io/testnet/transaction/0.0.12111910@1798735361.871902108) | `SENDER_DOES_NOT_OWN_NFT_SERIAL_NO` | Serial 2 stayed in treasury. |
| [Unassociated](https://hashscan.io/testnet/transaction/0.0.12034361@1798735443.554899113) | `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT` | C did not receive serial 2. |
| [Frozen](https://hashscan.io/testnet/transaction/0.0.12034361@1798735481.837623409) | `ACCOUNT_FROZEN_FOR_TOKEN` | A kept serial 3. |
| [No supply signature](https://hashscan.io/testnet/transaction/0.0.12111910@1798735501.280055058) | `INVALID_SIGNATURE` | Supply stayed at 3. |
| [Burn](https://hashscan.io/testnet/transaction/0.0.12034361@1798735541.278277407) | `SUCCESS` | Serial 2 burned; supply 3 → 2. |
| [Direct wipe](https://hashscan.io/testnet/transaction/0.0.12034361@1798735578.223095639) | `ACCOUNT_FROZEN_FOR_TOKEN` | No change; A held both remaining serials. |
| [Atomic wipe](https://hashscan.io/testnet/transaction/0.0.12034361@1798744487.868013011) | `SUCCESS` | Serial 3 wiped; supply and A's balance 2 → 1. |

The [Mirror Node batch record](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.12034361-1798744487-868013011) confirms `TOKENUNFREEZE`, `TOKENWIPE` and `TOKENFREEZE` all succeeded. [Serial 3](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.12111353/nfts/3) was deleted. [Serial 1](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.12111353/nfts/1) remained with Student A (`0.0.12111908`), whose UDIP relationship was `FROZEN`.

Save the failing operation's own link, not the helper freeze link. A precheck may have no indexed transaction: retain the exact terminal error. Record different errors as inconclusive, not passes. For the two required cases obtain Fabric results separately; the current Fabric API lacks a transfer operation. A missing method or CLI refusal is not an on-ledger ownership check.

## Recovery

Never blindly repeat writes. Funding, mint, delivery, burn and wipe save transaction IDs before submission in the ignored local environment file. After a timeout check the saved ID, owner, supply and balances. If confirmed successful skip that write. Only clear a pending marker after confirmed failure. For an uncertain result stop. Never share the environment file or include keys in screenshots. These one-shot IDs are not a reusable demo after destruction; save a recording before cleanup.