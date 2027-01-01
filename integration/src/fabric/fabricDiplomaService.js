import { StatusCode } from '@hyperledger/fabric-gateway';
import { canonicalize } from '../utils/canonicalize.js';

const decoder = new TextDecoder();
const writeTransactions = new Set([
    'CreateDraft',
    'IssueDiploma',
    'UpdateDiplomaStatus'
]);

function decodeJson(result, description) {
    let value;
    try {
        value = JSON.parse(decoder.decode(result));
    } catch (error) {
        throw new Error(`Fabric returned invalid JSON for ${description}.`, {
            cause: error
        });
    }
    return value;
}

function validateDiplomaRecord(record, credId, description) {
    if (
        record === null ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        record.credId !== credId
    ) {
        throw new Error(
            `Fabric ${description} did not return the requested diploma ${credId}.`
        );
    }
    return record;
}

function transactionError(error, stage, transactionId, transactionStatus) {
    const reason = error instanceof Error ? error.message : String(error);
    const idDescription = transactionId
        ? ` for transaction ${transactionId}`
        : '';
    const wrapped = new Error(
        `Fabric ${stage} failed${idDescription}: ${reason}`,
        { cause: error }
    );
    wrapped.stage = stage;
    wrapped.transactionId = transactionId || null;
    wrapped.anchorEligible = false;
    if (transactionStatus) wrapped.transactionStatus = transactionStatus;
    return wrapped;
}

function formatTransactionStatus(status, transactionId) {
    if (status.transactionId !== transactionId) {
        throw new Error(
            `Commit status transaction ID ${status.transactionId} does not match ${transactionId}.`
        );
    }

    return {
        successful:
            status.successful === true &&
            status.code === StatusCode.VALID,
        code: status.code,
        blockNumber: status.blockNumber.toString()
    };
}

export async function readDiploma(contract, credId) {
    if (typeof credId !== 'string' || credId.length === 0) {
        throw new TypeError('A diploma credId is required.');
    }

    let result;
    try {
        result = await contract.evaluateTransaction('ReadDiploma', credId);
    } catch (error) {
        throw transactionError(error, 'diploma read', null, null);
    }

    const record = validateDiplomaRecord(
        decodeJson(result, 'ReadDiploma'),
        credId,
        'read'
    );

    return {
        transactionId: null,
        credId,
        record,
        transactionStatus: null,
        anchorEligible: false
    };
}

export async function getCommittedDiplomaTransaction(
    contract,
    credId,
    transactionId
) {
    if (typeof credId !== 'string' || credId.length === 0) {
        throw new TypeError('A diploma credId is required.');
    }
    if (typeof transactionId !== 'string' || transactionId.length === 0) {
        throw new TypeError('A Fabric transaction ID is required.');
    }

    let result;
    try {
        result = await contract.evaluateTransaction(
            'GetDiplomaHistory',
            credId
        );
    } catch (error) {
        throw transactionError(
            error,
            'diploma history read',
            transactionId,
            null
        );
    }

    const history = decodeJson(result, 'GetDiplomaHistory');
    if (!Array.isArray(history)) {
        throw transactionError(
            new Error('GetDiplomaHistory did not return an array.'),
            'history validation',
            transactionId,
            null
        );
    }

    const entry = history.find(item => item?.transactionId === transactionId);
    if (!entry || entry.isDelete || entry.value === null) {
        throw transactionError(
            new Error(`No committed diploma history entry for ${transactionId}.`),
            'history validation',
            transactionId,
            null
        );
    }

    const record = validateDiplomaRecord(
        entry.value,
        credId,
        'history entry'
    );

    return {
        transactionId,
        credId,
        record,
        transactionStatus: null,
        anchorEligible: false
    };
}

export async function submitDiplomaTransaction(
    contract,
    transactionName,
    credId,
    args
) {
    if (!writeTransactions.has(transactionName)) {
        throw new Error(
            `Unsupported diploma write transaction: ${transactionName}.`
        );
    }
    if (typeof credId !== 'string' || credId.length === 0) {
        throw new TypeError('A diploma credId is required.');
    }
    if (!Array.isArray(args) || args[0] !== credId) {
        throw new Error('Transaction arguments must start with the matching credId.');
    }
    if (args.some(argument =>
        typeof argument !== 'string' && !(argument instanceof Uint8Array)
    )) {
        throw new TypeError('Fabric transaction arguments must be strings or byte arrays.');
    }

    let transactionId = null;
    let transactionStatus = null;
    let stage = 'proposal creation';

    try {
        const proposal = contract.newProposal(transactionName, {
            arguments: args
        });
        transactionId = proposal.getTransactionId();

        stage = 'endorsement';
        const transaction = await proposal.endorse();
        if (transaction.getTransactionId() !== transactionId) {
            throw new Error('Endorsed transaction ID does not match its proposal.');
        }

        stage = 'orderer submission';
        const commit = await transaction.submit();
        if (commit.getTransactionId() !== transactionId) {
            throw new Error('Commit transaction ID does not match its proposal.');
        }

        stage = 'commit status retrieval';
        const status = await commit.getStatus();
        transactionStatus = formatTransactionStatus(status, transactionId);

        if (!transactionStatus.successful) {
            return {
                transactionId,
                credId,
                record: null,
                transactionStatus,
                anchorEligible: false
            };
        }

        stage = 'endorsed result validation';
        const endorsedRecord = validateDiplomaRecord(
            decodeJson(transaction.getResult(), transactionName),
            credId,
            'endorsed transaction'
        );

        stage = 'committed history validation';
        const committed = await getCommittedDiplomaTransaction(
            contract,
            credId,
            transactionId
        );
        if (canonicalize(committed.record) !== canonicalize(endorsedRecord)) {
            throw new Error(
                'Committed history record does not match the endorsed transaction result.'
            );
        }

        return {
            transactionId,
            credId,
            record: committed.record,
            transactionStatus,
            anchorEligible: true
        };
    } catch (error) {
        throw transactionError(error, stage, transactionId, transactionStatus);
    }
}
