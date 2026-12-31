import {
    AccountId,
    Client,
    MirrorNodeAccountBalanceQuery,
    PrivateKey
} from '@hiero-ledger/sdk';

async function main() {
    const {
        HEDERA_NETWORK,
        OPERATOR_ID,
        OPERATOR_KEY
    } = process.env;

    if (HEDERA_NETWORK !== 'testnet') {
        throw new Error('Only Hedera Testnet is allowed.');
    }

    if (!OPERATOR_ID || !OPERATOR_KEY) {
        throw new Error(
            'Missing OPERATOR_ID or OPERATOR_KEY in .env'
        );
    }

    const operatorId = AccountId.fromString(OPERATOR_ID);
    const operatorKey = PrivateKey.fromStringDer(OPERATOR_KEY);
    const client = Client.forTestnet();

    try {
        client.setOperator(operatorId, operatorKey);

        console.log('Connecting to Hedera Testnet...');

        const balance = await new MirrorNodeAccountBalanceQuery()
            .setAccountId(operatorId)
            .execute(client);

        console.log('Connection successful!');
        console.log('Network: Testnet');
        console.log('Account ID:', operatorId.toString());
        console.log('Balance:', balance.hbars.toString());

        console.log(
            'HashScan:',
            `https://hashscan.io/testnet/account/${operatorId}`
        );
    } finally {
        client.close();
    }
}

main().catch((error) => {
    console.error('Connection failed:', error.message);
    process.exitCode = 1;
});
