import { canonicalizeDiplomaRecord } from '../utils/canonicalize.js';
import {
    getCommittedDiplomaTransaction
} from '../fabric/fabricDiplomaService.js';
import {
    createHederaClient,
    getHederaConfig
} from '../hedera/hederaClient.js';
import { Status } from '@hiero-ledger/sdk';
import {
    findCredentialNfts,
    getCredentialNft,
    getTokenDetails,
    getTokenRelationship
} from '../hedera/nftMirrorClient.js';
import { getHederaTransactionReceipt } from '../hedera/transactionReceiptClient.js';
import {
    getRevocationJournalPath,
    withRevocationEntry
} from './revocationJournal.js';
import { buildAtomicRevocationWipe } from './wipeTransaction.js';

const fabricTransactionIdPattern = /^[a-f0-9]{64}$/;
const credentialIdPattern = /^DIPLOMA-\d{3}$/;
const unknownReceiptStatuses = new Set([
    'UNKNOWN',
    'RECEIPT_NOT_FOUND',
    'NOT_RECEIVED',
    'PLATFORM_NOT_ACTIVE',
    'BUSY'
]);
const knownReceiptStatuses = new Set(
    Object.values(Status)
        .map(value => value.toString())
);

function addEvent(entry, stage, outcome, code) {
    entry.events.push({
        at: new Date().toISOString(),
        stage,
        outcome,
        code
    });
}

function resultFor(entry, status, diagnostic = null) {
    const latestAttempt = entry?.hederaAttempts.at(-1);
    return {
        status,
        fabricTransactionId: entry?.fabricTransactionId || null,
        credId: entry?.credId || null,
        fabric: entry?.fabric || null,
        nft: entry?.tokenId && entry?.serialNumber
            ? {
                tokenId: entry.tokenId,
                serialNumber: entry.serialNumber,
                owner: entry.owner || null,
                deleted: entry.nftDeleted ?? null
            }
            : null,
        hederaTransactionId: latestAttempt?.transactionId || null,
        attemptCount: entry?.hederaAttempts.length || 0,
        diagnostics: diagnostic ? [diagnostic] : [],
        auditTrail: entry?.events || []
    };
}

function safeSerial(serialNumber, env) {
    const serial = Number(serialNumber);
    const protectedSerial = env.DIPLOMA_001_SERIAL?.trim()
        ? Number(env.DIPLOMA_001_SERIAL)
        : null;
    if (
        !Number.isSafeInteger(serial) ||
        serial <= 1 ||
        (protectedSerial !== null &&
            (!Number.isSafeInteger(protectedSerial) ||
                protectedSerial < 1 ||
                serial === protectedSerial))
    ) {
        throw new Error('Protected or invalid NFT serial.');
    }
    return String(serial);
}

function tokenConfigurationError(token, config) {
    if (!token || typeof token !== 'object') {
        return 'Mirror Node did not return valid NFT collection details.';
    }
    if (token.type !== 'NON_FUNGIBLE_UNIQUE') {
        return 'Configured token is not a non-fungible token collection.';
    }
    if (token.deleted) {
        return 'Configured NFT collection is deleted.';
    }
    if (token.treasury_account_id !== config.operatorId) {
        return 'Configured Hedera operator is not the NFT collection treasury.';
    }
    if (!token.freeze_key || !token.wipe_key) {
        return 'NFT collection does not expose the required freeze and wipe keys.';
    }
    return null;
}

function validateFabricRevocation(committed, transactionId, credId) {
    if (
        committed?.transactionId !== transactionId ||
        committed?.credId !== credId ||
        committed?.record?.credId !== credId
    ) {
        const error = new Error(
            'Fabric history did not match the requested transaction and credential.'
        );
        error.code = 'FABRIC_HISTORY_MISMATCH';
        throw error;
    }
    try {
        canonicalizeDiplomaRecord(committed.record);
    } catch (cause) {
        const error = new Error('Fabric history returned an invalid diploma record.', {
            cause
        });
        error.code = 'FABRIC_RECORD_INVALID';
        throw error;
    }
    if (
        committed.record.status !== 'REVOKED' ||
        typeof committed.record.revokedAt !== 'string'
    ) {
        const error = new Error(
            'The specified Fabric transaction is not a committed REVOKED record version.'
        );
        error.code = 'FABRIC_RECORD_NOT_REVOKED';
        throw error;
    }
}

