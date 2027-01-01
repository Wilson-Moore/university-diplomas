# University Diploma Integration

Independent Node.js application for Fabric/Hedera integration. It provides
Fabric Gateway and Hedera client setup, Fabric diploma reads and
commit-verified write submission, canonical JSON and SHA-256 helpers, HCS
anchoring and verification, and guarded HTS revocation wipes. The existing
Fabric and Hedera applications remain unchanged.

## Architecture and implementation status

| Area | Existing implementation | Integration status |
|---|---|---|
| Already implemented: Fabric | `fabric/` owns the permissioned diploma registry, lifecycle, authorization and history. Org1 is the University; Org2 is an authorized reader. | The bridge uses Fabric Gateway to submit its supported issue operation and query the exact `GetDiplomaHistory` version. |
| Already implemented: Hedera HTS | `hedera/` owns the Testnet NFT collection, account association/delivery, freeze controls and phase-3 wipe experiments. | The bridge uses the configured Hedera operator and existing token to perform a guarded NFT wipe after Fabric history verification. |
| Newly implemented: Hedera HCS bridge | The existing Hedera application does not implement HCS anchoring. | The bridge publishes Fabric transaction references and record digests to a configured HCS topic and reads them through the Testnet Mirror Node. |
| Newly implemented: Node.js integration | Not part of either existing ledger application. | Coordinates exact-history anchoring, verification, journaled retries and guarded revocation synchronization. |

Fabric and Hedera remain independent ledgers: they have separate transaction
ordering, identities, state and failure modes. HCS is a public timestamped
anchor, not a Fabric channel or cross-ledger consensus mechanism. The bridge
does not make Fabric commits and Hedera transactions atomic; its local journals
support retries and reconciliation but cannot roll back a commit on either
ledger.

```mermaid
flowchart LR
    subgraph Fabric["Existing permissioned Fabric ledger"]
        Org1["Org1MSP · University"]
        Org2["Org2MSP · Ministry/readers"]
        CC["mychannel · diploma chaincode"]
        Org1 --> CC
        Org2 --> CC
    end

    subgraph Bridge["New Node.js integration application"]
        CLI["CLI and workflow services"]
        Canon["Canonical record · SHA-256"]
        AnchorOutbox["Anchor retry journal"]
        WipeOutbox["Revocation audit journal"]
    end

    subgraph Hedera["Existing public Hedera Testnet"]
        HCS["HCS topic"]
        HTS["Configured HTS NFT collection"]
        Mirror["Hedera Mirror Node"]
    end

    CC <-->|"Gateway reads/history; supported writes"| CLI
    CLI --> Canon
    Canon -->|"transaction ID + digest"| HCS
    HCS --> Mirror
    Mirror -->|"anchor lookup / confirmation"| CLI
    CLI --> AnchorOutbox
    CLI -->|"verified REVOKED → guarded wipe batch"| HTS
    HTS --> Mirror
    CLI --> WipeOutbox
```

The bridge resolves an NFT from exact credential metadata in the configured
collection and fails closed for missing or duplicate matches. A revocation
wipe also requires the owner's token relationship to already be frozen and
uses the collection's existing freeze/wipe permissions.

The integration has automated mocked tests for its workflows. Those tests do
not submit live Fabric or Hedera transactions; a successful test suite is not
evidence of live end-to-end deployment.

## Requirements

- Node.js 22.12 or later
- The existing Fabric test network and organization identity files for Fabric
  client connections
- Hedera Testnet operator credentials for Hedera client connections

The Fabric Gateway dependency currently resolved by the existing application
requires Node.js 22.12 or later. The integration package uses the existing
Hedera SDK version, `@hiero-ledger/sdk` 2.91.0.

## Environment configuration

Copy [`.env.example`](.env.example) to `.env` locally and configure only the
values needed for the selected workflow:

