import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getCommittedDiplomaTransaction } from '../src/fabric/fabricDiplomaService.js';
import { anchorFabricTransaction } from '../src/services/anchoringWorkflow.js';
import { withAnchorJournal } from '../src/services/anchorJournal.js';
import { hashDiplomaRecord } from '../src/utils/hash.js';

const credId = 'DIPLOMA-001';
const fabricTxId = 'a'.repeat(64);
const hederaTxId = '0.0.1234@1700000000.000000001';
const topicId = '0.0.5678';
const record = {
    credId,
    studentIdHash: 'b'.repeat(64),
    degree: 'Software Engineering',
    year: 2026,
    docHash: 'c'.repeat(64),
    status: 'ISSUED',
    createdAt: '2026-06-01T10:00:00.000Z',
    issuedAt: '2026-06-01T10:05:00.000Z',
    revokedAt: null
};
const message = {
    version: 1,
    fabricChannel: 'mychannel',
    fabricChaincode: 'diploma',
    fabricTxId,
    credId,
    recordHash: hashDiplomaRecord(record),
    hashAlgorithm: 'SHA-256',
    recordSchemaVersion: 1
};
const env = {
    HEDERA_NETWORK: 'testnet',
    HCS_TOPIC_ID: topicId
};
const temporaryDirectories = [];

async function createJournalPath() {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'diploma-anchor-'));
    temporaryDirectories.push(directory);
    return path.join(directory, 'journal.json');
}

function historyLookup(overrides = {}) {
    return async (_contract, requestedCredId, requestedTxId) => ({
        transactionId: requestedTxId,
        credId: requestedCredId,
        record,
        ...overrides
    });
}

function mirrorLookup(overrides = {}) {
    return async (requestedTopicId, sequenceNumber) => ({
        topicId: requestedTopicId,
        sequenceNumber: String(sequenceNumber),
        consensusTimestamp: '1700000000.000000002',
        message,
        ...overrides
    });
}

async function runWorkflow({
    journalPath,
    publishAnchor,
    queryReceipt,
    getMessage = mirrorLookup(),
    getCommittedTransaction = historyLookup(),
    contract = {},
    hederaClient = {},
    createHederaClientImpl
}) {
    return anchorFabricTransaction({
        contract,
        hederaClient,
        transactionId: fabricTxId,
        credId,
        env,
        journalPath,
        publishAnchor,
        queryReceipt,
        getMessage,
        getCommittedTransaction,
        createHederaClientImpl,
        now: () => '2027-01-01T00:00:00.000Z'
    });
}

afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(directory =>
        rm(directory, { recursive: true, force: true })
    ));
});

test('anchors the exact committed history version and returns the confirmed HCS reference', async () => {
    const journalPath = await createJournalPath();
    let publishCount = 0;
    let capturedMessage;
    const result = await runWorkflow({
        journalPath,
        publishAnchor: async (_client, fabricResult, options) => {
            publishCount += 1;
            assert.equal(fabricResult.transactionId, fabricTxId);
            assert.equal(fabricResult.record, record);
            assert.equal(fabricResult.anchorEligible, true);
            await options.onTransactionPrepared(hederaTxId);
            return {
                fabricTxId,
                topicId,
                hederaTransactionId: hederaTxId,
                sequenceNumber: '7',
                status: 'SUCCESS'
            };
        },
        getMessage: async (_topic, _sequence, options) => {
            assert.equal(options.env, env);
            capturedMessage = message;
            return {
                topicId,
                sequenceNumber: '7',
                consensusTimestamp: '1700000000.000000002',
                message: capturedMessage
            };
        }
    });

    assert.equal(result.fabricTransactionId, fabricTxId);
    assert.equal(result.diplomaCredentialId, credId);
    assert.deepEqual(result.fabricTransactionStatus, {
        status: 'COMMITTED_VALID',
        evidence: 'GetDiplomaHistory'
    });
    assert.equal(result.sha256Digest, message.recordHash);
    assert.equal(result.hederaTopicId, topicId);
    assert.equal(result.hederaTransactionId, hederaTxId);
    assert.equal(result.consensusTimestamp, '1700000000.000000002');
    assert.deepEqual(result.publicationResult, {
        status: 'PUBLISHED',
        sequenceNumber: '7'
    });
    assert.equal(publishCount, 1);

    const journal = JSON.parse(await readFile(journalPath, 'utf8'));
    assert.equal(journal.anchors[fabricTxId].status, 'published');
    assert.equal(journal.anchors[fabricTxId].recordHash, message.recordHash);
    assert.equal('record' in journal.anchors[fabricTxId], false);
});

