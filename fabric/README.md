# Hyperledger Fabric — University Diploma Registry

This directory contains permissioned-ledger prototype. The University (Org1) creates, issues and changes diploma status. The Ministry/employers (Org2) can read records and verify credentials.

## 1. Design

### Organizations

| Fabric organization | Project role | MSP ID |
|---|---|---|
| Org1 | University / issuer | `Org1MSP` |
| Org2 | Ministry and authorized readers | `Org2MSP` |

The chaincode enforces organization-level authorization using the caller's MSP ID. Only Org1 can create, issue or update a diploma. Org1 and Org2 can read a diploma and its history.

### Credential record

A diploma is stored under its credential ID (`credId`) and contains:

```json
{
  "credId": "DIPLOMA-001",
  "studentIdHash": "<64-character SHA-256 hex>",
  "degree": "Software Engineering",
  "year": 2026,
  "docHash": "<64-character SHA-256 hex>",
  "status": "ISSUED",
  "createdAt": "<ISO-8601 timestamp>",
  "issuedAt": "<ISO-8601 timestamp or null>",
  "revokedAt": "<ISO-8601 timestamp or null>"
}
```

The student identifier and document are represented by SHA-256 hashes, not stored as plaintext in this record. A hash is not encryption; use suitable privacy-preserving preprocessing for real identifiers.

### Lifecycle

```text
                 ┌───────────────┐
                 │     DRAFT     │
                 └───────┬───────┘
                         │ Issue (Org1)
                         ▼
                 ┌───────────────┐
          ┌──────│    ISSUED     │──────┐
          │      └───────┬───────┘      │
          │ Suspend      │ Revoke       │ Revoke
          ▼              ▼              │
   ┌───────────────┐  ┌───────────────┐  │
   │   SUSPENDED   │  │    REVOKED    │◄─┘
   └───────┬───────┘  └───────────────┘
           │ Reinstate (Org1)
           └──────────────► ISSUED
```

A revoked diploma cannot be reinstated. The chaincode also allows a draft to be revoked. Status changes are authorized to Org1.

## 2. Repository layout

```text
fabric/
├── README.md
├── diploma-chaincode/
│   ├── index.js
│   ├── lib/
│   │   └── diplomaContract.js
│   ├── test/
│   ├── package.json
│   └── package-lock.json
└── application/
    ├── src/
    │   ├── config.js
    │   ├── connect.js
    │   ├── diplomaService.js
    │   └── cli.js
    ├── .env.example
    ├── package.json
    └── package-lock.json
```

The local Fabric samples/test-network installation is kept separately in the ignored `fabric-setup/` directory at the repository root.

## 3. Environment

The working development environment used for this prototype:

- Windows host with WSL2 and Ubuntu.
- Docker Desktop with WSL integration.
- Node.js 22.x and npm.
- Hyperledger Fabric test network and Fabric binaries/images (the project setup used Fabric 3.1.5).
- Channel: `mychannel`.
- Chaincode name: `diploma`.

Start Docker Desktop before opening the WSL terminal.

## 4. Start the local network

```bash
cd ~/university-diplomas/fabric-setup/fabric-samples/test-network
docker ps
./network.sh up createChannel -ca
```

If the network is already running, do not create a second copy. Check `docker ps` and continue.

Deploy the diploma chaincode when it is not already committed:

```bash
./network.sh deployCC \
  -ccn diploma \
  -ccp ../../../fabric/diploma-chaincode \
  -ccl javascript
```

The command packages, installs, approves and commits the chaincode definition for the test network. Do not redeploy unnecessarily.

## 5. Install and use the application

```bash
cd ~/university-diplomas/fabric/application
npm install
npm start -- help
```

The application uses Fabric Gateway and the local test-network organization admin identities. The `.env` file is local configuration and must not be committed.

Available commands:

