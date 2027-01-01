import { setTimeout as delay } from 'node:timers/promises';
import { TopicId } from '@hiero-ledger/sdk';
import { getHederaConfig } from './hederaClient.js';
import {
    MAX_HCS_MESSAGE_BYTES,
    validateAnchorMessage
} from '../services/anchorService.js';

const mirrorNodeBaseUrl = 'https://testnet.mirrornode.hedera.com/api/v1';
const transientCodes = new Set([
    'TimeoutError',
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'EAI_AGAIN',
    'ENOTFOUND',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_SOCKET',
    'UND_ERR_BODY_TIMEOUT'
]);
const retryableHttpStatuses = new Set([404, 429, 500, 502, 503, 504]);
const fabricTransactionIdPattern = /^[a-f0-9]{64}$/;
const opaqueCredentialIdPattern = /^(?:DIPLOMA-(?:[A-Za-z0-9]+-)?\d{1,20}|DEMO-\d{1,20}|CONNECTOR-\d{1,20})$/;

function isRetryable(error) {
    if (retryableHttpStatuses.has(error?.httpStatus)) return true;
    const code = error?.cause?.code || error?.code || error?.name;
    return transientCodes.has(code) ||
        (error instanceof TypeError && error.message === 'fetch failed');
}

function decodeMessage(encoded) {
    if (
        typeof encoded !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
    ) {
        throw new Error('Mirror Node message is not valid base64.');
    }

    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > MAX_HCS_MESSAGE_BYTES) {
        throw new Error(
            `Mirror Node message exceeds ${MAX_HCS_MESSAGE_BYTES} bytes.`
        );
    }

    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
        throw new Error('Mirror Node message is not valid UTF-8.', { cause: error });
    }

    let message;
    try {
        message = JSON.parse(text);
    } catch (error) {
        throw new Error('Mirror Node message is not valid JSON.', { cause: error });
    }
    return validateAnchorMessage(message);
}

function validateMirrorMessageMetadata(item, topicId) {
    if (
        item?.topic_id !== topicId ||
        !/^[1-9]\d*$/.test(String(item.sequence_number || '')) ||
        typeof item.consensus_timestamp !== 'string' ||
        !/^\d+\.\d{9}$/.test(item.consensus_timestamp)
    ) {
        throw new Error('Mirror Node returned invalid topic message metadata.');
    }
}

function nextPageUrl(next, currentUrl, topicId) {
    const url = new URL(next, currentUrl);
    const expectedPath = `/api/v1/topics/${topicId}/messages`;
    if (
        url.origin !== new URL(mirrorNodeBaseUrl).origin ||
        url.pathname !== expectedPath
    ) {
        throw new Error('Mirror Node returned an unsafe or invalid pagination link.');
    }
    return url.toString();
}

export async function fetchMirrorJson(url, {
    fetchImpl = globalThis.fetch,
    attempts = 3,
    timeoutMs = 12_000,
    delayImpl = delay
} = {}) {
    if (typeof fetchImpl !== 'function') {
        throw new TypeError('A fetch implementation is required.');
    }
    if (!Number.isInteger(attempts) || attempts < 1) {
        throw new TypeError('Mirror Node attempts must be a positive integer.');
    }

    let lastError;
    let attemptsMade = 0;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        attemptsMade = attempt;
        try {
            const response = await fetchImpl(url, {
                signal: AbortSignal.timeout(timeoutMs)
            });
            if (!response.ok) {
                const error = new Error(`Mirror Node HTTP ${response.status}.`);
                error.httpStatus = response.status;
                throw error;
            }
            return await response.json();
        } catch (error) {
            lastError = error;
            if (!isRetryable(error) || attempt === attempts) break;
            await delayImpl(300 * attempt);
        }
    }

    const reason = lastError instanceof Error
        ? lastError.message
        : String(lastError);
    throw new Error(
        `Mirror Node GET ${url} failed after ${attemptsMade} attempt(s): ${reason}`,
        { cause: lastError }
    );
}

