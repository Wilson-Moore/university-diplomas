import { appendFileSync } from 'node:fs';
import { BatchTransaction, Client, PrivateKey, Hbar, NftId, TransferTransaction, TokenMintTransaction,
    TokenUnfreezeTransaction, TokenFreezeTransaction, TokenBurnTransaction, TokenWipeTransaction } from '@hiero-ledger/sdk';
import { inspectDiploma, read } from './mirrorService.js';

const expected = new Map([
    ['nonowner', 'SENDER_DOES_NOT_OWN_NFT_SERIAL_NO'],
    ['unassociated', 'TOKEN_NOT_ASSOCIATED_TO_ACCOUNT'],
    ['frozen', 'ACCOUNT_FROZEN_FOR_TOKEN'],
    ['unauthorized-mint', 'INVALID_SIGNATURE']
]);

function check(ok, reason) {
    if (!ok) throw new Error(reason);
}

function key(value) {
    try { return PrivateKey.fromStringDer(value); }
    catch { throw new Error('Missing or invalid local DER key.'); }
}

export async function submit(label, tx, client, sign = null, save = () => {}) {
    tx.freezeWith(client);
    if (sign) await tx.sign(sign);
    const link = `https://hashscan.io/testnet/transaction/${tx.transactionId}`;
    console.log(label, link);
    save(tx.transactionId.toString());
    let status;
    try {
        const response = await tx.execute(client);
        status = (await response.getReceipt(client)).status.toString();
    } catch (error) {
        status = (error.status ?? error.transactionReceipt?.status)?.toString();
        console.error(error.message);
        if (!status) throw error;
    }
    const target = expected.get(label) ?? 'SUCCESS';
    check(status === target, `${label}: got ${status}, expected ${target}. Inspect state before continuing.`);
    console.log(`PASS ${label}: ${status}`);
}

export function removal(action, diploma, env) {
    const burn = action === 'burn-901';
    check(burn || action === 'wipe-902', 'Unknown removal');
    const serial = Number(diploma.serial);
    check(Number.isSafeInteger(serial) && serial > 1 && serial !== Number(env.DIPLOMA_001_SERIAL), 'Protected or invalid serial');
    check(diploma.id === (burn ? 'DIPLOMA-901' : 'DIPLOMA-902') && diploma.token === env.TOKEN_ID,
        'Unexpected test diploma');
    check(diploma.owner === (burn ? env.OPERATOR_ID : env.STUDENT_A_ID), 'Unexpected owner');
    const tx = burn ? new TokenBurnTransaction() : new TokenWipeTransaction().setAccountId(env.STUDENT_A_ID);
    return tx.setTokenId(diploma.token).setSerials([serial]);
}

export async function buildAtomicWipe(client, diploma, env) {
    check(diploma.freeze === 'FROZEN', 'Student A must be frozen before the wipe');
    const wipe = removal('wipe-902', diploma, env);
    const batch = new BatchTransaction();
    const steps = [
        new TokenUnfreezeTransaction().setTokenId(diploma.token).setAccountId(diploma.owner),
        wipe,
        new TokenFreezeTransaction().setTokenId(diploma.token).setAccountId(diploma.owner)
    ];
    for (const step of steps) {
        batch.addInnerTransaction(await step.batchify(client, client.operatorPublicKey));
    }
    return batch;
}