| Command | Purpose |
|---|---|
| `create` | Create a diploma draft and register its document hash |
| `issue` | Change a draft to `ISSUED` |
| `verify` | Check existence/status and optionally compare a supplied PDF hash |
| `status` | Suspend, reinstate or revoke a diploma |
| `history` | Retrieve the ledger history for a diploma |
| `hash` | Calculate a file's SHA-256 hash without connecting to Fabric |

### Example workflow

Run from `fabric/application`:

```bash
npm start -- create \
  --id DIPLOMA-EXAMPLE-001 \
  --student-hash <64-character-hex-hash> \
  --degree "Computer Science" \
  --year 2026 \
  --file diploma.pdf

npm start -- issue --id DIPLOMA-EXAMPLE-001

npm start -- verify \
  --id DIPLOMA-EXAMPLE-001 \
  --file diploma.pdf \
  --org org2

npm start -- history --id DIPLOMA-EXAMPLE-001
```

Replace the example ID, hash and PDF with your own synthetic test data. Do not reuse an ID already present on the ledger.

### Status operations

Only Org1 may change status:

```bash
npm start -- status --id DIPLOMA-EXAMPLE-001 --value SUSPENDED
npm start -- status --id DIPLOMA-EXAMPLE-001 --value ISSUED
npm start -- status --id DIPLOMA-EXAMPLE-001 --value REVOKED
```

A revoked record is terminal in the current chaincode: it cannot be reinstated or modified through the status function.

## 6. PDF integrity verification

When a PDF is registered, the application calculates SHA-256 over the file bytes and stores the resulting digest in the Fabric record as `docHash`.

During verification:
1. The application reads the diploma record from Fabric.
2. It calculates SHA-256 over the supplied PDF.
3. It compares the calculated hash with the registered `docHash`.
4. It reports `documentHashMatches` and `valid`.

The successful test used `DIPLOMA-PDF-001`:
- Original PDF: `documentHashMatches: true`, `valid: true`.
- Modified copy: `documentHashMatches: false`, `valid: false`.

The ledger status remained `ISSUED` in both results. This shows that document integrity and lifecycle status are separate checks. A file hash match does not, by itself, prove the identity of the presenter.

## 7. Access control and tests

The chaincode checks the caller MSP:
- `CreateDraft`, `IssueDiploma` and `UpdateDiplomaStatus`: Org1 only.
- `ReadDiploma` and `GetDiplomaHistory`: Org1 or Org2.

The chaincode test suite passed eight tests covering draft creation, authorization, duplicate IDs, issuance, reading, invalid transitions, suspension/reinstatement and revocation finality.

The live test-network demonstration also confirmed that an Org2 caller attempting to revoke a diploma was rejected with an access-denied response. An Org2 read succeeded.

## 8. Current limitations and integration work

This is a local demonstration prototype, not a production credential system.

- Organization-level MSP checks are not fine-grained individual role authorization.
- The sample network's admin identities are for development only.
- No PDF is stored on the ledger; only its hash is stored.
- The student identifier hash is pseudonymous data, not encryption.
- The diploma is not transferable through this chaincode; no transfer function is implemented.
- The Fabric network's local ledger state is removed by `./network.sh down`.
- Hedera NFT issuance and Fabric status are not yet automatically synchronized.

Remaining team integration work:
1. Publish a Fabric transaction ID and deterministic record digest to Hedera Consensus Service (HCS).
2. Recompute and verify the digest against the HCS anchor.
3. Coordinate a committed Fabric `REVOKED` state with a wipe of the corresponding Hedera NFT.
4. Record successful and failed cross-ledger tests and retry behavior.

## 9. Stop and resume

To stop and remove the local Fabric network:

```bash
cd ~/university-diplomas/fabric-setup/fabric-samples/test-network
./network.sh down
```

**Warning:** this removes local ledger data. The source code remains, but previously created test diplomas will be lost.

To resume a running network, start Docker Desktop and check:

```bash
docker ps
```

If the network was removed, recreate the channel and redeploy the chaincode using the commands above.
