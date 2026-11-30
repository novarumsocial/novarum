import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { randomString } from './randomString';
import { readJson } from './parseJson';
import { getKeys, signMessage } from './keys';
import { getConfig } from './config';
import { db, guilds } from '../src/db';
import { like } from 'drizzle-orm';
import { z } from 'zod';

const homeserverPattern = /^[a-zA-Z0-9.-]+$/;
const discoveryCacheTtlMs = 5 * 60 * 1000;
const discoveryFailureCacheTtlMs = 30 * 1000;
export const federationRequestTimeoutMs = 10 * 1000;
// a resolver that never answers makes getaddrinfo hang for ~16s, past Bun.serve's 10s idle timeout for the waiting client
const dnsLookupTimeoutMs = 5 * 1000;

class DiscoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiscoveryError';
    this.stack = `${this.name}: ${message}`;
  }
}

type DiscoveredAnchor = {
  homeserver: string;
  baseUrl: string;
  version: string;
  publicKey: AnchorInfo['publicKey'];
  // optional protocol features the remote supports, see federationFeatures.ts
  features: string[];
};

const discoveryCache = new Map<
  string,
  { expiresAt: number; value?: DiscoveredAnchor; promise?: Promise<DiscoveredAnchor> }
>();

function anchorUrlFromHomeserver(homeserver: string) {
  const clean = normalizeFederationHomeserver(homeserver);

  const protocol =
    allowLocalFederationTargets() && (isLocalHostname(clean) || isPrivateIp(clean))
      ? 'http'
      : 'https';
  return `${protocol}://${clean}`;
}

export function normalizeFederationHomeserver(homeserver: unknown) {
  if (typeof homeserver !== 'string') {
    throw new DiscoveryError('Invalid homeserver name');
  }

  const clean = homeserver.trim().replace(/\/+$/, '').toLowerCase();
  if (
    !clean ||
    clean.includes('://') ||
    clean.includes('/') ||
    clean.includes('\\') ||
    clean.includes('@') ||
    clean.includes(':') ||
    clean.startsWith('.') ||
    clean.endsWith('.') ||
    clean.includes('..') ||
    !homeserverPattern.test(clean)
  ) {
    throw new DiscoveryError('Invalid homeserver name');
  }

  return clean;
}

export async function discoverRemoteAnchor(homeserver: string, options?: { refresh?: boolean }) {
  const clean = normalizeFederationHomeserver(homeserver);
  const cached = discoveryCache.get(clean);
  if (!options?.refresh && cached) {
    const fresh = cached.expiresAt > Date.now();
    if (cached.value) {
      // an expired entry still answers right away while it is refreshed in the background
      if (!fresh && !cached.promise) {
        void refreshDiscovery(clean, homeserver, cached.value).catch(() => null);
      }
      return cached.value;
    }
    if (fresh && cached.promise) return cached.promise;
  }

  return refreshDiscovery(clean, homeserver);
}

async function refreshDiscovery(clean: string, homeserver: string, stale?: DiscoveredAnchor) {
  const promise = discoverRemoteAnchorUncached(clean, homeserver);
  discoveryCache.set(clean, {
    expiresAt: Date.now() + discoveryCacheTtlMs,
    value: stale,
    promise,
  });

  try {
    const value = await promise;
    discoveryCache.set(clean, { expiresAt: Date.now() + discoveryCacheTtlMs, value });
    return value;
  } catch (error) {
    discoveryCache.set(clean, { expiresAt: Date.now() + discoveryFailureCacheTtlMs, promise });
    throw error;
  }
}

async function fetchAnchorInfo(discoveryUrl: URL, clean: string) {
  await assertSafeFederationUrl(discoveryUrl);

  const response = await fetch(discoveryUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(federationRequestTimeoutMs),
  });

  if (!response.ok) {
    await markHomeserverGuildStatus(clean, false);
    throw new DiscoveryError(
      `remote returned ${response.status} ${response.statusText || 'during discovery'}`
    );
  }

  const data = (await readJson(response)) as Partial<AnchorInfo> | null;
  if (!data || typeof data !== 'object') {
    throw new DiscoveryError(`Invalid discovery response for ${clean}`);
  }

  const discoveredHomeserver = normalizeFederationHomeserver(data.homeserver);
  if (discoveredHomeserver !== clean) {
    throw new DiscoveryError(`Homeserver mismatch: expected ${clean}, got ${data.homeserver}`);
  }
  return data;
}

