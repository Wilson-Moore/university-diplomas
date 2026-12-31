# B2 · University diplomas | Four-minute team demo

**One randomly selected person runs the entire demo.** Everyone rehearses both terminals. The other members prepare the machine before the draw, not during the presentation. Use the same prepared laptop or two adjacent laptops with the presenter controlling both.

**Before class:** complete [preparation](#preparation). **At the draw:** start here. Terminal A = Fabric (Ubuntu/WSL). Terminal B = Hedera (PowerShell). Browser = preloaded transaction evidence. Do not open `.env`, recreate accounts, mint, burn or wipe during this script.

| Clock | Show | What earns credit |
|---|---|---|
| 0:00–0:30 | Problem and roles | Clear use case |
| 0:30–1:45 | A: create, issue, verify, history | Live Fabric: 1.5 points |
| 1:45–2:50 | B: live Testnet reads + recorded HTS transaction | Live Hedera: 1.5 points |
| 2:50–3:50 | Browser: two forbidden operations on both ledgers **or** the working link check | Observation or check: 1 point |
| 3:50–4:00 | Conclusion | Stop at four minutes |

## 1 · Introduce the problem — 0:00

**Say:** “A university issues a diploma. An employer needs to verify it, but a graduate must not be able to sell it to someone else. Fabric controls who can change the credential. Hedera records ownership of a unique token and restricts transfers. We use synthetic data, not real student details.”

## 2 · Show Fabric — 0:30

**Terminal A, Bash.** Run each block in the same shell. This creates a fresh demonstration record, not a copy of the existing Hedera NFT. Org1 is the university; Org2 is the verifier.

```bash
ID="DEMO-$(date +%s)"
npm start -- create --org org1 --id "$ID" --student-hash "$(printf 'a%.0s' {1..64})" --degree "Computer Science" --year 2026 --document-hash "$(printf 'b%.0s' {1..64})"
```

Point to **DRAFT**. “The university created a draft. These are synthetic test hashes, not proof of a real PDF.”

```bash
npm start -- issue --org org1 --id "$ID"
npm start -- verify --org org2 --id "$ID"
```

Point to **ISSUED** and **valid: true**. “Issuing updated the status. A different organization can read it. Without a file, this checks status only.”

```bash
npm start -- history --org org2 --id "$ID"
```

Show the draft and issuance entries and one `transactionId`. “The ledger keeps the changes, not only the latest value.” The history order may vary. If time is short, move on after showing the two states.

## 3 · Show Hedera — 1:45

**Terminal B, PowerShell.** This is a live, read-only query for an existing Testnet NFT. It needs the public configuration below, not the university's private key.

```powershell
node src/cli.js inspect DIPLOMA-001
```

Point to **token `0.0.12111353`, serial `1`, owner `0.0.12111908`, freeze `FROZEN`**. “Serial 1 identifies this diploma within the university collection. Student A owns it. Frozen means A cannot transfer UDIP; it does not mean the diploma was revoked.”

```powershell
node src/phase3.js status
```

Point to `C_associated: false` and `C_auto_slots: 0`. The verified final state is supply 1, A's UDIP balance 1, serial 1 owned by A and `FROZEN`. Balance counts all UDIP NFTs held by A; it is not a serial number.

Switch to [the mint](https://hashscan.io/testnet/transaction/0.0.12034361@1798730621.659189567) and [atomic delivery](https://hashscan.io/testnet/transaction/0.0.12034361@1798732973.540202863). Point to the result, fee and consensus time. “Minting created serial 1 in the treasury. The university unfroze A, transferred the NFT and refroze A in one atomic batch. These are previous signed transactions; the ownership read was live.”

## 4 · Show one graded result — 2:50

**Choose the route in rehearsal.** Do not spend time trying both. The assignment still requires the link and both-ledger observations as project work, even though the timed demo shows just one route.

### Route A — Track B observation

Use only after R1 has supplied both actual Fabric errors. Put Fabric evidence and the two Hedera receipts side by side. These are recorded experiments, not transactions to repeat: the treasury test NFT has already been burned.

1. **Non-owner.** Show Fabric's actual rejected non-owner attempt. Open [Student B's rejected transfer](https://hashscan.io/testnet/transaction/0.0.12111910@1798735361.871902108). Point to `SENDER_DOES_NOT_OWN_NFT_SERIAL_NO`. Say: “B was associated and temporarily unfrozen, but did not own serial 2. That isolates the ownership rule.”
2. **Ineligible recipient.** Show Fabric's actual recipient-eligibility rejection. Open [the rejected delivery to C](https://hashscan.io/testnet/transaction/0.0.12034361@1798735443.554899113). Point to `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`. Say: “The university owned the NFT. C had no association and no automatic slots, so receipt was refused.”
3. **Compare:** “Fabric needs a business rule in chaincode. Hedera enforces native token rules.” Do not call a missing Fabric method or local CLI error an on-ledger rejection.

### Route B — Integrity link check

Use only after R3 has prepared the runnable check. R3 must supply the exact command, working directory, committed Fabric transaction ID, matching record snapshot, HCS topic and message sequence. Put the tested command in the integration terminal history before the draw. No link script is present in the reviewed `72c988a` checkout.

1. Show the **same** Fabric transaction ID in the snapshot evidence and the HCS message. Never substitute the fresh `DEMO-...` record unless the link actually published it.
2. Run R3's check on that original snapshot. Show the matching digests. Run the same check on a copy with one field changed, against the **same** message. Show the mismatch.
3. Say: “The digest detects a change to the recorded data. It does not prove that the university's original claim was true, and publishing a message does not wipe a token.”

## 5 · Close — 3:50

“Fabric tells us what the university recorded. Hedera tells us who holds the token and whether it can move. Neither check alone verifies the contents of a presented PDF.” Stop. Do not announce successful automatic revocation without matching receipts.

## Preparation

### R1 — Fabric terminal A, before the timer

Use the Fabric operator's configured WSL machine with Docker Desktop running. The following assumes the repository is in `~/university-diplomas`, as in the team README. On a different machine, R1 opens the actual application directory. Never start over with `network.sh down` on demo day; it can erase the test ledger.

1. Confirm the Fabric test network is running, channel `mychannel`, chaincode `diploma`, with Org1 and Org2 identities. If missing, R1 follows the [team README](../README.md), sections 4–8, before rehearsal.
2. Open Bash and prepare the application once:

```bash
cd ~/university-diplomas/fabric/application
docker ps
test -f .env || cp .env.example .env
npm ci
npm start -- help
```

3. Run section 2 **before class** with a fresh ID to prove both identities and history actually work. `help` alone is not proof. Leave this shell in the application directory. If a write times out, read history for the same ID before retrying. Keep a known-good rehearsal ID handy for read-only recovery.
4. R1 and R3: collect exact chaincode errors for both rejected transfers. At the reviewed commit, the Fabric CLI has no transfer operation. Resolve this before selecting Route A. If neither route is ready, the final demo point is not yet covered.

### R2 — Hedera terminal B, no secrets needed

On any teammate's machine with Node 24, open a **new PowerShell window at the repository root**. This sets public IDs only in this terminal. Do not copy the operator's `.env`. Close this window after the demo. Do not use it for signed commands.

```powershell
Set-Location .\hedera
npm.cmd ci
$env:HEDERA_NETWORK = 'testnet'
$env:TOKEN_ID = '0.0.12111353'
$env:OPERATOR_ID = '0.0.12034361'
$env:STUDENT_A_ID = '0.0.12111908'
$env:STUDENT_B_ID = '0.0.12111910'
$env:STUDENT_C_ID = '0.0.12111911'
$env:DIPLOMA_001_TOKEN = $env:TOKEN_ID
$env:DIPLOMA_001_SERIAL = '1'
node src/cli.js inspect DIPLOMA-001
node src/phase3.js status
```

Keep this window open. The timed section uses `node` directly so no `.env` file is required. If the token no longer exists on Testnet, arrange a replacement deployment and update these IDs before the presentation. Do not improvise a new collection on stage.

### R3 and R4 — evidence and rehearsal

- R3: finish the link and checker, test both snapshots, and coordinate the two forbidden operations with R1. The plain Fabric CLI above does not publish HCS messages. For integrated runs, use the team's tested publisher for each committed write and capture the matching snapshot before the next update.
- R4: open this file in Markdown preview. Preload the [collection](https://hashscan.io/testnet/token/0.0.12111353), mint, delivery, chosen evidence and the [Hedera report](docs/hedera-guide.pdf). Keep local copies of the evidence and a short screencast of the real Testnet flow. The assignment allows **screencast plus HashScan links** if Testnet is down; screenshots or mock tests alone are not the stated substitute.
- Everyone: take a turn running the full four minutes without help. Keep a timer visible. Practise switching windows, not copying keys. If using two machines, the same chosen presenter controls both. If connectivity fails, try the public [serial 1 record](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.12111353/nfts/1) and use the prepared outage fallback if necessary.
- **No repeat wipe.** Serial 1 is the reusable demonstration. Serial 2 was burned and serial 3 was wiped. If asked about revocation, show the [successful batch](https://hashscan.io/testnet/transaction/0.0.12034361@1798744487.868013011) and [deleted serial 3](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.12111353/nfts/3). Say: “The university unfroze A, wiped only serial 3 and refroze A in one batch. Serial 1 survived.” This is HTS evidence, not proof of automatic Fabric synchronization.

## After the timer: individual questions

Each member gets about 75 seconds for two questions. Be ready to explain these eight topics with the demo:

| Topic | Short answer |
|---|---|
| Ledger structure | Fabric links blocks by hashes; Hedera uses a graph of events for consensus. |
| Fabric lifecycle | Peers simulate and endorse, orderers order, peers validate and commit. |
| Hedera lifecycle | Submit to a node, gossip events, use virtual voting to agree on order and time, then read indexed records. |
| Fault model | Raft handles crashes; Byzantine fault tolerance also considers dishonest nodes. |
| Finality | A committed, valid result differs from a request merely sent. Mirror indexing may lag consensus. |
| Identity | Fabric uses organization certificates and MSPs; Hedera uses accounts and signing keys. |
| Integrity | Changing one field changes the digest. Hashing isn't encryption; predictable identifiers require privacy protection. |
| Visibility | Fabric access is restricted; public Testnet metadata contains only a synthetic reference. |

Source: supplied *Fabric + Hedera Mini-Project — Student Guide*, pp. 2–4, 7–8 and 17. Reviewed against `72c988a`. Update the evidence route before evaluation if integration changes.