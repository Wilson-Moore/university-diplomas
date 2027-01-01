import { TopicId } from '@hiero-ledger/sdk';
import { getCommittedDiplomaTransaction } from '../fabric/fabricDiplomaService.js';
import { getFabricConfig } from '../fabric/fabricClient.js';
import {
    createHederaClient,
    getHederaConfig
} from '../hedera/hederaClient.js';
import { getHcsMessage } from '../hedera/mirrorNodeClient.js';
import { getHederaTransactionReceipt } from '../hedera/transactionReceiptClient.js';
import { canonicalize } from '../utils/canonicalize.js';
import {
    buildAnchorMessage,
    publishFabricAnchor
} from './anchorService.js';
import {
    getAnchorJournalPath,
    withAnchorJournal
} from './anchorJournal.js';

const fabricTransactionIdPattern = /^[a-f0-9]{64}$/;
const opaqueCredentialIdPattern = /^(?:DIPLOMA-(?:[A-Za-z0-9]+-)?\d{1,20}|DEMO-\d{1,20}|CONNECTOR-\d{1,20})$/;

export function validateAnchorCredentialId(credId) {
    if (
        typeof credId !== 'string' ||
        !opaqueCredentialIdPattern.test(credId)
    ) {
        throw new TypeError('credId must be an opaque synthetic diploma identifier.');
    }
}

export function validateAnchorIdentifiers(transactionId, credId) {
    if (
        typeof transactionId !== 'string' ||
        !fabricTransactionIdPattern.test(transactionId)
    ) {
        throw new TypeError('Fabric transaction ID must be 64 lowercase hexadecimal characters.');
    }
    validateAnchorCredentialId(credId);
}

function makeVerifiedFabricResult(historyResult) {
    return {
        ...historyResult,
        transactionStatus: {
            successful: true,
            validationSource: 'committed-key-history'
        },
        anchorEligible: true
    };
}

function workflowResult(entry, publicationResult, consensusTimestamp = null) {
    return {
        fabricTransactionId: entry.fabricTxId,
        diplomaCredentialId: entry.credId,
        fabricTransactionStatus: {
            status: 'COMMITTED_VALID',
            evidence: 'GetDiplomaHistory'
        },
        sha256Digest: entry.recordHash,
        hederaTopicId: entry.topicId,
        hederaTransactionId: entry.hederaTransactionId,
        consensusTimestamp,
        publicationResult
    };
}

function assertJournalEntryMatches(entry, { credId, topicId, recordHash, message }) {
    if (
        entry.credId !== credId ||
        entry.topicId !== topicId ||
        entry.recordHash !== recordHash ||
        canonicalize(entry.message) !== canonicalize(message)
    ) {
        throw new Error(
            'An anchor journal entry already exists for this Fabric transaction with different data or topic.'
        );
    }
}

function assertRetrievedAnchor(entry, retrieved, expectedMessage, sequenceNumber) {
    if (
        retrieved.topicId !== entry.topicId ||
        retrieved.sequenceNumber !== sequenceNumber ||
        canonicalize(retrieved.message) !== canonicalize(expectedMessage)
    ) {
        const error = new Error(
            'The Hedera message does not match the pending Fabric anchor.'
        );
        error.code = 'HCS_ANCHOR_MISMATCH';
        throw error;
    }
}

function addAttempt(entry, hederaTransactionId, now) {
    const attempt = {
        hederaTransactionId,
        status: 'submitting',
        startedAt: now(),
        sequenceNumber: null
    };
    entry.attempts.push(attempt);
    entry.hederaTransactionId = hederaTransactionId;
    entry.status = 'unknown';
    entry.updatedAt = now();
    return attempt;
}

async function retrievePublishedAnchor({
    entry,
    expectedMessage,
    getMessage,
    env,
    save
}) {
    let retrieved;
    try {
        retrieved = await getMessage(
            entry.topicId,
            entry.sequenceNumber,
            { env }
        );
    } catch (error) {
        return workflowResult(entry, {
            status: 'PUBLICATION_CONFIRMED_MIRROR_PENDING',
            sequenceNumber: entry.sequenceNumber,
            error: error.message
        });
    }

    assertRetrievedAnchor(
        entry,
        retrieved,
        expectedMessage,
        entry.sequenceNumber
    );
    entry.status = 'published';
    entry.consensusTimestamp = retrieved.consensusTimestamp;
    entry.updatedAt = new Date().toISOString();
    await save();
    return workflowResult(entry, {
        status: 'PUBLISHED',
        sequenceNumber: entry.sequenceNumber
    }, retrieved.consensusTimestamp);
}

