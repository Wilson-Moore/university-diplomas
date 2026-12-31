import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, PrivateKey, Status, TokenBurnTransaction, TokenWipeTransaction,
    TokenUnfreezeTransaction, TokenFreezeTransaction } from '@hiero-ledger/sdk';
import { buildAtomicWipe, removal, submit } from '../src/phase3.js';

test('atomic wipe unfreezes and refreezes the holder around removal of only serial 3', async t => {
    const client = Client.forNetwork({'127.0.0.1:50211': '0.0.3'});
    t.after(() => client.close());
    const env = {TOKEN_ID:'0.0.55', STUDENT_A_ID:'0.0.77', DIPLOMA_001_SERIAL:'1'};
    client.setOperator('0.0.66', PrivateKey.generateED25519());
    const diploma = {id:'DIPLOMA-902', serial:'3', owner:env.STUDENT_A_ID, token:env.TOKEN_ID, freeze:'FROZEN'};
    const batch = await buildAtomicWipe(client, diploma, env);
    const [unlock, wipe, lock] = batch.innerTransactions;
    assert.equal(batch.innerTransactions.length, 3);
    assert.ok(unlock instanceof TokenUnfreezeTransaction);
    assert.ok(wipe instanceof TokenWipeTransaction);
    assert.ok(lock instanceof TokenFreezeTransaction);
    for (const step of [unlock, wipe, lock]) {
        assert.equal(step.accountId.toString(), env.STUDENT_A_ID);
        assert.equal(step.tokenId.toString(), env.TOKEN_ID);
    }
    assert.deepEqual(wipe.serials.map(String), ['3']);
    await batch.signWithOperator(client);
    assert.ok(batch.toBytes().length);
    await assert.rejects(buildAtomicWipe(client, {...diploma, serial:'1'}, env), /Protected/);
});

const mock = status => ({transactionId:'offline', freezeWith() {}, async execute() {
    if (status === Status.Success) return {getReceipt:async () => ({status})};
    throw Object.assign(new Error('mock receipt'), {status});
}});

test('only the intended rejection passes; no false success or timeout', async () => {
    for (const [action, status] of [['nonowner', Status.SenderDoesNotOwnNftSerialNo],
        ['unassociated', Status.TokenNotAssociatedToAccount], ['frozen', Status.AccountFrozenForToken],
        ['unauthorized-mint', Status.InvalidSignature]]) {
        await submit(action, mock(status));
        await assert.rejects(submit(action, mock(Status.Success)), /got SUCCESS/);
    }
    await assert.rejects(submit('nonowner', mock(Status.AccountFrozenForToken)), /got ACCOUNT_FROZEN/);
    await assert.rejects(submit('frozen', mock(undefined)), /mock receipt/);
});

test('burn and wipe select only their designated test NFTs, never serial one', () => {
    const env = {TOKEN_ID:'0.0.55', OPERATOR_ID:'0.0.66', STUDENT_A_ID:'0.0.77', DIPLOMA_001_SERIAL:'1'};
    for (const [action, id, serial, owner, Type] of [
        ['burn-901','DIPLOMA-901','2',env.OPERATOR_ID,TokenBurnTransaction],
        ['wipe-902','DIPLOMA-902','3',env.STUDENT_A_ID,TokenWipeTransaction]]) {
        const d = {id, serial, owner, token:env.TOKEN_ID};
        const tx = removal(action, d, env);
        assert.ok(tx instanceof Type);
        assert.deepEqual(tx.serials.map(String), [serial]);
        if (action === 'wipe-902') assert.equal(tx.accountId.toString(), owner);
        assert.throws(() => removal(action, {...d, serial:'1'}, env));
        assert.throws(() => removal(action, {...d, id:'DIPLOMA-001'}, env));
        assert.throws(() => removal(action, {...d, owner:'0.0.88'}, env));
    }
});