import {
    AccountId,
    BatchTransaction,
    TokenFreezeTransaction,
    TokenId,
    TokenUnfreezeTransaction,
    TokenWipeTransaction
} from '@hiero-ledger/sdk';

const accountIdPattern = /^0\.0\.\d+$/;

function assertSafeSerial(serialNumber, protectedSerial) {
    const serial = Number(serialNumber);
    const protectedValue = protectedSerial
        ? Number(protectedSerial)
        : null;
    if (
        !Number.isSafeInteger(serial) ||
        serial <= 1 ||
        (protectedValue !== null && serial === protectedValue)
    ) {
        throw new Error('Protected or invalid NFT serial.');
    }
    if (
        protectedValue !== null &&
        (!Number.isSafeInteger(protectedValue) || protectedValue < 1)
    ) {
        throw new Error('Configured protected NFT serial is invalid.');
    }
    return serial;
}

export async function buildAtomicRevocationWipe(
    client,
    {
        tokenId: tokenIdInput,
        serialNumber,
        owner,
        freezeStatus
    },
    { protectedSerial } = {}
) {
    if (freezeStatus !== 'FROZEN') {
        throw new Error('NFT owner must be frozen before the wipe.');
    }
    if (typeof owner !== 'string' || !accountIdPattern.test(owner)) {
        throw new TypeError('Invalid NFT owner account ID.');
    }
    if (!client?.operatorPublicKey) {
        throw new Error('Configured Hedera operator public key is unavailable.');
    }

    const tokenId = TokenId.fromString(tokenIdInput);
    const accountId = AccountId.fromString(owner);
    const serial = assertSafeSerial(serialNumber, protectedSerial);
    const wipe = new TokenWipeTransaction()
        .setAccountId(accountId)
        .setTokenId(tokenId)
        .setSerials([serial]);

    const batch = new BatchTransaction();
    const steps = [
        new TokenUnfreezeTransaction()
            .setTokenId(tokenId)
            .setAccountId(accountId),
        wipe,
        new TokenFreezeTransaction()
            .setTokenId(tokenId)
            .setAccountId(accountId)
    ];
    for (const step of steps) {
        batch.addInnerTransaction(
            await step.batchify(client, client.operatorPublicKey)
        );
    }
    return batch;
}
