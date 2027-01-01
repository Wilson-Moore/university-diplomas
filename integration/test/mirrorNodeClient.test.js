import test from 'node:test';
import assert from 'node:assert/strict';
import {
    findHcsAnchors,
    getHcsMessage
} from '../src/hedera/mirrorNodeClient.js';

const message = {
    version: 1,
    fabricChannel: 'mychannel',
    fabricChaincode: 'diploma',
    fabricTxId: 'a'.repeat(64),
    credId: 'DIPLOMA-001',
    recordHash: 'b'.repeat(64),
    hashAlgorithm: 'SHA-256',
    recordSchemaVersion: 1
};

function mirrorResponse(overrides = {}) {
    return {
        topic_id: '0.0.5678',
        sequence_number: 7,
        consensus_timestamp: '1700000000.000000001',
        message: Buffer.from(JSON.stringify(message)).toString('base64'),
        ...overrides
    };
}

test('retrieves and validates one topic message with consensus timestamp', async () => {
    let requestedUrl;
    const result = await getHcsMessage('0.0.5678', 7, {
        fetchImpl: async url => {
            requestedUrl = url;
            return Response.json(mirrorResponse());
        },
        delayImpl: async () => {}
    });

    assert.equal(
        requestedUrl,
        'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.5678/messages/7'
    );
    assert.equal(result.topicId, '0.0.5678');
    assert.equal(result.sequenceNumber, '7');
    assert.equal(result.consensusTimestamp, '1700000000.000000001');
    assert.equal(result.hederaTransactionId, null);
    assert.deepEqual(result.message, message);
});

test('retries transient network failures and eventual-consistency 404 responses', async () => {
    let calls = 0;
    const result = await getHcsMessage('0.0.5678', '7', {
        attempts: 3,
        fetchImpl: async () => {
            calls += 1;
            if (calls === 1) {
                throw new TypeError('fetch failed', {
                    cause: { code: 'ECONNRESET' }
                });
            }
            if (calls === 2) {
                return new Response(null, { status: 404 });
            }
            return Response.json(mirrorResponse());
        },
        delayImpl: async () => {}
    });

    assert.equal(calls, 3);
    assert.deepEqual(result.message, message);
});

test('does not retry non-transient HTTP errors and reports exhausted retries', async () => {
    let calls = 0;
    await assert.rejects(
        getHcsMessage('0.0.5678', 7, {
            fetchImpl: async () => {
                calls += 1;
                return new Response(null, { status: 400 });
            },
            delayImpl: async () => {}
        }),
        /failed after 1 attempt\(s\): Mirror Node HTTP 400/
    );
    assert.equal(calls, 1);

    calls = 0;
    await assert.rejects(
        getHcsMessage('0.0.5678', 7, {
            attempts: 2,
            fetchImpl: async () => {
                calls += 1;
                return new Response(null, { status: 503 });
            },
            delayImpl: async () => {}
        }),
        /failed after 2 attempt\(s\): Mirror Node HTTP 503/
    );
    assert.equal(calls, 2);
});

test('rejects invalid identifiers and mismatched or malformed Mirror Node records', async () => {
    await assert.rejects(
        getHcsMessage('invalid-topic', 7, { fetchImpl: async () => {} }),
        /Invalid HCS_TOPIC_ID/
    );
    await assert.rejects(
        getHcsMessage('0.0.5678', 0, { fetchImpl: async () => {} }),
        /positive integer/
    );
    await assert.rejects(
        getHcsMessage('0.0.5678', 7, {
            fetchImpl: async () => Response.json(mirrorResponse({ topic_id: '0.0.1' }))
        }),
        /does not match/
    );
    await assert.rejects(
        getHcsMessage('0.0.5678', 7, {
            fetchImpl: async () => Response.json(mirrorResponse({ message: 'not-base64' }))
        }),
        /not valid base64/
    );
});

test('finds all matching credential anchors across Mirror Node pages', async () => {
    const secondMessage = {
        ...message,
        fabricTxId: 'd'.repeat(64),
        recordHash: 'c'.repeat(64)
    };
    const pageResponses = [
        {
            messages: [
                {
                    topic_id: '0.0.5678',
                    sequence_number: 7,
                    consensus_timestamp: '1700000000.000000001',
                    message: Buffer.from(JSON.stringify(message)).toString('base64')
                },
                {
                    topic_id: '0.0.5678',
                    sequence_number: 8,
                    consensus_timestamp: '1700000000.000000002',
                    message: Buffer.from(JSON.stringify({
                        ...message,
                        credId: 'DIPLOMA-002',
                        fabricTxId: 'e'.repeat(64)
                    })).toString('base64')
                }
            ],
            links: {
                next: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.5678/messages?limit=100&order=asc&sequencenumber=gt%3A8'
            }
        },
        {
            messages: [{
                topic_id: '0.0.5678',
                sequence_number: 9,
                consensus_timestamp: '1700000000.000000009',
                message: Buffer.from(JSON.stringify(secondMessage)).toString('base64')
            }],
            links: { next: null }
        }
    ];
    let requestCount = 0;
    const result = await findHcsAnchors({
        topicId: '0.0.5678',
        credId: 'DIPLOMA-001',
        env: { HEDERA_NETWORK: 'testnet' },
        fetchImpl: async () => Response.json(pageResponses[requestCount++]),
        delayImpl: async () => {}
    });

    assert.equal(requestCount, 2);
    assert.equal(result.pagesRead, 2);
    assert.equal(result.invalidMessageCount, 0);
    assert.deepEqual(
        result.anchors.map(anchor => anchor.sequenceNumber),
        ['7', '9']
    );
    assert.equal(result.anchors[1].message.fabricTxId, 'd'.repeat(64));
});

test('reports malformed anchor messages and rejects unsafe pagination links', async () => {
    const result = await findHcsAnchors({
        topicId: '0.0.5678',
        fabricTxId: message.fabricTxId,
        env: { HEDERA_NETWORK: 'testnet' },
        fetchImpl: async () => Response.json({
            messages: [{
                topic_id: '0.0.5678',
                sequence_number: 7,
                consensus_timestamp: '1700000000.000000001',
                message: 'not-base64'
            }],
            links: { next: null }
        })
    });
    assert.equal(result.anchors.length, 0);
    assert.equal(result.invalidMessageCount, 1);

    await assert.rejects(
        findHcsAnchors({
            topicId: '0.0.5678',
            credId: 'DIPLOMA-001',
            env: { HEDERA_NETWORK: 'testnet' },
            fetchImpl: async () => Response.json({
                messages: [],
                links: { next: 'https://example.com/api/v1/topics/0.0.5678/messages' }
            })
        }),
        /unsafe or invalid pagination link/
    );
});
