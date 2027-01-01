import { getCommittedDiplomaTransaction } from '../fabric/fabricDiplomaService.js';
import { getFabricConfig } from '../fabric/fabricClient.js';
import { getHederaConfig } from '../hedera/hederaClient.js';
import { findHcsAnchors } from '../hedera/mirrorNodeClient.js';
import { hashDiplomaRecord } from '../utils/hash.js';

const fabricTransactionIdPattern = /^[a-f0-9]{64}$/;
const opaqueCredentialIdPattern = /^(?:DIPLOMA-(?:[A-Za-z0-9]+-)?\d{1,20}|DEMO-\d{1,20}|CONNECTOR-\d{1,20})$/;

function resultBase(status, selector, anchors, diagnostics, invalidMessageCount = 0) {
    const recordIntegrity = ['VERIFIED', 'MISMATCH'].includes(status)
        ? status
        : 'UNDETERMINED';
    return {
        status,
        query: { type: selector },
        anchorCount: anchors.length,
        invalidHcsMessageCount: invalidMessageCount,
        anchors,
        diagnostics,
        recordIntegrity,
        presenterIdentity: 'NOT_VERIFIED',
        diplomaValidity: 'NOT_ASSESSED',
        scopeNote:
            'This verifies record integrity only; it does not prove presenter identity or current diploma validity.'
    };
}

function diagnostic(code, message, stage) {
    return { code, message, stage };
}

export function validateVerificationInput({ transactionId, credId }) {
    const hasTransactionId = transactionId !== undefined;
    const hasCredId = credId !== undefined;
    const selector = hasTransactionId ? 'fabricTransactionId' : 'credId';

    if (hasTransactionId === hasCredId) {
        return {
            selector: 'unspecified',
            error: diagnostic(
                'INVALID_QUERY',
                'Provide exactly one Fabric transaction ID or diploma credential ID.',
                'input-validation'
            )
        };
    }
    if (
        hasTransactionId &&
        (typeof transactionId !== 'string' ||
            !fabricTransactionIdPattern.test(transactionId))
    ) {
        return {
            selector,
            error: diagnostic(
                'INVALID_TRANSACTION_ID',
                'Fabric transaction ID must be 64 lowercase hexadecimal characters.',
                'input-validation'
            )
        };
    }
    if (
        hasCredId &&
        (typeof credId !== 'string' ||
            !opaqueCredentialIdPattern.test(credId))
    ) {
        return {
            selector,
            error: diagnostic(
                'INVALID_CREDENTIAL_ID',
                'Credential ID must use an approved opaque synthetic format.',
                'input-validation'
            )
        };
    }
    return { selector, error: null };
}

export function createVerificationFailureResult(selector, code, message, stage) {
    return resultBase(
        'ERROR',
        selector,
        [],
        [diagnostic(code, message, stage)]
    );
}

function incompleteHistoryError(error) {
    return error?.stage === 'history validation' ||
        /invalid JSON for GetDiplomaHistory|did not return an array|did not return the requested diploma/i
            .test(error?.message || '');
}

function verificationStatus(anchorResults) {
    if (anchorResults.some(result => result.status === 'MISMATCH')) {
        return 'MISMATCH';
    }
    if (anchorResults.some(result => result.status === 'ERROR')) {
        return 'ERROR';
    }
    if (anchorResults.some(result => result.status === 'INCOMPLETE')) {
        return 'INCOMPLETE';
    }
    return 'VERIFIED';
}

