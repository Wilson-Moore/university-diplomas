import { appendFileSync } from 'node:fs';
import { AccountCreateTransaction, AccountId, PrivateKey, TokenAssociateTransaction, TokenId } from '@hiero-ledger/sdk';

export function studentTransaction(publicKey) {
    return new AccountCreateTransaction()
        .setKeyWithoutAlias(publicKey)
        .setMaxAutomaticTokenAssociations(0);
}

function save(text) {
    appendFileSync('.env', `\n${text}\n`, { flush: true, mode: 0o600 });
}

async function submit(tx, client) {
    console.log(`https://hashscan.io/testnet/transaction/${tx.transactionId}`);
    const response = await tx.execute(client);
    return response.getReceipt(client);
}

export async function runStudents(command, client, env = process.env, persist = save, send = submit) {
    if (env.HEDERA_NETWORK !== 'testnet' || !env.TOKEN_ID) throw new Error('Set Testnet and TOKEN_ID first.');
    const token = TokenId.fromString(env.TOKEN_ID);
    const creating = command === 'students';
    if (!creating && command !== 'associate') throw new Error('Invalid command');
    for (const name of creating ? 'ABC' : 'AB') {
        const prefix = `STUDENT_${name}`;
        const id = env[`${prefix}_ID`];
        const secret = env[`${prefix}_KEY`];
        if (creating) {
            if (id && secret) {
                console.log(`${prefix}: already saved (${id})`);
                continue;
            }
            if (id || secret || env[`${prefix}_TX`]) {
                throw new Error(`Incomplete ${prefix}. Check ${prefix}_TX on HashScan before retrying.`);
            }
            const key = PrivateKey.generateED25519();
            const tx = studentTransaction(key.publicKey).freezeWith(client);
            persist(`${prefix}_KEY=${key.toStringDer()}\n${prefix}_TX=${tx.transactionId}`);
            const receipt = await send(tx, client);
            if (!receipt.accountId) throw new Error(`Missing ${prefix} ID; check transaction.`);
            console.log(`${prefix}_ID=${receipt.accountId} (${receipt.status})`);
            persist(`${prefix}_ID=${receipt.accountId}`);
        } else {
            if (!id || !secret) throw new Error(`Run students first: missing ${prefix}.`);
            if (env[`${prefix}_ASSOCIATED`] === token.toString()) {
                console.log(`${prefix}: association already saved`);
                continue;
            }
            let key;
            try { key = PrivateKey.fromStringDer(secret); }
            catch { throw new Error(`Invalid ${prefix} key format.`); }
            const tx = new TokenAssociateTransaction().setAccountId(AccountId.fromString(id))
                .setTokenIds([token]).freezeWith(client);
            const receipt = await send(await tx.sign(key), client);
            console.log(`${prefix} (${id}) → ${token}: ${receipt.status}`);
            persist(`${prefix}_ASSOCIATED=${token}`);
        }
    }
}
