import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from 'node:util';
import { Client, PrivateKey, AccountId } from '@hiero-ledger/sdk';
import { runStudents } from '../src/accountService.js';

test('create ABC once, manually associate only AB, skip completed work', async t => {
    const client = Client.forNetwork({'127.0.0.1:50211': '0.0.3'});
    t.after(() => client.close());
    client.setOperator('0.0.1234', PrivateKey.generateED25519());
    const env = { HEDERA_NETWORK: 'testnet', TOKEN_ID: '0.0.555' };
    const save = text => Object.assign(env, parseEnv(text));
    let count = 0;
    const associated = [];
    const send = async tx => {
        if (tx.tokenIds) {
            associated.push(tx.accountId.toString());
            assert.equal(tx.tokenIds[0].toString(), env.TOKEN_ID);
        } else {
            assert.equal(Number(tx.maxAutomaticTokenAssociations), 0);
            assert.ok(env[`STUDENT_${'ABC'[count]}_KEY`]);
            count++;
        }
        return { status: 'SUCCESS', accountId: AccountId.fromString(`0.0.${100 + count}`) };
    };
    for (const cmd of ['students', 'students', 'associate', 'associate']) {
        await runStudents(cmd, client, env, save, send);
    }
    assert.equal(count, 3);
    assert.deepEqual(associated, ['0.0.101', '0.0.102']);
    delete env.STUDENT_C_ID;
    await assert.rejects(runStudents('students', client, env, save, send), /Incomplete STUDENT_C/);
});