export function createVerificationService({
    findAnchors = findHcsAnchors,
    getCommittedTransaction = getCommittedDiplomaTransaction,
    hashRecord = hashDiplomaRecord
} = {}) {
    return {
        async verify({
            contract,
            transactionId,
            credId,
            env = process.env
        }) {
            const { selector, error: inputError } = validateVerificationInput({
                transactionId,
                credId
            });
            if (inputError) {
                return resultBase('ERROR', selector, [], [inputError]);
            }

            const hederaConfig = getHederaConfig(env);
            if (hederaConfig.network !== 'testnet' || !hederaConfig.hcsTopicId) {
                return resultBase(
                    'ERROR',
                    selector,
                    [],
                    [diagnostic(
                        'HCS_CONFIGURATION_MISSING',
                        'Configure Hedera Testnet and HCS_TOPIC_ID before verification.',
                        'configuration'
                    )]
                );
            }

            let fabricConfig;
            try {
                fabricConfig = getFabricConfig(env);
            } catch {
                return createVerificationFailureResult(
                    selector,
                    'FABRIC_CONFIGURATION_INVALID',
                    'Fabric verification configuration is invalid.',
                    'configuration'
                );
            }
            let discovery;
            try {
                discovery = await findAnchors({
                    topicId: hederaConfig.hcsTopicId,
                    fabricTxId: transactionId,
                    credId,
                    fabricChannel: fabricConfig.channel,
                    fabricChaincode: fabricConfig.chaincode,
                    env
                });
            } catch {
                return resultBase(
                    'ERROR',
                    selector,
                    [],
                    [diagnostic(
                        'HCS_LOOKUP_FAILED',
                        'HCS topic messages could not be retrieved.',
                        'hcs-anchor-search'
                    )]
                );
            }

            if (!Array.isArray(discovery?.anchors)) {
                return createVerificationFailureResult(
                    selector,
                    'INVALID_HCS_RESPONSE',
                    'HCS anchor lookup returned an invalid response.',
                    'hcs-anchor-search'
                );
            }
            const anchors = discovery.anchors;
            const invalidMessageCount = Number.isInteger(
                discovery?.invalidMessageCount
            ) && discovery.invalidMessageCount >= 0
                ? discovery.invalidMessageCount
                : null;
            if (invalidMessageCount === null) {
                return createVerificationFailureResult(
                    selector,
                    'INVALID_HCS_RESPONSE',
                    'HCS anchor lookup returned an invalid response.',
                    'hcs-anchor-search'
                );
            }

            if (anchors.length === 0) {
                if (invalidMessageCount > 0) {
                    return resultBase(
                        'INCOMPLETE',
                        selector,
                        [],
                        [diagnostic(
                            'INVALID_HCS_MESSAGES',
                            'The topic contains messages that could not be validated as diploma anchors.',
                            'hcs-anchor-search'
                        )],
                        invalidMessageCount
                    );
                }
                return resultBase(
                    'NOT_FOUND',
                    selector,
                    [],
                    [diagnostic(
                        'ANCHOR_NOT_FOUND',
                        'No matching Fabric anchor was found in the configured HCS topic.',
                        'hcs-anchor-search'
                    )]
                );
            }

            const anchorResults = [];
            for (const anchor of anchors) {
                const message = anchor?.message;
                const base = {
                    topicId: anchor?.topicId || hederaConfig.hcsTopicId,
                    sequenceNumber: anchor?.sequenceNumber || null,
                    consensusTimestamp: anchor?.consensusTimestamp || null,
                    fabricTransactionId: message?.fabricTxId || null,
                    diplomaCredentialId: message?.credId || null,
                    anchoredDigest: message?.recordHash || null,
                    calculatedDigest: null,
                    status: 'INCOMPLETE',
                    diagnostic: null
                };

                if (
                    !message ||
                    message.fabricChannel !== fabricConfig.channel ||
                    message.fabricChaincode !== fabricConfig.chaincode ||
                    (transactionId && message.fabricTxId !== transactionId) ||
                    (credId && message.credId !== credId)
                ) {
                    base.diagnostic = diagnostic(
                        'ANCHOR_CONTEXT_MISMATCH',
                        'HCS anchor does not match the requested Fabric context.',
                        'hcs-anchor-validation'
                    );
                    anchorResults.push(base);
                    continue;
                }

                let historical;
                try {
                    historical = await getCommittedTransaction(
                        contract,
                        message.credId,
                        message.fabricTxId
                    );
                } catch (error) {
                    base.status = incompleteHistoryError(error)
                        ? 'INCOMPLETE'
                        : 'ERROR';
                    base.diagnostic = diagnostic(
                        incompleteHistoryError(error)
                            ? 'FABRIC_HISTORY_ENTRY_UNAVAILABLE'
                            : 'FABRIC_HISTORY_READ_FAILED',
                        incompleteHistoryError(error)
                            ? 'The exact Fabric history version referenced by this anchor is unavailable.'
                            : 'Fabric history could not be retrieved.',
                        'fabric-history-read'
                    );
                    anchorResults.push(base);
                    continue;
                }

                if (
                    historical?.transactionId !== message.fabricTxId ||
                    historical?.credId !== message.credId ||
                    historical?.record?.credId !== message.credId
                ) {
                    base.diagnostic = diagnostic(
                        'FABRIC_HISTORY_ENTRY_MISMATCH',
                        'Fabric history did not return the exact transaction and credential referenced by the anchor.',
                        'fabric-history-validation'
                    );
                    anchorResults.push(base);
                    continue;
                }

                try {
                    base.calculatedDigest = hashRecord(historical.record);
                } catch (error) {
                    base.status = error instanceof TypeError
                        ? 'INCOMPLETE'
                        : 'ERROR';
                    base.diagnostic = diagnostic(
                        error instanceof TypeError
                            ? 'INVALID_FABRIC_RECORD'
                            : 'RECORD_HASH_FAILED',
                        error instanceof TypeError
                            ? 'The historical Fabric record does not match the canonical diploma schema.'
                            : 'The historical Fabric record digest could not be calculated.',
                        'record-canonicalization'
                    );
                    anchorResults.push(base);
                    continue;
                }

                if (base.calculatedDigest === base.anchoredDigest) {
                    base.status = 'VERIFIED';
                    base.diagnostic = diagnostic(
                        'DIGEST_MATCH',
                        'The exact Fabric history record matches the digest in the HCS anchor.',
                        'digest-comparison'
                    );
                } else {
                    base.status = 'MISMATCH';
                    base.diagnostic = diagnostic(
                        'DIGEST_MISMATCH',
                        'The exact Fabric history record does not match the digest in the HCS anchor.',
                        'digest-comparison'
                    );
                }
                anchorResults.push(base);
            }

            const status = verificationStatus(anchorResults);
            return resultBase(
                status,
                selector,
                anchorResults,
                anchorResults
                    .filter(anchor => anchor.status !== 'VERIFIED')
                    .map(anchor => anchor.diagnostic),
                invalidMessageCount
            );
        }
    };
}
