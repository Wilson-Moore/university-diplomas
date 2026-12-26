'use strict';

const assert = require('assert');
const DiplomaContract = require('../lib/diplomaContract');

describe('University Diploma Contract', function () {
    let contract;
    let ctx;
    let ledger;

    const credId = 'DIPLOMA-001';
    const studentIdHash = 'a'.repeat(64);
    const docHash = 'b'.repeat(64);

    const createDraft = () => contract.CreateDraft(
        ctx,
        credId,
        studentIdHash,
        'Computer Science',
        '2026',
        docHash
    );

    beforeEach(function () {
        contract = new DiplomaContract();
        ledger = new Map();

        ctx = {
            clientIdentity: {
                getMSPID: () => 'Org1MSP'
            },
            stub: {
                getState: async (key) => {
                    return ledger.get(key) || Buffer.from('');
                },
                putState: async (key, value) => {
                    ledger.set(key, Buffer.from(value));
                },
                getTxTimestamp: () => ({
                    seconds: 1766700000,
                    nanos: 0
                })
            }
        };
    });

    it('should allow the University to create a diploma draft', async function () {
        const result = JSON.parse(await createDraft());

        assert.strictEqual(result.credId, credId);
        assert.strictEqual(result.degree, 'Computer Science');
        assert.strictEqual(result.status, 'DRAFT');
    });

    it('should reject diploma creation by the Ministry', async function () {
        ctx.clientIdentity.getMSPID = () => 'Org2MSP';

        await assert.rejects(
            createDraft(),
            /Access denied/
        );
    });

    it('should reject duplicate diploma IDs', async function () {
        await createDraft();

        await assert.rejects(
            createDraft(),
            /already exists/
        );
    });

    it('should allow the University to issue a draft diploma', async function () {
        await createDraft();

        const result = JSON.parse(
            await contract.IssueDiploma(ctx, credId)
        );

        assert.strictEqual(result.status, 'ISSUED');
        assert.ok(result.issuedAt);
    });

    it('should allow the Ministry to read a diploma', async function () {
        await createDraft();

        ctx.clientIdentity.getMSPID = () => 'Org2MSP';

        const result = JSON.parse(
            await contract.ReadDiploma(ctx, credId)
        );

        assert.strictEqual(result.credId, credId);
        assert.strictEqual(result.status, 'DRAFT');
    });

    it('should reject invalid status transitions', async function () {
        await createDraft();

        await assert.rejects(
            contract.UpdateDiplomaStatus(ctx, credId, 'ISSUED'),
            /Invalid status transition/
        );
    });

    it('should allow suspension and reinstatement of an issued diploma', async function () {
        await createDraft();
        await contract.IssueDiploma(ctx, credId);

        await contract.UpdateDiplomaStatus(
            ctx,
            credId,
            'SUSPENDED'
        );

        const result = JSON.parse(
            await contract.UpdateDiplomaStatus(
                ctx,
                credId,
                'ISSUED'
            )
        );

        assert.strictEqual(result.status, 'ISSUED');
    });

    it('should prevent a revoked diploma from being reinstated', async function () {
        await createDraft();
        await contract.IssueDiploma(ctx, credId);

        await contract.UpdateDiplomaStatus(
            ctx,
            credId,
            'REVOKED'
        );

        await assert.rejects(
            contract.UpdateDiplomaStatus(ctx, credId, 'ISSUED'),
            /cannot be modified or reinstated/
        );
    });
});