test('anchors the matching history version rather than the latest diploma state', async () => {
    const journalPath = await createJournalPath();
    const latestRecord = {
        ...record,
        status: 'REVOKED',
        revokedAt: '2026-07-01T10:00:00.000Z'
    };
    let publishedRecord;
    const contract = {
        async evaluateTransaction(name, requestedCredId) {
            assert.equal(name, 'GetDiplomaHistory');
            assert.equal(requestedCredId, credId);
            return Buffer.from(JSON.stringify([
                { transactionId: fabricTxId, value: record, isDelete: false },
                { transactionId: 'f'.repeat(64), value: latestRecord, isDelete: false }
            ]));
        }
    };

    const result = await runWorkflow({
        journalPath,
        contract,
        getCommittedTransaction: getCommittedDiplomaTransaction,
        publishAnchor: async (_client, fabricResult, options) => {
            publishedRecord = fabricResult.record;
            await options.onTransactionPrepared(hederaTxId);
            return {
                fabricTxId,
                topicId,
                hederaTransactionId: hederaTxId,
                sequenceNumber: '11'
            };
        },
        getMessage: async () => ({
            topicId,
            sequenceNumber: '11',
            consensusTimestamp: '1700000000.000000011',
            message
        })
    });

    assert.equal(publishedRecord.status, 'ISSUED');
    assert.equal(result.sha256Digest, message.recordHash);
    assert.equal(result.publicationResult.status, 'PUBLISHED');
});

test('a repeat invocation verifies the prior reference instead of publishing twice', async () => {
    const journalPath = await createJournalPath();
    let publishCount = 0;
    const dependencies = {
        journalPath,
        publishAnchor: async (_client, _result, options) => {
            publishCount += 1;
            await options.onTransactionPrepared(hederaTxId);
            return {
                fabricTxId,
                topicId,
                hederaTransactionId: hederaTxId,
                sequenceNumber: '8'
            };
        },
        getMessage: async () => ({
            topicId,
            sequenceNumber: '8',
            consensusTimestamp: '1700000000.000000008',
            message
        })
    };

    const first = await runWorkflow(dependencies);
    const second = await runWorkflow(dependencies);
    assert.equal(first.publicationResult.status, 'PUBLISHED');
    assert.equal(second.publicationResult.status, 'PUBLISHED');
    assert.equal(publishCount, 1);
});

test('does not publish or journal when Fabric history lacks the exact transaction', async () => {
    const journalPath = await createJournalPath();
    let publishCount = 0;

    await assert.rejects(
        runWorkflow({
            journalPath,
            getCommittedTransaction: historyLookup({ transactionId: 'f'.repeat(64) }),
            publishAnchor: async () => {
                publishCount += 1;
            }
        }),
        /exact requested transaction and diploma/
    );
    assert.equal(publishCount, 0);
});

test('persists the anchor before reporting Hedera client configuration failure', async () => {
    const journalPath = await createJournalPath();
    const result = await runWorkflow({
        journalPath,
        hederaClient: null,
        createHederaClientImpl: () => {
            throw new Error('invalid operator credentials');
        },
        publishAnchor: async () => {
            assert.fail('must not publish without a configured client');
        }
    });

    assert.equal(result.publicationResult.status, 'PENDING_RETRY');
    assert.equal(result.publicationResult.retryable, true);
    const journal = JSON.parse(await readFile(journalPath, 'utf8'));
    assert.equal(journal.anchors[fabricTxId].status, 'pending');
    assert.equal(journal.anchors[fabricTxId].recordHash, message.recordHash);
    assert.equal(journal.anchors[fabricTxId].lastError, 'invalid operator credentials');
});

