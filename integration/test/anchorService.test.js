import test from 'node:test';
import assert from 'node:assert/strict';
import { Status } from '@hiero-ledger/sdk';
import {
    buildAnchorMessage,
    createHcsTopic,
    MAX_HCS_MESSAGE_BYTES,
    publishFabricAnchor
} from '../src/services/anchorService.js';

const credId = 'DIPLOMA-001';
const fabricTxId = 'a'.repeat(64);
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
const fabricResult = {
    transactionId: fabricTxId,
    credId,
    record,
    transactionStatus: { successful: true },
    anchorEligible: true
};
const hederaEnv = {
    HEDERA_NETWORK: 'testnet',
    OPERATOR_ID: '0.0.1234',
    OPERATOR_KEY: 'never-read-by-the-anchor-service',
    HCS_TOPIC_ID: '0.0.5678'
};

test('anchor contains only the defined fields and hashes the committed record', () => {
    const message = buildAnchorMessage(fabricResult);

    assert.deepEqual(Object.keys(message), [
        'version',
        'fabricChannel',
        'fabricChaincode',
        'fabricTxId',
        'credId',
        'recordHash',
        'hashAlgorithm',
        'recordSchemaVersion'
    ]);
    assert.equal(message.version, 1);
    assert.equal(message.fabricChannel, 'mychannel');
    assert.equal(message.fabricChaincode, 'diploma');
    assert.equal(message.fabricTxId, fabricTxId);
    assert.equal(message.credId, credId);
    assert.match(message.recordHash, /^[a-f0-9]{64}$/);
    assert.equal(message.hashAlgorithm, 'SHA-256');
    assert.equal(message.recordSchemaVersion, 1);
    assert.equal('studentIdHash' in message, false);
    assert.equal(JSON.stringify(message).includes(record.studentIdHash), false);
});

test('anchor creation requires an eligible committed Fabric result and opaque ID', () => {
    assert.throws(
        () => buildAnchorMessage({ ...fabricResult, anchorEligible: false }),
        /Only a committed and validated/
    );
    assert.throws(
        () => buildAnchorMessage({
            ...fabricResult,
            transactionStatus: { successful: false }
        }),
        /Only a committed and validated/
    );
    assert.throws(
        () => buildAnchorMessage({
            ...fabricResult,
            credId: 'STUDENT-JANE-DOE',
            record: { ...record, credId: 'STUDENT-JANE-DOE' }
        }),
        /credId/
    );
    assert.throws(
        () => buildAnchorMessage({ ...fabricResult, transactionId: 'not-a-tx-id' }),
        /fabricTxId/
    );
});

test('publishing waits for a successful receipt and returns transaction and sequence IDs', async () => {
    const client = { name: 'operator-client' };
    const captured = {};
    const result = await publishFabricAnchor(client, fabricResult, {
        env: hederaEnv,
        createSubmitTransaction: () => ({
            setTopicId(topicId) {
                captured.topicId = topicId.toString();
                return this;
            },
            setMessage(message) {
                captured.message = message;
                return this;
            },
            freezeWith(receivedClient) {
                assert.equal(receivedClient, client);
                return this;
            },
            transactionId: { toString: () => '0.0.1234@1700000000.000000001' }
        }),
        executeTransaction: async () => ({
            async getReceipt(receivedClient) {
                assert.equal(receivedClient, client);
                return {
                    status: Status.Success,
                    topicSequenceNumber: 7n
                };
            }
        })
    });

    assert.equal(captured.topicId, '0.0.5678');
    assert.equal(Buffer.byteLength(captured.message), Buffer.byteLength(JSON.stringify(result.message)));
    assert.equal(result.topicId, '0.0.5678');
    assert.equal(result.fabricTxId, fabricTxId);
    assert.equal(result.hederaTransactionId, '0.0.1234@1700000000.000000001');
    assert.equal(result.status, 'SUCCESS');
    assert.equal(result.sequenceNumber, '7');
    assert.equal(result.consensusTimestamp, null);
});

test('publishing rejects missing topic, oversized messages, and unsuccessful receipts', async () => {
    await assert.rejects(
        publishFabricAnchor({}, fabricResult, {
            env: { ...hederaEnv, HCS_TOPIC_ID: '' }
        }),
        /Set HCS_TOPIC_ID/
    );

    let submitted = false;
    await assert.rejects(
        publishFabricAnchor({}, fabricResult, {
            env: {
                ...hederaEnv,
                FABRIC_CHANNEL: 'x'.repeat(MAX_HCS_MESSAGE_BYTES + 1)
            },
            createSubmitTransaction: () => {
                submitted = true;
                throw new Error('must not submit');
            }
        }),
        /maximum is 1024/
    );
    assert.equal(submitted, false);

    await assert.rejects(
        publishFabricAnchor({}, fabricResult, {
            env: hederaEnv,
            createSubmitTransaction: () => ({
                setTopicId() { return this; },
                setMessage() { return this; },
                freezeWith() { return this; },
                transactionId: { toString: () => 'hedera-tx-1' }
            }),
            executeTransaction: async () => ({
                getReceipt: async () => ({ status: { toString: () => 'INVALID_SIGNATURE' } })
            })
        }),
        error => error.hederaTransactionId === 'hedera-tx-1' &&
            error.fabricTxId === fabricTxId &&
            /INVALID_SIGNATURE/.test(error.message)
    );
});

test('topic creation is explicit and uses the operator public key as admin and submit key', async () => {
    const operatorPublicKey = { key: 'public-only' };
    const client = { operatorPublicKey };
    const captured = {};
    const result = await createHcsTopic(client, {
        env: { ...hederaEnv, HCS_TOPIC_ID: '' },
        createTopicTransaction: () => ({
            setTopicMemo(memo) {
                captured.memo = memo;
                return this;
            },
            setAdminKey(key) {
                captured.adminKey = key;
                return this;
            },
            setSubmitKey(key) {
                captured.submitKey = key;
                return this;
            },
            freezeWith(receivedClient) {
                assert.equal(receivedClient, client);
                return this;
            },
            transactionId: { toString: () => '0.0.1234@1700000000.000000002' }
        }),
        executeTransaction: async () => ({
            getReceipt: async () => ({
                status: Status.Success,
                topicId: { toString: () => '0.0.9012' }
            })
        })
    });

    assert.equal(captured.adminKey, operatorPublicKey);
    assert.equal(captured.submitKey, operatorPublicKey);
    assert.equal(result.topicId, '0.0.9012');
    assert.equal(result.hederaTransactionId, '0.0.1234@1700000000.000000002');
    assert.equal(result.status, 'SUCCESS');
    assert.match(captured.memo, /diploma Fabric anchors/);
});

test('topic creation refuses an already-configured topic or missing operator key', async () => {
    await assert.rejects(
        createHcsTopic({ operatorPublicKey: {} }, { env: hederaEnv }),
        /already set/
    );
    await assert.rejects(
        createHcsTopic({}, {
            env: { ...hederaEnv, HCS_TOPIC_ID: '' }
        }),
        /public key is unavailable/
    );
});
