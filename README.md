# University Diploma Tokenization Project

## Technical Setup, Fabric Implementation, and Team Handover Guide

> **Purpose:** This document records the development environment and
> work completed so far on the Hyperledger Fabric part of the university
> diploma tokenization project. It is intended to help teammates
> reproduce the setup, continue implementation, document their own
> contributions, and help the original developer catch up later.
>
> **Status:** Hyperledger Fabric prototype is running successfully
> through a Node.js application. Hedera and the cross-ledger integration
> are not yet implemented.

------------------------------------------------------------------------

## 1. Project overview

The project explores issuing and verifying university diplomas using two
distributed-ledger technologies:

1.  **Hyperledger Fabric** --- permissioned ledger prototype.
2.  **Hedera** --- NFT and consensus-service prototype.
3.  **Integration layer** --- links Fabric transactions to Hedera using
    a transaction identifier and a SHA-256 hash.

The diploma is represented as a unique credential. The university issues
it; the ministry and employers can verify it. A diploma should not be
transferable to another person. The university can suspend or revoke a
diploma when appropriate.

### Intended organizations

  -----------------------------------------------------------------------
  Organization                        Role
  ----------------------------------- -----------------------------------
  Org1 --- University                 Creates, issues, suspends,
                                      reinstates, and revokes diplomas

  Org2 --- Ministry / employers       Reads and verifies diploma records
  -----------------------------------------------------------------------

### Diploma data model

The current Fabric chaincode stores:

``` json
{
  "credId": "DIPLOMA-001",
  "studentIdHash": "<64-character SHA-256 hex string>",
  "degree": "Computer Science",
  "year": 2026,
  "docHash": "<64-character SHA-256 hex string>",
  "status": "ISSUED"
}
```

The implemented record also contains `createdAt`, `issuedAt`, and
`revokedAt`.

### Diploma lifecycle

``` text
DRAFT → ISSUED → SUSPENDED
             ↑       |
             └───────┘

Any non-revoked status → REVOKED
```

A revoked diploma cannot be reinstated or modified.

------------------------------------------------------------------------

## 2. Environment used

The development environment used so far:

  Component                 Version / detail
  ------------------------- -----------------------------------
  Host operating system     Windows 10
  Linux environment         WSL2, Ubuntu 26.04.1 LTS
  WSL kernel                6.18.58.1-microsoft-standard-WSL2
  Git                       2.53.0
  Node.js                   v22.22.1
  npm                       11.21.3
  Docker                    29.10.2
  Docker Compose            v5.8.1
  Hyperledger Fabric        3.1.5
  Fabric Gateway Node SDK   1.13.0
  gRPC Node package         1.14.7

**Important:** Keep the project inside the WSL Linux filesystem (for
example, under `/home/<linux-user>/`) rather than under `/mnt/c/`, to
avoid filesystem performance and permission issues.

The Linux username used in the original setup was `win10`. Other
teammates should replace `win10` in paths with their own WSL username.

------------------------------------------------------------------------

## 3. Project directory structure

The project root is:

``` text
~/university-diplomas/
├── .git/
├── .gitignore
├── fabric-setup/                 # Fabric samples and test network; ignored by Git
│   ├── bin/
│   ├── config/
│   └── fabric-samples/
│       └── test-network/
├── fabric/
│   ├── diploma-chaincode/
│   │   ├── index.js
│   │   ├── package.json
│   │   └── lib/
│   │       └── diplomaContract.js
│   └── application/
│       ├── .env                  # Local configuration; do not commit
│       ├── .env.example
│       ├── .gitignore
│       ├── package.json
│       ├── package-lock.json
│       ├── README.md
│       └── src/
│           ├── config.js
│           ├── connect.js
│           ├── diplomaService.js
│           └── cli.js
├── hedera/                       # To be implemented
├── integration/                  # To be implemented
└── documentation/
```

The Fabric samples installation is kept under `fabric-setup/`. It is not
the project's custom chaincode or application.

------------------------------------------------------------------------

## 4. Initial environment setup

### 4.1 Install and check WSL2 / Ubuntu

Install WSL2 and an Ubuntu distribution on Windows. Open Ubuntu and
check:

``` bash
uname -a
lsb_release -a
```

### 4.2 Install / check required tools

Check the installed versions:

``` bash
git --version
node --version
npm --version
docker --version
docker compose version
```

