import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRevocationService } from '../src/revocation/revocationService.js';

const transactionId = 'a'.repeat(64);
const credId = 'DIPLOMA-902';
const tokenId = '0.0.55';
const owner = '0.0.77';
const hederaTransactionId = '0.0.66@1700000000.000000001';
const env = {
    HEDERA_NETWORK: 'testnet',
    OPERATOR_ID: '0.0.66',
    TOKEN_ID: tokenId,
    DIPLOMA_001_SERIAL: '1'
};
const record = {
    credId,
    studentIdHash: 'b'.repeat(64),
    degree: 'Software Engineering',
    year: 2026,
    docHash: 'c'.repeat(64),
    status: 'REVOKED',
    createdAt: '2026-06-01T10:00:00.000Z',
    issuedAt: '2026-06-01T10:05:00.000Z',
    revokedAt: '2027-01-01T00:00:00.000Z'
};
const token = {
    token_id: tokenId,
    type: 'NON_FUNGIBLE_UNIQUE',
    deleted: false,
    treasury_account_id: env.OPERATOR_ID,
    wipe_key: { key: 'unexposed' },
    freeze_key: { key: 'unexposed' }
};
const mappedNft = {
    tokenId,
    serialNumber: '3',
    owner,
    deleted: false,
    metadataMatches: true
};
const frozenRelationship = {
    tokenId,
    accountId: owner,
    freezeStatus: 'FROZEN'
};
const temporaryDirectories = [];

async function createJournalPath() {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'diploma-revocation-'));
    temporaryDirectories.push(directory);
    return path.join(directory, 'revocation.json');
}

afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(directory =>
        rm(directory, { recursive: true, force: true })
    ));
});

function createMocks(overrides = {}) {
    const counters = {
        executeCount: 0,
        closeCount: 0,
        nftDeleted: false
    };
    const options = {
        journalPath: null,
        now: () => '2027-01-02T00:00:00.000Z',
        getCommittedTransaction: async (_contract, requestedId, requestedTxId) => ({
            transactionId: requestedTxId,
            credId: requestedId,
            record
        }),
        getTokenDetailsImpl: async () => token,
        findCredentialNftsImpl: async () => ({
            tokenId,
            credId,
            matches: [{ ...mappedNft, deleted: counters.nftDeleted }],
            protectedMatches: []
        }),
        getCredentialNftImpl: async () => ({
            ...mappedNft,
            deleted: counters.nftDeleted
        }),
        getTokenRelationshipImpl: async () => frozenRelationship,
        createClient: () => ({
            operatorAccountId: { toString: () => env.OPERATOR_ID },
            operatorPublicKey: { toString: () => 'not-a-secret' },
            close() {
                counters.closeCount += 1;
            }
        }),
        buildWipe: async () => ({
            transactionId: { toString: () => hederaTransactionId },
            async freezeWith() {}
        }),
        executeWipe: async () => {},
        getReceipt: async () => ({
            status: 'SUCCESS',
            successful: true
        }),
        setNftDeleted(value) {
            counters.nftDeleted = value;
        }
    };
    const mocks = { ...options, ...overrides };
    const execute = overrides.executeWipe || options.executeWipe;
    mocks.executeWipe = async (...args) => {
        counters.executeCount += 1;
        return execute(...args);
    };
    mocks.executeCount = () => counters.executeCount;
    mocks.closeCount = () => counters.closeCount;
    return mocks;
}

function makeService(mocks) {
    const service = createRevocationService(mocks);
    return service.syncRevocation({
        contract: {},
        transactionId,
        credId,
        env
    });
}

