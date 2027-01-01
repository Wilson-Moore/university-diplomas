import 'dotenv/config';
import {
    closeFabricConnection,
    connectToFabric,
    getFabricConfig
} from './fabric/fabricClient.js';
import {
    readDiploma,
    submitDiplomaTransaction
} from './fabric/fabricDiplomaService.js';
import {
    createHederaClient,
    getHederaConfig
} from './hedera/hederaClient.js';
import { TopicId } from '@hiero-ledger/sdk';
import { getHcsMessage } from './hedera/mirrorNodeClient.js';
import { createHcsTopic } from './services/anchorService.js';
import {
    anchorFabricTransaction,
    validateAnchorCredentialId,
    validateAnchorIdentifiers
} from './services/anchoringWorkflow.js';
import {
    createVerificationFailureResult,
    createVerificationService,
    validateVerificationInput
} from './services/verificationService.js';
import { createRevocationService } from './revocation/revocationService.js';

function showHelp() {
    console.log(`University Diploma Ledger Integration

Usage:
  npm start -- config
  npm start -- fabric-read <credId>
  npm start -- fabric-issue <credId>
  npm start -- fabric-anchor-issue <credId>
  npm start -- anchor --txid TRANSACTION_ID --id DIPLOMA_ID
  npm start -- verify --txid TRANSACTION_ID
  npm start -- verify --id DIPLOMA_ID
  npm start -- sync-revocation --txid TRANSACTION_ID --id DIPLOMA_ID
  npm start -- hcs-create-topic
  npm start -- hcs-get <sequenceNumber>
  npm start -- help

fabric-read evaluates the current record and has no transaction ID.
fabric-issue submits IssueDiploma, waits for commit status, then validates the
matching GetDiplomaHistory entry. It requires an existing DRAFT and an Org1
identity. fabric-anchor-issue publishes only after that validation succeeds.
hcs-create-topic is explicit and only allowed while HCS_TOPIC_ID is blank.
anchor verifies the exact GetDiplomaHistory version for the supplied Fabric
transaction and safely retries its HCS publication from the local journal.
verify compares HCS anchors with their exact Fabric history versions; it does
not assess presenter identity or current diploma validity.
sync-revocation verifies the exact committed REVOKED Fabric history version,
then safely wipes the uniquely mapped NFT and verifies deletion through Mirror
Node. Fabric and Hedera updates are not atomic; reconcile before retrying.`);
}

function showConfig() {
    const fabric = getFabricConfig();
    const hedera = getHederaConfig();

    console.log(JSON.stringify({
        fabric: {
            organization: fabric.org,
            mspId: fabric.mspId,
            channel: fabric.channel,
            chaincode: fabric.chaincode,
            endpoint: fabric.endpoint,
            testNetworkPath: fabric.networkPath
        },
        hedera: {
            network: hedera.network,
            operatorConfigured: Boolean(hedera.operatorId && hedera.operatorKey),
            tokenConfigured: Boolean(hedera.tokenId),
            hcsTopicConfigured: Boolean(hedera.hcsTopicId)
        }
    }, null, 2));
}

async function runFabricCommand(command, args) {
    const expectedArgs = 1;
    if (args.length !== expectedArgs || !args[0]) {
        throw new Error(`Usage: npm start -- ${command} <credId>`);
    }

    const connection = await connectToFabric();
    try {
        if (command === 'fabric-read') {
            console.log(JSON.stringify(
                await readDiploma(connection.contract, args[0]),
                null,
                2
            ));
            return;
        }

        const result = await submitDiplomaTransaction(
            connection.contract,
            'IssueDiploma',
            args[0],
            [args[0]]
        );
        console.log(JSON.stringify(result, null, 2));
        if (!result.anchorEligible) process.exitCode = 1;
    } finally {
        closeFabricConnection(connection);
    }
}

