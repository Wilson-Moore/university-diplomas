import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../src/utils/hash.js';

test('sha256 returns a lowercase hexadecimal digest for UTF-8 data', () => {
    assert.equal(
        sha256('abc'),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
});