test('verifies Fabric revocation, wipes exact frozen NFT and confirms Mirror Node deletion', async () => {
    const journalPath = await createJournalPath();
    const mocks = createMocks({
        journalPath,
        getCredentialNftImpl: async (_tokenId, _serial, _credId, options) => {
            if (options.afterWipe) mocks.setNftDeleted(true);
            if (mocks.executeCount() > 0) mocks.setNftDeleted(true);
            return { ...mappedNft, deleted: mocks.executeCount() > 0 };
        }
    });

    const result = await makeService(mocks);

    assert.equal(result.status, 'WIPED');
    assert.equal(result.fabric.validated, true);
    assert.equal(result.fabric.recordStatus, 'REVOKED');
    assert.deepEqual(result.nft, {
        tokenId,
        serialNumber: '3',
        owner,
        deleted: true
    });
    assert.equal(result.hederaTransactionId, hederaTransactionId);
    assert.equal(mocks.executeCount(), 1);
    assert.equal(mocks.closeCount(), 1);
    const journal = JSON.parse(await readFile(journalPath, 'utf8'));
    const entry = journal.entries[transactionId];
    assert.equal(entry.state, 'wiped');
    assert.ok(entry.events.some(event => event.code === 'HEDERA_WIPE_VERIFIED'));
    assert.equal(JSON.stringify(entry).includes('studentIdHash'), false);
});

test('does not wipe a transaction that is not an exact committed REVOKED version', async () => {
    const journalPath = await createJournalPath();
    let mirrorLookups = 0;
    const mocks = createMocks({
        journalPath,
        getCommittedTransaction: async () => ({
            transactionId,
            credId,
            record: { ...record, status: 'ISSUED', revokedAt: null }
        }),
        getTokenDetailsImpl: async () => {
            mirrorLookups += 1;
            return token;
        }
    });

    const result = await makeService(mocks);
    assert.equal(result.status, 'INCOMPLETE');
    assert.equal(result.diagnostics[0].code, 'FABRIC_RECORD_NOT_REVOKED');
    assert.equal(mirrorLookups, 0);
    assert.equal(mocks.executeCount(), 0);
});

test('fails closed when credential metadata maps to multiple NFTs', async () => {
    const journalPath = await createJournalPath();
    const mocks = createMocks({
        journalPath,
        findCredentialNftsImpl: async () => ({
            tokenId,
            credId,
            matches: [mappedNft, { ...mappedNft, serialNumber: '4' }],
            protectedMatches: []
        })
    });

    const result = await makeService(mocks);
    assert.equal(result.status, 'INCOMPLETE');
    assert.equal(result.diagnostics[0].code, 'NFT_CREDENTIAL_MAPPING_AMBIGUOUS');
    assert.equal(mocks.executeCount(), 0);
});

test('protects the existing DIPLOMA-001 NFT even when its serial is greater than one', async () => {
    const journalPath = await createJournalPath();
    const protectedCredId = 'DIPLOMA-001';
    const mocks = createMocks({
        journalPath,
        getCommittedTransaction: async () => ({
            transactionId,
            credId: protectedCredId,
            record: { ...record, credId: protectedCredId }
        }),
        findCredentialNftsImpl: async () => ({
            tokenId,
            credId: protectedCredId,
            matches: [{ ...mappedNft, serialNumber: '3' }],
            protectedMatches: [{ ...mappedNft, serialNumber: '3' }]
        })
    });
    const service = createRevocationService(mocks);

    const result = await service.syncRevocation({
        contract: {},
        transactionId,
        credId: protectedCredId,
        env: { ...env, DIPLOMA_001_SERIAL: '' }
    });

    assert.equal(result.status, 'INCOMPLETE');
    assert.equal(result.diagnostics[0].code, 'NFT_SERIAL_PROTECTED_OR_INVALID');
    assert.equal(mocks.executeCount(), 0);
});

test('requires the NFT owner relationship to be frozen before submission', async () => {
    const journalPath = await createJournalPath();
    const mocks = createMocks({
        journalPath,
        getTokenRelationshipImpl: async () => ({
            ...frozenRelationship,
            freezeStatus: 'UNFROZEN'
        })
    });

    const result = await makeService(mocks);
    assert.equal(result.status, 'INCOMPLETE');
    assert.equal(result.diagnostics[0].code, 'NFT_OWNER_NOT_FROZEN');
    assert.equal(mocks.executeCount(), 0);
});

test('rejects a token relationship that does not identify the resolved owner and collection', async () => {
    const journalPath = await createJournalPath();
    const mocks = createMocks({
        journalPath,
        getTokenRelationshipImpl: async () => ({
            ...frozenRelationship,
            accountId: '0.0.88'
        })
    });

    const result = await makeService(mocks);
    assert.equal(result.status, 'INCOMPLETE');
    assert.equal(result.diagnostics[0].code, 'NFT_OWNER_NOT_FROZEN');
    assert.equal(mocks.executeCount(), 0);
});