| Variable | Purpose |
|---|---|
| `FABRIC_CHANNEL` | Fabric channel; defaults to `mychannel`. |
| `FABRIC_CHAINCODE` | Chaincode name; defaults to `diploma`. |
| `FABRIC_ORG` | Existing Fabric test-network identity selection (`org1` or `org2`); use `org1` for writes. |
| `FABRIC_TEST_NETWORK` | Optional path to the existing Fabric test-network directory. Blank uses the repository default under `fabric-setup/`. |
| `HEDERA_NETWORK` | Hedera network; this application currently supports `testnet`. |
| `OPERATOR_ID` | Hedera Testnet operator account used for HCS/HTS writes. |
| `OPERATOR_KEY` | Local DER-encoded private key for that operator; do not commit or share it. |
| `TOKEN_ID` | Existing HTS collection used by the revocation workflow. |
| `HCS_TOPIC_ID` | Existing HCS topic for anchor publishing and verification. Topic creation is explicit. |
| `ANCHOR_JOURNAL_PATH` | Optional local anchor outbox path; defaults to `.anchor-state/anchor-journal.json`. |
| `REVOCATION_JOURNAL_PATH` | Optional local revocation outbox/audit path; defaults to `.revocation-state/revocation-journal.json`. |
| `DIPLOMA_001_SERIAL` | Optional additional protected serial guard. Serial 1 and the NFT with `DIPLOMA-001` metadata are protected independently. |

Fabric identity certificates and keys are read from the existing Fabric
test-network setup; do not copy them into this application. The `.env.example`
contains placeholders only. Verification of public HCS messages does not
require a Hedera operator key, but Fabric history verification still requires
a Fabric Gateway identity.

## Setup

From this directory:

```powershell
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Edit `.env` locally for the operations you plan to run, then use:

```powershell
npm test
npm start -- help
npm start -- config
```

Never commit `.env`, copy Fabric credentials into the integration folder, or
share private keys.

## Commands

```powershell
npm test
npm start -- help
npm start -- config
npm start -- fabric-read <credId>
npm start -- fabric-issue <credId>
npm start -- fabric-anchor-issue <credId>
npm start -- anchor --txid TRANSACTION_ID --id DIPLOMA_ID
npm start -- verify --txid TRANSACTION_ID
npm start -- verify --id DIPLOMA_ID
npm start -- sync-revocation --txid TRANSACTION_ID --id DIPLOMA_ID
npm start -- hcs-create-topic
npm start -- hcs-get <sequenceNumber>
```

`config` prints non-secret configuration and whether credentials/IDs are
present; it never prints the operator key. `fabric-read` runs the chaincode
`ReadDiploma` evaluation; it returns `transactionId: null` because a query does
not create a ledger transaction. `fabric-issue` submits the chaincode
`IssueDiploma` operation, waits for the Fabric commit status, then retrieves
`GetDiplomaHistory` and matches its transaction ID and record to the endorsed
result. Only a successful commit with a matching history record reports
`anchorEligible: true`. It requires a DRAFT diploma and the Org1 identity.
`fabric-anchor-issue` performs that same validated issue flow, then publishes
its anchor to the configured HCS topic. It checks the topic and operator
configuration and topic ID format before submitting the Fabric write. Topic
existence and submit-key permission are confirmed by the HCS submission itself.
`anchor` anchors an already-committed transaction and does not submit a Fabric
write. If `fabric-anchor-issue` returns a pending or unknown publication
result, retry with `anchor --txid <returned-Fabric-transaction-ID> --id
<credId>`; do not rerun `fabric-anchor-issue`, which attempts another Fabric
write.

The Fabric client loads existing test-network credentials when
`connectToFabric()` is called and supports `withFabricConnection()` for
automatic cleanup. The Hedera client uses `Client.forTestnet()` and the
configured operator when `createHederaClient()` is called.

## HCS topic and message

Set `HEDERA_NETWORK=testnet`, `OPERATOR_ID`, `OPERATOR_KEY`, and `HCS_TOPIC_ID`
in `integration/.env`. Use an existing topic whenever possible. The configured
operator must be able to submit to that topic; a topic submit key controlled by
another key will cause the submit to fail. Private keys remain local and are
never printed or included in an anchor.

If a new topic is necessary, leave `HCS_TOPIC_ID` blank and run
`npm start -- hcs-create-topic` explicitly. This creates a topic whose admin
and submit keys are the configured operator's public key. It does not create a
topic automatically during publishing. Copy the returned topic ID into
`HCS_TOPIC_ID` locally before publishing.

The published UTF-8 JSON contains exactly:

```json
{
  "version": 1,
  "fabricChannel": "mychannel",
  "fabricChaincode": "diploma",
  "fabricTxId": "<64-character Fabric transaction ID>",
  "credId": "DIPLOMA-001",
  "recordHash": "<64-character SHA-256 record digest>",
  "hashAlgorithm": "SHA-256",
  "recordSchemaVersion": 1
}
```

The complete diploma record, `studentIdHash`, degree, student names, and
plaintext student identifiers are not included. The `credId` must be an opaque,
non-identifying synthetic reference using the accepted `DIPLOMA-...`,
`DEMO-...`, or `CONNECTOR-...` format. The record hash is still public and
linkable; use synthetic records unless a privacy review approves otherwise.
Payloads over 1024 UTF-8 bytes are rejected before submission.

Publishing returns the Hedera transaction ID and topic sequence number from the
SDK receipt. Consensus time is not in that receipt; `npm start -- hcs-get
<sequenceNumber>` retrieves the message and exact consensus timestamp from the
Testnet Mirror Node. That message endpoint does not include the Hedera
transaction ID, so Mirror retrieval reports it as unavailable; use the publish
receipt for that ID. Mirror reads retry transient network errors and temporary
404s (indexing lag), with a bounded number of attempts. The SDK handles its own
bounded transaction/node retries. The `anchor` workflow records the Hedera
transaction ID and reconciles its receipt before retrying an uncertain
publication; do not call the lower-level publisher again blindly.

## Anchor an existing Fabric transaction

Run:

```powershell
npm start -- anchor --txid <64-character-Fabric-transaction-ID> --id <opaque-credId>
```

The command calls the existing chaincode `GetDiplomaHistory` function for the
specified credential and selects the entry whose `transactionId` exactly
matches `--txid`. The chaincode implementation uses Fabric's
`getHistoryForKey()` and returns each committed key version with its
transaction ID and record value. The workflow hashes that historical value,
not `ReadDiploma`'s latest state. A missing entry, delete entry, malformed
record, or mismatched credential fails closed before HCS submission. This
history entry is the available validation evidence for an older transaction;
the existing app only receives Fabric Gateway commit status directly while
submitting a transaction, and it exposes no historical validation-code query.
No chaincode change is needed for the exact record-version lookup.

The workflow stores an outbox journal at `.anchor-state/anchor-journal.json`
by default; set `ANCHOR_JOURNAL_PATH` to choose another local path. It stores
only the opaque credential ID, record digest, anchor payload, Fabric/Hedera
transaction references, and publication state—not the diploma record. Keep
the journal private and backed up with the application state. A journal entry
is written before publishing and keyed by Fabric transaction ID. Re-running a
published transaction retrieves and checks the same HCS sequence instead of
publishing again. Concurrent runs sharing this journal path are serialized by
a lock file; separate hosts need a shared transactional journal to get the
same duplicate protection.

On a retry after an ambiguous submit, the command queries Hedera for the
persisted HCS transaction receipt. A confirmed successful receipt is followed
by Mirror Node retrieval and payload comparison. A confirmed failed receipt
permits a safe retry. If Hedera cannot yet confirm the outcome, the command
returns `OUTCOME_UNKNOWN`, preserves the pending entry and does not submit a
second message. Retry the same command later; it will reconcile again. If the
process was terminated and left a `.lock` file, first reconcile the recorded
Hedera transaction and HCS topic, then remove that specific stale lock file
before retrying. Never remove a lock while another anchor command is running.

The result contains the Fabric transaction ID, credential ID, SHA-256 digest,
topic ID, Hedera transaction ID, consensus timestamp when indexed, and a
`fabricTransactionStatus` with its history evidence and a `publicationResult`
status. `PUBLISHED` means the receipt and corresponding Mirror Node message
were confirmed and the message matched the expected anchor. Other statuses
are pending/unknown and return a non-zero CLI exit code. Fabric commit and HCS
publication are separate ledger transactions; there is no cross-ledger
atomicity.

## Verify Fabric records against HCS anchors

Configure `HCS_TOPIC_ID`, `FABRIC_CHANNEL`, and `FABRIC_CHAINCODE`, then run
either:

```powershell
npm start -- verify --txid <64-character-Fabric-transaction-ID>
npm start -- verify --id <opaque-credId>
```

Verification is read-only and requires the configured Fabric Gateway identity,
but no Hedera operator key: it reads public topic messages through the Testnet
Mirror Node. It scans the topic's paginated message history, selecting anchors
for the configured channel and chaincode. A transaction-ID query checks every
matching anchor; a credential-ID query checks all matching anchors, including
older versions and later status changes. For each anchor, it uses the anchor's
Fabric transaction ID to retrieve that exact `GetDiplomaHistory` value and
hashes it using the documented canonical format. It never substitutes the
latest `ReadDiploma` state. Topic scans are bounded at 10,000 pages; exceeding
that limit returns `ERROR` rather than claiming no anchor exists.

Results include per-anchor transaction and sequence references, anchored and
calculated digests, timestamps, and diagnostics, but never the diploma record
or student hash. Statuses are `VERIFIED` (all matched anchors match),
`MISMATCH` (at least one digest differs), `NOT_FOUND` (no matching anchor),
`INCOMPLETE` (an anchor exists but its record or anchor data is unusable), and
`ERROR` (configuration, network, or unexpected failure). If multiple anchors
exist, each is reported and verified independently.

`VERIFIED` establishes record integrity only. It does not prove who presented
the record, the presenter's identity, whether the diploma is currently valid,
or whether its current Fabric status is `ISSUED`. A prior `ISSUED` snapshot can
verify successfully even if the diploma was subsequently revoked.

## Synchronize a Fabric revocation to an HTS NFT wipe

Run this command only after an Org1 transaction has committed a `REVOKED`
version for the credential:

```powershell
npm start -- sync-revocation --txid <64-character-Fabric-transaction-ID> --id <DIPLOMA-###>
```

The service queries the exact `GetDiplomaHistory` entry identified by both
Fabric transaction ID and credential ID. It requires a complete, valid diploma
record with `status: "REVOKED"` and a non-null `revokedAt`; it never acts on a
request alone or on the latest record instead of that historical version.
The existing `UpdateDiplomaStatus` chaincode operation authorizes only Org1.
Fabric history does not expose a historical validation-code field through the
current chaincode interface. The matching history version is the available
evidence that the state write was committed and validated; direct commit-status
information is only available to the client that originally submitted a write.

The Hedera mapping is derived from the existing `mintDiploma()` behavior: the
minted NFT metadata is the exact UTF-8 synthetic credential ID. The service
scans all pages for the configured `TOKEN_ID` and requires exactly one match,
then re-reads that token/serial and checks its metadata and owner. No integration
mapping file or fabricated serial is used. Zero matches, duplicate metadata,
changed identity, an unexpected token type/treasury, or missing freeze/wipe
keys fails closed. A wipe uses the configured operator, so Hedera itself checks
that its signature satisfies the token's actual wipe key. The integration
does not weaken token keys or modify the existing Hedera application.

Before submitting, the service requires the NFT owner's token relationship to
be `FROZEN`. It submits the same three-step atomic batch used by the existing
phase-3 experiment: unfreeze that owner, wipe only the resolved serial, then
refreeze the owner. Serial 1 is always protected. The collection scan also
derives and protects the exact serial whose metadata is `DIPLOMA-001`; if that
mapping is ambiguous, all wipes fail closed. Set `DIPLOMA_001_SERIAL` in the
integration environment as an additional guard if the existing demo's
protected serial is known. The batch is rejected locally if the serial is
unsafe or the owner is not already frozen. The token's freeze and wipe keys
still govern transaction execution.

The default persistent operation journal is
`.revocation-state/revocation-journal.json`; override it with
`REVOCATION_JOURNAL_PATH`. It is ignored by Git and records only the opaque
credential ID, Fabric transaction reference, resolved token/serial, Hedera
transaction attempts, state and audit events—not the diploma record or student
fields. Use one shared journal for concurrent processes on the same host; the
lock serializes access locally but does not coordinate multiple hosts.

Results include `WIPED`, `ALREADY_WIPED`, `ALREADY_DELETED`,
`RETRYABLE_FAILURE`, `PENDING`, `PENDING_VERIFICATION`, `INCOMPLETE`, or
`ERROR`, along with safe stage/code diagnostics and the audit trail. `WIPED`
requires both a successful Hedera receipt and Mirror Node reporting the exact
NFT as deleted. If the NFT was already deleted without a successful receipt
recorded by this integration, the result is `ALREADY_DELETED`; the service
does not claim that this integration performed the wipe.

### Recovery after Fabric revocation succeeds but Hedera wipe does not

Fabric revocation and Hedera wipe are separate ledger transactions and are not
atomic. A Fabric revocation remains committed if the later NFT wipe fails.
Keep the journal and use the same Fabric transaction ID and credential ID when
retrying:

- For `PENDING` or `PENDING_VERIFICATION`, rerun the same command. The service
  reconciles the recorded Hedera transaction and does not submit another wipe
  while its outcome is unknown or its successful receipt is awaiting Mirror
  Node indexing.
- For `RETRYABLE_FAILURE`, the previous Hedera receipt is definitive failure.
  Rerun the same command to revalidate the token, exact NFT, owner and frozen
  relationship before a new attempt.
- For `INCOMPLETE`, fix the reported configuration/mapping/freeze prerequisite
  without changing token permissions, then rerun. Do not manually unfreeze
  the owner to bypass the precondition.
- For `ALREADY_DELETED`, investigate the NFT's prior history. Do not report a
  successful synchronized wipe without a successful receipt tied to this
  journal entry.

Never delete or edit an uncertain journal entry to force a retry. If a process
crashes and leaves the specific `.lock` file behind, first inspect/reconcile
the recorded Hedera transaction; only remove that specific stale lock file
after confirming no operation is still running.

### Mocked and disposable live testing

Automated tests use mocked Fabric history, Mirror Node responses and Hedera
transactions. No test submits a live wipe. For a live Testnet exercise, use a
fresh disposable credential and NFT (for example `DIPLOMA-903`, not the
protected `DIPLOMA-001` and not the existing shared `DIPLOMA-902`):

1. Confirm the ID is unused in both ledgers, that the Fabric network and
   existing Hedera collection are available, and that the NFT owner is
   associated with the collection. Configure the existing Fabric and Hedera
   applications according to their own READMEs. Make the same authorized
   identities available to the integration process using local configuration;
   do not copy Fabric certificate/key files. From the repository root, create
   and issue a synthetic Fabric diploma:

   ```powershell
   $credId = "DIPLOMA-903"
   $hash = "a" * 64
   Set-Location .\fabric\application
   npm start -- create --org org1 --id $credId --student-hash $hash --degree "Integration Revocation Test" --year 2027 --document-hash $hash
   npm start -- issue --id $credId
   ```

   If `DIPLOMA-903` already exists, choose another unused `DIPLOMA-###` ID.
   From the repository root, mint and deliver the same ID using the existing
   Hedera application, then confirm its metadata, owner and frozen state:

   ```powershell
   Set-Location ..\..\hedera
   npm.cmd start -- mint $credId
   npm.cmd start -- deliver $credId
   npm.cmd start -- inspect $credId
   ```

   Delivery uses the existing application workflow and leaves the holder
   frozen. Do not manually unfreeze the holder to bypass the integration
   precondition.
