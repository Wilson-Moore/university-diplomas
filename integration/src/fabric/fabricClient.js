import * as grpc from '@grpc/grpc-js';
import {
    connect,
    hash,
    signers
} from '@hyperledger/fabric-gateway';
import {
    createPrivateKey,
    createPublicKey,
    X509Certificate
} from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDirectory, '../../../');

export function getFabricConfig(env = process.env, orgOverride) {
    const org = (orgOverride || env.FABRIC_ORG || 'org1').toLowerCase();

    if (!['org1', 'org2'].includes(org)) {
        throw new Error('Invalid Fabric organization. Use org1 or org2.');
    }

    const orgNumber = org === 'org1' ? '1' : '2';
    const orgName = `org${orgNumber}.example.com`;
    const networkPath = path.resolve(
        env.FABRIC_TEST_NETWORK ||
        path.join(projectRoot, 'fabric-setup', 'fabric-samples', 'test-network')
    );
    const organizationPath = path.join(
        networkPath,
        'organizations',
        'peerOrganizations',
        orgName
    );
    const userMspPath = path.join(
        organizationPath,
        'users',
        `Admin@${orgName}`,
        'msp'
    );
    const peerName = `peer0.${orgName}`;

    return {
        org,
        mspId: `Org${orgNumber}MSP`,
        channel: env.FABRIC_CHANNEL || 'mychannel',
        chaincode: env.FABRIC_CHAINCODE || 'diploma',
        endpoint: org === 'org1' ? 'localhost:7051' : 'localhost:9051',
        tlsServerName: peerName,
        certificatePath: path.join(userMspPath, 'signcerts', 'cert.pem'),
        privateKeyDirectory: path.join(userMspPath, 'keystore'),
        tlsCertificatePath: path.join(
            organizationPath,
            'peers',
            peerName,
            'tls',
            'ca.crt'
        )
    };
}

export async function connectToFabric(orgOverride, env = process.env) {
    const config = getFabricConfig(env, orgOverride);
    let client;
    let gateway;

    try {
        const [certificate, tlsCertificate, keyFiles] = await Promise.all([
            readFile(config.certificatePath),
            readFile(config.tlsCertificatePath),
            readdir(config.privateKeyDirectory)
        ]);

        if (certificate.length === 0 || tlsCertificate.length === 0) {
            throw new Error('Fabric identity or TLS certificate is empty.');
        }

        const privateKeyFile = keyFiles.find(
            file => file.endsWith('_sk') || file.endsWith('.pem')
        );

        if (!privateKeyFile) {
            throw new Error(
                `No private key found in ${config.privateKeyDirectory}`
            );
        }

        const identityCertificate = new X509Certificate(certificate);
        const privateKey = createPrivateKey(
            await readFile(path.join(config.privateKeyDirectory, privateKeyFile))
        );
        const certificatePublicKey = identityCertificate.publicKey.export({
            type: 'spki',
            format: 'der'
        });
        const privateKeyPublicKey = createPublicKey(privateKey).export({
            type: 'spki',
            format: 'der'
        });
        if (!certificatePublicKey.equals(privateKeyPublicKey)) {
            throw new Error('Fabric certificate and private key do not match.');
        }

        const signer = signers.newPrivateKeySigner(privateKey);

        client = new grpc.Client(
            config.endpoint,
            grpc.credentials.createSsl(tlsCertificate),
            {
                'grpc.ssl_target_name_override': config.tlsServerName,
                'grpc.default_authority': config.tlsServerName
            }
        );

        gateway = connect({
            client,
            identity: {
                mspId: config.mspId,
                credentials: certificate
            },
            signer,
            hash: hash.sha256
        });

        const network = gateway.getNetwork(config.channel);
        const contract = network.getContract(config.chaincode);

        return { gateway, client, contract, config };
    } catch (error) {
        gateway?.close();
        client?.close();

        throw new Error(`Fabric connection failed: ${error.message}`, {
            cause: error
        });
    }
}

export function closeFabricConnection(connection) {
    try {
        connection?.gateway?.close();
    } finally {
        connection?.client?.close();
    }
}

export async function withFabricConnection(operation, orgOverride, env = process.env) {
    if (typeof operation !== 'function') {
        throw new TypeError('Fabric operation must be a function.');
    }

    const connection = await connectToFabric(orgOverride, env);
    try {
        return await operation(connection);
    } finally {
        closeFabricConnection(connection);
    }
}