Docker Desktop must be installed on Windows, configured to use the WSL2
backend, and running before Fabric containers can start.

Check Docker from Ubuntu:

``` bash
docker ps
```

If this reports a Docker daemon connection error, start Docker Desktop
and check its WSL integration settings.

### 4.3 Install Hyperledger Fabric binaries, images, and samples

The Fabric installation script was run from the project setup directory:

``` bash
mkdir -p ~/university-diplomas
cd ~/university-diplomas

curl -sSLO https://raw.githubusercontent.com/hyperledger/fabric/main/scripts/install-fabric.sh
chmod +x install-fabric.sh

./install-fabric.sh --fabric-version 3.1.5 docker binary samples
```

This installed the Fabric binaries, Docker images, and sample
repositories. The samples were placed under `fabric-samples/`.

In this project, the setup directory was organized as `fabric-setup/`,
so the resulting test-network path is:

``` text
~/university-diplomas/fabric-setup/fabric-samples/test-network
```

If reproducing from scratch, keep the install location and the paths in
this document consistent. The custom chaincode is in
`~/university-diplomas/fabric/diploma-chaincode`, not inside the sample
repository.

------------------------------------------------------------------------

## 5. Start and stop the Fabric test network

### 5.1 Start the network

Open Ubuntu and ensure Docker Desktop is running. Then:

``` bash
cd ~/university-diplomas/fabric-setup/fabric-samples/test-network
./network.sh up createChannel -ca
```

This starts a local Fabric test network with certificate authorities and
creates the channel `mychannel`.

The network includes two peer organizations and an orderer. Typical peer
endpoints are:

  Peer        Endpoint
  ----------- ------------------
  Org1 peer   `localhost:7051`
  Org2 peer   `localhost:9051`

Check running containers:

``` bash
docker ps
```

### 5.2 Stop the network

To stop the local test network:

``` bash
cd ~/university-diplomas/fabric-setup/fabric-samples/test-network
./network.sh down
```

Then check:

``` bash
docker ps
```

The Fabric containers should no longer be running.

**Data warning:** The test-network `down` command cleans up the local
network's Docker resources and ledger data. Do not assume that diploma
records will still exist after taking the network down. The source code
remains in the project directory, but ledger records may need to be
recreated. If preserving ledger state is important, arrange and test a
separate ledger backup procedure before using `down`.

To shut down the WSL virtual machine after stopping the network, run
this in Windows PowerShell:

``` powershell
wsl --shutdown
```

This is optional. Closing the Ubuntu terminal is also fine.

------------------------------------------------------------------------

## 6. Fabric chaincode implementation

### 6.1 Location

``` text
~/university-diplomas/fabric/diploma-chaincode/
```

### 6.2 Files

`index.js` exports the contract:

``` javascript
'use strict';

const DiplomaContract = require('./lib/diplomaContract');

module.exports.DiplomaContract = DiplomaContract;
module.exports.contracts = [DiplomaContract];
```

The main contract is:

``` text
lib/diplomaContract.js
```

It uses `fabric-contract-api`, deterministic JSON serialization, and the
Fabric ledger API.

### 6.3 Implemented operations

  -----------------------------------------------------------------------
  Operation               Purpose                 Access
  ----------------------- ----------------------- -----------------------
  `CreateDraft`           Create a new diploma    Org1 only
                          with `DRAFT` status     

  `IssueDiploma`          Change a draft to       Org1 only
                          `ISSUED`                

  `ReadDiploma`           Read a diploma          Org1 and Org2

  `UpdateDiplomaStatus`   Suspend, reinstate, or  Org1 only
                          revoke a diploma        

  `GetDiplomaHistory`     Read the ledger history Org1 and Org2
                          for a diploma           
  -----------------------------------------------------------------------

The chaincode also checks diploma IDs, graduation years, required
fields, SHA-256 hash format, duplicate records, and valid lifecycle
transitions.

### 6.4 Chaincode access-control helpers

-   `requireUniversity(ctx)` permits only `Org1MSP`.
-   `requireAuthorizedReader(ctx)` permits `Org1MSP` and `Org2MSP`.

These are organization/MSP-level checks. They do not yet distinguish
individual university staff roles.

### 6.5 Unit tests

The chaincode unit tests were run with:

``` bash
cd ~/university-diplomas/fabric/diploma-chaincode
npm test
```

Result at the time of writing:

``` text
8 passing
```

Tests covered draft creation, rejection of creation by Org2, duplicate
IDs, issuance, Org2 reading, invalid status transitions,
suspension/reinstatement, and prevention of reinstating revoked
diplomas.

------------------------------------------------------------------------

## 7. Deploy the chaincode

Start the test network first. Then:

``` bash
cd ~/university-diplomas/fabric-setup/fabric-samples/test-network

./network.sh deployCC \
  -ccn diploma \
  -ccp ../../../fabric/diploma-chaincode \
  -ccl javascript
```

The deployed chaincode name is:

``` text
diploma
```

The channel is:

``` text
mychannel
```

The deployment completed successfully with definition version `1.0`,
sequence `1`, and approvals from Org1 and Org2.

### Endorsement note

An early direct CLI transaction using only the Org1 peer failed with
`ENDORSEMENT_POLICY_FAILURE`. Repeating the transaction with both Org1
and Org2 peer endorsements succeeded.

The Node.js Fabric Gateway application subsequently submitted a create
transaction successfully through Gateway discovery. If endorsement
errors arise again, inspect the committed chaincode definition and
endorsement policy rather than assuming the policy:

``` bash
peer lifecycle chaincode querycommitted \
  --channelID mychannel \
  --name diploma \
  --output json
```

------------------------------------------------------------------------

## 8. Node.js Fabric application

### 8.1 Purpose

The application avoids repeatedly typing long Fabric CLI commands. It
connects to Fabric using the Gateway SDK and provides a small
command-line interface for diploma operations.

Location:

``` text
~/university-diplomas/fabric/application
```

### 8.2 Dependencies

The application uses:

-   `@hyperledger/fabric-gateway` version `1.13.0`
-   `@grpc/grpc-js` version `1.14.7`

Install dependencies after cloning or checking out the project:

``` bash
cd ~/university-diplomas/fabric/application
npm install
```

### 8.3 Environment configuration

`.env.example`:

``` dotenv
FABRIC_CHANNEL=mychannel
FABRIC_CHAINCODE=diploma
FABRIC_ORG=org1
# FABRIC_TEST_NETWORK=/home/<linux-user>/university-diplomas/fabric-setup/fabric-samples/test-network
```

A local `.env` file is used by the application. It is ignored by Git. If
it does not exist, create it from the example:

``` bash
cp .env.example .env
```

If the Fabric test-network directory is not at the default path, set
`FABRIC_TEST_NETWORK` in `.env` to the correct absolute path.

Do not commit `.env`, private keys, certificates containing private
material, or credentials to a shared repository.

### 8.4 Application source files

  -----------------------------------------------------------------------
  File                                Responsibility
  ----------------------------------- -----------------------------------
  `src/config.js`                     Resolves organization, peer
                                      endpoint, MSP and certificate paths

  `src/connect.js`                    Creates gRPC connection and Fabric
                                      Gateway connection

  `src/diplomaService.js`             Implements application-level
                                      functions for diploma operations
                                      and file hashing

  `src/cli.js`                        Parses command-line options,
                                      invokes services, and prints
                                      results
  -----------------------------------------------------------------------

The application uses the local test-network Admin identities for
development. This is a demonstration setup, not a production
identity-management design.

### 8.5 Check the application

Run syntax checks:

``` bash
node --check src/config.js
node --check src/connect.js
node --check src/diplomaService.js
node --check src/cli.js
```

Display help:

``` bash
npm start -- help
```

------------------------------------------------------------------------

## 9. Application commands

Run these from:

``` bash
cd ~/university-diplomas/fabric/application
```

### Create a diploma draft

``` bash
npm start -- create \
  --id DIPLOMA-002 \
  --student-hash <64-character-hex-hash> \
  --degree "Software Engineering" \
  --year 2026 \
  --document-hash <64-character-hex-hash>
```

Alternatively, use `--file path/to/diploma.pdf` instead of
`--document-hash`. The application calculates the file's SHA-256 hash
and stores the hash in the ledger; it does not upload the PDF to Fabric.

Use synthetic test values in demonstrations. Do not put real student
identifiers or personal data in public test ledgers.

### Issue a diploma

``` bash
npm start -- issue --id DIPLOMA-002
```

### Verify a diploma's ledger status

``` bash
npm start -- verify --id DIPLOMA-002
```

Select the Ministry identity:

``` bash
npm start -- verify --id DIPLOMA-002 --org org2
```

### Verify a diploma and check a PDF file hash

``` bash
npm start -- verify --id DIPLOMA-002 --file path/to/diploma.pdf
```

The PDF must be the exact file whose hash was stored at creation. A
mismatch means the supplied file does not match the stored document
hash.

Without `--file`, the command checks the ledger record and status only.
It does not check the document's integrity.

### Change status

Suspend:

``` bash
npm start -- status --id DIPLOMA-002 --value SUSPENDED
```

Reinstate:

``` bash
npm start -- status --id DIPLOMA-002 --value ISSUED
```

Revoke:

``` bash
npm start -- status --id DIPLOMA-002 --value REVOKED
```

Only Org1 should perform these operations.

### Read transaction history

``` bash
npm start -- history --id DIPLOMA-002
```

### Calculate a file hash

``` bash
npm start -- hash --file path/to/diploma.pdf
```

### Select the organization

The application defaults to Org1. Use:

``` bash
--org org1
```

or:

``` bash
--org org2
```

For example:

``` bash
npm start -- verify --id DIPLOMA-001 --org org2
```

------------------------------------------------------------------------

## 10. Work completed and tested

The following actions were completed successfully through the Node.js
application and the local Fabric network.

  Test                                    Result
  --------------------------------------- --------
  Connect to Fabric as Org1               Passed
  Read and verify `DIPLOMA-001` as Org1   Passed
  Read and verify `DIPLOMA-001` as Org2   Passed
  Create `DIPLOMA-002` as Org1            Passed
  Issue `DIPLOMA-002`                     Passed
  Suspend `DIPLOMA-002`                   Passed
  Verify suspended diploma is invalid     Passed
  Reinstate `DIPLOMA-002`                 Passed

### Test records used

These are synthetic demonstration values, not real student records.

  Field               `DIPLOMA-001`       `DIPLOMA-002`
  ------------------- ------------------- ------------------------------
  Degree              Computer Science    Software Engineering
  Year                2026                2026
  Student hash        64 `a` characters   64 `a` characters
  Document hash       64 `b` characters   64 `b` characters
  Last known status   ISSUED              ISSUED (after reinstatement)

The `DIPLOMA-001` record was created and issued directly using Fabric
CLI before the Node.js application was completed. `DIPLOMA-002` was
created and its lifecycle operations were performed using the
application.

**Ledger persistence:** The above records were present during the
recorded tests. If the network was subsequently stopped with
`./network.sh down`, the records may no longer exist. Re-query them
after restarting the network.

------------------------------------------------------------------------

## 11. Immediate next tasks for the Fabric team

Continue in this order, checking the ledger state before each operation:

-   [ ] Verify `DIPLOMA-002` is currently `ISSUED` after reinstatement.
-   [ ] Verify reinstated `DIPLOMA-002` returns `valid: true`.
-   [ ] Test permanent revocation on a dedicated test diploma.
-   [ ] Verify a revoked diploma returns `valid: false`.
-   [ ] Confirm a revoked diploma cannot be reinstated.
-   [ ] Retrieve and inspect `GetDiplomaHistory`.
-   [ ] Test PDF integrity verification using a real test PDF.
-   [ ] Test a modified PDF and confirm the hash mismatch is detected.
-   [ ] Test unauthorized operations using an actual Org2 Fabric
    identity, not only an application-side guard.
-   [ ] Record the two required forbidden-operation tests and their
    exact errors.
-   [ ] Review and test non-transferability rules.
-   [ ] Review chaincode and application validation, error handling, and
    tests.

### Important distinction for access-control tests

The CLI application has checks that prevent Org2 from attempting some
commands. That is useful for user experience, but it does not prove the
chaincode itself rejects an unauthorized transaction. For the project
security demonstration, submit the forbidden operation using the Org2
identity and confirm that the chaincode rejects it.

------------------------------------------------------------------------

## 12. Team responsibilities --- fill in as work progresses

Each teammate should complete their own section. Include exact commands,
versions, file paths, test results, and known issues so another teammate
can reproduce the work.

### 12.1 Hyperledger Fabric contribution

**Contributor(s):** `[Name(s)]`

**Dates worked:** `[Start date – end date]`

**Implemented:** - `[Feature / task]` - `[Feature / task]`

**Files created or changed:** - `[Path and short description]`

