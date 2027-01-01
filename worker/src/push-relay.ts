// Apple only takes pushes signed with the app developer's key, which homeservers can't have. They send
// us the same Web Push they send Google, and we sign it and pass it on without being able to read it.
interface Env {
  APNS_URL: string;
  APNS_TOPIC: string;
  // the .p8 file from the Apple developer account, and what it belongs to
  APNS_KEY: string;
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
  // 32 bytes in base64. Changing it breaks every push address we ever gave out
  ADDRESS_KEY: string;
  APNS_TOKEN: DurableObjectNamespace;
  MESSAGE_LIMIT: RateLimit;
  CALL_LIMIT: RateLimit;
}

// what a push address holds, encrypted, so there is nothing to store
type Address = { token: string; serverKey: string; voip: boolean };
type ApnsToken = { jwt: string; iat: number };

const now = () => Math.floor(Date.now() / 1000);
const utf8 = (text: string) => new TextEncoder().encode(text);
const encode = (bytes: Uint8Array) => bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
const decode = (text: string) => Uint8Array.fromBase64(text, { alphabet: 'base64url' });
const json = (bytes: BufferSource) => JSON.parse(new TextDecoder().decode(bytes));
const es256 = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

const addressKey = (env: Env) =>
  crypto.subtle.importKey('raw', Uint8Array.fromBase64(env.ADDRESS_KEY), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);

async function seal(address: Address, env: Env) {
  const data = utf8(JSON.stringify(address));
  // not random: a phone that subscribes again must get the same address, or anchor would take it
  // for another phone and notify it twice
  const secret = Uint8Array.fromBase64(env.ADDRESS_KEY);
  const hmac = { name: 'HMAC', hash: 'SHA-256' };
  const ivKey = await crypto.subtle.importKey('raw', secret, hmac, false, ['sign']);
  const iv = new Uint8Array(await crypto.subtle.sign('HMAC', ivKey, data)).slice(0, 12);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await addressKey(env), data);
  return encode(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

async function open(sealed: string, env: Env): Promise<Address | null> {
  // outside the try: a missing key is our mistake, and a 404 makes homeservers forget the phone
  const key = await addressKey(env);
  try {
    const bytes = decode(sealed);
    const iv = bytes.slice(0, 12);
    return json(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.slice(12)));
  } catch {
    return null;
  }
}

/** Whether the homeserver this address was made for signed the request (VAPID, RFC 8292). */
async function isSigned(request: Request, serverKey: string) {
  try {
    const jwt = /^vapid t=([^,]+)/.exec(request.headers.get('authorization') ?? '')![1]!;
    const [header, claims, signature] = jwt.split('.') as [string, string, string];
    const key = await crypto.subtle.importKey('raw', decode(serverKey), es256, false, ['verify']);
    const signed = utf8(`${header}.${claims}`);
    if (!(await crypto.subtle.verify(es256, key, decode(signature), signed))) return false;
    const { aud, exp } = json(decode(claims));
    return aud === new URL(request.url).origin && exp > now() && exp <= now() + 24 * 60 * 60;
  } catch {
    return false;
  }
}

// Apple wants a new token every 20 to 60 minutes, and refuses pushes when it sees too many
const isFresh = (token?: ApnsToken) => !!token && now() - token.iat < 45 * 60;

/** Signs Apple's tokens in one place, so all instances of the worker share the same one. */
export class ApnsTokenSigner {
  constructor(
    private state: DurableObjectState,
    private env: Env
  ) {}

  fetch() {
    return this.state.blockConcurrencyWhile(async () => {
      let token = await this.state.storage.get<ApnsToken>('token');
      if (!isFresh(token)) {
        const iat = now();
        const header = encode(utf8(JSON.stringify({ alg: 'ES256', kid: this.env.APNS_KEY_ID })));
        const claims = encode(utf8(JSON.stringify({ iss: this.env.APNS_TEAM_ID, iat })));
        const pem = Uint8Array.fromBase64(this.env.APNS_KEY.replace(/-----.*?-----/g, ''));
        const key = await crypto.subtle.importKey('pkcs8', pem, es256, false, ['sign']);
        const signature = await crypto.subtle.sign(es256, key, utf8(`${header}.${claims}`));
        token = { jwt: `${header}.${claims}.${encode(new Uint8Array(signature))}`, iat };
        await this.state.storage.put('token', token);
      }
      return Response.json(token);
    });
  }
}

let cached: ApnsToken | undefined;
async function apnsToken(env: Env) {
  if (!isFresh(cached)) {
    const signer = env.APNS_TOKEN.get(env.APNS_TOKEN.idFromName('apns'));
    cached = await (await signer.fetch('https://signer')).json<ApnsToken>();
  }
  return cached!.jwt;
}

/** The app trades Apple's device token for an address that only its homeserver can push to. */
async function subscribe(request: Request, env: Env) {
  const body = await request.json<Partial<Address>>().catch(() => null);
  const { token = '', serverKey = '', voip } = body ?? {};
  if (!/^[\da-f]{64,200}$/i.test(token) || !/^[\w-]{87}$/.test(serverKey)) {
    return new Response('Bad request', { status: 400 });
  }
  const address = await seal({ token, serverKey, voip: voip === true }, env);
  return Response.json({ endpoint: new URL(`/${address}`, request.url).href });
}

async function push(request: Request, env: Env, address: Address) {
  const { token, serverKey, voip } = address;
  const { success } = await (voip ? env.CALL_LIMIT : env.MESSAGE_LIMIT).limit({
    key: `${serverKey}:${token}`,
  });
  if (!success) return new Response('Too many requests', { status: 429 });

  const response = await fetch(`${env.APNS_URL}/3/device/${token}`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${await apnsToken(env)}`,
      'apns-topic': voip ? `${env.APNS_TOPIC}.voip` : env.APNS_TOPIC,
      'apns-push-type': voip ? 'voip' : 'alert',
      'apns-expiration': `${now() + (Number(request.headers.get('ttl')) || 0)}`,
    },
    body: JSON.stringify({
      // shown if the app's extension can't decrypt the real text
      ...(!voip && {
        aps: { alert: { body: 'New notification' }, sound: 'default', 'mutable-content': 1 },
      }),
      // tells the app which homeserver's key opens the data
      serverKey,
      data: encode(new Uint8Array(await request.arrayBuffer())),
    }),
  });
  if (!response.ok) console.warn('APNs refused a push', response.status, await response.text());
  return new Response(null, { status: response.status });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    const { pathname } = new URL(request.url);
    if (pathname === '/subscriptions') return subscribe(request, env);

    const address = await open(pathname.slice(1), env);
    if (!address) return new Response('Not found', { status: 404 });
    if (!(await isSigned(request, address.serverKey))) {
      return new Response('Forbidden', { status: 403 });
    }
    return push(request, env, address);
  },
} satisfies ExportedHandler<Env>;
