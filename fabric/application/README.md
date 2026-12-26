# University Diploma Application

Node.js client application for managing university diploma
credentials using Hyperledger Fabric Gateway.

## Requirements

- Node.js 20+
- Running Hyperledger Fabric test-network
- Deployed diploma chaincode
- Fabric Gateway SDK
- Generated Org1 and Org2 test-network identities

## Installation

npm install

cp .env.example .env

## Commands

### Create a diploma

npm start -- create \
  --id DIPLOMA-002 \
  --student-hash <SHA256_HASH> \
  --degree "Software Engineering" \
  --year 2026 \
  --file diploma.pdf

### Issue a diploma

npm start -- issue --id DIPLOMA-002

### Verify a diploma

npm start -- verify --id DIPLOMA-002

### Verify a PDF

npm start -- verify \
  --id DIPLOMA-002 \
  --file diploma.pdf

### Suspend a diploma

npm start -- status \
  --id DIPLOMA-002 \
  --value SUSPENDED

### Reinstate a diploma

npm start -- status \
  --id DIPLOMA-002 \
  --value ISSUED

### Revoke a diploma

npm start -- status \
  --id DIPLOMA-002 \
  --value REVOKED

### Retrieve transaction history

npm start -- history --id DIPLOMA-002

### Calculate a document hash

npm start -- hash --file diploma.pdf

## Organizations

Org1MSP: University
Org2MSP: Ministry

Org1 is the default identity.

Use --org org2 for Ministry read operations.

The smart contract remains responsible for authorization.
The application also checks organization permissions to
provide earlier and clearer error messages.

## Security

This application uses the test-network Admin identities
for educational development only.

Do not use administrator private keys in production.

Use dedicated identities and secure key management
for a real deployment.