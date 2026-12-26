import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFile = fileURLToPath(import.meta.url);

const projectRoot = path.resolve(
    path.dirname(currentFile),
    '../../../'
);

const defaultNetworkPath = path.join(
    projectRoot,
    'fabric-setup',
    'fabric-samples',
    'test-network'
);

export function getConfig(orgOverride) {
    const org = (
        orgOverride ||
        process.env.FABRIC_ORG ||
        'org1'
    ).toLowerCase();

    if (!['org1', 'org2'].includes(org)) {
        throw new Error(
            'Invalid organization. Use org1 or org2.'
        );
    }

    const orgNumber = org === 'org1' ? '1' : '2';

    const orgName = org === 'org1'
        ? 'org1.example.com'
        : 'org2.example.com';

    const networkPath = path.resolve(
        process.env.FABRIC_TEST_NETWORK ||
        defaultNetworkPath
    );

    const peerName = `peer0.${orgName}`;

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

    return {
        org,
        mspId: `Org${orgNumber}MSP`,

        channel: process.env.FABRIC_CHANNEL || 'mychannel',
        chaincode: process.env.FABRIC_CHAINCODE || 'diploma',

        endpoint: org === 'org1'
            ? 'localhost:7051'
            : 'localhost:9051',

        tlsServerName: peerName,

        networkPath,

        certificatePath: path.join(
            userMspPath,
            'signcerts',
            'cert.pem'
        ),

        privateKeyDirectory: path.join(
            userMspPath,
            'keystore'
        ),

        tlsCertificatePath: path.join(
            organizationPath,
            'peers',
            peerName,
            'tls',
            'ca.crt'
        )
    };
}