test('journal lock prevents concurrent anchor publishers', async () => {
    const journalPath = await createJournalPath();
    let releaseFirst;
    let signalStarted;
    const started = new Promise(resolve => {
        signalStarted = resolve;
    });
    const gate = new Promise(resolve => {
        releaseFirst = resolve;
    });
    const first = withAnchorJournal(journalPath, async () => {
        signalStarted();
        await gate;
    });

    await started;
    await assert.rejects(
        withAnchorJournal(journalPath, async () => {}),
        /holds the journal lock/
    );
    releaseFirst();
    await first;
});

test('preserves uncertain submissions and resolves the receipt without duplicate publish', async () => {
    const journalPath = await createJournalPath();
    let publishCount = 0;
    let receiptQueryCount = 0;
    const publishAnchor = async (_client, _result, options) => {
        publishCount += 1;
        await options.onTransactionPrepared(hederaTxId);
        const error = new Error('connection lost while submitting');
        error.stage = 'message submission';
        error.hederaTransactionId = hederaTxId;
        throw error;
    };

    const pending = await runWorkflow({
        journalPath,
        publishAnchor
    });
    assert.equal(pending.publicationResult.status, 'OUTCOME_UNKNOWN');
    assert.equal(pending.hederaTransactionId, hederaTxId);

    const recovered = await runWorkflow({
        journalPath,
        publishAnchor,
        queryReceipt: async (_client, transactionId) => {
            receiptQueryCount += 1;
            assert.equal(transactionId, hederaTxId);
            return {
                status: 'SUCCESS',
                successful: true,
                sequenceNumber: '9'
            };
        },
        getMessage: async () => ({
            topicId,
            sequenceNumber: '9',
            consensusTimestamp: '1700000000.000000009',
            message
        })
    });

    assert.equal(recovered.publicationResult.status, 'PUBLISHED');
    assert.equal(recovered.consensusTimestamp, '1700000000.000000009');
    assert.equal(receiptQueryCount, 1);
    assert.equal(publishCount, 1);
});

test('keeps unknown outcomes pending when Hedera cannot confirm the receipt', async () => {
    const journalPath = await createJournalPath();
    let publishCount = 0;
    const publishAnchor = async (_client, _result, options) => {
        publishCount += 1;
        await options.onTransactionPrepared(hederaTxId);
        const error = new Error('submission timeout');
        error.stage = 'message submission';
        error.hederaTransactionId = hederaTxId;
        throw error;
    };

    await runWorkflow({ journalPath, publishAnchor });
    const retry = await runWorkflow({
        journalPath,
        publishAnchor,
        queryReceipt: async () => ({ status: 'UNKNOWN', successful: false })
    });

    assert.equal(retry.publicationResult.status, 'OUTCOME_UNKNOWN');
    assert.equal(retry.publicationResult.retryable, false);
    assert.equal(publishCount, 1);
});

test('retries after the previous publish attempt definitively failed', async () => {
    const journalPath = await createJournalPath();
    let publishCount = 0;
    const publishAnchor = async (_client, _result, options) => {
        publishCount += 1;
        const currentHederaTxId = publishCount === 1
            ? hederaTxId
            : '0.0.1234@1700000001.000000001';
        await options.onTransactionPrepared(currentHederaTxId);
        if (publishCount === 1) {
            const error = new Error('transaction rejected');
            error.stage = 'receipt retrieval';
            error.definitiveFailure = true;
            error.hederaTransactionId = hederaTxId;
            throw error;
        }
        return {
            fabricTxId,
            topicId,
            hederaTransactionId: currentHederaTxId,
            sequenceNumber: '10'
        };
    };
    const first = await runWorkflow({
        journalPath,
        publishAnchor
    });
    const result = await runWorkflow({
        journalPath,
        publishAnchor,
        getMessage: async () => ({
            topicId,
            sequenceNumber: '10',
            consensusTimestamp: '1700000001.000000002',
            message
        })
    });

    assert.equal(first.publicationResult.status, 'PENDING_RETRY');
    assert.equal(first.publicationResult.retryable, true);
    assert.equal(result.publicationResult.status, 'PUBLISHED');
    assert.equal(publishCount, 2);
});