async function resolveUnknownAttempt({
    entry,
    hederaClient,
    queryReceipt,
    getMessage,
    expectedMessage,
    env,
    save,
    now
}) {
    const attempt = entry.attempts.at(-1);
    if (!attempt?.hederaTransactionId) {
        return workflowResult(entry, {
            status: 'OUTCOME_UNKNOWN',
            retryable: false,
            error: 'No Hedera transaction ID was persisted; reconcile the topic before retrying.'
        });
    }

    let receipt;
    try {
        receipt = await queryReceipt(hederaClient, attempt.hederaTransactionId);
    } catch (error) {
        return workflowResult(entry, {
            status: 'OUTCOME_UNKNOWN',
            retryable: false,
            hederaTransactionId: attempt.hederaTransactionId,
            error: error.message
        });
    }
    if (!receipt || typeof receipt !== 'object') {
        return workflowResult(entry, {
            status: 'OUTCOME_UNKNOWN',
            retryable: false,
            hederaTransactionId: attempt.hederaTransactionId,
            error: 'Hedera receipt query returned an invalid response.'
        });
    }

    if (receipt.successful) {
        if (!/^[1-9]\d*$/.test(String(receipt.sequenceNumber || ''))) {
            return workflowResult(entry, {
                status: 'OUTCOME_UNKNOWN',
                retryable: false,
                hederaTransactionId: attempt.hederaTransactionId,
                error: 'Successful Hedera receipt did not include a topic sequence number.'
            });
        }
        attempt.status = 'confirmed';
        attempt.sequenceNumber = String(receipt.sequenceNumber);
        entry.status = 'confirmed';
        entry.sequenceNumber = attempt.sequenceNumber;
        entry.hederaTransactionId = attempt.hederaTransactionId;
        entry.updatedAt = now();
        await save();
        return retrievePublishedAnchor({
            entry,
            expectedMessage,
            getMessage,
            env,
            save
        });
    }

    if (
        !receipt.status ||
        receipt.status === 'UNKNOWN' ||
        receipt.status === 'RECEIPT_NOT_FOUND'
    ) {
        return workflowResult(entry, {
            status: 'OUTCOME_UNKNOWN',
            retryable: false,
            hederaTransactionId: attempt.hederaTransactionId,
            error: `Hedera receipt status is ${receipt.status}.`
        });
    }

    attempt.status = 'failed';
    attempt.receiptStatus = receipt.status || 'unknown';
    entry.status = 'pending';
    entry.updatedAt = now();
    await save();
    return null;
}

