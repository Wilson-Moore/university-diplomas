import { TokenId } from '@hiero-ledger/sdk';
import { getHederaConfig } from './hederaClient.js';
import { fetchMirrorJson } from './mirrorNodeClient.js';

const mirrorNodeBaseUrl = 'https://testnet.mirrornode.hedera.com/api/v1';
const accountIdPattern = /^0\.0\.\d+$/;

function parseTokenId(tokenIdInput) {
    try {
        return TokenId.fromString(tokenIdInput).toString();
    } catch (error) {
        throw new TypeError('Invalid TOKEN_ID.', { cause: error });
    }
}

function safeSerialNumber(value) {
    const serial = typeof value === 'number' ? value : Number(value);
    if (!Number.isSafeInteger(serial) || serial < 1) {
        throw new Error('NFT serial number is not a positive safe integer.');
    }
    return String(serial);
}

function assertNetwork(env) {
    if (getHederaConfig(env).network !== 'testnet') {
        throw new Error('NFT Mirror Node reads are configured for Hedera Testnet only.');
    }
}

function nextNftPageUrl(next, currentUrl, tokenId) {
    const url = new URL(next, currentUrl);
    const expectedPath = `/api/v1/tokens/${tokenId}/nfts`;
    if (
        url.origin !== new URL(mirrorNodeBaseUrl).origin ||
        url.pathname !== expectedPath
    ) {
        throw new Error('Mirror Node returned an unsafe NFT pagination link.');
    }
    return url.toString();
}

function assertNft(nft, tokenId, serialNumber, credId) {
    const expectedMetadata = Buffer.from(credId, 'utf8').toString('base64');
    if (
        nft?.token_id !== tokenId ||
        safeSerialNumber(nft.serial_number) !== serialNumber ||
        nft.metadata !== expectedMetadata ||
        typeof nft.deleted !== 'boolean' ||
        (!nft.deleted &&
            (typeof nft.account_id !== 'string' ||
                !accountIdPattern.test(nft.account_id)))
    ) {
        throw new Error('NFT metadata or identity does not match the diploma credential.');
    }
    return {
        tokenId,
        serialNumber,
        owner: nft.account_id || null,
        deleted: nft.deleted,
        metadataMatches: true
    };
}

export async function getTokenDetails(
    tokenIdInput,
    {
        env = process.env,
        fetchImpl = globalThis.fetch,
        attempts = 3,
        timeoutMs = 12_000,
        delayImpl
    } = {}
) {
    assertNetwork(env);
    const tokenId = parseTokenId(tokenIdInput);
    const response = await fetchMirrorJson(
        `${mirrorNodeBaseUrl}/tokens/${tokenId}`,
        { fetchImpl, attempts, timeoutMs, delayImpl }
    );
    if (
        response.token_id !== tokenId ||
        typeof response.deleted !== 'boolean' ||
        typeof response.treasury_account_id !== 'string' ||
        typeof response.type !== 'string'
    ) {
        throw new Error('Mirror Node returned invalid token details.');
    }
    return response;
}

