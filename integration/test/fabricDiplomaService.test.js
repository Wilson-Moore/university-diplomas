import test from 'node:test';
import assert from 'node:assert/strict';
import { StatusCode } from '@hyperledger/fabric-gateway';
import {
    getCommittedDiplomaTransaction,
    readDiploma,
    submitDiplomaTransaction
} from '../src/fabric/fabricDiplomaService.js';

const credId = 'DIPLOMA-TEST-001';
const transactionId = 'fabric-tx-123';
const record = {
    credId,
    studentIdHash: 'a'.repeat(64),
    degree: 'Computer Science',
    year: 2027,
    docHash: 'b'.repeat(64),
    status: 'ISSUED',
    createdAt: '2027-01-01T00:00:00.000Z',
    issuedAt: '2027-01-01T00:01:00.000Z',
    revokedAt: null
};

function jsonBytes(value) {
    return Buffer.from(JSON.stringify(value));
}

function mockContract({ status, history = [{ transactionId, value: record }] } = {}) {
    const calls = [];
    const contract = {
        newProposal(name, options) {
            calls.push(['proposal', name, options.arguments]);
            return {
                getTransactionId: () => transactionId,
                async endorse() {
                    calls.push(['endorse']);
                    return {
                        getTransactionId: () => transactionId,
                        getResult: () => jsonBytes(record),
                        async submit() {
                            calls.push(['submit']);
                            return {
                                getTransactionId: () => transactionId,
                                async getStatus() {
                                    calls.push(['commit-status']);
                                    return status ?? {
                                        transactionId,
                                        successful: true,
                                        code: StatusCode.VALID,
                                        blockNumber: 42n
                                    };
                                }
                            };
                        }
                    };
                }
            };
        },
        async evaluateTransaction(name, requestedCredId) {
            calls.push(['evaluate', name, requestedCredId]);
            if (name === 'ReadDiploma') return jsonBytes(record);
            if (name === 'GetDiplomaHistory') return jsonBytes(history);
            throw new Error(`Unexpected evaluation: ${name}`);
        }
    };

    return { contract, calls };
}

test('read returns the requested record without inventing a transaction ID', async () => {
    const { contract, calls } = mockContract();
    const result = await readDiploma(contract, credId);

    assert.equal(result.transactionId, null);
    assert.equal(result.credId, credId);
    assert.deepEqual(result.record, record);
    assert.equal(result.transactionStatus, null);
    assert.equal(result.anchorEligible, false);
    assert.deepEqual(calls, [['evaluate', 'ReadDiploma', credId]]);
});

test('write waits for commit and verifies the exact committed history entry', async () => {
    const { contract, calls } = mockContract();
    const result = await submitDiplomaTransaction(
        contract,
        'IssueDiploma',
        credId,
        [credId]
    );

    assert.equal(result.transactionId, transactionId);
    assert.equal(result.credId, credId);
    assert.deepEqual(result.record, record);
    assert.deepEqual(result.transactionStatus, {
        successful: true,
        code: StatusCode.VALID,
        blockNumber: '42'
    });
    assert.equal(result.anchorEligible, true);
    assert.deepEqual(calls, [
        ['proposal', 'IssueDiploma', [credId]],
        ['endorse'],
        ['submit'],
        ['commit-status'],
        ['evaluate', 'GetDiplomaHistory', credId]
    ]);
});

test('invalid commit status is returned but cannot be anchored or read from history', async () => {
    const { contract, calls } = mockContract({
        status: {
            transactionId,
            successful: false,
            code: StatusCode.MVCC_READ_CONFLICT,
            blockNumber: 42n
        }
    });

    const result = await submitDiplomaTransaction(
        contract,
        'IssueDiploma',
        credId,
        [credId]
    );

    assert.equal(result.record, null);
    assert.equal(result.transactionStatus.successful, false);
    assert.equal(result.transactionStatus.code, StatusCode.MVCC_READ_CONFLICT);
    assert.equal(result.anchorEligible, false);
    assert.equal(calls.some(call => call[0] === 'evaluate'), false);
});

test('committed history lookup matches transaction ID and credential ID', async () => {
    const { contract } = mockContract({
        history: [
            { transactionId: 'an-older-tx', value: { ...record, status: 'DRAFT' } },
            { transactionId, value: record }
        ]
    });

    const result = await getCommittedDiplomaTransaction(
        contract,
        credId,
        transactionId
    );
    assert.deepEqual(result.record, record);
    assert.equal(result.transactionId, transactionId);
    assert.equal(result.anchorEligible, false);
});

test('does not mark a transaction anchorable when its history entry is missing', async () => {
    const { contract } = mockContract({ history: [] });

    await assert.rejects(
        submitDiplomaTransaction(contract, 'IssueDiploma', credId, [credId]),
        error => error.transactionId === transactionId &&
            error.anchorEligible === false &&
            error.transactionStatus.successful === true &&
            /No committed diploma history entry/.test(error.message)
    );
});

test('does not mark a transaction anchorable when committed history disagrees with its result', async () => {
    const { contract } = mockContract({
        history: [{
            transactionId,
            value: { ...record, status: 'DRAFT' }
        }]
    });

    await assert.rejects(
        submitDiplomaTransaction(contract, 'IssueDiploma', credId, [credId]),
        error => error.transactionId === transactionId &&
            error.anchorEligible === false &&
            error.transactionStatus.successful === true &&
            /does not match/.test(error.message)
    );
});

test('rejects operations and arguments outside the supported diploma writes', async () => {
    const { contract } = mockContract();
    await assert.rejects(
        submitDiplomaTransaction(contract, 'ReadDiploma', credId, [credId]),
        /Unsupported diploma write/
    );
    await assert.rejects(
        submitDiplomaTransaction(contract, 'IssueDiploma', credId, ['OTHER-ID']),
        /matching credId/
    );
    await assert.rejects(
        submitDiplomaTransaction(contract, 'IssueDiploma', credId, [credId, 2027]),
        /strings or byte arrays/
    );
});