export async function anchorFabricTransaction({
    contract,
    hederaClient,
    transactionId,
    credId,
    env = process.env,
    journalPath = getAnchorJournalPath(env),
    getCommittedTransaction = getCommittedDiplomaTransaction,
    publishAnchor = publishFabricAnchor,
    getMessage = getHcsMessage,
    queryReceipt = getHederaTransactionReceipt,
    createHederaClientImpl = createHederaClient,
    now = () => new Date().toISOString()
}) {
    validateAnchorIdentifiers(transactionId, credId);

    const config = getHederaConfig(env);
    if (config.network !== 'testnet') {
        throw new Error('Anchoring is configured for Hedera Testnet only.');
    }
    if (!config.hcsTopicId) {
        throw new Error('Set HCS_TOPIC_ID before anchoring a Fabric transaction.');
    }

    let topicId;
    try {
        topicId = TopicId.fromString(config.hcsTopicId).toString();
    } catch (error) {
        throw new TypeError('HCS_TOPIC_ID is invalid.', { cause: error });
    }

    const historical = await getCommittedTransaction(
        contract,
        credId,
        transactionId
    );
    if (
        historical.transactionId !== transactionId ||
        historical.credId !== credId ||
        historical.record?.credId !== credId
    ) {
        throw new Error(
            'Fabric history did not return the exact requested transaction and diploma.'
        );
    }

    const verified = makeVerifiedFabricResult(historical);
    const fabricConfig = getFabricConfig(env);
    const message = buildAnchorMessage(verified, {
        fabricChannel: fabricConfig.channel,
        fabricChaincode: fabricConfig.chaincode
    });
    const recordHash = message.recordHash;

    return withAnchorJournal(journalPath, async ({ journal, save }) => {
        let entry = journal.anchors[transactionId];
        if (entry) {
            assertJournalEntryMatches(entry, {
                credId,
                topicId,
                recordHash,
                message
            });
            if (entry.status === 'confirmed' || entry.status === 'published') {
                return retrievePublishedAnchor({
                    entry,
                    expectedMessage: message,
                    getMessage,
                    env,
                    save
                });
            }
            if (!['unknown', 'pending'].includes(entry.status)) {
                throw new Error(`Unsupported anchor journal state: ${entry.status}.`);
            }
        } else {
            entry = {
                fabricTxId: transactionId,
                credId,
                recordHash,
                message,
                topicId,
                status: 'pending',
                hederaTransactionId: null,
                sequenceNumber: null,
                consensusTimestamp: null,
                attempts: [],
                createdAt: now(),
                updatedAt: now()
            };
            journal.anchors[transactionId] = entry;
            await save();
        }

        let activeHederaClient = hederaClient;
        let ownsHederaClient = false;
        if (!activeHederaClient) {
            try {
                activeHederaClient = createHederaClientImpl(env);
                ownsHederaClient = true;
            } catch (error) {
                entry.lastError = error.message;
                entry.updatedAt = now();
                await save();
                return workflowResult(entry, {
                    status: entry.status === 'unknown'
                        ? 'OUTCOME_UNKNOWN'
                        : 'PENDING_RETRY',
                    retryable: entry.status === 'pending',
                    error: error.message
                });
            }
        }

        try {
            let attempt = null;
            try {
                if (entry.status === 'unknown') {
                    const recovery = await resolveUnknownAttempt({
                        entry,
                        hederaClient: activeHederaClient,
                        queryReceipt,
                        getMessage,
                        expectedMessage: message,
                        env,
                        save,
                        now
                    });
                    if (recovery) return recovery;
                }

                const published = await publishAnchor(
                    activeHederaClient,
                    verified,
                    {
                        env,
                        onTransactionPrepared: async hederaTransactionId => {
                            attempt = addAttempt(entry, hederaTransactionId, now);
                            await save();
                        }
                    }
                );
                if (
                    published.fabricTxId !== transactionId ||
                    published.topicId !== topicId ||
                    typeof published.hederaTransactionId !== 'string' ||
                    published.hederaTransactionId.length === 0 ||
                    !/^[1-9]\d*$/.test(String(published.sequenceNumber || ''))
                ) {
                    throw new Error(
                        'HCS publish result does not match the requested anchor.'
                    );
                }
                if (
                    attempt?.hederaTransactionId &&
                    attempt.hederaTransactionId !== published.hederaTransactionId
                ) {
                    throw new Error(
                        'Persisted and returned Hedera transaction IDs do not match.'
                    );
                }

                attempt ??= addAttempt(
                    entry,
                    published.hederaTransactionId,
                    now
                );
                attempt.status = 'confirmed';
                attempt.sequenceNumber = String(published.sequenceNumber);
                entry.status = 'confirmed';
                entry.sequenceNumber = attempt.sequenceNumber;
                entry.hederaTransactionId = published.hederaTransactionId;
                entry.updatedAt = now();
                await save();

                return await retrievePublishedAnchor({
                    entry,
                    expectedMessage: message,
                    getMessage,
                    env,
                    save
                });
            } catch (error) {
                if (error.code === 'HCS_ANCHOR_MISMATCH') throw error;
                if (attempt) {
                    const definitelyFailed =
                        error.definitiveFailure === true ||
                        error.stage === 'transaction preparation';
                    attempt.status = definitelyFailed ? 'failed' : 'unknown';
                    attempt.error = error.message;
                    entry.status = definitelyFailed ? 'pending' : 'unknown';
                    entry.hederaTransactionId =
                        error.hederaTransactionId ||
                        attempt.hederaTransactionId;
                } else {
                    entry.status = 'pending';
                }
                entry.updatedAt = now();
                await save();
                return workflowResult(entry, {
                    status: entry.status === 'unknown'
                        ? 'OUTCOME_UNKNOWN'
                        : 'PENDING_RETRY',
                    retryable: entry.status === 'pending',
                    hederaTransactionId: entry.hederaTransactionId,
                    error: error.message
                });
            }
        } finally {
            if (ownsHederaClient) activeHederaClient.close();
        }
    });
}