**Commands / setup required:**

``` bash
# Add reproducible commands here
```

**Tests performed and results:** \| Test \| Expected result \| Actual
result \| Pass / fail \| \|---\|---\|---\|---\| \| `[Test]` \|
`[Expected]` \| `[Actual]` \| `[ ]` \|

**Known issues / unfinished work:** - `[Issue]`

**Next steps for the next teammate:** - `[Task]`

### 12.2 Hedera contribution

**Contributor(s):** `[Name(s)]`

**Dates worked:** `[Start date – end date]`

**Network / environment:** - Network: `[Hedera testnet / other]` - SDK
and version: `[Fill in]` - Language and version: `[Fill in]` - Account /
key setup method (never record private keys): `[Fill in]`

**Implemented:** - \[ \] Create or configure the HTS NFT token. - \[ \]
Configure treasury and required keys. - \[ \] Mint a diploma NFT. - \[
\] Associate test accounts. - \[ \] Test transfer. - \[ \] Test burn. -
\[ \] Read balances / token data through a Mirror Node. - \[ \] Record
unauthorized-operation tests.

**Files created or changed:** - `[Path and short description]`

**Commands / setup required:**

``` bash
# Add reproducible commands here.
# Never paste private keys, seed phrases, or account secrets.
```

**Tests performed and results:** \| Test \| Expected result \| Actual
result \| Pass / fail \| \|---\|---\|---\|---\| \| `[Test]` \|
`[Expected]` \| `[Actual]` \| `[ ]` \|

**Known issues / unfinished work:** - `[Issue]`

**Next steps for the next teammate:** - `[Task]`

### 12.3 Integration contribution

**Contributor(s):** `[Name(s)]`

**Dates worked:** `[Start date – end date]`

**Integration design:** - Fabric transaction ID source: `[Fill in]` -
Canonical record serialization: `[Fill in]` - SHA-256 input and output
format: `[Fill in]` - HCS topic / message design: `[Fill in]` -
Verification procedure: `[Fill in]`

**Implemented:** - \[ \] Capture Fabric transaction ID. - \[ \] Compute
SHA-256 hash of the agreed record representation. - \[ \] Publish
`{fabricTxId, sha256(record)}` to HCS. - \[ \] Read the HCS message. -
\[ \] Recompute the hash. - \[ \] Compare hashes and report the
result. - \[ \] Test altered data and confirm mismatch detection.

**Files created or changed:** - `[Path and short description]`

**Commands / setup required:**

``` bash
# Add reproducible commands here.
```

**Tests performed and results:** \| Test \| Expected result \| Actual
result \| Pass / fail \| \|---\|---\|---\|---\| \| `[Test]` \|
`[Expected]` \| `[Actual]` \| `[ ]` \|

**Known issues / unfinished work:** - `[Issue]`

**Next steps for the next teammate:** - `[Task]`

### 12.4 Documentation and report contribution

**Contributor(s):** `[Name(s)]`

**Sections completed:** - `[Section / figure / table]`

**Evidence collected:** -
`[Screenshot, transaction ID, command output, test log, etc.]`

**Open questions / missing evidence:** - `[Item]`

------------------------------------------------------------------------

## 13. Session handover log --- keep this updated

Add one entry whenever someone works on the project. This is the
quickest way for another teammate to understand what changed since their
last session.

### Session template

#### Session `[number]` --- `[date]`

**Contributor:** `[Name]`

**Starting state:** - `[What was working before the session]`

**Work completed:** - `[What changed]`

**Files changed:** - `[Paths]`

**Commands run:**

``` bash
# Important commands
```

**Test results:** - `[Pass/fail and relevant output]`

**Current state:** - `[What is working now]`

**Outstanding problems:** - `[Problems]`

**Exact next action:** - `[The first thing the next person should do]`

------------------------------------------------------------------------

## 14. Quick start when returning to the project

Use this checklist when resuming work on the same WSL installation.

1.  Start Docker Desktop in Windows.

2.  Open Ubuntu / WSL.

3.  Check Docker:

    ``` bash
    docker ps
    ```

4.  Start the Fabric test network:

    ``` bash
    cd ~/university-diplomas/fabric-setup/fabric-samples/test-network
    ./network.sh up createChannel -ca
    ```

5.  Open the application directory:

    ``` bash
    cd ~/university-diplomas/fabric/application
    ```

