import * as grpc from '@grpc/grpc-js';

import {
    connect,
    hash,
    signers
} from '@hyperledger/fabric-gateway';

import crypto from 'node:crypto';

import {
    readFile,
    readdir
} from 'node:fs/promises';

import { getConfig } from './config.js';

export async function connectToFabric(orgOverride) {
    const config = getConfig(orgOverride);

    let client;
    let gateway;

    try {
        const certificate = await readFile(
            config.certificatePath
        );

        const tlsCertificate = await readFile(
            config.tlsCertificatePath
        );

        const keyFiles = await readdir(
            config.privateKeyDirectory
        );

        const privateKeyFile = keyFiles.find(
            file => file.endsWith('_sk') ||
                    file.endsWith('.pem')
        );

        if (!privateKeyFile) {
            throw new Error(
                `No private key found in ${config.privateKeyDirectory}`
            );
        }

        const privateKeyPem = await readFile(
            `${config.privateKeyDirectory}/${privateKeyFile}`
        );

        const privateKey = crypto.createPrivateKey(
            privateKeyPem
        );

        const signer = signers.newPrivateKeySigner(
            privateKey
        );

        client = new grpc.Client(
            config.endpoint,
            grpc.credentials.createSsl(tlsCertificate),
            {
                'grpc.ssl_target_name_override':
                    config.tlsServerName,

                'grpc.default_authority':
                    config.tlsServerName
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

        const network = gateway.getNetwork(
            config.channel
        );

        const contract = network.getContract(
            config.chaincode
        );

        return {
            gateway,
            client,
            contract,
            config
        };

    } catch (error) {
        if (gateway) gateway.close();
        if (client) client.close();

        throw new Error(
            `Fabric connection failed: ${error.message}`,
            { cause: error }
        );
    }
}