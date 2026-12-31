import { AccountId, Client, PrivateKey } from '@hiero-ledger/sdk';
import { buildCollection } from './tokenService.js';
import { runStudents } from './accountService.js';
import { mintDiploma, deliverDiploma } from './diplomaService.js';
import { inspectDiploma } from './mirrorService.js';

async function main() {
    const [command, ...extra] = process.argv.slice(2);
    const needsId = ['mint', 'inspect', 'deliver'].includes(command);
    if ((!needsId && !['preview', 'create', 'students', 'associate'].includes(command)) || extra.length !== Number(needsId)) {
        throw new Error('Usage: npm start -- preview | create | students | associate | (mint|inspect|deliver) DIPLOMA-001');
    }
    const { HEDERA_NETWORK, OPERATOR_ID, OPERATOR_KEY, TOKEN_ID } = process.env;
    if (HEDERA_NETWORK !== 'testnet') throw new Error('Testnet only.');
    if (command === 'inspect') return console.log(await inspectDiploma(extra[0]));
    if (command === 'create' && TOKEN_ID?.trim()) {
        throw new Error('TOKEN_ID already configured. Reuse your collection.');
    }
    if (!OPERATOR_ID || !OPERATOR_KEY) throw new Error('Missing operator credentials.');
    const treasury = AccountId.fromString(OPERATOR_ID);
    let key;
    try {
        key = PrivateKey.fromStringDer(OPERATOR_KEY);
    } catch {
        throw new Error('Check the DER format of OPERATOR_KEY.');
    }
    if (['students', 'associate', 'mint', 'deliver'].includes(command)) {
        const client = Client.forTestnet();
        try {
            client.setOperator(treasury, key);
            if (command === 'mint') return await mintDiploma(client, extra[0]);
            if (command === 'deliver') return await deliverDiploma(client, extra[0]);
            return await runStudents(command, client);
        } finally {
            client.close();
        }
    }
    const tx = buildCollection(treasury, key.publicKey);
    console.log(`Testnet: ${tx.tokenName} (${tx.tokenSymbol}), treasury ${treasury}`);
    console.log(`Initial supply: ${tx.initialSupply}; freeze by default: ${tx.freezeDefault}`);
    if (command === 'preview') return console.log('Preview only. Nothing submitted.');

    const client = Client.forTestnet();
    try {
        client.setOperator(treasury, key);
        tx.freezeWith(client);
        console.log(`https://hashscan.io/testnet/transaction/${tx.transactionId}`);
        const response = await tx.execute(client);
        const receipt = await response.getReceipt(client);
        if (!receipt.tokenId) throw new Error(`No token ID: ${receipt.status}`);
        console.log(`Status: ${receipt.status}`);
        console.log(`TOKEN_ID=${receipt.tokenId}`);
        console.log(`https://hashscan.io/testnet/token/${receipt.tokenId}`);
    } finally {
        client.close();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
