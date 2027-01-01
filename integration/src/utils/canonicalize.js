export const DIPLOMA_RECORD_FIELDS = Object.freeze([
    'credId',
    'studentIdHash',
    'degree',
    'year',
    'docHash',
    'status',
    'createdAt',
    'issuedAt',
    'revokedAt'
]);

const diplomaRecordFieldSet = new Set(DIPLOMA_RECORD_FIELDS);
const diplomaStatuses = new Set([
    'DRAFT',
    'ISSUED',
    'SUSPENDED',
    'REVOKED'
]);
const sha256Hex = /^[a-f0-9]{64}$/;
const isoUtcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function normalize(value, ancestors = new WeakSet()) {
    if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'boolean'
    ) {
        return value;
    }

    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw new TypeError('Canonical JSON does not support non-finite numbers.');
        }
        return value;
    }

    if (typeof value !== 'object') {
        throw new TypeError(`Canonical JSON does not support ${typeof value}.`);
    }

    if (ancestors.has(value)) {
        throw new TypeError('Canonical JSON does not support circular references.');
    }

    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            return value.map(item => normalize(item, ancestors));
        }

        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) {
            throw new TypeError('Canonical JSON requires plain objects.');
        }

        return Object.fromEntries(
            Object.keys(value)
                .sort()
                .map(key => [key, normalize(value[key], ancestors)])
        );
    } finally {
        ancestors.delete(value);
    }
}

export function canonicalize(value) {
    const result = JSON.stringify(normalize(value));

    if (result === undefined) {
        throw new TypeError('Value cannot be represented as canonical JSON.');
    }

    return result;
}

function validateTimestamp(value, fieldName, nullable) {
    if (nullable && value === null) return;
    if (
        typeof value !== 'string' ||
        !isoUtcTimestamp.test(value) ||
        Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString() !== value
    ) {
        throw new TypeError(
            `${fieldName} must be a valid ISO-8601 UTC timestamp` +
            (nullable ? ' or null.' : '.')
        );
    }
}

function validateDiplomaRecord(record) {
    if (
        record === null ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(record))
    ) {
        throw new TypeError('Diploma record must be a plain object.');
    }

    const missingFields = DIPLOMA_RECORD_FIELDS.filter(
        field => !Object.hasOwn(record, field)
    );
    const extraFields = Object.keys(record).filter(
        field => !diplomaRecordFieldSet.has(field)
    );
    if (missingFields.length > 0 || extraFields.length > 0) {
        const details = [];
        if (missingFields.length > 0) {
            details.push(`missing: ${missingFields.join(', ')}`);
        }
        if (extraFields.length > 0) {
            details.push(`unexpected: ${extraFields.join(', ')}`);
        }
        throw new TypeError(`Invalid diploma record fields (${details.join('; ')}).`);
    }

    for (const field of DIPLOMA_RECORD_FIELDS) {
        if (record[field] === undefined) {
            throw new TypeError(`${field} must not be undefined.`);
        }
    }

    if (
        typeof record.credId !== 'string' ||
        !/^[A-Za-z0-9._-]{1,64}$/.test(record.credId)
    ) {
        throw new TypeError('credId must be a valid non-empty diploma identifier.');
    }
    if (typeof record.studentIdHash !== 'string' || !sha256Hex.test(record.studentIdHash)) {
        throw new TypeError('studentIdHash must be a lowercase SHA-256 hex digest.');
    }
    if (typeof record.degree !== 'string' || record.degree.trim().length === 0) {
        throw new TypeError('degree must be a non-empty string.');
    }
    if (!Number.isInteger(record.year) || record.year < 1900 || record.year > 2200) {
        throw new TypeError('year must be an integer from 1900 through 2200.');
    }
    if (typeof record.docHash !== 'string' || !sha256Hex.test(record.docHash)) {
        throw new TypeError('docHash must be a lowercase SHA-256 hex digest.');
    }
    if (typeof record.status !== 'string' || !diplomaStatuses.has(record.status)) {
        throw new TypeError('status must be a valid diploma lifecycle status.');
    }

    validateTimestamp(record.createdAt, 'createdAt', false);
    validateTimestamp(record.issuedAt, 'issuedAt', true);
    validateTimestamp(record.revokedAt, 'revokedAt', true);
}

export function canonicalizeDiplomaRecord(record) {
    validateDiplomaRecord(record);

    return JSON.stringify(Object.fromEntries(
        DIPLOMA_RECORD_FIELDS.map(field => [field, record[field]])
    ));
}
