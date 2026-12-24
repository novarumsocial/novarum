import { createHmac } from 'node:crypto';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { embedSchema, isDirectImage } from '../../utils/botSchemas';

// worker/src/link-preview.ts run in bun with a fake internet. The path is not a literal, so tsc
// doesn't check the worker against bun's types.
const file = path.join(import.meta.dir, '../../../../worker/src/link-preview.ts');
const worker = (await import(file)).default as {
  fetch(request: Request, env: { SIGNING_SECRET?: string }): Promise<Response>;
};

const secret = 'test-preview-secret';
const self = 'https://preview.test';
const sign = (message: string) => createHmac('sha256', secret).update(message).digest('hex');
const get = (url: string, env = { SIGNING_SECRET: secret }) => worker.fetch(new Request(url), env);

const previewUrl = (url: string, exp = Math.floor(Date.now() / 1000) + 60) =>
  `${self}/preview?${new URLSearchParams({ url, exp: `${exp}`, sig: sign(`preview:${exp}:${url}`) })}`;
const imageUrl = (url: string) =>
  `${self}/image?${new URLSearchParams({ url, sig: sign(`image:${url}`) })}`;
const preview = async (url: string) => ((await (await get(previewUrl(url))).json()) as any).embed;

const realFetch = globalThis.fetch;
let sites: Record<string, () => Response>;
let requests: { url: string; headers: Headers }[];
const html =
  (head: string, body = '') =>
  () =>
    new Response(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

beforeEach(() => {
  sites = {};
  requests = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers) });
    return sites[url]?.() ?? new Response('nope', { status: 404 });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('access', () => {
  test('is closed without a secret, a valid signature or a live expiry, and asks nobody', async () => {
    const url = 'https://site.test/';
    const good = previewUrl(url);
    expect((await get(good, {} as never)).status).toBe(500);
    for (const bad of [
      `${self}/preview?url=${url}`,
      good.replace(/sig=.{4}/, 'sig=0000'),
      good.replace('site.test', 'other.test'),
      previewUrl(url, Math.floor(Date.now() / 1000) - 1),
      previewUrl(url, NaN),
      `${self}/image?url=${url}`,
      // a signature for one route doesn't open the other
      good.replace('/preview?', '/image?'),
    ]) {
      expect((await get(bad)).status).toBe(403);
    }
    expect((await get(`${self}/`)).status).toBe(404);
    expect(
      (await worker.fetch(new Request(good, { method: 'POST' }), { SIGNING_SECRET: secret })).status
    ).toBe(405);
    expect(requests).toEqual([]);
  });

  test.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost/',
    'http://db.internal/',
    'http://intranet/',
    'https://site.test:8443/',
    'https://user:pass@site.test/',
    'ftp://site.test/',
    'not a url',
    `${self}/preview`,
  ])('never fetches %s, linked or redirected to', async (target) => {
    expect(await preview(target)).toBeNull();
    expect((await get(imageUrl(target))).status).toBe(404);
    expect(requests).toEqual([]);

    if (!URL.canParse(target)) return;
    sites['https://site.test/'] = () =>
      new Response(null, { status: 302, headers: { location: target } });
    expect(await preview('https://site.test/')).toBeNull();
    expect(requests.map((request) => request.url)).toEqual(['https://site.test/']);
  });

  test('sites learn nothing about the caller', async () => {
    sites['https://site.test/'] = html('<title>hi</title>');
    await worker.fetch(
      new Request(previewUrl('https://site.test/'), {
        headers: {
          'cf-connecting-ip': '198.51.100.7',
          'x-real-ip': '198.51.100.7',
          'x-forwarded-for': '198.51.100.7',
          'user-agent': 'anchor at home.example',
          cookie: 'a=b',
        },
      }),
      { SIGNING_SECRET: secret }
    );
    const sent = [...requests[0]!.headers].flat().join(' ');
    expect(sent).not.toContain('198.51.100.7');
    expect(sent).not.toContain('home.example');
    expect(requests[0]!.headers.get('cookie')).toBeNull();
    // set by hand, since cloudflare would fill these in with the caller's address
    expect(requests[0]!.headers.get('x-real-ip')).toBe('2a06:98c0:3600::103');
    expect(requests[0]!.headers.get('cf-connecting-ip')).toBe('2a06:98c0:3600::103');
  });
});

