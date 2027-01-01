import { AccountId, Client, PrivateKey } from '@hiero-ledger/sdk';

export function getHederaConfig(env = process.env) {
    return {
        network: env.HEDERA_NETWORK || 'testnet',
        operatorId: env.OPERATOR_ID || '',
        operatorKey: env.OPERATOR_KEY || '',
        tokenId: env.TOKEN_ID || '',
        hcsTopicId: env.HCS_TOPIC_ID || ''
    };
}

export function createHederaClient(env = process.env) {
    const config = getHederaConfig(env);

    if (config.network !== 'testnet') {
        throw new Error('Only Hedera Testnet is configured for this application.');
    }

    if (!config.operatorId || !config.operatorKey) {
        throw new Error('Set OPERATOR_ID and OPERATOR_KEY in integration/.env.');
    }

    let operatorId;
    let operatorKey;

    try {
        operatorId = AccountId.fromString(config.operatorId);
        operatorKey = PrivateKey.fromStringDer(config.operatorKey);
    } catch (error) {
        throw new Error('Invalid Hedera operator ID or DER-encoded key.', {
            cause: error
        });
    }

    const client = Client.forTestnet();
    client.setOperator(operatorId, operatorKey);
    return client;
}
