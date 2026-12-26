'use strict';

const { Contract } = require('fabric-contract-api');
const stringify = require('json-stringify-deterministic');
const sortKeysRecursive = require('sort-keys-recursive');

class DiplomaContract extends Contract {

    // --------------------------------------------------
    // ACCESS CONTROL
    // --------------------------------------------------

    requireUniversity(ctx) {
        const mspId = ctx.clientIdentity.getMSPID();

        if (mspId !== 'Org1MSP') {
            throw new Error(
                `Access denied: only the University (Org1MSP) can perform this operation. Caller: ${mspId}`
            );
        }
    }

    requireAuthorizedReader(ctx) {
        const mspId = ctx.clientIdentity.getMSPID();

        if (!['Org1MSP', 'Org2MSP'].includes(mspId)) {
            throw new Error(
                `Access denied: organization ${mspId} cannot access diploma records.`
            );
        }
    }

    // --------------------------------------------------
    // HELPERS
    // --------------------------------------------------

    async diplomaExists(ctx, credId) {
        const data = await ctx.stub.getState(credId);
        return data && data.length > 0;
    }

    async getDiploma(ctx, credId) {
        const data = await ctx.stub.getState(credId);

        if (!data || data.length === 0) {
            throw new Error(`Diploma ${credId} does not exist.`);
        }

        return JSON.parse(data.toString());
    }

    async saveDiploma(ctx, diploma) {
        const data = Buffer.from(
            stringify(sortKeysRecursive(diploma))
        );

        await ctx.stub.putState(diploma.credId, data);
    }

    getTransactionTimestamp(ctx) {
        const timestamp = ctx.stub.getTxTimestamp();

        const milliseconds =
            Number(timestamp.seconds) * 1000 +
            Number(timestamp.nanos || 0) / 1000000;

        return new Date(milliseconds).toISOString();
    }

    validateHash(hash, fieldName) {
        if (!/^[a-fA-F0-9]{64}$/.test(hash)) {
            throw new Error(
                `${fieldName} must be a valid 64-character SHA-256 hexadecimal hash.`
            );
        }
    }

    // --------------------------------------------------
    // CREATE DIPLOMA DRAFT
    // --------------------------------------------------

    async CreateDraft(
        ctx,
        credId,
        studentIdHash,
        degree,
        year,
        docHash
    ) {
        this.requireUniversity(ctx);

        if (!/^[A-Za-z0-9._-]{1,64}$/.test(credId)) {
            throw new Error('Invalid diploma ID.');
        }

        if (await this.diplomaExists(ctx, credId)) {
            throw new Error(`Diploma ${credId} already exists.`);
        }

        if (!degree || !degree.trim()) {
            throw new Error('Degree cannot be empty.');
        }

        const graduationYear = Number(year);

        if (
            !Number.isInteger(graduationYear) ||
            graduationYear < 1900 ||
            graduationYear > 2200
        ) {
            throw new Error('Invalid graduation year.');
        }

        this.validateHash(studentIdHash, 'studentIdHash');
        this.validateHash(docHash, 'docHash');

        const diploma = {
            credId,
            studentIdHash: studentIdHash.toLowerCase(),
            degree: degree.trim(),
            year: graduationYear,
            docHash: docHash.toLowerCase(),
            status: 'DRAFT',
            createdAt: this.getTransactionTimestamp(ctx),
            issuedAt: null,
            revokedAt: null
        };

        await this.saveDiploma(ctx, diploma);

        return JSON.stringify(diploma);
    }

    // --------------------------------------------------
    // ISSUE DIPLOMA
    // --------------------------------------------------

    async IssueDiploma(ctx, credId) {
        this.requireUniversity(ctx);

        const diploma = await this.getDiploma(ctx, credId);

        if (diploma.status !== 'DRAFT') {
            throw new Error(
                `Cannot issue diploma: current status is ${diploma.status}.`
            );
        }

        diploma.status = 'ISSUED';
        diploma.issuedAt = this.getTransactionTimestamp(ctx);

        await this.saveDiploma(ctx, diploma);

        return JSON.stringify(diploma);
    }

    // --------------------------------------------------
    // READ DIPLOMA
    // --------------------------------------------------

    async ReadDiploma(ctx, credId) {
        this.requireAuthorizedReader(ctx);

        const diploma = await this.getDiploma(ctx, credId);

        return JSON.stringify(diploma);
    }

    // --------------------------------------------------
    // UPDATE DIPLOMA STATUS
    // --------------------------------------------------

    async UpdateDiplomaStatus(ctx, credId, newStatus) {
        this.requireUniversity(ctx);

        const diploma = await this.getDiploma(ctx, credId);

        const allowedStatuses = [
            'ISSUED',
            'SUSPENDED',
            'REVOKED'
        ];

        if (!allowedStatuses.includes(newStatus)) {
            throw new Error(`Invalid status: ${newStatus}.`);
        }

        if (diploma.status === 'REVOKED') {
            throw new Error(
                'A revoked diploma cannot be modified or reinstated.'
            );
        }

        const validTransition =
            (diploma.status === 'ISSUED' &&
                ['SUSPENDED', 'REVOKED'].includes(newStatus)) ||
            (diploma.status === 'SUSPENDED' &&
                ['ISSUED', 'REVOKED'].includes(newStatus)) ||
            (diploma.status === 'DRAFT' &&
                newStatus === 'REVOKED');

        if (!validTransition) {
            throw new Error(
                `Invalid status transition: ${diploma.status} -> ${newStatus}.`
            );
        }

        diploma.status = newStatus;

        if (newStatus === 'REVOKED') {
            diploma.revokedAt = this.getTransactionTimestamp(ctx);
        }

        await this.saveDiploma(ctx, diploma);

        return JSON.stringify(diploma);
    }

    // --------------------------------------------------
    // DIPLOMA HISTORY
    // --------------------------------------------------

    async GetDiplomaHistory(ctx, credId) {
        this.requireAuthorizedReader(ctx);

        // Ensure the diploma exists.
        await this.getDiploma(ctx, credId);

        const iterator = await ctx.stub.getHistoryForKey(credId);
        const history = [];

        try {
            let result = await iterator.next();

            while (!result.done) {
                const item = result.value;

                history.push({
                    transactionId: item.txId,
                    timestamp: item.timestamp
                        ? new Date(
                            Number(item.timestamp.seconds) * 1000 +
                            Number(item.timestamp.nanos || 0) / 1000000
                        ).toISOString()
                        : null,
                    isDelete: item.isDelete,
                    value: item.isDelete
                        ? null
                        : JSON.parse(item.value.toString())
                });

                result = await iterator.next();
            }
        } finally {
            await iterator.close();
        }

        return JSON.stringify(history);
    }
}

module.exports = DiplomaContract;