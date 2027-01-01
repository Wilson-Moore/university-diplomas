import {
    Status,
    TransactionReceiptQuery
} from '@hiero-ledger/sdk';

export async function getHederaTransactionReceipt(
    client,
    transactionId,
    { createQuery = () => new TransactionReceiptQuery() } = {}
) {
    if (typeof transactionId !== 'string' || transactionId.length === 0) {
        throw new TypeError('A Hedera transaction ID is required.');
    }

    const receipt = await createQuery()
        .setTransactionId(transactionId)
        .setValidateStatus(false)
        .execute(client);
    const status = receipt.status?.toString();

    return {
        status,
        successful: receipt.status?.toString() === Status.Success.toString(),
        sequenceNumber: receipt.topicSequenceNumber?.toString() || null
    };
}
