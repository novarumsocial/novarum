import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { getConfig } from './config';
import {
  allowLocalFederationTargets,
  assertSafeFederationUrl,
  federationRequestTimeoutMs,
  isPrivateIp,
} from './discovery';

export function guardedLookup(allowLocal: boolean) {
  return (hostname: string, options: dns.LookupOptions, callback: (...args: any[]) => void) =>
    dns.lookup(hostname, options, (error, result, family) => {
      const addresses = Array.isArray(result) ? result.map((item) => item.address) : [result];
      if (!error && !allowLocal && addresses.some((address) => isPrivateIp(address))) {
        return callback(new Error('Resolves to a local or private address'), result, family);
      }
      callback(error, result, family);
    });
}

type FederationFetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  timeoutMs?: number;
};

/**
 * fetch for other homeservers and push services. The address is checked again when the connection
 * is made, so a name that answers the check with a public address can't send the request to a
 * private one (DNS rebinding). Redirects are refused.
 */
export async function federationFetch(url: URL | string, init: FederationFetchInit = {}) {
  const target = new URL(url);
  // literal ips and local names never reach the lookup, so they are refused up front
  await assertSafeFederationUrl(target);
  const signal = AbortSignal.timeout(init.timeoutMs ?? federationRequestTimeoutMs);

  // behind an egress proxy the proxy resolves the name, so it is the one that enforces what is reachable
  const proxy = getConfig().network.proxy_url;
  if (proxy) {
    const { timeoutMs: _, ...rest } = init;
    return fetch(target, { ...rest, proxy, redirect: 'error', signal });
  }

  return new Promise<Response>((resolve, reject) => {
    const headers = { ...init.headers };
    if (init.body !== undefined) headers['content-length'] = String(Buffer.byteLength(init.body));
    const request = (target.protocol === 'https:' ? https : http).request(
      target,
      {
        method: init.method ?? 'GET',
        headers,
        lookup: guardedLookup(allowLocalFederationTargets()),
        signal,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          return reject(new Error(`Refused a ${status} redirect from ${target.host}`));
        }
        const responseHeaders = new Headers();
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          responseHeaders.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!);
        }
        const body = status === 204 || status === 304 ? null : Readable.toWeb(response);
        resolve(new Response(body as ReadableStream | null, { status, headers: responseHeaders }));
      }
    );
    request.on('error', reject);
    request.end(init.body);
  });
}

export async function safePost(
  url: string,
  headers: Record<string, string>,
  body: Uint8Array<ArrayBuffer>,
  timeoutMs: number
) {
  const response = await federationFetch(url, { method: 'POST', headers, body, timeoutMs });
  void response.body?.cancel();
  return { status: response.status };
}