function createDiagnostic(stage, code, message) {
    return { stage, code, message };
}

function isPendingReceipt(receipt) {
    return !receipt?.status ||
        !knownReceiptStatuses.has(receipt.status) ||
        unknownReceiptStatuses.has(receipt.status);
}

function normalizeOperator(client, operatorId) {
    const actualOperatorId = client?.operatorAccountId?.toString();
    if (
        actualOperatorId !== operatorId ||
        !client?.operatorPublicKey
    ) {
        throw new Error('Hedera client does not use the configured NFT operator.');
    }
}

function updateNft(entry, nft) {
    entry.owner = nft.owner;
    entry.nftDeleted = nft.deleted;
}

function updateAttemptStatus(entry, attempt, status, receiptStatus = null) {
    attempt.status = status;
    if (receiptStatus) attempt.receiptStatus = receiptStatus;
    entry.state = status;
}

export function createRevocationService({
    getCommittedTransaction = getCommittedDiplomaTransaction,
    createClient = createHederaClient,
    getTokenDetailsImpl = getTokenDetails,
    findCredentialNftsImpl = findCredentialNfts,
    getCredentialNftImpl = getCredentialNft,
    getTokenRelationshipImpl = getTokenRelationship,
    getReceipt = getHederaTransactionReceipt,
    buildWipe = buildAtomicRevocationWipe,
    executeWipe = (transaction, client) => transaction.execute(client),
    journalPath = getRevocationJournalPath(),
    now = () => new Date().toISOString()
} = {}) {
    async function syncRevocation({
        contract,
        transactionId,
        credId,
        env = process.env
    }) {
        if (!fabricTransactionIdPattern.test(transactionId || '')) {
            return resultFor(null, 'ERROR', createDiagnostic(
                'input-validation',
                'INVALID_FABRIC_TRANSACTION_ID',
                'Fabric transaction ID must be a 64-character lowercase hexadecimal value.'
            ));
        }
        if (!credentialIdPattern.test(credId || '')) {
            return resultFor(null, 'ERROR', createDiagnostic(
                'input-validation',
                'INVALID_CREDENTIAL_ID',
                'Credential ID must match the existing DIPLOMA-### mint format.'
            ));
        }

        try {
            return await withRevocationEntry(
                journalPath,
                transactionId,
                credId,
                async (entry, save) => {
                    let committed;
                    try {
                        committed = await getCommittedTransaction(
                            contract,
                            credId,
                            transactionId
                        );
                        validateFabricRevocation(committed, transactionId, credId);
                    } catch (error) {
                        const missingHistory = error?.stage === 'history validation';
                        const incomplete = missingHistory || [
                            'FABRIC_HISTORY_MISMATCH',
                            'FABRIC_RECORD_INVALID',
                            'FABRIC_RECORD_NOT_REVOKED'
                        ].includes(error?.code);
                        const failureCode = missingHistory
                            ? 'FABRIC_REVOCATION_HISTORY_NOT_FOUND'
                            : error?.code || 'FABRIC_REVOCATION_NOT_VERIFIED';
                        entry.state = incomplete ? 'incomplete' : 'error';
                        addEvent(
                            entry,
                            'fabric-history',
                            'failed',
                            failureCode
                        );
                        await save();
                        return resultFor(entry, incomplete ? 'INCOMPLETE' : 'ERROR',
                            createDiagnostic(
                                'fabric-history',
                                failureCode,
                                missingHistory
                                    ? 'No matching committed Fabric history version was found.'
                                    : error?.code === 'FABRIC_RECORD_NOT_REVOKED'
                                        ? 'The exact Fabric history version is not in REVOKED status.'
                                        : error?.code === 'FABRIC_RECORD_INVALID'
                                            ? 'The exact Fabric history version is malformed.'
                                            : 'The exact Fabric transaction could not be verified as a valid REVOKED record version.'
                            ));
                    }

                    entry.fabric = {
                        transactionId,
                        recordStatus: committed.record.status,
                        committed: true,
                        validated: true,
                        validationEvidence:
                            'Matching GetDiplomaHistory version for the credential key.'
                    };
                    addEvent(entry, 'fabric-history', 'verified', 'FABRIC_REVOKED_VERSION_VERIFIED');
                    await save();

                    const config = getHederaConfig(env);
                    if (
                        config.network !== 'testnet' ||
                        !config.operatorId ||
                        !config.tokenId
                    ) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'hedera-configuration', 'failed', 'HEDERA_CONFIGURATION_INCOMPLETE');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'hedera-configuration',
                            'HEDERA_CONFIGURATION_INCOMPLETE',
                            'Set Hedera Testnet, OPERATOR_ID, and TOKEN_ID in the integration environment.'
                        ));
                    }

                    let token;
                    try {
                        token = await getTokenDetailsImpl(config.tokenId, { env });
                    } catch {
                        entry.state = 'error';
                        addEvent(entry, 'token-validation', 'failed', 'TOKEN_MIRROR_LOOKUP_FAILED');
                        await save();
                        return resultFor(entry, 'ERROR', createDiagnostic(
                            'token-validation',
                            'TOKEN_MIRROR_LOOKUP_FAILED',
                            'The configured NFT collection could not be verified through Hedera Mirror Node.'
                        ));
                    }
                    const tokenError = tokenConfigurationError(token, config);
                    if (tokenError) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'token-validation', 'failed', 'TOKEN_CONFIGURATION_UNSAFE');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'token-validation',
                            'TOKEN_CONFIGURATION_UNSAFE',
                            tokenError
                        ));
                    }

                    let mapping;
                    try {
                        mapping = await findCredentialNftsImpl(config.tokenId, credId, { env });
                    } catch {
                        entry.state = 'error';
                        addEvent(entry, 'nft-mapping', 'failed', 'NFT_MAPPING_LOOKUP_FAILED');
                        await save();
                        return resultFor(entry, 'ERROR', createDiagnostic(
                            'nft-mapping',
                            'NFT_MAPPING_LOOKUP_FAILED',
                            'The NFT collection could not be scanned for the exact credential metadata.'
                        ));
                    }

                    if (
                        mapping?.tokenId !== token.token_id ||
                        mapping?.credId !== credId ||
                        !Array.isArray(mapping.matches) ||
                        !Array.isArray(mapping.protectedMatches)
                    ) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'nft-mapping', 'failed', 'NFT_MAPPING_RESPONSE_INVALID');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'nft-mapping',
                            'NFT_MAPPING_RESPONSE_INVALID',
                            'The NFT mapping response did not match the configured collection and credential.'
                        ));
                    }

                    let mappedNft;
                    if (mapping.matches.length > 1) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'nft-mapping', 'failed', 'NFT_CREDENTIAL_MAPPING_AMBIGUOUS');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'nft-mapping',
                            'NFT_CREDENTIAL_MAPPING_AMBIGUOUS',
                            'Multiple NFTs have the same credential metadata; no NFT was selected.'
                        ));
                    }
                    if (mapping.protectedMatches.length > 1) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'nft-mapping', 'failed', 'PROTECTED_NFT_MAPPING_AMBIGUOUS');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'nft-mapping',
                            'PROTECTED_NFT_MAPPING_AMBIGUOUS',
                            'The protected DIPLOMA-001 NFT mapping is ambiguous; no NFT was selected.'
                        ));
                    }
                    if (mapping.matches.length === 1) {
                        mappedNft = mapping.matches[0];
                        if (
                            (entry.tokenId && entry.tokenId !== mappedNft.tokenId) ||
                            (entry.serialNumber &&
                                entry.serialNumber !== mappedNft.serialNumber)
                        ) {
                            entry.state = 'incomplete';
                            addEvent(entry, 'nft-mapping', 'failed', 'NFT_CREDENTIAL_MAPPING_CHANGED');
                            await save();
                            return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                                'nft-mapping',
                                'NFT_CREDENTIAL_MAPPING_CHANGED',
                                'The on-ledger credential mapping differs from the mapping recorded for this Fabric transaction.'
                            ));
                        }
                    } else if (entry.tokenId && entry.serialNumber) {
                        mappedNft = {
                            tokenId: entry.tokenId,
                            serialNumber: entry.serialNumber,
                            owner: entry.owner || null,
                            deleted: entry.nftDeleted ?? false,
                            metadataMatches: true
                        };
                    } else {
                        entry.state = 'incomplete';
                        addEvent(entry, 'nft-mapping', 'failed', 'NFT_CREDENTIAL_MAPPING_NOT_FOUND');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'nft-mapping',
                            'NFT_CREDENTIAL_MAPPING_NOT_FOUND',
                            'No NFT with exact credential metadata was found in the configured collection.'
                        ));
                    }

                    let serialNumber;
                    try {
                        serialNumber = safeSerial(mappedNft.serialNumber, env);
                    } catch {
                        entry.state = 'incomplete';
                        addEvent(entry, 'nft-mapping', 'failed', 'NFT_SERIAL_PROTECTED_OR_INVALID');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'nft-mapping',
                            'NFT_SERIAL_PROTECTED_OR_INVALID',
                            'The resolved NFT serial is invalid or protected by the existing wipe safety rule.'
                        ));
                    }
                    if (
                        mapping.protectedMatches.some(
                            nft => nft.serialNumber === serialNumber
                        )
                    ) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'nft-mapping', 'failed', 'NFT_SERIAL_PROTECTED_OR_INVALID');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'nft-mapping',
                            'NFT_SERIAL_PROTECTED_OR_INVALID',
                            'The resolved serial belongs to the existing protected DIPLOMA-001 NFT.'
                        ));
                    }

                    entry.tokenId = mappedNft.tokenId;
                    entry.serialNumber = serialNumber;
                    await save();

                    let nft;
                    try {
                        nft = await getCredentialNftImpl(
                            entry.tokenId,
                            entry.serialNumber,
                            credId,
                            { env }
                        );
                    } catch {
                        entry.state = 'error';
                        addEvent(entry, 'nft-validation', 'failed', 'NFT_MIRROR_LOOKUP_FAILED');
                        await save();
                        return resultFor(entry, 'ERROR', createDiagnostic(
                            'nft-validation',
                            'NFT_MIRROR_LOOKUP_FAILED',
                            'The resolved NFT could not be verified through Hedera Mirror Node.'
                        ));
                    }
                    if (
                        nft.tokenId !== entry.tokenId ||
                        nft.serialNumber !== entry.serialNumber ||
                        nft.metadataMatches !== true ||
                        mappedNft.metadataMatches !== true ||
                        (mappedNft.owner && nft.owner !== mappedNft.owner)
                    ) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'nft-validation', 'failed', 'NFT_IDENTITY_MISMATCH');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'nft-validation',
                            'NFT_IDENTITY_MISMATCH',
                            'The NFT token, serial, owner, or exact credential metadata changed during resolution.'
                        ));
                    }
                    updateNft(entry, nft);

                    if (entry.state === 'wiped') {
                        if (nft.deleted) {
                            addEvent(entry, 'nft-verification', 'verified', 'PREVIOUS_WIPE_CONFIRMED');
                            await save();
                            return resultFor(entry, 'ALREADY_WIPED');
                        }
                        entry.state = 'error';
                        addEvent(entry, 'nft-verification', 'failed', 'WIPE_AUDIT_CONFLICT');
                        await save();
                        return resultFor(entry, 'ERROR', createDiagnostic(
                            'nft-verification',
                            'WIPE_AUDIT_CONFLICT',
                            'The journal records a successful wipe but Mirror Node reports the NFT as active.'
                        ));
                    }

                    const clientForAttempt = async () => {
                        const client = createClient(env);
                        try {
                            normalizeOperator(client, config.operatorId);
                        } catch (error) {
                            client.close?.();
                            throw error;
                        }
                        return client;
                    };

                    const lastAttempt = entry.hederaAttempts.at(-1);
                    const pendingAttempt = ['submitting', 'unknown'].includes(lastAttempt?.status)
                        ? lastAttempt
                        : null;
                    if (pendingAttempt) {
                        let client;
                        try {
                            client = await clientForAttempt();
                        } catch {
                            entry.state = 'unknown';
                            addEvent(entry, 'wipe-reconciliation', 'deferred', 'HEDERA_CLIENT_UNAVAILABLE');
                            await save();
                            return resultFor(entry, 'PENDING', createDiagnostic(
                                'wipe-reconciliation',
                                'HEDERA_CLIENT_UNAVAILABLE',
                                'The configured operator client could not be created to reconcile the previous wipe attempt.'
                            ));
                        }
                        let receipt;
                        try {
                            receipt = await getReceipt(
                                client,
                                pendingAttempt.transactionId
                            );
                        } catch {
                            entry.state = 'unknown';
                            addEvent(entry, 'wipe-reconciliation', 'deferred', 'HEDERA_WIPE_RECEIPT_UNAVAILABLE');
                            await save();
                            return resultFor(entry, 'PENDING', createDiagnostic(
                                'wipe-reconciliation',
                                'HEDERA_WIPE_RECEIPT_UNAVAILABLE',
                                'The previous wipe receipt could not be retrieved; it will not be resubmitted.'
                            ));
                        } finally {
                            client.close?.();
                        }

                        if (receipt.successful) {
                            updateAttemptStatus(entry, pendingAttempt, 'confirmed', receipt.status);
                            addEvent(entry, 'wipe-reconciliation', 'confirmed', 'HEDERA_WIPE_RECEIPT_SUCCESS');
                            await save();
                        } else if (isPendingReceipt(receipt)) {
                            entry.state = 'unknown';
                            addEvent(entry, 'wipe-reconciliation', 'deferred', 'HEDERA_WIPE_RECEIPT_PENDING');
                            await save();
                            return resultFor(entry, 'PENDING', createDiagnostic(
                                'wipe-reconciliation',
                                'HEDERA_WIPE_RECEIPT_PENDING',
                                'The previous Hedera wipe transaction has no definitive receipt; it will not be resubmitted.'
                            ));
                        } else {
                            updateAttemptStatus(entry, pendingAttempt, 'failed', receipt.status);
                            pendingAttempt.errorCode = 'HEDERA_WIPE_TRANSACTION_FAILED';
                            addEvent(entry, 'wipe-reconciliation', 'failed', 'HEDERA_WIPE_TRANSACTION_FAILED');
                            await save();
                            if (nft.deleted) {
                                entry.state = 'already-deleted-unverified';
                                addEvent(entry, 'nft-verification', 'deferred', 'NFT_ALREADY_DELETED_UNVERIFIED');
                                await save();
                                return resultFor(entry, 'ALREADY_DELETED', createDiagnostic(
                                    'nft-verification',
                                    'NFT_ALREADY_DELETED_UNVERIFIED',
                                    'The NFT is deleted, but the journal does not contain a successful wipe receipt for this operation.'
                                ));
                            }
                            return resultFor(entry, 'RETRYABLE_FAILURE', createDiagnostic(
                                'wipe-reconciliation',
                                'HEDERA_WIPE_TRANSACTION_FAILED',
                                'The prior wipe transaction definitively failed. Rerun the command to revalidate state and retry.'
                            ));
                        }
                    }

                    if (entry.state === 'confirmed') {
                        if (nft.deleted) {
                            entry.state = 'wiped';
                            if (lastAttempt) lastAttempt.status = 'wiped';
                            addEvent(entry, 'nft-verification', 'verified', 'HEDERA_WIPE_VERIFIED');
                            await save();
                            return resultFor(entry, 'WIPED');
                        }
                        addEvent(entry, 'nft-verification', 'pending', 'NFT_DELETION_NOT_YET_VISIBLE');
                        await save();
                        return resultFor(entry, 'PENDING_VERIFICATION', createDiagnostic(
                            'nft-verification',
                            'NFT_DELETION_NOT_YET_VISIBLE',
                            'The wipe receipt succeeded, but Mirror Node has not yet reported the NFT as deleted.'
                        ));
                    }

                    if (nft.deleted) {
                        entry.state = 'already-deleted-unverified';
                        addEvent(entry, 'nft-verification', 'deferred', 'NFT_ALREADY_DELETED_UNVERIFIED');
                        await save();
                        return resultFor(entry, 'ALREADY_DELETED', createDiagnostic(
                            'nft-verification',
                            'NFT_ALREADY_DELETED_UNVERIFIED',
                            'The NFT is already deleted and no successful wipe receipt is recorded for this operation.'
                        ));
                    }

                    let relationship;
                    try {
                        relationship = await getTokenRelationshipImpl(
                            nft.owner,
                            entry.tokenId,
                            { env }
                        );
                    } catch {
                        entry.state = 'error';
                        addEvent(entry, 'freeze-validation', 'failed', 'TOKEN_RELATIONSHIP_LOOKUP_FAILED');
                        await save();
                        return resultFor(entry, 'ERROR', createDiagnostic(
                            'freeze-validation',
                            'TOKEN_RELATIONSHIP_LOOKUP_FAILED',
                            'The NFT owner token relationship could not be verified through Hedera Mirror Node.'
                        ));
                    }
                    if (
                        !relationship ||
                        relationship.tokenId !== entry.tokenId ||
                        relationship.accountId !== nft.owner ||
                        relationship.freezeStatus !== 'FROZEN'
                    ) {
                        entry.state = 'incomplete';
                        addEvent(entry, 'freeze-validation', 'failed', 'NFT_OWNER_NOT_FROZEN');
                        await save();
                        return resultFor(entry, 'INCOMPLETE', createDiagnostic(
                            'freeze-validation',
                            'NFT_OWNER_NOT_FROZEN',
                            'The NFT owner must already be frozen for this token; no wipe was submitted.'
                        ));
                    }

                    let client;
                    try {
                        client = await clientForAttempt();
                    } catch {
                        entry.state = 'error';
                        addEvent(entry, 'hedera-client', 'failed', 'HEDERA_CLIENT_UNAVAILABLE');
                        await save();
                        return resultFor(entry, 'ERROR', createDiagnostic(
                            'hedera-client',
                            'HEDERA_CLIENT_UNAVAILABLE',
                            'The configured Hedera Testnet operator client could not be created.'
                        ));
                    }

                    try {
                        let transaction;
                        let hederaTransactionId;
                        try {
                            transaction = await buildWipe(
                                client,
                                {
                                    tokenId: entry.tokenId,
                                    serialNumber: entry.serialNumber,
                                    owner: nft.owner,
                                    freezeStatus: relationship.freezeStatus
                                },
                                {
                                    protectedSerial: env.DIPLOMA_001_SERIAL?.trim()
                                        ? env.DIPLOMA_001_SERIAL
                                        : undefined
                                }
                            );
                            await transaction.freezeWith(client);
                            hederaTransactionId = transaction.transactionId?.toString();
                            if (!hederaTransactionId) {
                                throw new Error(
                                    'Hedera wipe transaction ID was not available after freezing.'
                                );
                            }
                        } catch {
                            entry.state = 'error';
                            addEvent(entry, 'wipe-transaction-build', 'failed', 'HEDERA_WIPE_TRANSACTION_BUILD_FAILED');
                            await save();
                            return resultFor(entry, 'ERROR', createDiagnostic(
                                'wipe-transaction-build',
                                'HEDERA_WIPE_TRANSACTION_BUILD_FAILED',
                                'A safe Hedera wipe transaction could not be built or frozen.'
                            ));
                        }

                        const attempt = {
                            transactionId: hederaTransactionId,
                            status: 'submitting',
                            receiptStatus: null,
                            errorCode: null,
                            submittedAt: now()
                        };
                        entry.hederaAttempts.push(attempt);
                        entry.state = 'submitting';
                        addEvent(entry, 'wipe-submission', 'submitting', 'HEDERA_WIPE_SUBMISSION_STARTED');
                        await save();

                        try {
                            await executeWipe(transaction, client);
                        } catch {
                            attempt.status = 'unknown';
                            attempt.errorCode = 'HEDERA_WIPE_SUBMISSION_OUTCOME_UNKNOWN';
                            entry.state = 'unknown';
                            addEvent(entry, 'wipe-submission', 'unknown', 'HEDERA_WIPE_SUBMISSION_OUTCOME_UNKNOWN');
                            await save();
                            return resultFor(entry, 'PENDING', createDiagnostic(
                                'wipe-submission',
                                'HEDERA_WIPE_SUBMISSION_OUTCOME_UNKNOWN',
                                'The Hedera submission outcome is unknown. The recorded transaction ID must be reconciled before any retry.'
                            ));
                        }

                        let receipt;
                        try {
                            receipt = await getReceipt(client, hederaTransactionId);
                        } catch {
                            attempt.status = 'unknown';
                            attempt.errorCode = 'HEDERA_WIPE_RECEIPT_UNAVAILABLE';
                            entry.state = 'unknown';
                            addEvent(entry, 'wipe-receipt', 'pending', 'HEDERA_WIPE_RECEIPT_UNAVAILABLE');
                            await save();
                            return resultFor(entry, 'PENDING', createDiagnostic(
                                'wipe-receipt',
                                'HEDERA_WIPE_RECEIPT_UNAVAILABLE',
                                'The wipe was submitted, but its receipt is unavailable. Do not submit another wipe until this transaction is reconciled.'
                            ));
                        }

                        if (receipt.successful) {
                            updateAttemptStatus(entry, attempt, 'confirmed', receipt.status);
                            addEvent(entry, 'wipe-receipt', 'confirmed', 'HEDERA_WIPE_RECEIPT_SUCCESS');
                            await save();
                            let refreshedNft;
                            try {
                                refreshedNft = await getCredentialNftImpl(
                                    entry.tokenId,
                                    entry.serialNumber,
                                    credId,
                                    { env }
                                );
                            } catch {
                                entry.state = 'confirmed';
                                addEvent(entry, 'nft-verification', 'pending', 'NFT_MIRROR_VERIFICATION_UNAVAILABLE');
                                await save();
                                return resultFor(entry, 'PENDING_VERIFICATION', createDiagnostic(
                                    'nft-verification',
                                    'NFT_MIRROR_VERIFICATION_UNAVAILABLE',
                                    'The wipe receipt succeeded, but the final NFT state could not yet be verified.'
                                ));
                            }
                            updateNft(entry, refreshedNft);
                            if (
                                refreshedNft.tokenId !== entry.tokenId ||
                                refreshedNft.serialNumber !== entry.serialNumber ||
                                refreshedNft.metadataMatches !== true
                            ) {
                                entry.state = 'confirmed';
                                addEvent(entry, 'nft-verification', 'failed', 'NFT_IDENTITY_MISMATCH');
                                await save();
                                return resultFor(entry, 'PENDING_VERIFICATION', createDiagnostic(
                                    'nft-verification',
                                    'NFT_IDENTITY_MISMATCH',
                                    'Mirror Node returned an NFT that did not match the submitted wipe target.'
                                ));
                            }
                            if (!refreshedNft.deleted) {
                                entry.state = 'confirmed';
                                addEvent(entry, 'nft-verification', 'pending', 'NFT_DELETION_NOT_YET_VISIBLE');
                                await save();
                                return resultFor(entry, 'PENDING_VERIFICATION', createDiagnostic(
                                    'nft-verification',
                                    'NFT_DELETION_NOT_YET_VISIBLE',
                                    'The receipt succeeded, but Mirror Node has not yet reported the NFT as deleted.'
                                ));
                            }

                            entry.state = 'wiped';
                            attempt.status = 'wiped';
                            addEvent(entry, 'nft-verification', 'verified', 'HEDERA_WIPE_VERIFIED');
                            await save();
                            return resultFor(entry, 'WIPED');
                        }

                        attempt.receiptStatus = receipt.status || null;
                        if (isPendingReceipt(receipt)) {
                            attempt.status = 'unknown';
                            attempt.errorCode = 'HEDERA_WIPE_RECEIPT_PENDING';
                            entry.state = 'unknown';
                            addEvent(entry, 'wipe-receipt', 'pending', 'HEDERA_WIPE_RECEIPT_PENDING');
                            await save();
                            return resultFor(entry, 'PENDING', createDiagnostic(
                                'wipe-receipt',
                                'HEDERA_WIPE_RECEIPT_PENDING',
                                'No definitive Hedera receipt is available; do not resubmit yet.'
                            ));
                        }

                        attempt.status = 'failed';
                        attempt.errorCode = 'HEDERA_WIPE_TRANSACTION_FAILED';
                        entry.state = 'retryable-failure';
                        addEvent(entry, 'wipe-receipt', 'failed', 'HEDERA_WIPE_TRANSACTION_FAILED');
                        await save();
                        return resultFor(entry, 'RETRYABLE_FAILURE', createDiagnostic(
                            'wipe-receipt',
                            'HEDERA_WIPE_TRANSACTION_FAILED',
                            'The Hedera transaction failed. Rerun the command to revalidate state before retrying.'
                        ));
                    } finally {
                        client.close?.();
                    }
                },
                { now }
            );
        } catch (error) {
            const conflict = error?.code === 'REVOCATION_TRANSACTION_CONFLICT';
            const locked = error?.code === 'REVOCATION_JOURNAL_LOCKED';
            return resultFor(null, 'ERROR', createDiagnostic(
                'revocation-journal',
                conflict
                    ? 'REVOCATION_TRANSACTION_CONFLICT'
                    : locked
                        ? 'REVOCATION_JOURNAL_LOCKED'
                        : 'REVOCATION_JOURNAL_ERROR',
                conflict
                    ? 'The Fabric transaction ID is already associated with another credential.'
                    : locked
                        ? 'Another revocation operation is using the local journal; retry after it finishes.'
                        : 'The local revocation journal could not be safely read or updated.'
            ));
        }
    }

    return { syncRevocation };
}

export const syncFabricRevocation = createRevocationService().syncRevocation;
