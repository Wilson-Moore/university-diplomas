import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from 'node:util';
import { Client, PrivateKey, Status, TokenUnfreezeTransaction, TransferTransaction,
    TokenFreezeTransaction } from '@hiero-ledger/sdk';
import { mintDiploma, deliverDiploma } from '../src/diplomaService.js';
import { inspectDiploma, read } from '../src/mirrorService.js';

test('mirror retries a temporary connection reset but not HTTP errors', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 404}));
    fetch.mock.mockImplementationOnce(async () => {
        throw new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}});
    });
    fetch.mock.mockImplementationOnce(async () => Response.json({ok: true}), 1);
    assert.deepEqual(await read('tokens/0.0.555'), {ok: true});
    await assert.rejects(read('tokens/0.0.555'), /Mirror Node HTTP 404/);
    assert.equal(fetch.mock.callCount(), 3);
});

test('mirror reports the endpoint and cause after three failed reads', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
        throw new TypeError('fetch failed', {cause: {code: 'ETIMEDOUT'}});
    });
    await assert.rejects(read('tokens/0.0.555'), /testnet\.mirrornode.*ETIMEDOUT.*after 3/);
    assert.equal(fetch.mock.callCount(), 3);
});

test('mirror validation and one signed atomic delivery to frozen A', async t => {
    const client = Client.forNetwork({'127.0.0.1:50211': '0.0.3'});
    t.after(() => client.close());
    client.setOperator('0.0.1234', PrivateKey.generateECDSA());
    const env = { HEDERA_NETWORK: 'testnet', TOKEN_ID: '0.0.555', STUDENT_A_ID: '0.0.101',
        DIPLOMA_001_TOKEN: '0.0.555', DIPLOMA_001_SERIAL: '1' };
    const nft = { deleted: false, token_id: env.TOKEN_ID, serial_number: 1,
        account_id: '0.0.1234', metadata: Buffer.from('DIPLOMA-001').toString('base64') };
    const row = { token_id: env.TOKEN_ID, balance: 0, freeze_status: 'UNFROZEN' };
    const inspect = id => inspectDiploma(id, env, path => path.startsWith('tokens/') ? nft : {tokens:[row]});
    const send = async batch => {
        assert.equal(env.DIPLOMA_001_DELIVERY_TX, batch.transactionId.toString());
        assert.equal(batch.innerTransactions.length, 3);
        const [unlock, transfer, lock] = batch.innerTransactions;
        assert.ok(unlock instanceof TokenUnfreezeTransaction);
        assert.ok(transfer instanceof TransferTransaction);
        assert.ok(lock instanceof TokenFreezeTransaction);
        for (const tx of [unlock, lock]) {
            assert.equal(tx.accountId.toString(), env.STUDENT_A_ID);
            assert.equal(tx.tokenId.toString(), env.TOKEN_ID);
        }
        assert.ok(batch.toBytes().length);
        return { status: Status.Success };
    };
    const run = () => deliverDiploma(client, 'DIPLOMA-001', env, line => Object.assign(env, parseEnv(line)), send, inspect);
    await assert.rejects(run, /frozen Student/);
    row.freeze_status = 'FROZEN';
    await run();
    await assert.rejects(run, /already attempted/);
    nft.metadata = '';
    await assert.rejects(inspect('DIPLOMA-001'), /does not match/);
});

test('mint one synthetic diploma, persist receipt serial and block duplicate or uncertain mints', async t => {
    const client = Client.forNetwork({'127.0.0.1:50211': '0.0.3'});
    t.after(() => client.close());
    client.setOperator('0.0.1234', PrivateKey.generateED25519());
    const env = { HEDERA_NETWORK: 'testnet', TOKEN_ID: '0.0.555' };
    const persist = text => Object.assign(env, parseEnv(text));
    let calls = 0;
    const send = async tx => {
        calls++;
        assert.equal(env.DIPLOMA_001_TX, tx.transactionId.toString());
        assert.equal(tx.tokenId.toString(), env.TOKEN_ID);
        assert.deepEqual(tx.metadata.map(bytes => Buffer.from(bytes).toString()), ['DIPLOMA-001']);
        return { status: Status.Success, serials: [17n] };
    };
    const run = () => mintDiploma(client, 'DIPLOMA-001', env, persist, send);
    await run();
    assert.equal(env.DIPLOMA_001_SERIAL, '17');
    await assert.rejects(run, /already recorded/);
    delete env.DIPLOMA_001_SERIAL;
    await assert.rejects(run, /previous mint/);
    assert.equal(calls, 1);
});