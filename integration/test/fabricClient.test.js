import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    closeFabricConnection,
    connectToFabric
} from '../src/fabric/fabricClient.js';

async function createIdentityFiles(networkPath, certificate) {
    const organizationPath = path.join(
        networkPath,
        'organizations',
        'peerOrganizations',
        'org1.example.com'
    );
    const userMspPath = path.join(
        organizationPath,
        'users',
        'Admin@org1.example.com',
        'msp'
    );
    const privateKeyDirectory = path.join(userMspPath, 'keystore');
    const peerTlsDirectory = path.join(
        organizationPath,
        'peers',
        'peer0.org1.example.com',
        'tls'
    );
    await Promise.all([
        mkdir(path.join(userMspPath, 'signcerts'), { recursive: true }),
        mkdir(privateKeyDirectory, { recursive: true }),
        mkdir(peerTlsDirectory, { recursive: true })
    ]);
    await Promise.all([
        writeFile(path.join(userMspPath, 'signcerts', 'cert.pem'), certificate),
        writeFile(path.join(privateKeyDirectory, 'test_sk'), 'not a private key'),
        writeFile(path.join(peerTlsDirectory, 'ca.crt'), 'test CA')
    ]);
}

test('connection setup surfaces invalid identity paths with the original cause', async () => {
    const networkPath = await mkdtemp(path.join(os.tmpdir(), 'fabric-missing-'));
    try {
        await assert.rejects(
            connectToFabric('org1', { FABRIC_TEST_NETWORK: networkPath }),
            error => error.message.startsWith('Fabric connection failed:') &&
                error.cause?.code === 'ENOENT'
        );
    } finally {
        await rm(networkPath, { recursive: true, force: true });
    }
});

test('connection setup rejects an invalid Fabric certificate without opening a connection', async () => {
    const networkPath = await mkdtemp(path.join(os.tmpdir(), 'fabric-invalid-'));
    try {
        await createIdentityFiles(networkPath, 'not a certificate');
        await assert.rejects(
            connectToFabric('org1', { FABRIC_TEST_NETWORK: networkPath }),
            error => error.message.startsWith('Fabric connection failed:') &&
                error.cause instanceof Error
        );
    } finally {
        await rm(networkPath, { recursive: true, force: true });
    }
});

test('connection cleanup closes the client even if Gateway close throws', () => {
    let clientClosed = false;
    assert.throws(() => closeFabricConnection({
        gateway: { close() { throw new Error('gateway close failure'); } },
        client: { close() { clientClosed = true; } }
    }), /gateway close failure/);
    assert.equal(clientClosed, true);
});