6.  Install dependencies if needed:

    ``` bash
    npm install
    ```

7.  Check the CLI:

    ``` bash
    npm start -- help
    ```

8.  Check whether the old test record is present:

    ``` bash
    npm start -- verify --id DIPLOMA-001
    ```

    If the record is missing, redeploy the chaincode if needed and
    recreate the synthetic test records. Do not assume the local ledger
    survived a previous `network.sh down`.

9.  Continue from **Section 11 --- Immediate next tasks for the Fabric
    team**.

### If the project is cloned onto a new computer

A new teammate must also: - Install WSL2 / Ubuntu and Docker Desktop
with WSL integration. - Install compatible Node.js and npm versions. -
Install Fabric binaries, Docker images, and samples, or follow the
team's agreed shared setup procedure. - Set up their own local `.env`. -
Start the network and deploy the chaincode. - Run `npm install` in the
application and chaincode directories as needed. - Never copy another
person's private keys or credentials into Git.

------------------------------------------------------------------------

## 15. Git and backup recommendations

The source code and the ledger are separate:

-   **Git** backs up source code, scripts, tests, and documentation.
-   **Fabric ledger state** is stored by the running local network and
    may be removed when the test network is taken down.
-   **PDF test files** and other off-ledger artifacts need their own
    agreed storage and backup approach.
-   **Credentials and private keys** must not be committed to Git.

Before ending a work session:

``` bash
cd ~/university-diplomas
git status
```

Review changes, then commit the intended project files:

``` bash
git add .
git commit -m "Describe the work completed"
```

The Fabric sample installation is intentionally ignored by the project
Git repository. Check `.gitignore` before committing to ensure that
local configuration, keys, certificates, and `node_modules/` are not
included.

For a shared team repository, push commits to the team's remote
repository according to the agreed branch workflow.

------------------------------------------------------------------------

## 16. Security and implementation notes

These are important limitations to address before presenting the
prototype as production-ready:

1.  The test-network Admin identities are for local development only.
2.  MSP-level checks authorize an organization, not a specific job role
    or individual.
3.  A SHA-256 hash is a fingerprint, not encryption. Hashing a
    predictable student identifier directly may allow guessing attacks;
    use a properly designed salted or keyed derivation if student
    identifiers are involved.
4.  The PDF is not stored in Fabric. Only its hash is stored; the
    application must be given the PDF to compare its hash.
5.  The current `verify` command without a file verifies ledger
    existence and status, not the authenticity of a presented PDF.
6.  The local test network is not a production deployment.
7.  The non-transferability requirement must be enforced and
    demonstrated at the relevant application / token layer. Do not
    assume an NFT is non-transferable merely because the Fabric record
    has no transfer function.
8.  Revocation synchronization between Fabric and Hedera must be
    implemented and tested. The project design requires the Hedera NFT
    to be burned or otherwise invalidated when the corresponding Fabric
    credential is revoked, according to the final agreed design.
9.  The integration hash must use a precisely defined, deterministic
    representation of the record. All participants must agree on which
    fields are hashed and how they are serialized.

------------------------------------------------------------------------

## 17. Current overall project status

  Component                                     Status
  --------------------------------------------- --------------------------
  WSL / Docker development environment          Set up
  Fabric 3.1.5 binaries and samples             Installed
  Fabric test network                           Started and tested
  `mychannel`                                   Created
  Diploma chaincode                             Implemented and deployed
  Chaincode unit tests                          8 passing
  Node.js Fabric Gateway application            Implemented
  Org1 read / verification                      Tested
  Org2 read / verification                      Tested
  Create and issue through application          Tested
  Suspend / reject verification / reinstate     Tested
  Permanent revocation and history tests        Pending
  PDF integrity verification                    Pending
  Required forbidden-operation demonstrations   Pending
  Hedera prototype                              Not started
  Fabric--Hedera integration                    Not started
  Final report and evidence                     In progress

**Last recorded successful operation:** `DIPLOMA-002` was reinstated
from `SUSPENDED` to `ISSUED` using:

``` bash
npm start -- status --id DIPLOMA-002 --value ISSUED
```

**Next recorded action:** Verify that `DIPLOMA-002` is valid again, then
test permanent revocation using a dedicated test diploma.

------------------------------------------------------------------------

*End of handover guide. Update this document as implementation
decisions, commands, versions, and test results change.*
