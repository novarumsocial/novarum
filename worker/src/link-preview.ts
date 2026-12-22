interface Env {
  // same value as anchor's link_previews.secret
  SIGNING_SECRET?: string;
}

const maxHtmlBytes = 1024 * 1024;
const maxImageBytes = 10 * 1024 * 1024;
const maxRedirects = 5;
const maxUrlLength = 2048;
// no svg: it can carry scripts
const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
// what cloudflare itself sends for a worker that talks to another zone
const workerIp = '2a06:98c0:3600::103';

const encoder = new TextEncoder();
const hmacKey = (secret: string) =>
  crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);

async function sign(secret: string, message: string) {
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(message));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function verify(secret: string, message: string, sig: string | null) {
  if (!sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const bytes = Uint8Array.from(sig.match(/../g)!, (byte) => parseInt(byte, 16));
  return crypto.subtle.verify('HMAC', await hmacKey(secret), bytes, encoder.encode(message));
}

// cloudflare already refuses names that resolve to private addresses; this drops what is never a
// public website before asking
function publicUrl(raw: string, base?: string) {
  const url = URL.canParse(raw, base) ? new URL(raw, base) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port) {
    return null;
  }
  const host = url.hostname.replace(/\.$/, '');
  const isAddress = host.startsWith('[') || /^[\d.]+$/.test(host);
  if (isAddress || !host.includes('.') || /\.(localhost|local|internal|onion)$/.test(host)) {
    return null;
  }
  return url;
}

/**
 * Follows redirects by hand so every hop is checked. The headers are built from scratch: whoever
 * called us must not be recognizable, and without x-real-ip cloudflare would tell sites on our own
 * zone the caller's address.
 */
async function fetchPublic(target: URL, accept: string, self: string) {
  let url: URL | null = target;
  for (let hop = 0; url && url.hostname !== self && hop <= maxRedirects; hop++) {
    const res: Response = await fetch(url.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: {
        accept,
        'accept-language': 'en',
        'user-agent': 'Mozilla/5.0 (compatible; LinkPreviewBot/1.0)',
        'cf-connecting-ip': workerIp,
        'x-real-ip': workerIp,
      },
      cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 3600 } },
    });
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) return { res, url };
    await res.body?.cancel();
    url = publicUrl(location, url.href);
  }
  return null;
}