async function runFabricAnchorIssue(args) {
    if (args.length !== 1 || !args[0]) {
        throw new Error('Usage: npm start -- fabric-anchor-issue <credId>');
    }
    validateAnchorCredentialId(args[0]);

    const hederaConfig = getHederaConfig();
    if (!hederaConfig.hcsTopicId) {
        throw new Error(
            'Set HCS_TOPIC_ID before issuing a diploma for HCS anchoring.'
        );
    }
    try {
        TopicId.fromString(hederaConfig.hcsTopicId);
    } catch (error) {
        throw new Error('HCS_TOPIC_ID is not a valid Hedera topic ID.', {
            cause: error
        });
    }

    const hederaClient = createHederaClient();
    try {
        const fabricConnection = await connectToFabric();
        try {
            const fabricResult = await submitDiplomaTransaction(
                fabricConnection.contract,
                'IssueDiploma',
                args[0],
                [args[0]]
            );

            if (!fabricResult.anchorEligible) {
                console.log(JSON.stringify(fabricResult, null, 2));
                process.exitCode = 1;
                return;
            }

            const result = await anchorFabricTransaction({
                contract: fabricConnection.contract,
                hederaClient,
                transactionId: fabricResult.transactionId,
                credId: fabricResult.credId
            });
            console.log(JSON.stringify(result, null, 2));
            if (result.publicationResult.status !== 'PUBLISHED') {
                process.exitCode = 1;
            }
        } finally {
            closeFabricConnection(fabricConnection);
        }
    } finally {
        hederaClient.close();
    }
}

async function runHcsTopicCreation(args) {
    if (args.length !== 0) {
        throw new Error('Usage: npm start -- hcs-create-topic');
    }

    const hederaClient = createHederaClient();
    try {
        const result = await createHcsTopic(hederaClient);
        console.log(JSON.stringify(result, null, 2));
        console.log('Set HCS_TOPIC_ID in integration/.env to reuse this topic.');
    } finally {
        hederaClient.close();
    }
}

async function runHcsRead(args) {
    if (args.length !== 1 || !args[0]) {
        throw new Error('Usage: npm start -- hcs-get <sequenceNumber>');
    }
    const { hcsTopicId } = getHederaConfig();
    if (!hcsTopicId) {
        throw new Error('Set HCS_TOPIC_ID in integration/.env first.');
    }

    console.log(JSON.stringify(
        await getHcsMessage(hcsTopicId, args[0]),
        null,
        2
    ));
}

function parseAnchorArgs(args) {
    const options = new Map();
    for (let index = 0; index < args.length; index += 1) {
        const key = args[index];
        if (!['--txid', '--id'].includes(key) || options.has(key)) {
            throw new Error(
                'Usage: npm start -- anchor --txid TRANSACTION_ID --id DIPLOMA_ID'
            );
        }
        const value = args[index + 1];
        if (!value || value.startsWith('--')) {
            throw new Error(
                'Usage: npm start -- anchor --txid TRANSACTION_ID --id DIPLOMA_ID'
            );
        }
        options.set(key, value);
        index += 1;
    }
    if (options.size !== 2) {
        throw new Error(
            'Usage: npm start -- anchor --txid TRANSACTION_ID --id DIPLOMA_ID'
        );
    }
    return {
        transactionId: options.get('--txid'),
        credId: options.get('--id')
    };
}

async function runAnchor(args) {
    const { transactionId, credId } = parseAnchorArgs(args);
    validateAnchorIdentifiers(transactionId, credId);
    const fabricConnection = await connectToFabric();
    try {
        const result = await anchorFabricTransaction({
            contract: fabricConnection.contract,
            transactionId,
            credId
        });
        console.log(JSON.stringify(result, null, 2));
        if (result.publicationResult.status !== 'PUBLISHED') {
            process.exitCode = 1;
        }
    } finally {
        closeFabricConnection(fabricConnection);
    }
}

function parseVerifyArgs(args) {
    if (
        args.length !== 2 ||
        !['--txid', '--id'].includes(args[0]) ||
        !args[1] ||
        args[1].startsWith('--')
    ) {
        throw new Error(
            'Usage: npm start -- verify --txid TRANSACTION_ID | --id DIPLOMA_ID'
        );
    }
    return args[0] === '--txid'
        ? { transactionId: args[1] }
        : { credId: args[1] };
}

