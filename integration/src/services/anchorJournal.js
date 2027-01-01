import { randomUUID } from 'node:crypto';
import {
    mkdir,
    open,
    readFile,
    rename,
    unlink
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const integrationRoot = fileURLToPath(new URL('../../', import.meta.url));

export function getAnchorJournalPath(env = process.env) {
    return path.resolve(
        integrationRoot,
        env.ANCHOR_JOURNAL_PATH || '.anchor-state/anchor-journal.json'
    );
}

async function readJournal(filePath) {
    try {
        const parsed = JSON.parse(await readFile(filePath, 'utf8'));
        if (
            parsed?.version !== 1 ||
            parsed.anchors === null ||
            typeof parsed.anchors !== 'object' ||
            Array.isArray(parsed.anchors)
        ) {
            throw new Error('Anchor journal has an unsupported or invalid format.');
        }
        return parsed;
    } catch (error) {
        if (error.code === 'ENOENT') return { version: 1, anchors: {} };
        throw error;
    }
}

async function writeJournal(filePath, journal) {
    const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temporaryPath, 'wx', 0o600);
    try {
        await handle.writeFile(`${JSON.stringify(journal, null, 2)}\n`, 'utf8');
        await handle.sync();
    } finally {
        await handle.close();
    }

    try {
        await rename(temporaryPath, filePath);
    } catch (error) {
        try {
            await unlink(temporaryPath);
        } catch (cleanupError) {
            if (cleanupError.code !== 'ENOENT') throw cleanupError;
        }
        throw error;
    }
}

export async function withAnchorJournal(filePath, operation) {
    if (typeof operation !== 'function') {
        throw new TypeError('Anchor journal operation must be a function.');
    }

    await mkdir(path.dirname(filePath), { recursive: true });
    const lockPath = `${filePath}.lock`;
    let lockHandle;
    try {
        lockHandle = await open(lockPath, 'wx', 0o600);
    } catch (error) {
        if (error.code === 'EEXIST') {
            throw new Error(
                `Another anchor workflow holds the journal lock: ${lockPath}.`
            );
        }
        throw error;
    }
    try {
        await lockHandle.writeFile(`${process.pid}\n`, 'utf8');
        const journal = await readJournal(filePath);
        return await operation({
            journal,
            save: () => writeJournal(filePath, journal)
        });
    } finally {
        await lockHandle.close();
        try {
            await unlink(lockPath);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
}
