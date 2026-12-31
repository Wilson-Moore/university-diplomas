import { appendFileSync } from 'node:fs';
import { BatchTransaction, NftId, TokenId, TokenMintTransaction, TokenFreezeTransaction,
    TokenUnfreezeTransaction, TransferTransaction } from '@hiero-ledger/sdk';
import { inspectDiploma } from './mirrorService.js';

function save(line) {
    appendFileSync('.env', `\n${line}\n`, { flush: true, mode: 0o600 });
}

async function submit(tx, client) {
    const response = await tx.execute(client);
    return response.getReceipt(client);
}

export async function deliverDiploma(client, id, env = process.env, persist = save,
    send = submit, inspect = inspectDiploma) {
    const field = `${id.replace('-', '_')}_DELIVERY_TX`;
    if (env[field]) throw new Error(`Delivery already attempted. Check ${env[field]} and run inspect.`);
    const { token, serial, student, owner, freeze } = await inspect(id, env);
    if (owner !== client.operatorAccountId.toString() || freeze !== 'FROZEN') {
        throw new Error('Requires treasury ownership and a frozen Student A association. Run inspect.');
    }
    const batch = new BatchTransaction();
    const steps = [
        new TokenUnfreezeTransaction().setTokenId(token).setAccountId(student),
        new TransferTransaction().addNftTransfer(NftId.fromString(`${token}/${serial}`), owner, student),
        new TokenFreezeTransaction().setTokenId(token).setAccountId(student)
    ];
    for (const step of steps) {
        batch.addInnerTransaction(await step.batchify(client, client.operatorPublicKey));
    }
    await batch.signWithOperator(client);
    persist(`${field}=${batch.transactionId}`);
    console.log(`https://hashscan.io/testnet/transaction/${batch.transactionId}`);
    const receipt = await send(batch, client);
    if (receipt.status.toString() !== 'SUCCESS') throw new Error(`Delivery: ${receipt.status}`);
    console.log(`SUCCESS: ${id} serial ${serial} delivered to ${student} and refrozen. Run inspect.`);
}

export async function mintDiploma(client, id, env = process.env, persist = save, send = submit) {
    if (env.HEDERA_NETWORK !== 'testnet' || !env.TOKEN_ID) {
        throw new Error('Set HEDERA_NETWORK=testnet and TOKEN_ID first.');
    }
    if (!/^DIPLOMA-\d{3}$/.test(id)) throw new Error('Use a synthetic ID such as DIPLOMA-001.');
    const prefix = id.replace('-', '_');
    const serial = env[`${prefix}_SERIAL`];
    if (serial) throw new Error(`${id} already recorded: serial ${serial}.`);
    const pending = env[`${prefix}_TX`];
    if (pending) throw new Error(`Check the previous mint before retrying: https://hashscan.io/testnet/transaction/${pending}`);

    const token = TokenId.fromString(env.TOKEN_ID);
    const tx = new TokenMintTransaction()
        .setTokenId(token)
        .setMetadata([Buffer.from(id, 'utf8')])
        .freezeWith(client);
    // The university operator is both payer and supply key for this collection.
    persist(`${prefix}_TOKEN=${token}\n${prefix}_TX=${tx.transactionId}`);
    console.log(`https://hashscan.io/testnet/transaction/${tx.transactionId}`);
    const receipt = await send(tx, client);
    const minted = receipt.serials?.[0]?.toString();
    if (receipt.status?.toString() !== 'SUCCESS' || receipt.serials?.length !== 1 || !/^[1-9]\d*$/.test(minted)) {
        throw new Error('No confirmed single NFT serial. Check the transaction on HashScan.');
    }
    console.log(`SUCCESS: ${id} → ${token} serial ${minted}`);
    persist(`${prefix}_SERIAL=${minted}`);
    return minted;
}