async function discoverRemoteAnchorUncached(clean: string, homeserver: string) {
  const discoveryUrl = new URL('/.well-known/anchor/info', anchorUrlFromHomeserver(clean));

  try {
    const data = await fetchAnchorInfo(discoveryUrl, clean);

    if (data.publicKey?.algorithm !== 'ed25519' || !data.publicKey.id || !data.publicKey.key) {
      throw new DiscoveryError(`Invalid discovery public key for ${clean}`);
    }

    if (typeof data.baseUrl !== 'string' || typeof data.version !== 'string') {
      throw new DiscoveryError(`Invalid discovery response for ${clean}`);
    }

    const baseUrl = new URL(data.baseUrl);
    if (baseUrl.search || baseUrl.hash || baseUrl.username || baseUrl.password) {
      throw new DiscoveryError(`Invalid discovery base URL for ${clean}`);
    }
    await assertSafeFederationUrl(baseUrl);
    // we sign requests for the baseUrl host, so it must really be this homeserver and not another
    // one the remote wants us to talk to in our users' name
    if (baseUrl.origin !== discoveryUrl.origin) {
      await fetchAnchorInfo(new URL('/.well-known/anchor/info', baseUrl), clean);
    }

    await markHomeserverGuildStatus(clean, true);

    return {
      homeserver: clean,
      baseUrl: baseUrl.toString().replace(/\/+$/, ''),
      version: data.version,
      publicKey: data.publicKey,
      // older homeservers don't send any
      features: z.array(z.string()).catch([]).parse(data.features),
    };
  } catch (error) {
    // network errors and timeouts mean the remote is down too, not just non-2xx responses
    if (!(error instanceof DiscoveryError)) await markHomeserverGuildStatus(clean, false);
    const message = error instanceof Error ? error.message : String(error);
    const log = error instanceof DiscoveryError ? console.info : console.warn;
    log(`Remote anchor unavailable at ${discoveryUrl}: ${message}`);
    throw error;
  }
}

export async function signFederationRequest(data: SignedRequestData) {
  const { id: keyId } = await getKeys();

  const bodyHash = crypto.createHash('sha256').update(data.body, 'utf8').digest('base64');
  const date = new Date().toISOString();
  const nonce = randomString();

  const signingString = [
    'v1',
    data.method.toUpperCase(),
    data.path,
    data.host,
    data.homeserver,
    date,
    nonce,
    bodyHash,
  ].join('\n');

  const signature = await signMessage(signingString);

  return {
    signingString,
    headers: {
      'X-Novarum-Homeserver': data.homeserver,
      'X-Novarum-Key-Id': keyId,
      'X-Novarum-Date': date,
      'X-Novarum-Nonce': nonce,
      'X-Novarum-Body-SHA256': bodyHash,
      'X-Novarum-Signature': signature,
    },
  };
}

export async function postSignedFederationJson(homeserver: string, path: string, body: unknown) {
  const remote = await discoverRemoteAnchor(homeserver);
  const url = new URL(path, remote.baseUrl);
  await assertSafeFederationUrl(url);

  const requestBody = JSON.stringify(body);
  const { headers } = await signFederationRequest({
    method: 'POST',
    path,
    host: url.host,
    homeserver: getConfig().server.homeserver,
    body: requestBody,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: requestBody,
    redirect: 'error',
    signal: AbortSignal.timeout(federationRequestTimeoutMs),
  }).catch(async (error) => {
    // drop the cached discovery so the next call re-discovers and flips extAnchorDown back
    discoveryCache.delete(remote.homeserver);
    await markHomeserverGuildStatus(remote.homeserver, false);
    throw error;
  });

  const data = await readJson(response);
  return { data, remote, response };
}

export async function assertSafeFederationUrl(url: URL) {
  const allowLocal = allowLocalFederationTargets();
  if (url.protocol !== 'https:' && !(allowLocal && url.protocol === 'http:')) {
    throw new Error('Federation URL must use HTTPS');
  }

  const hostname = url.hostname.toLowerCase();
  const localOrIpPrivate = isLocalHostname(hostname) || isPrivateIp(hostname);
  if (localOrIpPrivate) {
    if (!allowLocal) throw new Error('Federation URL cannot target local or private addresses');
    return;
  }

  if (net.isIP(hostname)) return;

  const addresses = await Promise.race([
    dns.lookup(hostname, { all: true }),
    Bun.sleep(dnsLookupTimeoutMs).then(() => Promise.reject(new Error('getaddrinfo ETIMEOUT'))),
  ]);
  if (!allowLocal && addresses.some(({ address }) => isPrivateIp(address))) {
    throw new Error('Federation URL resolves to a local or private address');
  }
}

export function allowLocalFederationTargets() {
  try {
    const baseUrl = new URL(getConfig().server.base_url);
    return isLocalHostname(baseUrl.hostname) || isPrivateIp(baseUrl.hostname);
  } catch {
    return false;
  }
}

export function isLocalHostname(hostname: string) {
  return hostname === 'localhost' || hostname.endsWith('.localhost');
}

export function isPrivateIp(address: string) {
  const version = net.isIP(address);
  if (version === 4) {
    const parts = address.split('.').map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;

    const [a, b] = parts as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }

  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice('::ffff:'.length));

    const first = Number.parseInt(lower.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }

  return false;
}

async function markHomeserverGuildStatus(homeserver: string, up = true) {
  return db
    .update(guilds)
    .set({ extAnchorDown: !up })
    .where(like(guilds.id, `fed:guild:${encodeURIComponent(homeserver)}:%`));
}

interface SignedRequestData {
  method: string;
  path: string; // path + query only, e.g. /federation/invites/abc/accept?thisquery=doesntexist
  host: string; // recipient host, e.g. novarum.me
  homeserver: string; // sender homeserver
  body: string;
}

interface AnchorInfo {
  homeserver: string;
  baseUrl: string;
  version: string;
  publicKey: {
    id: string;
    algorithm: string;
    key: string;
  };
  features?: unknown;
}
