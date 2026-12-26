import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const decoder = new TextDecoder();

function decodeResult(result) {
    const text = decoder.decode(result);

    if (!text) return null;

    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

export async function calculateFileHash(filePath) {
    const file = await readFile(filePath);

    return createHash('sha256')
        .update(file)
        .digest('hex');
}

export async function createDiploma(
    contract,
    {
        credId,
        studentIdHash,
        degree,
        year,
        docHash
    }
) {
    const result = await contract.submitTransaction(
        'CreateDraft',
        credId,
        studentIdHash,
        degree,
        String(year),
        docHash
    );

    return decodeResult(result);
}

export async function issueDiploma(contract, credId) {
    const result = await contract.submitTransaction(
        'IssueDiploma',
        credId
    );

    return decodeResult(result);
}

export async function readDiploma(contract, credId) {
    const result = await contract.evaluateTransaction(
        'ReadDiploma',
        credId
    );

    return decodeResult(result);
}

export async function updateDiplomaStatus(
    contract,
    credId,
    newStatus
) {
    const result = await contract.submitTransaction(
        'UpdateDiplomaStatus',
        credId,
        newStatus
    );

    return decodeResult(result);
}

export async function getDiplomaHistory(
    contract,
    credId
) {
    const result = await contract.evaluateTransaction(
        'GetDiplomaHistory',
        credId
    );

    return decodeResult(result);
}

export async function verifyDiploma(
    contract,
    credId,
    filePath
) {
    const diploma = await readDiploma(
        contract,
        credId
    );

    let documentHashMatches = null;

    if (filePath) {
        const calculatedHash = await calculateFileHash(
            filePath
        );

        documentHashMatches =
            calculatedHash === diploma.docHash;
    }

    return {
        diplomaExists: true,

        diplomaId: diploma.credId,

        degree: diploma.degree,

        year: diploma.year,

        status: diploma.status,

        issued: diploma.status === 'ISSUED',

        documentIntegrityChecked: Boolean(filePath),

        documentHashMatches,

        valid:
            diploma.status === 'ISSUED' &&
            (
                !filePath ||
                documentHashMatches
            )
    };
}