export async function getHcsMessage(
    topicIdInput,
    sequenceNumberInput,
    {
        env = process.env,
        fetchImpl = globalThis.fetch,
        attempts = 3,
        timeoutMs = 12_000,
        delayImpl = delay
    } = {}
) {
    if (getHederaConfig(env).network !== 'testnet') {
        throw new Error('Mirror Node reads are configured for Hedera Testnet only.');
    }

    let topicId;
    try {
        topicId = TopicId.fromString(topicIdInput);
    } catch (error) {
        throw new TypeError('Invalid HCS_TOPIC_ID.', { cause: error });
    }

    const sequenceNumber = String(sequenceNumberInput);
    if (!/^[1-9]\d*$/.test(sequenceNumber)) {
        throw new TypeError('HCS sequence number must be a positive integer.');
    }

    const url = `${mirrorNodeBaseUrl}/topics/${topicId.toString()}/messages/${sequenceNumber}`;
    const response = await fetchMirrorJson(url, {
        fetchImpl,
        attempts,
        timeoutMs,
        delayImpl
    });

    if (
        response.topic_id !== topicId.toString() ||
        String(response.sequence_number) !== sequenceNumber
    ) {
        throw new Error('Mirror Node response does not match the requested topic message.');
    }
    if (
        typeof response.consensus_timestamp !== 'string' ||
        !/^\d+\.\d{9}$/.test(response.consensus_timestamp)
    ) {
        throw new Error('Mirror Node response has an invalid consensus timestamp.');
    }

    return {
        topicId: response.topic_id,
        sequenceNumber,
        consensusTimestamp: response.consensus_timestamp,
        hederaTransactionId: null,
        message: decodeMessage(response.message)
    };
}

export async function findHcsAnchors({
    topicId: topicIdInput,
    fabricTxId,
    credId,
    fabricChannel = 'mychannel',
    fabricChaincode = 'diploma',
    env = process.env,
    fetchImpl = globalThis.fetch,
    attempts = 3,
    timeoutMs = 12_000,
    delayImpl = delay,
    maxPages = 10_000
}) {
    if (getHederaConfig(env).network !== 'testnet') {
        throw new Error('Mirror Node reads are configured for Hedera Testnet only.');
    }
    if (!fabricTxId && !credId) {
        throw new TypeError('A Fabric transaction ID or diploma credId is required.');
    }
    if (fabricTxId && !fabricTransactionIdPattern.test(fabricTxId)) {
        throw new TypeError('Invalid Fabric transaction ID.');
    }
    if (credId && !opaqueCredentialIdPattern.test(credId)) {
        throw new TypeError('Invalid opaque diploma credId.');
    }
    if (
        typeof fabricChannel !== 'string' ||
        !/^[A-Za-z0-9._-]+$/.test(fabricChannel) ||
        typeof fabricChaincode !== 'string' ||
        !/^[A-Za-z0-9._-]+$/.test(fabricChaincode)
    ) {
        throw new TypeError('Invalid Fabric channel or chaincode name.');
    }
    if (!Number.isInteger(maxPages) || maxPages < 1) {
        throw new TypeError('Mirror Node maxPages must be a positive integer.');
    }

    let topicId;
    try {
        topicId = TopicId.fromString(topicIdInput).toString();
    } catch (error) {
        throw new TypeError('Invalid HCS_TOPIC_ID.', { cause: error });
    }

    const initialUrl = new URL(
        `${mirrorNodeBaseUrl}/topics/${topicId}/messages`
    );
    initialUrl.searchParams.set('limit', '100');
    initialUrl.searchParams.set('order', 'asc');

    let pageUrl = initialUrl.toString();
    let pagesRead = 0;
    let invalidMessageCount = 0;
    const visitedUrls = new Set();
    const anchors = new Map();

    while (pageUrl) {
        if (visitedUrls.has(pageUrl)) {
            throw new Error('Mirror Node pagination repeated a topic message page.');
        }
        if (pagesRead >= maxPages) {
            throw new Error(`Mirror Node topic scan exceeded ${maxPages} pages.`);
        }

        visitedUrls.add(pageUrl);
        pagesRead += 1;
        const page = await fetchMirrorJson(pageUrl, {
            fetchImpl,
            attempts,
            timeoutMs,
            delayImpl
        });
        if (!Array.isArray(page.messages) || !page.links || typeof page.links !== 'object') {
            throw new Error('Mirror Node returned an invalid topic messages page.');
        }

        for (const item of page.messages) {
            try {
                validateMirrorMessageMetadata(item, topicId);
                const message = decodeMessage(item.message);
                if (
                    message.fabricChannel !== fabricChannel ||
                    message.fabricChaincode !== fabricChaincode ||
                    (fabricTxId && message.fabricTxId !== fabricTxId) ||
                    (credId && message.credId !== credId)
                ) {
                    continue;
                }

                const sequenceNumber = String(item.sequence_number);
                anchors.set(sequenceNumber, {
                    topicId,
                    sequenceNumber,
                    consensusTimestamp: item.consensus_timestamp,
                    hederaTransactionId: null,
                    message
                });
            } catch {
                invalidMessageCount += 1;
            }
        }

        pageUrl = page.links.next
            ? nextPageUrl(page.links.next, pageUrl, topicId)
            : null;
    }

    return {
        anchors: [...anchors.values()].sort(
            (left, right) => BigInt(left.sequenceNumber) < BigInt(right.sequenceNumber)
                ? -1
                : BigInt(left.sequenceNumber) > BigInt(right.sequenceNumber)
                    ? 1
                    : 0
        ),
        invalidMessageCount,
        pagesRead
    };
}
