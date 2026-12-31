import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountId, PrivateKey, TokenType } from '@hiero-ledger/sdk';
import { buildCollection } from '../src/tokenService.js';

test('UDIP starts empty and freezes new associations', () => {
    const treasury = AccountId.fromString('0.0.1234');
    const key = PrivateKey.generateECDSA().publicKey;
    const tx = buildCollection(treasury, key);
    assert.equal(tx.tokenType, TokenType.NonFungibleUnique);
    assert.equal(tx.tokenSymbol, 'UDIP');
    assert.equal(tx.initialSupply.toString(), '0');
    assert.equal(tx.decimals.toString(), '0');
    assert.equal(tx.freezeDefault, true);
    assert.equal(tx.treasuryAccountId.toString(), treasury.toString());
    for (const role of [tx.supplyKey, tx.freezeKey, tx.wipeKey]) {
        assert.equal(role.toString(), key.toString());
    }
});