async function runVerification(args) {
    const query = parseVerifyArgs(args);
    const { selector, error } = validateVerificationInput(query);
    if (error) {
        const result = createVerificationFailureResult(
            selector,
            error.code,
            error.message,
            error.stage
        );
        console.log(JSON.stringify(result, null, 2));
        process.exitCode = 1;
        return;
    }

    let fabricConnection;
    try {
        fabricConnection = await connectToFabric();
    } catch {
        const result = createVerificationFailureResult(
            selector,
            'FABRIC_CONNECTION_FAILED',
            'Fabric Gateway connection could not be established.',
            'fabric-connect'
        );
        console.log(JSON.stringify(result, null, 2));
        process.exitCode = 1;
        return;
    }

    try {
        const service = createVerificationService();
        const result = await service.verify({
            contract: fabricConnection.contract,
            ...query
        });
        console.log(JSON.stringify(result, null, 2));
        if (result.status !== 'VERIFIED') process.exitCode = 1;
    } finally {
        closeFabricConnection(fabricConnection);
    }
}

function parseRevocationArgs(args) {
    const options = new Map();
    for (let index = 0; index < args.length; index += 1) {
        const key = args[index];
        if (!['--txid', '--id'].includes(key) || options.has(key)) {
            throw new Error(
                'Usage: npm start -- sync-revocation --txid TRANSACTION_ID --id DIPLOMA_ID'
            );
        }
        const value = args[index + 1];
        if (!value || value.startsWith('--')) {
            throw new Error(
                'Usage: npm start -- sync-revocation --txid TRANSACTION_ID --id DIPLOMA_ID'
            );
        }
        options.set(key, value);
        index += 1;
    }
    if (options.size !== 2) {
        throw new Error(
            'Usage: npm start -- sync-revocation --txid TRANSACTION_ID --id DIPLOMA_ID'
        );
    }
    return {
        transactionId: options.get('--txid'),
        credId: options.get('--id')
    };
}

async function runRevocationSync(args) {
    const identifiers = parseRevocationArgs(args);
    let fabricConnection;
    try {
        fabricConnection = await connectToFabric();
    } catch {
        console.log(JSON.stringify({
            status: 'ERROR',
            fabricTransactionId: identifiers.transactionId,
            credId: identifiers.credId,
            diagnostics: [{
                stage: 'fabric-connect',
                code: 'FABRIC_CONNECTION_FAILED',
                message: 'Fabric Gateway connection could not be established.'
            }]
        }, null, 2));
        process.exitCode = 1;
        return;
    }

    try {
        const service = createRevocationService();
        const result = await service.syncRevocation({
            contract: fabricConnection.contract,
            ...identifiers
        });
        console.log(JSON.stringify(result, null, 2));
        if (!['WIPED', 'ALREADY_WIPED'].includes(result.status)) {
            process.exitCode = 1;
        }
    } finally {
        closeFabricConnection(fabricConnection);
    }
}

async function main() {
    const [command = 'help', ...args] = process.argv.slice(2);

    if (command === 'help' || command === '--help' || command === '-h') {
        showHelp();
    } else if (command === 'config') {
        showConfig();
    } else if (command === 'fabric-read' || command === 'fabric-issue') {
        await runFabricCommand(command, args);
    } else if (command === 'fabric-anchor-issue') {
        await runFabricAnchorIssue(args);
    } else if (command === 'anchor') {
        await runAnchor(args);
    } else if (command === 'verify') {
        await runVerification(args);
    } else if (command === 'sync-revocation') {
        await runRevocationSync(args);
    } else if (command === 'hcs-create-topic') {
        await runHcsTopicCreation(args);
    } else if (command === 'hcs-get') {
        await runHcsRead(args);
    } else {
        throw new Error(`Unknown command: ${command}. Run npm start -- help.`);
    }
}

main().catch(error => {
    console.error(error.message);
    if (error.transactionId) {
        console.error(`Transaction ID: ${error.transactionId}`);
        console.error(`Stage: ${error.stage}`);
        console.error('Do not resubmit blindly; check the exact transaction ID first.');
    }
    if (error.fabricTxId) {
        console.error(`Fabric transaction ID: ${error.fabricTxId}`);
    }
    if (error.hederaTransactionId) {
        console.error(`Hedera transaction ID: ${error.hederaTransactionId}`);
        console.error('Check the receipt before retrying this HCS publish.');
    }
    process.exitCode = 1;
});