2. Revoke the diploma with the existing Fabric Org1 application:

   ```powershell
   Set-Location ..\fabric\application
   npm start -- status --id $credId --value REVOKED --org org1
   ```

   The existing Fabric CLI does not return a transaction ID from this write.
   Query its history and copy the `transactionId` from the entry whose value
   has `status: "REVOKED"`:

   ```powershell
   npm start -- history --id $credId
   ```

   Then return to `integration/`, where `TOKEN_ID`, `OPERATOR_ID` and
   `OPERATOR_KEY` must be configured locally. Confirm the disposable NFT's
   serial is greater than 1 and is not the protected serial.
3. Run the command with that exact Fabric transaction ID:

   ```powershell
   Set-Location ..\..\integration
   npm start -- sync-revocation --txid <Fabric-transaction-ID-from-history> --id $credId
   ```

   Require `WIPED`, a Hedera transaction ID, a successful audit event and
   Mirror Node `deleted: true`. If the command reports pending or any other
   result, follow the recovery steps above; do not blindly submit a second
   wipe. Only use a disposable Testnet credential/NFT for this destructive
   operation.

## Security limitations

- HCS messages are public and should be treated as permanent. The credential ID
  must be synthetic and non-identifying; a digest can still be linkable and is
  not encryption.
- A matching digest establishes integrity of the specific record snapshot
  only. It does not prove presenter identity, issuer identity outside the
  Fabric trust model, diploma validity today, or that the current status is
  `ISSUED`.
