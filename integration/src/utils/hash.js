import { createHash } from 'node:crypto';
import { canonicalizeDiplomaRecord } from './canonicalize.js';

export function sha256(value) {
    return createHash('sha256').update(value).digest('hex');
}

export function hashDiplomaRecord(record) {
    return sha256(canonicalizeDiplomaRecord(record));
}
