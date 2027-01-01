import test from 'node:test';
import assert from 'node:assert/strict';
import {
    findCredentialNfts,
    getCredentialNft,
    getTokenDetails,
    getTokenRelationship
} from '../src/hedera/nftMirrorClient.js';

const env = { HEDERA_NETWORK: 'testnet' };
const tokenId = '0.0.55';
const credId = 'DIPLOMA-902';
const metadata = Buffer.from(credId, 'utf8').toString('base64');

function response(data, ok = true, status = 200) {
    return {
        ok,
        status,
        async json() {
            return data;
        }
    };
}

test('scans every NFT page and resolves exact credential metadata', async () => {
    const urls = [];
    const fetchImpl = async url => {
        urls.push(String(url));
        if (urls.length === 1) {
            return response({
                nfts: [{
                    token_id: tokenId,
                    serial_number: 3,
                    metadata,
                    account_id: '0.0.77',
                    deleted: false
                }, {
                    token_id: tokenId,
                    serial_number: 1,
                    metadata: Buffer.from('DIPLOMA-001', 'utf8').toString('base64'),
                    account_id: '0.0.77',
                    deleted: false
                }],
                links: { next: `/api/v1/tokens/${tokenId}/nfts?timestamp=abc` }
            });
        }
        return response({
            nfts: [{
                token_id: tokenId,
                serial_number: 4,
                metadata: Buffer.from('OTHER', 'utf8').toString('base64'),
                account_id: '0.0.77',
                deleted: false
            }],
            links: { next: null }
        });
    };

    const result = await findCredentialNfts(tokenId, credId, {
        env,
        fetchImpl,
        delayImpl: async () => {}
    });

    assert.equal(result.pagesRead, 2);
    assert.equal(result.matches.length, 1);
    assert.deepEqual(result.matches[0], {
        tokenId,
        serialNumber: '3',
        owner: '0.0.77',
        deleted: false,
        metadataMatches: true
    });
    assert.equal(result.protectedMatches[0].serialNumber, '1');
    assert.equal(urls.length, 2);
});

test('returns duplicate credential metadata matches for the service to reject', async () => {
    const fetchImpl = async () => response({
        nfts: [2, 3].map(serial_number => ({
            token_id: tokenId,
            serial_number,
            metadata,
            account_id: '0.0.77',
            deleted: false
        })),
        links: { next: null }
    });

    const result = await findCredentialNfts(tokenId, credId, {
        env,
        fetchImpl,
        delayImpl: async () => {}
    });
    assert.deepEqual(
        result.matches.map(nft => nft.serialNumber),
        ['2', '3']
    );
});

test('validates token, serial and metadata for an exact NFT lookup', async () => {
    const nft = await getCredentialNft(tokenId, '3', credId, {
        env,
        fetchImpl: async () => response({
            token_id: tokenId,
            serial_number: 3,
            metadata,
            account_id: '0.0.77',
            deleted: false
        })
    });
    assert.equal(nft.owner, '0.0.77');
    assert.equal(nft.deleted, false);
    await assert.rejects(
        getCredentialNft(tokenId, '3', credId, {
            env,
            fetchImpl: async () => response({
                token_id: tokenId,
                serial_number: 3,
                metadata: Buffer.from('DIPLOMA-001').toString('base64'),
                account_id: '0.0.77',
                deleted: false
            })
        }),
        /does not match/
    );
});

test('reads collection details and the exact owner freeze status', async () => {
    const fetchImpl = async url => {
        if (String(url).endsWith(`/tokens/${tokenId}`)) {
            return response({
                token_id: tokenId,
                type: 'NON_FUNGIBLE_UNIQUE',
                deleted: false,
                treasury_account_id: '0.0.66',
                wipe_key: { key: 'public-key' },
                freeze_key: { key: 'public-key' }
            });
        }
        return response({
            tokens: [{
                token_id: tokenId,
                freeze_status: 'FROZEN'
            }]
        });
    };

    const token = await getTokenDetails(tokenId, { env, fetchImpl });
    const relationship = await getTokenRelationship(
        '0.0.77',
        tokenId,
        { env, fetchImpl }
    );
    assert.equal(token.type, 'NON_FUNGIBLE_UNIQUE');
    assert.deepEqual(relationship, {
        tokenId,
        accountId: '0.0.77',
        freezeStatus: 'FROZEN'
    });
});

test('rejects unsafe pagination links and unsupported production reads', async () => {
    await assert.rejects(
        findCredentialNfts(tokenId, credId, {
            env,
            fetchImpl: async () => response({
                nfts: [],
                links: { next: 'https://example.com/elsewhere' }
            })
        }),
        /unsafe NFT pagination/
    );
    await assert.rejects(
        getTokenDetails(tokenId, {
            env: { HEDERA_NETWORK: 'mainnet' },
            fetchImpl: async () => response({})
        }),
        /Testnet only/
    );
});