test('rejects a token without the configured treasury or wipe/freeze authorities', async () => {
    const journalPath = await createJournalPath();
    const mocks = createMocks({
        journalPath,
        getTokenDetailsImpl: async () => ({
            ...token,
            treasury_account_id: '0.0.99',
            wipe_key: null
        })
    });

    const result = await makeService(mocks);
    assert.equal(result.status, 'INCOMPLETE');
    assert.equal(result.diagnostics[0].code, 'TOKEN_CONFIGURATION_UNSAFE');
    assert.equal(mocks.executeCount(), 0);
});

test('records unknown submission outcomes and does not resubmit before receipt reconciliation', async () => {
    const journalPath = await createJournalPath();
    const mocks = createMocks({
        journalPath,
        executeWipe: async () => {
            throw new Error('connection dropped after broadcast');
        },
        getReceipt: async () => ({
            status: 'RECEIPT_NOT_FOUND',
            successful: false
        })
    });
    mocks.getCredentialNftImpl = async () => ({ ...mappedNft, deleted: false });

    const first = await makeService(mocks);
    assert.equal(first.status, 'PENDING');
    assert.equal(first.hederaTransactionId, hederaTransactionId);

    const second = await makeService(mocks);
    assert.equal(second.status, 'PENDING');
    assert.equal(mocks.executeCount(), 1);
    assert.equal(mocks.closeCount(), 2);
});

test('permits a new attempt only after a definitive failure and revalidates the NFT', async () => {
    const journalPath = await createJournalPath();
    let attempt = 0;
    let nftDeleted = false;
    const mocks = createMocks({
        journalPath,
        buildWipe: async () => ({
            transactionId: { toString: () => `${hederaTransactionId}-${attempt + 1}` },
            async freezeWith() {}
        }),
        executeWipe: async () => {
            attempt += 1;
            if (attempt === 2) nftDeleted = true;
        },
        getCredentialNftImpl: async () => ({
            ...mappedNft,
            deleted: nftDeleted
        }),
        getReceipt: async () => attempt === 1
            ? { status: 'INVALID_SIGNATURE', successful: false }
            : { status: 'SUCCESS', successful: true }
    });

    const failed = await makeService(mocks);
    assert.equal(failed.status, 'RETRYABLE_FAILURE');
    const retried = await makeService(mocks);
    assert.equal(retried.status, 'WIPED');
    assert.equal(attempt, 2);
});

test('does not wipe an NFT already deleted without a successful local receipt', async () => {
    const journalPath = await createJournalPath();
    const mocks = createMocks({
        journalPath,
        findCredentialNftsImpl: async () => ({
            tokenId,
            credId,
            matches: [{ ...mappedNft, deleted: true, owner: null }],
            protectedMatches: []
        }),
        getCredentialNftImpl: async () => ({
            ...mappedNft,
            owner: null,
            deleted: true
        })
    });

    const result = await makeService(mocks);
    assert.equal(result.status, 'ALREADY_DELETED');
    assert.equal(result.diagnostics[0].code, 'NFT_ALREADY_DELETED_UNVERIFIED');
    assert.equal(mocks.executeCount(), 0);
});

test('is idempotent after a verified wipe', async () => {
    const journalPath = await createJournalPath();
    let nftDeleted = false;
    const mocks = createMocks({
        journalPath,
        executeWipe: async () => {
            nftDeleted = true;
        },
        getCredentialNftImpl: async () => ({
            ...mappedNft,
            deleted: nftDeleted
        })
    });

    assert.equal((await makeService(mocks)).status, 'WIPED');
    const second = await makeService(mocks);
    assert.equal(second.status, 'ALREADY_WIPED');
    assert.equal(mocks.executeCount(), 1);
});

test('rejects malformed identifiers without creating a journal entry', async () => {
    const journalPath = await createJournalPath();
    const service = createRevocationService({ journalPath });
    const result = await service.syncRevocation({
        transactionId: 'not-a-transaction-id',
        credId,
        env
    });
    assert.equal(result.status, 'ERROR');
    assert.equal(result.diagnostics[0].code, 'INVALID_FABRIC_TRANSACTION_ID');
});
