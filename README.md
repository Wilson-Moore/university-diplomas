# University Diplomas as Tokens

A two-ledger prototype for representing university diplomas as verifiable digital credentials. The project explores **Hyperledger Fabric** as the permissioned credential registry and **Hedera** as the public-network NFT layer.

> **Project status:** The Fabric prototype has been implemented and its core tests have passed. The Hedera prototype is maintained separately. Cross-ledger HCS anchoring and automated Fabric-to-Hedera revocation are integration tasks, not completed features.

## Project components

| Component | Purpose | Documentation |
|---|---|---|
| `fabric/` | Permissioned diploma records, lifecycle rules, access control, history and PDF hash verification | [Fabric README](fabric/README.md) |
| `hedera/` | HTS diploma NFT collection, student accounts, association, delivery, freezing and security experiments | [Hedera README](hedera/README.md) |
| `integration/` | Planned/ongoing link between Fabric transactions and Hedera Consensus Service | To be documented as implemented |

## Use case

The university issues each diploma as a unique credential. The Ministry and employers can read and verify records. A diploma is not intended to be freely transferable. The university can suspend or revoke a credential when required.

The Fabric prototype stores a credential record and enforces the lifecycle. The Hedera prototype represents a diploma with an NFT. The intended integration will anchor Fabric transaction evidence to HCS and coordinate revocation with the Hedera token's wipe capability.

## Repository layout

```text
university-diplomas/
├── README.md
├── fabric/
│   ├── application/
│   ├── diploma-chaincode/
│   └── README.md
├── hedera/
│   ├── src/
│   └── README.md
└── integration/
```

The `fabric-setup/` directory may be present locally at the project root and contains the Fabric samples/test network. It is intentionally excluded from the project Git repository; see the Fabric README for setup details.

## Quick start

### Fabric

Prerequisites: Docker Desktop with WSL integration, Ubuntu/WSL, Git, Node.js and npm.

Follow the instructions in [fabric/README.md](fabric/README.md). Never commit `.env`.

### Hedera

Follow the instructions in [hedera/README.md](hedera/README.md). Hedera commands require a funded Testnet operator account and locally configured credentials. Never commit `.env` or private keys.

## Important boundaries

- Fabric and Hedera currently run as independent prototypes.
- Fabric's `ISSUED` status is not automatically synchronized to an NFT.
- A public Hedera NFT record alone does not establish a student's real identity or academic validity.
- HCS anchoring and automated cross-ledger revocation must be implemented and tested before claiming end-to-end integration.
- Use synthetic diploma and student data in demonstrations.

## Security and collaboration

- Do not commit `.env`, private keys, certificates, student personal data or production credentials.
- Keep dependencies reproducible with the relevant lockfiles.
- Run tests before committing changes.
- Record transaction IDs, network, organization/account, command and observed result when collecting evidence.
- Do not reset the Fabric test network when ledger records need to be retained: `./network.sh down` removes the local network state.

## Current implementation snapshot

### Fabric
- JavaScript chaincode deployed as `diploma` on `mychannel`.
- Org1 represents the University; Org2 represents the Ministry/authorized readers.
- Implemented operations: create draft, issue, read, update status and retrieve history.
- Application CLI supports create, issue, verify, status, history and hash.
- Eight chaincode unit tests passed.
- PDF integrity test demonstrated a matching original file and a modified file with a hash mismatch.

### Hedera
See the [Hedera README](hedera/README.md) for the existing HTS implementation, Testnet demo identifiers, security experiments and outstanding wipe verification.

### Integration
Still to complete:
1. Publish `{fabricTxId, sha256(record)}` to HCS after relevant Fabric transactions.
2. Verify an anchor by recomputing the record hash and comparing it with the HCS message.
3. Coordinate a committed Fabric `REVOKED` state with the corresponding NFT wipe.
4. Test failure/retry behavior and document the cross-ledger evidence.
