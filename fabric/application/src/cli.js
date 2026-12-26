import {
    connectToFabric
} from './connect.js';

import {
    createDiploma,
    issueDiploma,
    verifyDiploma,
    updateDiplomaStatus,
    getDiplomaHistory,
    calculateFileHash
} from './diplomaService.js';

function parseArguments(args) {
    const options = {};

    for (let i = 0; i < args.length; i++) {
        const argument = args[i];

        if (!argument.startsWith('--')) {
            throw new Error(`Unexpected argument: ${argument}`);
        }

        const key = argument.slice(2);
        const value = args[i + 1];

        if (!value || value.startsWith('--')) {
            throw new Error(`Missing value for --${key}`);
        }

        options[key] = value;
        i++;
    }

    return options;
}

function required(options, key) {
    if (!options[key]) {
        throw new Error(`Missing required option: --${key}`);
    }

    return options[key];
}

function printResult(result) {
    console.log(
        JSON.stringify(result, null, 2)
    );
}

function showHelp() {
    console.log(`
UNIVERSITY DIPLOMA MANAGEMENT
Hyperledger Fabric Application

Commands:

  create
    Create a diploma draft.

  issue
    Issue a diploma.

  verify
    Verify a diploma and optionally its PDF.

  status
    Update diploma status.

  history
    Retrieve diploma transaction history.

  hash
    Calculate a file's SHA-256 hash.

Examples:

  npm start -- create \\
    --id DIPLOMA-002 \\
    --student-hash HASH \\
    --degree "Software Engineering" \\
    --year 2026 \\
    --file diploma.pdf

  npm start -- issue --id DIPLOMA-002

  npm start -- verify --id DIPLOMA-002

  npm start -- verify --id DIPLOMA-002 --file diploma.pdf --org org2

  npm start -- status --id DIPLOMA-002 --value SUSPENDED

  npm start -- status --id DIPLOMA-002 --value ISSUED

  npm start -- status --id DIPLOMA-002 --value REVOKED

  npm start -- history --id DIPLOMA-002

  npm start -- hash --file diploma.pdf

Organization options:

  --org org1    University
  --org org2    Ministry

Org1 is selected by default.
`);
}

async function main() {
    const args = process.argv.slice(2);

    const command = args.shift();

    if (!command || command === 'help') {
        showHelp();
        return;
    }

    const options = parseArguments(args);

    // Hashing does not require a Fabric connection.
    if (command === 'hash') {
        const file = required(options, 'file');

        const result = await calculateFileHash(file);

        printResult({
            file,
            sha256: result
        });

        return;
    }

    const org = options.org || process.env.FABRIC_ORG || 'org1';

    const connection = await connectToFabric(org);

    const { gateway, client, contract } = connection;

    try {
        let result;

        switch (command) {
            case 'create': {
                if (org !== 'org1') {
                    throw new Error(
                        'Only the University (Org1) can create diplomas.'
                    );
                }

                const credId = required(options, 'id');

                const studentIdHash = required(
                    options,
                    'student-hash'
                );

                const degree = required(options, 'degree');

                const year = required(options, 'year');

                let docHash = options['document-hash'];

                if (options.file) {
                    if (docHash) {
                        throw new Error(
                            'Use either --file or --document-hash, not both.'
                        );
                    }

                    docHash = await calculateFileHash(
                        options.file
                    );
                }

                if (!docHash) {
                    throw new Error(
                        'Provide --file or --document-hash.'
                    );
                }

                result = await createDiploma(contract, {
                    credId,
                    studentIdHash,
                    degree,
                    year,
                    docHash
                });

                break;
            }

            case 'issue': {
                if (org !== 'org1') {
                    throw new Error(
                        'Only the University (Org1) can issue diplomas.'
                    );
                }

                result = await issueDiploma(
                    contract,
                    required(options, 'id')
                );

                break;
            }

            case 'verify': {
                const credId = required(options, 'id');

                result = await verifyDiploma(
                    contract,
                    credId,
                    options.file
                );

                break;
            }

            case 'status': {
                if (org !== 'org1') {
                    throw new Error(
                        'Only the University (Org1) can update diploma status.'
                    );
                }

                result = await updateDiplomaStatus(
                    contract,
                    required(options, 'id'),
                    required(options, 'value')
                );

                break;
            }

            case 'history': {
                result = await getDiplomaHistory(
                    contract,
                    required(options, 'id')
                );

                break;
            }

            default:
                throw new Error(
                    `Unknown command: ${command}. Run npm start -- help.`
                );
        }

        printResult(result);

    } finally {
        gateway.close();
        client.close();
    }
}

main().catch(error => {
    console.error('\nApplication error:');
    console.error(error.message);

    if (error.cause) {
        console.error('Cause:', error.cause.message);
    }

    process.exitCode = 1;
});