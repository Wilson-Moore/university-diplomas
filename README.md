# University Diplomas as Tokens

A two-ledger prototype for representing university diplomas as verifiable digital credentials. The project explores **Hyperledger Fabric** as the permissioned credential registry and **Hedera** as the public-network NFT layer.

> **Project status:** Fabric and Hedera remain independent prototypes. The
> Node.js integration application implements HCS anchoring/verification and a
> guarded Fabric-revocation-to-HTS-wipe workflow. Its automated tests use
> mocks; live Fabric-to-Hedera end-to-end behavior has not been validated.

## Project components

| Component | Purpose | Documentation |
|---|---|---|
| `fabric/` | Permissioned diploma records, lifecycle rules, access control, history and PDF hash verification | [Fabric README](fabric/README.md) |
| `hedera/` | HTS diploma NFT collection, student accounts, association, delivery, freezing and security experiments | [Hedera README](hedera/README.md) |
| `integration/` | Node.js bridge for exact Fabric history anchoring, HCS verification and guarded HTS revocation synchronization | [Integration README](integration/README.md) |

## Use case

The university issues each diploma as a unique credential. The Ministry and employers can read and verify records. A diploma is not intended to be freely transferable. The university can suspend or revoke a credential when required.

The Fabric prototype stores a credential record and enforces its lifecycle. The
Hedera prototype represents a synthetic diploma with an HTS NFT. The separate
integration application can anchor committed Fabric record digests to HCS,
verify those anchors, and coordinate a committed Fabric revocation with a
guarded wipe of the uniquely matched NFT.

These are still independent ledgers. The integration submits separate
transactions and keeps a local retry/audit journal; it cannot make Fabric and
Hedera atomic or roll back a successful transaction on the other ledger.

```mermaid
flowchart LR
    subgraph Fabric["Existing permissioned Fabric ledger"]
        University["Org1 · University"]
        Readers["Org2 · authorized readers"]
        Registry["mychannel · diploma chaincode"]
        University --> Registry
        Readers --> Registry
    end

    Bridge["Node.js integration application"]
    HCS["Hedera Consensus Service topic"]
    HTS["Existing Hedera Token Service collection"]
    Mirror["Hedera Mirror Node"]

    Registry <-->|"Gateway submit/read/history"| Bridge
    Bridge -->|"Fabric transaction ID + SHA-256 digest"| HCS
    HCS --> Mirror
    Mirror -->|"anchor retrieval and confirmation"| Bridge
    Bridge -->|"verified REVOKED → guarded wipe"| HTS
    HTS --> Mirror
```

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
    ├── src/
    ├── test/
    ├── .env.example
    └── README.md
```

The `fabric-setup/` directory may be present locally at the project root and contains the Fabric samples/test network. It is intentionally excluded from the project Git repository; see the Fabric README for setup details.

## Quick start

### Fabric

Prerequisites: Docker Desktop with WSL integration, Ubuntu/WSL, Git, Node.js and npm.

Follow the instructions in [fabric/README.md](fabric/README.md). Never commit `.env`.

### Hedera

Follow the instructions in [hedera/README.md](hedera/README.md). Hedera
commands require a funded Testnet operator account and locally configured
credentials. Never commit `.env` or private keys.

### Integration

Follow [integration/README.md](integration/README.md) for installation,
environment variables, exact anchor/verify/revocation demo commands, retry
recovery, and mocked tests. The integration requires the existing Fabric
test-network identity and, for HCS/HTS writes, the configured Hedera Testnet
operator and topic/token IDs.

## Important boundaries

- Fabric and Hedera remain separate ledgers; integration workflows are
  non-atomic and require reconciliation after partial failure.
- Fabric's `ISSUED` status is not automatically synchronized to an NFT.
- A public Hedera NFT record alone does not establish a student's real identity or academic validity.
- HCS anchoring, verification and revocation synchronization are implemented
  in `integration/`; automated tests are mocked and do not establish live
  end-to-end operation.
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
See the [Hedera README](hedera/README.md) for the existing HTS implementation,
Testnet demo identifiers, security experiments and wipe verification. The
Hedera application remains independent and does not itself publish HCS anchors
or observe Fabric revocations.

### Integration
Implemented in the independent Node.js application:

1. Anchor the exact Fabric `GetDiplomaHistory` record version using a
   deterministic SHA-256 digest and publish the defined JSON message to HCS.
2. Retrieve anchors through Hedera Mirror Node and verify each against its
   exact Fabric history version.
3. After verifying an exact committed `REVOKED` version, resolve the NFT by
   exact credential metadata and submit a guarded unfreeze/wipe/refreeze batch.
4. Keep local anchor and revocation journals to reconcile uncertain Hedera
   outcomes, prevent duplicate submissions on retry, and retain audit events.

The integration unit suite uses mocked ledgers and Mirror Node responses. A
live end-to-end run with a local Fabric network and disposable Hedera Testnet
credential/NFT remains to be performed. See
[integration/README.md](integration/README.md) for limitations and procedures.
