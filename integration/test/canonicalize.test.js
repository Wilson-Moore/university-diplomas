import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize } from '../src/utils/canonicalize.js';

test('canonicalize sorts nested object keys while preserving array order', () => {
    const value = {
        status: 'ISSUED',
        nested: { z: 1, a: 2 },
        values: [3, { y: true, b: false }]
    };

    assert.equal(
        canonicalize(value),
        '{"nested":{"a":2,"z":1},"status":"ISSUED","values":[3,{"b":false,"y":true}]}'
    );
});

test('canonicalize rejects values that cannot be represented as JSON', () => {
    assert.throws(() => canonicalize({ value: Number.NaN }), /non-finite/);
    const circular = {};
    circular.self = circular;
    assert.throws(() => canonicalize(circular), /circular/);
});