- HCS submit permission depends on the configured topic's submit key. HTS wipe
  and freeze permission depend on the existing token keys and operator
  signature; the integration does not override or weaken those keys.
- Fabric and Hedera actions are not atomic. A Fabric revocation can commit even
  if the later Hedera wipe fails.
- Local JSON journals are not a shared multi-host transaction database. Keep
  them private, backed up and on a filesystem that supports the lock/rename
  behavior the application relies on.
- The integration's Fabric identity is loaded from the existing local
  test-network setup; verification and update authorization remain subject to
  Fabric MSP/chaincode policy.

## Known limitations and future improvements

- Live end-to-end tests against a running Fabric network and Hedera Testnet are
  separate from the mocked unit suite. Do not treat a passing mock suite as a
  live deployment check.
- The current CLI is manually invoked; there is no Fabric block/event listener
  that automatically discovers and processes new commits.
- Historical Fabric validation codes are not exposed by the current chaincode
  history response. The bridge uses the exact matching `GetDiplomaHistory`
  version as its committed-write evidence.
- The JSON journals serialize operations only for processes sharing the same
  local path. A production deployment should use a durable shared store with
  leases/idempotency constraints and operational monitoring.
- NFT resolution scans the configured collection and requires unique exact
  metadata. A future version could maintain a separately governed,
  independently verified credential-to-token/serial registry.