const contentType = (res: Response) =>
  (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

// HTMLRewriter hands out attributes and text as they are in the source, entities included
function decode(raw: string) {
  return raw.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, dec, hex, name) => {
    if (name) return entities[name] ?? whole;
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function clean(raw: string | undefined, max: number) {
  const text = decode(raw ?? '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .toWellFormed()
    .trim();
  if (!text) return undefined;
  // cut by characters, so an emoji is never split in half
  return text.length <= max ? text : `${[...text.slice(0, max - 2)].slice(0, -1).join('')}…`;
}

// clients render descriptions as markdown, and a website has no business formatting our messages
const escapeMarkdown = (text: string) =>
  text.replace(/(https?:\/\/\S+)|[\\`*_~|[\]#>]/g, (match, url) => url ?? `\\${match}`);

async function readMetadata(res: Response) {
  const meta: Record<string, string> = {};
  let title = '';
  let inBody = false;
  const page = new HTMLRewriter()
    .on('meta', {
      element(el) {
        const name = (el.getAttribute('property') ?? el.getAttribute('name'))?.toLowerCase();
        const content = el.getAttribute('content');
        if (name && content && !Object.hasOwn(meta, name)) meta[name] = content;
      },
    })
    .on('head > title', {
      text(chunk) {
        title += chunk.text;
      },
    })
    .on('body', {
      element() {
        inBody = true;
      },
    })
    .transform(res);

  // everything we want is in the head, so stop there (or when the page is just too big)
  const reader = page.body!.getReader();
  for (let size = 0; size < maxHtmlBytes && !inBody;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return { meta, title };
}

/** An embed as anchor's embedSchema has it, or null when the page says nothing about itself. */
async function preview(target: URL, self: string, secret: string) {
  const page = await fetchPublic(target, 'text/html,image/*;q=0.8', self);
  if (!page?.res.ok) {
    await page?.res.body?.cancel();
    return null;
  }

  // images go through us too, or posting a link would be enough to collect the readers' addresses
  const proxied = async (raw: string | undefined) => {
    const image = raw && publicUrl(decode(raw).trim(), page.url.href);
    if (!image) return undefined;
    const query = new URLSearchParams({
      url: image.href,
      sig: await sign(secret, `image:${image.href}`),
    });
    const url = `https://${self}/image?${query}`;
    return url.length <= maxUrlLength ? { url } : undefined;
  };

  const type = contentType(page.res);
  if (imageTypes.includes(type)) {
    await page.res.body?.cancel();
    const image = await proxied(page.url.href);
    return image ? { url: target.href, image } : null;
  }
  if (type !== 'text/html' && type !== 'application/xhtml+xml') {
    await page.res.body?.cancel();
    return null;
  }

  const { meta, title } = await readMetadata(page.res);
  const embedTitle = clean(meta['og:title'] ?? meta['twitter:title'] ?? title, 256);
  const description = clean(
    meta['og:description'] ?? meta['twitter:description'] ?? meta.description,
    350
  );
  if (!embedTitle && !description) return null;

  const siteName = clean(meta['og:site_name'], 256);
  const color = /^#([\da-f]{6})$/i.exec(meta['theme-color']?.trim() ?? '')?.[1];
  const image = await proxied(
    meta['og:image:secure_url'] ?? meta['og:image'] ?? meta['twitter:image']
  );
  return {
    title: embedTitle ?? target.hostname,
    url: target.href,
    ...(description && { description: escapeMarkdown(description) }),
    ...(siteName && { author: { name: siteName } }),
    ...(color && { color: parseInt(color, 16) }),
    ...(image && {
      [meta['twitter:card'] === 'summary_large_image' ? 'image' : 'thumbnail']: image,
    }),
  };
}

async function image(target: URL, self: string) {
  const found = await fetchPublic(target, imageTypes.join(','), self);
  const type = found && contentType(found.res);
  if (
    !found?.res.ok ||
    !found.res.body ||
    !type ||
    !imageTypes.includes(type) ||
    Number(found.res.headers.get('content-length') ?? 0) > maxImageBytes
  ) {
    await found?.res.body?.cancel();
    return new Response('Not found', { status: 404 });
  }

  let size = 0;
  const limited = found.res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > maxImageBytes) controller.error(new Error('Image is too big'));
        else controller.enqueue(chunk);
      },
    })
  );
  return new Response(limited, {
    headers: {
      'content-type': type,
      'cache-control': 'public, max-age=604800, immutable',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'cross-origin',
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // without a secret this would be an open proxy
    if (!env.SIGNING_SECRET) return new Response('SIGNING_SECRET is not set', { status: 500 });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });

    const { pathname, searchParams, host, hostname } = new URL(request.url);
    const raw = searchParams.get('url') ?? '';
    const sig = searchParams.get('sig');
    try {
      if (pathname === '/preview') {
        const exp = searchParams.get('exp');
        if (
          !(Number(exp) > Date.now() / 1000) ||
          !(await verify(env.SIGNING_SECRET, `preview:${exp}:${raw}`, sig))
        ) {
          return new Response('Forbidden', { status: 403 });
        }
        const target = raw.length <= maxUrlLength ? publicUrl(raw) : null;
        return Response.json({
          embed: target && (await preview(target, hostname, env.SIGNING_SECRET)),
        });
      }
      if (pathname === '/image') {
        // these links are kept in messages, so unlike the ones above they don't expire
        if (!(await verify(env.SIGNING_SECRET, `image:${raw}`, sig))) {
          return new Response('Forbidden', { status: 403 });
        }
        const target = publicUrl(raw);
        return target ? await image(target, hostname) : new Response('Not found', { status: 404 });
      }
    } catch (error) {
      // the site is down, too slow or broken; the link itself stays out of the logs
      console.warn(JSON.stringify({ message: 'fetch failed', host, error: String(error) }));
      return new Response('Bad gateway', { status: 502 });
    }
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
