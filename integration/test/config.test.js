import test from 'node:test';
import assert from 'node:assert/strict';
import { PrivateKey } from '@hiero-ledger/sdk';
import { getFabricConfig } from '../src/fabric/fabricClient.js';
import {
    createHederaClient,
    getHederaConfig
} from '../src/hedera/hederaClient.js';

test('Fabric configuration matches the existing test-network defaults', () => {
    const config = getFabricConfig({});

    assert.equal(config.org, 'org1');
    assert.equal(config.mspId, 'Org1MSP');
    assert.equal(config.channel, 'mychannel');
    assert.equal(config.chaincode, 'diploma');
    assert.equal(config.endpoint, 'localhost:7051');
});

test('Hedera configuration uses Testnet without requiring local credentials', () => {
    const config = getHederaConfig({});

    assert.equal(config.network, 'testnet');
    assert.equal(config.operatorId, '');
    assert.equal(config.operatorKey, '');
});

test('Hedera client factory initializes from supplied credentials without network writes', t => {
    const key = PrivateKey.generateED25519();
    const client = createHederaClient({
        HEDERA_NETWORK: 'testnet',
        OPERATOR_ID: '0.0.1234',
        OPERATOR_KEY: key.toStringDer()
    });

    t.after(() => client.close());
    assert.ok(client);
});

test('Fabric rejects unsupported organization values', () => {
    assert.throws(() => getFabricConfig({ FABRIC_ORG: 'org3' }), /org1 or org2/);
});
