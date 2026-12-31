import { setTimeout as delay } from 'node:timers/promises';

const transient = new Set(['TimeoutError', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

export async function read(path) {
    const url = `https://testnet.mirrornode.hedera.com/api/v1/${path}`;
    for (let attempt = 1; ; attempt++) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
            if (!response.ok) throw new Error(`Mirror Node HTTP ${response.status}: ${path}`);
            return await response.json();
        } catch (error) {
            const code = error.cause?.code ?? error.name;
            if (transient.has(code) && attempt < 3) {
                await delay(300 * attempt);
                continue;
            }
            if (!error.cause && !transient.has(code) && error.message !== 'fetch failed') throw error;
            throw new Error(`Mirror Node GET ${url} failed (${code}) after ${attempt} attempt(s): ${error.cause?.message || error.message}`, { cause: error });
        }
    }
}

export async function inspectDiploma(id, env = process.env, get = read) {
    if (env.HEDERA_NETWORK !== 'testnet' || !/^DIPLOMA-\d{3}$/.test(id)) {
        throw new Error('Expected Testnet and a synthetic diploma ID.');
    }
    const prefix = id.replace('-', '_');
    const token = env[`${prefix}_TOKEN`];
    const serial = env[`${prefix}_SERIAL`];
    const student = env.STUDENT_A_ID;
    if (!/^0\.0\.\d+$/.test(token) || token !== env.TOKEN_ID || !/^[1-9]\d*$/.test(serial) ||
        !/^0\.0\.\d+$/.test(student) || student === env.OPERATOR_ID) {
        throw new Error('Check the saved mint token, serial and Student A account.');
    }
    const [nft, relationships] = await Promise.all([
        get(`tokens/${token}/nfts/${serial}`),
        get(`accounts/${student}/tokens?token.id=${token}`)
    ]);
    if (nft.deleted !== false || nft.token_id !== token || String(nft.serial_number) !== serial ||
        nft.metadata !== Buffer.from(id).toString('base64')) {
        throw new Error('NFT deleted or does not match the saved diploma.');
    }
    const relationship = relationships.tokens.find(row => row.token_id === token);
    return { id, token, serial, owner: nft.account_id, student,
        balance: relationship?.balance ?? null, freeze: relationship?.freeze_status ?? 'UNKNOWN' };
}
