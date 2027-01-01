import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const integrationRoot = fileURLToPath(new URL('../../', import.meta.url));

export function getRevocationJournalPath(env = process.env) {
    const configuredPath = env.REVOCATION_JOURNAL_PATH?.trim();
    if (configuredPath) {
        return isAbsolute(configuredPath)
            ? configuredPath
            : resolve(process.cwd(), configuredPath);
    }
    return resolve(
        integrationRoot,
        '.revocation-state',
        'revocation-journal.json'
    );
}

async function readJournal(path) {
    try {
        const parsed = JSON.parse(await readFile(path, 'utf8'));
        if (
            parsed?.version !== 1 ||
            !parsed.entries ||
            typeof parsed.entries !== 'object' ||
            Array.isArray(parsed.entries)
        ) {
            throw new Error('Revocation journal has an unsupported format.');
        }
        return parsed;
    } catch (error) {
        if (error.code === 'ENOENT') return { version: 1, entries: {} };
        throw error;
    }
}

async function atomicWrite(path, data) {
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600
    });
    try {
        await rename(temporaryPath, path);
    } catch (error) {
        await rm(temporaryPath, { force: true });
        throw error;
    }
}

function createEntry(fabricTransactionId, credId, timestamp) {
    return {
        fabricTransactionId,
        credId,
        state: 'pending',
        tokenId: null,
        serialNumber: null,
        hederaAttempts: [],
        events: [{
            at: timestamp,
            stage: 'requested',
            outcome: 'started',
            code: 'REVOCATION_SYNC_STARTED'
        }],
        createdAt: timestamp,
        updatedAt: timestamp
    };
}

export async function withRevocationEntry(
    path,
    fabricTransactionId,
    credId,
    operation,
    { now = () => new Date().toISOString() } = {}
) {
    const lockPath = `${path}.lock`;
    await mkdir(dirname(path), { recursive: true });

    let lock;
    try {
        lock = await open(lockPath, 'wx', 0o600);
    } catch (error) {
        if (error.code === 'EEXIST') {
            const lockError = new Error('A revocation journal operation is already in progress.');
            lockError.code = 'REVOCATION_JOURNAL_LOCKED';
            throw lockError;
        }
        throw error;
    }

    try {
        const journal = await readJournal(path);
        let entry = journal.entries[fabricTransactionId];
        if (entry && entry.credId !== credId) {
            const conflict = new Error(
                'Fabric transaction ID is already associated with a different credential.'
            );
            conflict.code = 'REVOCATION_TRANSACTION_CONFLICT';
            throw conflict;
        }
        if (!entry) {
            entry = createEntry(fabricTransactionId, credId, now());
            journal.entries[fabricTransactionId] = entry;
            await atomicWrite(path, journal);
        }

        const save = async () => {
            entry.updatedAt = now();
            await atomicWrite(path, journal);
        };
        return await operation(entry, save);
    } finally {
        await lock.close();
        await rm(lockPath, { force: true });
    }
}
