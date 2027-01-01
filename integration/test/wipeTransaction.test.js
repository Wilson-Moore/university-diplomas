import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BatchTransaction,
    Client,
    PrivateKey,
    TokenFreezeTransaction,
    TokenUnfreezeTransaction,
    TokenWipeTransaction
} from '@hiero-ledger/sdk';
import { buildAtomicRevocationWipe } from '../src/revocation/wipeTransaction.js';

test('builds only the existing unfreeze-wipe-refreeze batch for the exact frozen NFT owner', async t => {
    const client = Client.forNetwork({ '127.0.0.1:50211': '0.0.3' });
    client.setOperator('0.0.66', PrivateKey.generateED25519());
    t.after(() => client.close());

    const batch = await buildAtomicRevocationWipe(client, {
        tokenId: '0.0.55',
        serialNumber: '3',
        owner: '0.0.77',
        freezeStatus: 'FROZEN'
    }, { protectedSerial: '1' });

    assert.ok(batch instanceof BatchTransaction);
    assert.equal(batch.innerTransactions.length, 3);
    const [unfreeze, wipe, freeze] = batch.innerTransactions;
    assert.ok(unfreeze instanceof TokenUnfreezeTransaction);
    assert.ok(wipe instanceof TokenWipeTransaction);
    assert.ok(freeze instanceof TokenFreezeTransaction);
    for (const step of [unfreeze, wipe, freeze]) {
        assert.equal(step.accountId.toString(), '0.0.77');
        assert.equal(step.tokenId.toString(), '0.0.55');
    }
    assert.deepEqual(wipe.serials.map(String), ['3']);
    await batch.freezeWith(client);
    assert.ok(batch.transactionId);
    await batch.signWithOperator(client);
    assert.ok(batch.toBytes().length);
});

test('rejects unfrozen, invalid and protected NFT targets', async t => {
    const client = Client.forNetwork({ '127.0.0.1:50211': '0.0.3' });
    client.setOperator('0.0.66', PrivateKey.generateED25519());
    t.after(() => client.close());
    const target = {
        tokenId: '0.0.55',
        serialNumber: '3',
        owner: '0.0.77',
        freezeStatus: 'FROZEN'
    };

    await assert.rejects(
        buildAtomicRevocationWipe(client, { ...target, freezeStatus: 'UNFROZEN' }),
        /must be frozen/
    );
    await assert.rejects(
        buildAtomicRevocationWipe(client, { ...target, serialNumber: '1' }),
        /Protected or invalid/
    );
    await assert.rejects(
        buildAtomicRevocationWipe(client, target, { protectedSerial: '3' }),
        /Protected or invalid/
    );
});