export async function main(action, env = process.env) {
    const { TOKEN_ID: token, OPERATOR_ID: university, STUDENT_A_ID: a, STUDENT_B_ID: b, STUDENT_C_ID: c } = env;
    check(env.HEDERA_NETWORK === 'testnet' && [token, university, a, b, c].every(x => /^0\.0\.\d+$/.test(x)) &&
        new Set([token, university, a, b, c]).size === 5, 'Check Testnet IDs');
    check(expected.has(action) || ['status','fund-b','refreeze-b','burn-901','wipe-902-atomic'].includes(action),
        'Use status, fund-b, nonowner, unassociated, frozen, unauthorized-mint, burn-901, wipe-902-atomic or refreeze-b');
    const relationship = async account => (await read(`accounts/${account}/tokens?token.id=${token}`)).tokens.find(t => t.token_id === token);
    const [collection, studentB] = await Promise.all([read(`tokens/${token}`), read(`accounts/${b}`)]);
    check(collection.treasury_account_id === university && !collection.deleted, 'Unexpected treasury or deleted token');
    if (action === 'status') {
        const [original, rb, rc, studentC] = await Promise.all([inspectDiploma('DIPLOMA-001', env), relationship(b), relationship(c), read(`accounts/${c}`)]);
        console.log({ original, supply: collection.total_supply, B: rb, B_tinybar: studentB.balance.balance,
            C_associated: Boolean(rc), C_auto_slots: studentC.max_automatic_token_associations });
        return;
    }
    const bPays = ['nonowner','unauthorized-mint'].includes(action);
    const studentKey = ['fund-b','nonowner','unauthorized-mint'].includes(action) ? key(env.STUDENT_B_KEY) : null;
    if (studentKey) check(studentKey.publicKey.toStringRaw().toLowerCase() === studentB.key.key.toLowerCase(), 'B key mismatch');
    if (bPays) check(studentB.balance.balance > 0, 'B needs test HBAR; check status and fund-b.');
    const client = Client.forTestnet();
    const once = txId => appendFileSync('.env', `\n${field}=${txId}\n`, {flush:true,mode:0o600});
    const field = `PHASE3_${action.toUpperCase().replaceAll('-', '_')}_TX`;
    try {
        client.setOperator(university, key(env.OPERATOR_KEY));
        const refreeze = () => submit('refreeze-b', new TokenFreezeTransaction().setTokenId(token).setAccountId(b), client);
        if (action === 'refreeze-b') {
            const rb = await relationship(b);
            if (rb?.freeze_status === 'FROZEN') return console.log('B is already frozen; nothing submitted.');
            check(rb?.freeze_status === 'UNFROZEN', 'Cannot confirm B freeze status.');
            return await refreeze();
        }
        check(!env[field], `Already attempted: ${env[field]}. Check HashScan.`);
        if (action === 'fund-b') {
            check(studentB.balance.balance === 0, 'B already funded. Skip fund-b.');
            return await submit(action, new TransferTransaction().addHbarTransfer(university, new Hbar(-2))
                .addHbarTransfer(b, new Hbar(2)), client, null, once);
        }
        if (bPays) {
            const payer = Client.forTestnet();
            try {
                payer.setOperator(b, studentKey);
                if (action === 'unauthorized-mint') {
                    check(collection.supply_key?.key && collection.supply_key.key.toLowerCase() !== studentKey.publicKey.toStringRaw().toLowerCase(), 'Unsafe supply key');
                    return await submit(action, new TokenMintTransaction().setTokenId(token).setMetadata([Buffer.from('TEST-NOT-A-DIPLOMA')]), payer);
                }
                const d = await inspectDiploma('DIPLOMA-901', env);
                const rb = await relationship(b);
                check(d.owner === university && rb?.balance === 0 && rb.freeze_status === 'FROZEN', 'Need treasury-held 901 and empty frozen B');
                try {
                    await submit('unfreeze-b', new TokenUnfreezeTransaction().setTokenId(token).setAccountId(b), client);
                    await submit(action, new TransferTransaction().addNftTransfer(NftId.fromString(`${token}/${d.serial}`), b, university), payer);
                } finally { await refreeze(); }
                return;
            } finally { payer.close(); }
        }
        const treasuryHeld = ['unassociated','burn-901'].includes(action);
        const d = await inspectDiploma(treasuryHeld ? 'DIPLOMA-901' : 'DIPLOMA-902', env);
        check(d.owner === (treasuryHeld ? university : a) && d.freeze === 'FROZEN' && Number(d.serial) > 1, 'Check test NFT ownership and A freeze');
        if (action === 'unassociated') {
            check(!(await relationship(c)) && (await read(`accounts/${c}`)).max_automatic_token_associations === 0, 'C must be unassociated with zero auto slots');
        }
        if (action === 'unassociated' || action === 'frozen') {
            const tx = new TransferTransaction().addNftTransfer(NftId.fromString(`${token}/${d.serial}`), d.owner, treasuryHeld ? c : university);
            return await submit(action, tx, client, treasuryHeld ? null : key(env.STUDENT_A_KEY));
        }
        const tx = action === 'wipe-902-atomic' ? await buildAtomicWipe(client, d, env) : removal(action, d, env);
        await submit(action, tx, client, null, once);
    } finally { client.close(); }
}

if (import.meta.main) {
    main(process.argv.length === 3 ? process.argv[2] : '').catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}