export async function findCredentialNfts(
    tokenIdInput,
    credId,
    {
        env = process.env,
        fetchImpl = globalThis.fetch,
        attempts = 3,
        timeoutMs = 12_000,
        delayImpl,
        maxPages = 10_000
    } = {}
) {
    assertNetwork(env);
    const tokenId = parseTokenId(tokenIdInput);
    if (!/^DIPLOMA-\d{3}$/.test(credId)) {
        throw new TypeError('Credential ID is not supported by the existing HTS mint format.');
    }
    if (!Number.isInteger(maxPages) || maxPages < 1) {
        throw new TypeError('NFT Mirror Node maxPages must be a positive integer.');
    }

    const firstPage = new URL(`${mirrorNodeBaseUrl}/tokens/${tokenId}/nfts`);
    firstPage.searchParams.set('limit', '100');
    firstPage.searchParams.set('order', 'asc');

    let pageUrl = firstPage.toString();
    let pagesRead = 0;
    const visitedUrls = new Set();
    const matches = new Map();
    const protectedMatches = new Map();
    const expectedMetadata = Buffer.from(credId, 'utf8').toString('base64');
    const protectedMetadata = Buffer.from('DIPLOMA-001', 'utf8').toString('base64');

    while (pageUrl) {
        if (visitedUrls.has(pageUrl)) {
            throw new Error('Mirror Node repeated an NFT pagination page.');
        }
        if (pagesRead >= maxPages) {
            throw new Error(`NFT Mirror Node scan exceeded ${maxPages} pages.`);
        }
        visitedUrls.add(pageUrl);
        pagesRead += 1;

        const page = await fetchMirrorJson(pageUrl, {
            fetchImpl,
            attempts,
            timeoutMs,
            delayImpl
        });
        if (!Array.isArray(page.nfts) || !page.links || typeof page.links !== 'object') {
            throw new Error('Mirror Node returned an invalid NFT listing page.');
        }

        for (const nft of page.nfts) {
            if (nft?.token_id !== tokenId) {
                throw new Error('NFT listing contained an unexpected token ID.');
            }
            const serialNumber = safeSerialNumber(nft.serial_number);
            if (nft.metadata === expectedMetadata) {
                matches.set(serialNumber, assertNft(
                    nft,
                    tokenId,
                    serialNumber,
                    credId
                ));
            }
            if (nft.metadata === protectedMetadata) {
                protectedMatches.set(serialNumber, assertNft(
                    nft,
                    tokenId,
                    serialNumber,
                    'DIPLOMA-001'
                ));
            }
        }

        pageUrl = page.links.next
            ? nextNftPageUrl(page.links.next, pageUrl, tokenId)
            : null;
    }

    return {
        tokenId,
        credId,
        matches: [...matches.values()].sort(
            (left, right) => Number(left.serialNumber) - Number(right.serialNumber)
        ),
        protectedMatches: [...protectedMatches.values()],
        pagesRead
    };
}

export async function getCredentialNft(
    tokenIdInput,
    serialNumberInput,
    credId,
    {
        env = process.env,
        fetchImpl = globalThis.fetch,
        attempts = 3,
        timeoutMs = 12_000,
        delayImpl
    } = {}
) {
    assertNetwork(env);
    const tokenId = parseTokenId(tokenIdInput);
    if (!/^DIPLOMA-\d{3}$/.test(credId)) {
        throw new TypeError('Credential ID is not supported by the existing HTS mint format.');
    }
    const serialNumber = safeSerialNumber(serialNumberInput);
    const response = await fetchMirrorJson(
        `${mirrorNodeBaseUrl}/tokens/${tokenId}/nfts/${serialNumber}`,
        { fetchImpl, attempts, timeoutMs, delayImpl }
    );
    return assertNft(response, tokenId, serialNumber, credId);
}

export async function getTokenRelationship(
    accountId,
    tokenIdInput,
    {
        env = process.env,
        fetchImpl = globalThis.fetch,
        attempts = 3,
        timeoutMs = 12_000,
        delayImpl
    } = {}
) {
    assertNetwork(env);
    const tokenId = parseTokenId(tokenIdInput);
    if (typeof accountId !== 'string' || !accountIdPattern.test(accountId)) {
        throw new TypeError('Invalid NFT owner account ID.');
    }
    const url = new URL(`${mirrorNodeBaseUrl}/accounts/${accountId}/tokens`);
    url.searchParams.set('token.id', tokenId);
    const response = await fetchMirrorJson(url.toString(), {
        fetchImpl,
        attempts,
        timeoutMs,
        delayImpl
    });
    if (!Array.isArray(response.tokens)) {
        throw new Error('Mirror Node returned an invalid token relationship response.');
    }
    const matches = response.tokens.filter(token => token.token_id === tokenId);
    if (matches.length > 1) {
        throw new Error('Mirror Node returned duplicate token relationships.');
    }
    if (matches.length === 0) return null;
    return {
        tokenId,
        accountId,
        freezeStatus: matches[0].freeze_status
    };
}
