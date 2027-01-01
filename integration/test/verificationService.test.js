import test from 'node:test';
import assert from 'node:assert/strict';
import { hashDiplomaRecord } from '../src/utils/hash.js';
import { getCommittedDiplomaTransaction } from '../src/fabric/fabricDiplomaService.js';
import { createVerificationService } from '../src/services/verificationService.js';

const transactionId = 'a'.repeat(64);
const credId = 'DIPLOMA-001';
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
const env = {
    HEDERA_NETWORK: 'testnet',
    HCS_TOPIC_ID: topicId
};

function makeAnchor(overrides = {}) {
    const { message: messageOverrides = {}, ...anchorOverrides } = overrides;
    const message = {
        version: 1,
        fabricChannel: 'mychannel',
        fabricChaincode: 'diploma',
        fabricTxId: transactionId,
        credId,
        recordHash: hashDiplomaRecord(record),
        hashAlgorithm: 'SHA-256',
        recordSchemaVersion: 1,
        ...messageOverrides
    };
    return {
        topicId,
        sequenceNumber: '7',
        consensusTimestamp: '1700000000.000000007',
        message,
        ...anchorOverrides
    };
}

function serviceWith({
    anchors = [makeAnchor()],
    findError,
    history,
    historyByTransaction = {},
    historyError,
    hashRecord = hashDiplomaRecord
} = {}) {
    const calls = [];
    const service = createVerificationService({
        async findAnchors(options) {
            calls.push(['findAnchors', options]);
            if (findError) throw findError;
            return { anchors, invalidMessageCount: 0 };
        },
        async getCommittedTransaction(_contract, requestedCredId, requestedTxId) {
            calls.push(['getCommittedTransaction', requestedCredId, requestedTxId]);
            if (historyError) throw historyError;
            return {
                transactionId: requestedTxId,
                credId: requestedCredId,
                record: historyByTransaction[requestedTxId] || history || record
            };
        },
        hashRecord
    });
    return { service, calls };
}

test('verifies the exact Fabric history record against the HCS digest', async () => {
    const { service, calls } = serviceWith();
    const result = await service.verify({
        contract: {},
        transactionId,
        env
    });

    assert.equal(result.status, 'VERIFIED');
    assert.equal(result.recordIntegrity, 'VERIFIED');
    assert.equal(result.anchorCount, 1);
    assert.equal(result.anchors[0].calculatedDigest, hashDiplomaRecord(record));
    assert.equal(result.anchors[0].sequenceNumber, '7');
    assert.equal(result.anchors[0].status, 'VERIFIED');
    assert.equal(result.presenterIdentity, 'NOT_VERIFIED');
    assert.equal(result.diplomaValidity, 'NOT_ASSESSED');
    assert.equal(calls[1][1], credId);
    assert.equal(calls[1][2], transactionId);
    assert.equal(JSON.stringify(result).includes(record.studentIdHash), false);
    assert.equal(JSON.stringify(result).includes(record.degree), false);
});

test('reports MISMATCH when the retrieved historical record has changed', async () => {
    const changedRecord = { ...record, degree: 'Different Degree' };
    const { service } = serviceWith({ history: changedRecord });
    const result = await service.verify({
        contract: {},
        transactionId,
        env
    });

    assert.equal(result.status, 'MISMATCH');
    assert.equal(result.anchors[0].status, 'MISMATCH');
    assert.notEqual(
        result.anchors[0].calculatedDigest,
        result.anchors[0].anchoredDigest
    );
});

test('verifies the anchored historical version, not the latest diploma state', async () => {
    const latestTransactionId = 'f'.repeat(64);
    const latestRecord = {
        ...record,
        status: 'REVOKED',
        revokedAt: '2026-07-01T10:00:00.000Z'
    };
    const contract = {
        async evaluateTransaction(name, requestedCredId) {
            assert.equal(name, 'GetDiplomaHistory');
            assert.equal(requestedCredId, credId);
            return Buffer.from(JSON.stringify([
                { transactionId, value: record, isDelete: false },
                { transactionId: latestTransactionId, value: latestRecord, isDelete: false }
            ]));
        }
    };
    const service = createVerificationService({
        findAnchors: async () => ({
            anchors: [makeAnchor()],
            invalidMessageCount: 0
        }),
        getCommittedTransaction: getCommittedDiplomaTransaction
    });

    const result = await service.verify({ contract, transactionId, env });
    assert.equal(result.status, 'VERIFIED');
    assert.equal(result.anchors[0].calculatedDigest, hashDiplomaRecord(record));
    assert.notEqual(
        result.anchors[0].calculatedDigest,
        hashDiplomaRecord(latestRecord)
    );
});