describe('previews', () => {
  test('open graph tags become an embed, with the image behind the worker', async () => {
    sites['https://site.test/post'] = html(`
      <title>Fallback</title>
      <meta property="og:title" content="Tom &amp; Jerry&#39;s &#x1F600;">
      <meta property="og:description" content="Read *this* [now](https://evil.test) at https://a.test/x_y">
      <meta property="og:site_name" content="Site">
      <meta property="og:image" content="/img.png?a=1&amp;b=2">
      <meta name="twitter:card" content="summary_large_image">
      <meta name="theme-color" content="#ff0000">`);
    const embed = await preview('https://site.test/post');
    expect(embedSchema.parse(embed)).toEqual({
      title: "Tom & Jerry's 😀",
      url: 'https://site.test/post',
      // clients render markdown here, and it isn't the author's
      description: 'Read \\*this\\* \\[now\\](https://evil.test) at https://a.test/x_y',
      author: { name: 'Site' },
      color: 0xff0000,
      image: { url: imageUrl('https://site.test/img.png?a=1&b=2') },
    });
  });

  test('falls back to the title and description, and small cards get a thumbnail', async () => {
    sites['https://site.test/'] = html(`
      <title> A
      page </title><meta name="description" content="About it">
      <meta property="og:image" content="https://cdn.test/a.jpg">`);
    expect(await preview('https://site.test/')).toEqual({
      title: 'A page',
      url: 'https://site.test/',
      description: 'About it',
      thumbnail: { url: imageUrl('https://cdn.test/a.jpg') },
    });
  });

  test('follows redirects, resolving images against where it ended up', async () => {
    sites['https://short.test/x'] = () =>
      new Response(null, { status: 301, headers: { location: 'https://site.test/a/' } });
    sites['https://site.test/a/'] = html(
      '<title>hi</title><meta property="og:image" content="b.png">'
    );
    expect(await preview('https://short.test/x')).toMatchObject({
      url: 'https://short.test/x',
      thumbnail: { url: imageUrl('https://site.test/a/b.png') },
    });
    sites['https://loop.test/'] = () =>
      new Response(null, { status: 302, headers: { location: 'https://loop.test/' } });
    requests = [];
    expect(await preview('https://loop.test/')).toBeNull();
    expect(requests).toHaveLength(6);
  });

  test('a link to an image is just the image', async () => {
    sites['https://site.test/cat.png'] = () =>
      new Response('png', { headers: { 'content-type': 'image/png' } });
    const embed = await preview('https://site.test/cat.png');
    expect(embed).toEqual({
      url: 'https://site.test/cat.png',
      image: { url: imageUrl('https://site.test/cat.png') },
    });
    expect(isDirectImage(embed)).toBe(true);
    expect(isDirectImage({ ...embed, title: 'Cat' })).toBe(false);
  });

  test('hostile pages still give a valid embed, or none', async () => {
    sites['https://long.test/'] = html(`
      <meta property="og:title" content="${'😀'.repeat(5000)}">
      <meta property="og:description" content="${'*'.repeat(5000)}&#0;&#xffffffff;&#xd800;">
      <meta property="og:site_name" content="${'a'.repeat(5000)}">
      <meta property="og:image" content="javascript:alert(1)">
      <meta name="theme-color" content="red;}">`);
    const embed = await preview('https://long.test/');
    expect(embedSchema.safeParse(embed).success).toBe(true);
    expect(embed.title.isWellFormed()).toBe(true);
    expect(embed).not.toHaveProperty('thumbnail');
    expect(embed).not.toHaveProperty('color');

    sites['https://nul.test/'] = html('<title>a&#0;b&#xd800;</title>');
    expect((await preview('https://nul.test/')).title).toBe('a b\ufffd');

    sites['https://empty.test/'] = html('', 'hi');
    expect(await preview('https://empty.test/')).toBeNull();
    sites['https://file.test/'] = () =>
      new Response('x', { headers: { 'content-type': 'application/pdf' } });
    expect(await preview('https://file.test/')).toBeNull();
    expect(await preview('https://missing.test/')).toBeNull();
  });

  test('a site that is down is a 502', async () => {
    sites['https://down.test/'] = () => {
      throw new Error('connection refused');
    };
    expect((await get(previewUrl('https://down.test/'))).status).toBe(502);
  });
});

describe('images', () => {
  const serve = (type: string, body: string | ReadableStream, headers = {}) => {
    sites['https://site.test/i'] = () =>
      new Response(body, { headers: { 'content-type': type, 'set-cookie': 'a=b', ...headers } });
    return get(imageUrl('https://site.test/i'));
  };

  test('come through without the site’s own headers', async () => {
    const res = await serve('image/png', 'png');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('png');
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('anything that is not a plain image, or is too big, is refused', async () => {
    expect((await serve('text/html', '<script>')).status).toBe(404);
    expect((await serve('image/svg+xml', '<svg/>')).status).toBe(404);
    expect((await serve('image/png', 'x', { 'content-length': '99999999' })).status).toBe(404);
    // one that lies about its size is cut off
    const huge = new ReadableStream({
      pull: (controller) => controller.enqueue(new Uint8Array(1024 * 1024)),
    });
    const res = await serve('image/png', huge);
    expect(res.arrayBuffer()).rejects.toThrow();
  });
});
