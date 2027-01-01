import {
    TopicCreateTransaction,
    TopicId,
    TopicMessageSubmitTransaction,
    Status
} from '@hiero-ledger/sdk';
import { getFabricConfig } from '../fabric/fabricClient.js';
import { getHederaConfig } from '../hedera/hederaClient.js';
import { hashDiplomaRecord } from '../utils/hash.js';

export const MAX_HCS_MESSAGE_BYTES = 1024;

const anchorFields = Object.freeze([
    'version',
    'fabricChannel',
    'fabricChaincode',
    'fabricTxId',
    'credId',
    'recordHash',
    'hashAlgorithm',
    'recordSchemaVersion'
]);
const anchorFieldSet = new Set(anchorFields);
const fabricId = /^[0-9a-f]{64}$/;
const opaqueCredId = /^(?:DIPLOMA-(?:[A-Za-z0-9]+-)?\d{1,20}|DEMO-\d{1,20}|CONNECTOR-\d{1,20})$/;
const fabricName = /^[A-Za-z0-9._-]+$/;
const sha256Hex = /^[a-f0-9]{64}$/;

function assertText(value, fieldName, pattern = null) {
    if (
        typeof value !== 'string' ||
        value.length === 0 ||
        (pattern && !pattern.test(value))
    ) {
        throw new TypeError(`Invalid HCS anchor field: ${fieldName}.`);
    }
}

export function validateAnchorMessage(message) {
    if (
        message === null ||
        typeof message !== 'object' ||
        Array.isArray(message) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(message))
    ) {
        throw new TypeError('HCS anchor message must be a plain object.');
    }

    const missing = anchorFields.filter(field => !Object.hasOwn(message, field));
    const extra = Object.keys(message).filter(field => !anchorFieldSet.has(field));
    if (missing.length > 0 || extra.length > 0) {
        throw new TypeError(
            `HCS anchor fields mismatch (missing: ${missing.join(', ') || 'none'}; ` +
            `unexpected: ${extra.join(', ') || 'none'}).`
        );
    }
    if (message.version !== 1 || message.recordSchemaVersion !== 1) {
        throw new TypeError('Unsupported HCS anchor or record schema version.');
    }

    assertText(message.fabricChannel, 'fabricChannel', fabricName);
    assertText(message.fabricChaincode, 'fabricChaincode', fabricName);
    assertText(message.fabricTxId, 'fabricTxId', fabricId);
    assertText(message.credId, 'credId', opaqueCredId);
    assertText(message.recordHash, 'recordHash', sha256Hex);
    if (message.hashAlgorithm !== 'SHA-256') {
        throw new TypeError('hashAlgorithm must be SHA-256.');
    }

    return message;
}

export function buildAnchorMessage(
    fabricResult,
    {
        fabricChannel = 'mychannel',
        fabricChaincode = 'diploma'
    } = {}
) {
    if (
        fabricResult?.anchorEligible !== true ||
        fabricResult.transactionStatus?.successful !== true
    ) {
        throw new Error(
            'Only a committed and validated Fabric transaction can be anchored.'
        );
    }
    if (!fabricResult.record || fabricResult.record.credId !== fabricResult.credId) {
        throw new Error('Fabric result record does not match its credId.');
    }

    return validateAnchorMessage({
        version: 1,
        fabricChannel,
        fabricChaincode,
        fabricTxId: fabricResult.transactionId,
        credId: fabricResult.credId,
        recordHash: hashDiplomaRecord(fabricResult.record),
        hashAlgorithm: 'SHA-256',
        recordSchemaVersion: 1
    });
}

function hcsError(error, stage, fabricTxId, hederaTransactionId = null) {
    const reason = error instanceof Error ? error.message : String(error);
    const wrapped = new Error(`HCS ${stage} failed: ${reason}`, { cause: error });
    wrapped.stage = stage;
    wrapped.fabricTxId = fabricTxId || null;
    wrapped.hederaTransactionId = hederaTransactionId;
    return wrapped;
}

