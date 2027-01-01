import test from 'node:test';
import assert from 'node:assert/strict';
import {
    canonicalizeDiplomaRecord,
    DIPLOMA_RECORD_FIELDS
} from '../src/utils/canonicalize.js';
import { hashDiplomaRecord } from '../src/utils/hash.js';

const issuedRecord = {
    credId: 'DIPLOMA-001',
    studentIdHash: 'a'.repeat(64),
    degree: 'Software Engineering',
    year: 2026,
    docHash: 'b'.repeat(64),
    status: 'ISSUED',
    createdAt: '2026-06-01T10:00:00.000Z',
    issuedAt: '2026-06-01T10:05:00.000Z',
    revokedAt: null
};

test('identical records produce the same 64-character SHA-256 digest', () => {
    const first = hashDiplomaRecord(issuedRecord);
    const second = hashDiplomaRecord({ ...issuedRecord });

    assert.equal(first, second);
    assert.match(first, /^[a-f0-9]{64}$/);
});

test('property insertion order does not affect canonical bytes or digest', () => {
    const reversed = Object.fromEntries(
        Object.entries(issuedRecord).reverse()
    );

    assert.equal(
        canonicalizeDiplomaRecord(issuedRecord),
        canonicalizeDiplomaRecord(reversed)
    );
    assert.equal(hashDiplomaRecord(issuedRecord), hashDiplomaRecord(reversed));
});

test('canonical output uses the documented field order and preserves nulls', () => {
    const draftRecord = {
        ...issuedRecord,
        status: 'DRAFT',
        issuedAt: null,
        revokedAt: null
    };
    const parsed = JSON.parse(canonicalizeDiplomaRecord(draftRecord));

    assert.deepEqual(Object.keys(parsed), DIPLOMA_RECORD_FIELDS);
    assert.equal(parsed.issuedAt, null);
    assert.equal(parsed.revokedAt, null);
    assert.match(canonicalizeDiplomaRecord(draftRecord), /"issuedAt":null/);
    assert.doesNotMatch(canonicalizeDiplomaRecord(draftRecord), /""/);
});

test('changing each included field changes the record digest', () => {
    const alternatives = [
        { credId: 'DIPLOMA-002' },
        { studentIdHash: 'c'.repeat(64) },
        { degree: 'Computer Science' },
        { year: 2027 },
        { docHash: 'c'.repeat(64) },
        { status: 'SUSPENDED' },
        { createdAt: '2026-06-01T10:00:01.000Z' },
        { issuedAt: '2026-06-01T10:05:01.000Z' },
        { revokedAt: '2026-06-01T10:06:00.000Z' }
    ];

    for (const change of alternatives) {
        const changedRecord = { ...issuedRecord, ...change };
        assert.notEqual(
            hashDiplomaRecord(changedRecord),
            hashDiplomaRecord(issuedRecord),
            `Expected ${Object.keys(change)[0]} to affect the digest`
        );
    }
});

test('null and timestamp values are distinct and timestamps are not normalized', () => {
    const draftRecord = {
        ...issuedRecord,
        status: 'DRAFT',
        issuedAt: null
    };
    const withIssuedAt = {
        ...draftRecord,
        issuedAt: '2026-06-01T10:05:00.000Z'
    };
    const withDifferentTimestamp = {
        ...draftRecord,
        createdAt: '2026-06-01T11:00:00.000Z'
    };

    assert.notEqual(hashDiplomaRecord(draftRecord), hashDiplomaRecord(withIssuedAt));
    assert.notEqual(hashDiplomaRecord(draftRecord), hashDiplomaRecord(withDifferentTimestamp));
    assert.match(
        canonicalizeDiplomaRecord({ ...issuedRecord, degree: ' Software Engineering ' }),
        /"degree":" Software Engineering "/
    );
});

test('missing, undefined, extra, and invalid required fields are rejected', () => {
    const { degree, ...missingDegree } = issuedRecord;
    assert.throws(() => canonicalizeDiplomaRecord(missingDegree), /missing: degree/);
    assert.throws(
        () => canonicalizeDiplomaRecord({ ...issuedRecord, degree: undefined }),
        /degree must not be undefined/
    );
    assert.throws(
        () => canonicalizeDiplomaRecord({ ...issuedRecord, extra: 'not anchored' }),
        /unexpected: extra/
    );
    assert.throws(
        () => canonicalizeDiplomaRecord({ ...issuedRecord, year: '2026' }),
        /year must be an integer/
    );
    assert.throws(
        () => canonicalizeDiplomaRecord({ ...issuedRecord, createdAt: 'not a timestamp' }),
        /createdAt must be a valid/
    );
    assert.throws(
        () => canonicalizeDiplomaRecord({ ...issuedRecord, revokedAt: undefined }),
        /revokedAt must not be undefined/
    );
});
