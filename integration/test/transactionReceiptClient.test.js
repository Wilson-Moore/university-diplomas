import test from 'node:test';
import assert from 'node:assert/strict';
import { getHederaTransactionReceipt } from '../src/hedera/transactionReceiptClient.js';

test('queries and returns the topic sequence from a Hedera receipt', async () => {
    const client = {};
    const captured = {};
    const result = await getHederaTransactionReceipt(
        client,
        '0.0.1234@1700000000.000000001',
        {
            createQuery: () => ({
                setTransactionId(transactionId) {
                    captured.transactionId = transactionId;
                    return this;
                },
                setValidateStatus(validateStatus) {
                    captured.validateStatus = validateStatus;
                    return this;
                },
                async execute(receivedClient) {
                    captured.client = receivedClient;
                    return {
                        status: { toString: () => 'SUCCESS' },
                        topicSequenceNumber: { toString: () => '17' }
                    };
                }
            })
        }
    );

    assert.deepEqual(captured, {
        transactionId: '0.0.1234@1700000000.000000001',
        validateStatus: false,
        client
    });
    assert.deepEqual(result, {
        status: 'SUCCESS',
        successful: true,
        sequenceNumber: '17'
    });
});

test('rejects an empty Hedera transaction ID', async () => {
    await assert.rejects(
        getHederaTransactionReceipt({}, ''),
        /transaction ID is required/
    );
});