- Mirror Node indexing is eventually consistent; receipt success and final
  Mirror Node visibility can occur at different times and require retries.
- Production deployment still needs a reviewed key-management model, privacy
  assessment, alerting/retention policy, and live recovery exercises using
  disposable credentials.

## Deterministic diploma record hash

Use `canonicalizeDiplomaRecord(record)` from `src/utils/canonicalize.js` and
`hashDiplomaRecord(record)` from `src/utils/hash.js`. The canonical JSON object
uses this exact property order:

```text
credId, studentIdHash, degree, year, docHash, status,
createdAt, issuedAt, revokedAt
```

Canonical bytes are UTF-8 encoding of compact JavaScript `JSON.stringify`
output for those properties in that order, with no added whitespace. Property
insertion order in the input does not matter. The schema requires exactly these
nine own properties: missing, `undefined`, or extra properties are rejected.
Strings are preserved exactly (no trimming, case conversion, or Unicode
normalization); `year` is an integer JSON number. `createdAt` must be a valid
`YYYY-MM-DDTHH:mm:ss.sssZ` UTC timestamp. `issuedAt` and `revokedAt` use that
same exact timestamp form or the JSON literal `null`. Null is never replaced
with an empty string. Identifier/hash formats and lifecycle status are checked
against the Fabric record schema.

The digest is SHA-256 over those UTF-8 bytes, returned as 64 lowercase
hexadecimal characters. Verifiers must preserve the field values and use the
same order, compact JSON string escaping, null representation, timestamp
format, and number representation before hashing.

## Test against the local Fabric network

1. Start or confirm the existing test network, channel `mychannel`, and
   chaincode `diploma` using the instructions in [the Fabric README](../fabric/README.md).
   Do not run `network.sh down` if you need to retain existing records.
2. From this directory, install dependencies and configure `.env`:

   ```powershell
   npm ci
   if (-not (Test-Path .env)) { Copy-Item .env.example .env }
   ```

   Keep `FABRIC_ORG=org1`; leave `FABRIC_TEST_NETWORK` blank to use the
   repository's default `fabric-setup\fabric-samples\test-network` location,
   or set it to your actual test-network path. The connector reads the
   certificate, private key, and TLS CA files from that network; it does not
   copy them into `integration/`.
3. Test a read of an existing diploma:

   ```powershell
   npm start -- fabric-read DIPLOMA-EXISTING-ID
   ```

   This is read-only. Expect the record and `"transactionId": null`.
4. To test a committed transaction, create a **new disposable DRAFT** through
   the existing Fabric application, then issue it through this connector. From
   the repository root in PowerShell:

   ```powershell
   $credId = "CONNECTOR-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
   $hash = "a" * 64
   Set-Location .\fabric\application
   if (-not (Test-Path .env)) { Copy-Item .env.example .env }
   npm start -- create --org org1 --id $credId --student-hash $hash --degree "Connector Test" --year 2027 --document-hash $hash
   Set-Location ..\..\integration
   npm start -- fabric-anchor-issue $credId
   npm start -- fabric-read $credId
   ```

   Confirm the command reports the Fabric transaction as committed and a
   successful Hedera receipt with a topic sequence number. Then retrieve that
   sequence using `npm start -- hcs-get <sequenceNumber>` and check its
   `consensusTimestamp` and payload. The final Fabric read should have status
   `ISSUED` and `transactionId: null`. For this combined command, configure
   Hedera Testnet operator credentials and an existing writable `HCS_TOPIC_ID`
   first. Use a fresh DRAFT; issuing a credential is a ledger write.
5. Verify the new anchor and all anchors for the credential:

   ```powershell
   npm start -- verify --txid <fabricTxId-from-anchor-output>
   npm start -- verify --id $credId
   ```
