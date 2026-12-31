import { TokenCreateTransaction, TokenType } from '@hiero-ledger/sdk';

export function buildCollection(treasury, universityKey) {
    return new TokenCreateTransaction()
        .setTokenName('University Diplomas')
        .setTokenSymbol('UDIP')
        .setTokenType(TokenType.NonFungibleUnique)
        .setDecimals(0)
        .setInitialSupply(0)
        .setTreasuryAccountId(treasury)
        .setSupplyKey(universityKey)
        .setFreezeKey(universityKey)
        .setWipeKey(universityKey)
        .setFreezeDefault(true);
}