test('verifies every anchor for a diploma credential', async () => {
    const laterTransactionId = 'd'.repeat(64);
    const laterRecord = {
        ...record,
        status: 'REVOKED',
        revokedAt: '2026-07-01T10:00:00.000Z'
    };
    const anchors = [
        makeAnchor(),
        makeAnchor({
            sequenceNumber: '8',
            message: {
                fabricTxId: laterTransactionId,
                recordHash: hashDiplomaRecord(laterRecord)
            }
        })
    ];
    const { service } = serviceWith({
        anchors,
        historyByTransaction: {
            [transactionId]: record,
            [laterTransactionId]: laterRecord
        }
    });
    const result = await service.verify({
        contract: {},
        credId,
        env
    });
    assert.equal(result.anchorCount, 2);
    assert.equal(result.status, 'VERIFIED');
});

test('returns NOT_FOUND when the topic has no matching anchor', async () => {
    const { service } = serviceWith({ anchors: [] });
    const result = await service.verify({
        contract: {},
        credId,
        env
    });

    assert.equal(result.status, 'NOT_FOUND');
    assert.equal(result.anchorCount, 0);
    assert.equal(result.diagnostics[0].code, 'ANCHOR_NOT_FOUND');
});

test('returns ERROR for invalid IDs without querying either ledger', async () => {
    const { service, calls } = serviceWith();
    const invalidTransaction = await service.verify({
        contract: {},
        transactionId: 'not-a-transaction-id',
        env
    });

    const invalidCredential = await service.verify({
        contract: {},
        credId: 'STUDENT-JANE-DOE',
        env
    });

    assert.equal(invalidTransaction.status, 'ERROR');
    assert.equal(
        invalidTransaction.diagnostics[0].code,
        'INVALID_TRANSACTION_ID'
    );
    assert.equal(invalidCredential.status, 'ERROR');
    assert.equal(
        invalidCredential.diagnostics[0].code,
        'INVALID_CREDENTIAL_ID'
    );
    assert.equal(calls.length, 0);
});

test('returns INCOMPLETE for invalid records or absent Fabric history versions', async () => {
    const invalidRecordResult = await serviceWith({
        hashRecord: () => {
            throw new TypeError('Invalid canonical record.');
        }
    }).service.verify({ contract: {}, transactionId, env });
    assert.equal(invalidRecordResult.status, 'INCOMPLETE');
    assert.equal(invalidRecordResult.anchors[0].diagnostic.code, 'INVALID_FABRIC_RECORD');

    const missingHistoryError = new Error('No committed diploma history entry.');
    missingHistoryError.stage = 'history validation';
    const missingHistoryResult = await serviceWith({
        historyError: missingHistoryError
    }).service.verify({ contract: {}, transactionId, env });
    assert.equal(missingHistoryResult.status, 'INCOMPLETE');
    assert.equal(
        missingHistoryResult.anchors[0].diagnostic.code,
        'FABRIC_HISTORY_ENTRY_UNAVAILABLE'
    );
});

test('returns ERROR for HCS and Fabric network failures with safe diagnostics', async () => {
    const hcsFailure = await serviceWith({
        findError: new Error('network failure with private response')
    }).service.verify({ contract: {}, transactionId, env });
    assert.equal(hcsFailure.status, 'ERROR');
    assert.equal(hcsFailure.diagnostics[0].code, 'HCS_LOOKUP_FAILED');
    assert.equal(JSON.stringify(hcsFailure).includes('private response'), false);

    const fabricError = new Error('peer connection details');
    fabricError.stage = 'diploma history read';
    const fabricFailure = await serviceWith({
        historyError: fabricError
    }).service.verify({ contract: {}, transactionId, env });
    assert.equal(fabricFailure.status, 'ERROR');
    assert.equal(fabricFailure.anchors[0].diagnostic.code, 'FABRIC_HISTORY_READ_FAILED');
    assert.equal(JSON.stringify(fabricFailure).includes('peer connection details'), false);
});