export async function publishFabricAnchor(
    client,
    fabricResult,
    {
        env = process.env,
        topicId: topicIdOverride,
        createSubmitTransaction = () => new TopicMessageSubmitTransaction(),
        executeTransaction = (transaction, hederaClient) =>
            transaction.execute(hederaClient),
        onTransactionPrepared = async () => {}
    } = {}
) {
    const hederaConfig = getHederaConfig(env);
    if (hederaConfig.network !== 'testnet') {
        throw new Error('HCS publishing is configured for Hedera Testnet only.');
    }

    const configuredTopicId = topicIdOverride || hederaConfig.hcsTopicId;
    if (!configuredTopicId) {
        throw new Error(
            'Set HCS_TOPIC_ID to an existing topic before publishing an anchor.'
        );
    }

    let topicId;
    try {
        topicId = TopicId.fromString(configuredTopicId);
    } catch (error) {
        throw hcsError(
            error,
            'topic ID validation',
            fabricResult?.transactionId
        );
    }

    let message;
    let serializedMessage;
    try {
        const fabricConfig = getFabricConfig(env);
        message = buildAnchorMessage(fabricResult, {
            fabricChannel: fabricConfig.channel,
            fabricChaincode: fabricConfig.chaincode
        });
        serializedMessage = JSON.stringify(message);
        const messageBytes = Buffer.byteLength(serializedMessage, 'utf8');
        if (messageBytes > MAX_HCS_MESSAGE_BYTES) {
            throw new Error(
                `HCS message is ${messageBytes} bytes; maximum is ${MAX_HCS_MESSAGE_BYTES}.`
            );
        }
    } catch (error) {
        throw hcsError(
            error,
            'anchor message validation',
            fabricResult?.transactionId
        );
    }

    let transaction;
    let hederaTransactionId = null;
    let stage = 'transaction preparation';
    try {
        transaction = createSubmitTransaction()
            .setTopicId(topicId)
            .setMessage(serializedMessage)
            .freezeWith(client);
        hederaTransactionId = transaction.transactionId?.toString() || null;
        if (!hederaTransactionId) {
            throw new Error('Hedera SDK did not provide a transaction ID.');
        }
        await onTransactionPrepared(hederaTransactionId);

        stage = 'message submission';
        const response = await executeTransaction(transaction, client);
        stage = 'receipt retrieval';
        const receipt = await response.getReceipt(client);
        const status = receipt.status?.toString();
        if (status !== Status.Success.toString()) {
            const error = new Error(
                `Transaction status was ${status || 'unknown'}.`
            );
            error.definitiveFailure = true;
            error.hederaStatus = status || null;
            throw error;
        }

        const sequenceNumber = receipt.topicSequenceNumber?.toString();
        if (!sequenceNumber || !/^[1-9]\d*$/.test(sequenceNumber)) {
            throw new Error('Successful receipt did not include a topic sequence number.');
        }

        return {
            topicId: topicId.toString(),
            fabricTxId: message.fabricTxId,
            hederaTransactionId,
            status,
            sequenceNumber,
            consensusTimestamp: null,
            message
        };
    } catch (error) {
        const wrapped = hcsError(
            error,
            stage,
            fabricResult?.transactionId,
            hederaTransactionId
        );
        if (error.definitiveFailure === true) {
            wrapped.definitiveFailure = true;
            wrapped.hederaStatus = error.hederaStatus;
        }
        throw wrapped;
    }
}

export async function createHcsTopic(
    client,
    {
        env = process.env,
        topicMemo = 'University diploma Fabric anchors',
        createTopicTransaction = () => new TopicCreateTransaction(),
        executeTransaction = (transaction, hederaClient) =>
            transaction.execute(hederaClient)
    } = {}
) {
    const config = getHederaConfig(env);
    if (config.network !== 'testnet') {
        throw new Error('HCS topic creation is configured for Hedera Testnet only.');
    }
    if (config.hcsTopicId) {
        throw new Error('HCS_TOPIC_ID is already set; reuse the configured topic.');
    }
    if (!client?.operatorPublicKey) {
        throw new Error('Configured Hedera operator public key is unavailable.');
    }

    let transaction;
    let hederaTransactionId = null;
    let stage = 'topic creation preparation';
    try {
        transaction = createTopicTransaction()
            .setTopicMemo(topicMemo)
            .setAdminKey(client.operatorPublicKey)
            .setSubmitKey(client.operatorPublicKey)
            .freezeWith(client);
        hederaTransactionId = transaction.transactionId?.toString() || null;
        if (!hederaTransactionId) {
            throw new Error('Hedera SDK did not provide a transaction ID.');
        }

        stage = 'topic creation submission';
        const response = await executeTransaction(transaction, client);
        stage = 'topic creation receipt retrieval';
        const receipt = await response.getReceipt(client);
        const status = receipt.status?.toString();
        if (status !== Status.Success.toString()) {
            throw new Error(`Transaction status was ${status || 'unknown'}.`);
        }
        if (!receipt.topicId) {
            throw new Error('Successful topic creation receipt did not include a topic ID.');
        }

        return {
            topicId: receipt.topicId.toString(),
            hederaTransactionId,
            status
        };
    } catch (error) {
        throw hcsError(error, stage, null, hederaTransactionId);
    }
}
