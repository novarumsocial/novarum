import { TOML } from 'bun';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const endpoint = z
  .url()
  .refine((url) => /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url), {
    error: 'must be https (http is only allowed for localhost)',
  });

const ssoProviderSchema = z.union([
  // OpenID Connect: everything is discovered from the issuer
  z.object({
    name: z.string().min(1),
    // an image shown on the sign-on button instead of the key, and one for dark themes
    icon: endpoint.optional(),
    icon_dark: endpoint.optional(),
    issuer: endpoint,
    client_id: z.string().min(1),
    client_secret: z.string().min(1),
    scopes: z.array(z.string()).optional().default(['openid', 'profile', 'email']),
    // take the email even when the provider doesn't mark it verified (for providers that never do)
    trust_email: z.boolean().optional().default(false),
  }),
  // plain OAuth 2 (GitHub and the like): the identity comes from the userinfo endpoint
  z.object({
    name: z.string().min(1),
    // an image shown on the sign-on button instead of the key, and one for dark themes
    icon: endpoint.optional(),
    icon_dark: endpoint.optional(),
    authorization_endpoint: endpoint,
    token_endpoint: endpoint,
    userinfo_endpoint: endpoint,
    client_id: z.string().min(1),
    client_secret: z.string().min(1),
    scopes: z.array(z.string()).optional().default([]),
    subject_field: z.string().optional().default('id'),
    username_field: z.string().optional().default('login'),
    // a GitHub-style list of { email, primary, verified }, for providers that keep emails apart
    emails_endpoint: endpoint.optional(),
    trust_email: z.boolean().optional().default(false),
  }),
]);

const schema = z.object({
  server: z.object({
    database_url: z.string().regex(/^postgresql:\/\/.*$/),
    homeserver: z.string(),
    base_url: z.string().regex(/^https?:\/\/(?:localhost:\d+|[^\/\s]+)$/),
    listen_port: z.number().int().positive().optional().default(5049),
    server_timing: z
      .boolean()
      .optional()
      .default(process.env.NODE_ENV !== 'production'),
    // reverse proxies (addresses or CIDR ranges) whose X-Forwarded-For is trusted for the client IP
    trusted_proxies: z
      .array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]))
      .optional()
      .default([]),
  }),
  federation: z.object({
    key_dir: z.string().optional().default('./keys'),
    nonce_max_age_seconds: z.number().positive().optional().default(300),
  }),
  voice: z.object({
    livekit_url: z.string().refine((val) => val.startsWith('wss://') || val.startsWith('ws://'), {
      error: 'livekit_url must start with ws:// or wss://',
    }),
    livekit_key: z.string().min(1, 'livekit_key must be a non-empty string'),
    livekit_secret: z.string().min(1, 'livekit_secret must be a non-empty string'),
  }),
  files: z.object({
    max_file_size: z.number().positive().optional().default(10),
    max_avatar_size: z.number().positive().optional().default(2),
    s3_access_key: z.string().min(1),
    s3_secret_key: z.string().min(1),
    // apparently the rest is optional if you use amazon s3
    s3_bucket: z.string().min(1).optional(),
    s3_endpoint: z.string().min(1).optional(),
    // public endpoint used for browser-facing presigned URLs; defaults to s3_endpoint
    s3_public_endpoint: z.string().min(1).optional(),
    // sign for s3_endpoint and swap the host to s3_public_endpoint in the url
    s3_public_host_rewrite: z.boolean().optional().default(false),
    // browser-facing endpoint for upload PUTs; only set this if it is publicly reachable.
    // defaults to the download endpoint, so uploads inherit any CDN in front of it.
    s3_upload_endpoint: z.string().min(1).optional(),
    // shared with a CDN that caches by path (like worker/), which then checks cdn_exp/cdn_sig
    // so cached files stop being served once their link expires.
    cdn_signing_secret: z.string().min(1).optional(),
    s3_region: z.string().min(1).optional(),
    s3_virtual_hosted_style: z.boolean().optional().default(false),
    s3_cors_origins: z
      .array(z.union([z.url(), z.literal('*')]))
      .min(1)
      .optional()
      .default(['*'])
      // https://localhost for the mobile app, app://novarum for the electron app
      .transform((o) =>
        o.includes('*')
          ? ['*']
          : [...new Set([...o, 'app://novarum', 'https://localhost', 'http://localhost:5173'])]
      ),
    s3_disable_cors: z.boolean().optional().default(false),
  }),
  email: z.object({
    smtp_host: z.string().min(1),
    smtp_secure: z.boolean().optional().default(true),
    smtp_port: z.number().int().positive().optional().default(465),
    smtp_user: z.string().min(1),
    smtp_pass: z.string().min(1),
    from_email: z.email(),
  }),
  misc: z.object({
    otp_pepper: z.string().min(1),
    save_attachment_thumbnails: z.boolean().optional().default(true),
    skip_emoji_download: z.boolean().optional().default(false),
  }),
  // link previews in messages, fetched through worker/src/link-preview.ts; off without this
  link_previews: z.object({ worker_url: endpoint, secret: z.string().min(16) }).optional(),
  // Prometheus metrics at /metrics on this port; off without this
  metrics: z
    .object({
      listen_port: z.number().int().positive().optional().default(9464),
      hostname: z.string().min(1).optional().default('127.0.0.1'),
      // when set, Prometheus has to send it as a bearer token
      token: z.string().min(16).optional(),
    })
    .optional(),
  notifications: z
    .object({
      vapid_subject: z
        .string()
        .regex(/^(mailto:|https?:\/\/)/, {
          error: 'vapid_subject must be a mailto: or http(s) url',
        })
        .optional(),
    })
    .optional()
    .default({}),
  bots: z
    .object({
      // whether local users can create bots; existing bots keep working when this is turned off
      enabled: z.boolean().optional().default(true),
      max_per_user: z.number().int().nonnegative().optional().default(25),
    })
    .prefault({}),
  dms: z
    .object({
      // bots count towards this too
      max_group_members: z.number().int().min(3).optional().default(30),
    })
    .prefault({}),
  network: z
    .object({
      proxy_url: z.url().optional(),
    })
    .optional()
    .default({}),
  auth: z
    .object({
      password_signup: z.boolean().optional().default(true),
      // password signups need a code made with the `create-signup-invite` cli command
      invite_only: z.boolean().optional().default(false),
      // where a single sign-on flow may send the user back to (prefix match, per path segment)
      client_origins: z
        .array(z.string().regex(/^[a-z][a-z0-9+.-]*:\/\/[^\s]*$/))
        .optional()
        .default([
          'https://app.novarum.me',
          'app://novarum',
          'https://localhost',
          'http://localhost:5173',
          'novarum://',
        ]),
      providers: z
        .record(z.string().regex(/^[a-z0-9_-]{1,32}$/), ssoProviderSchema)
        .optional()
        .default({}),
    })
    .prefault({}),
});

export type Config = z.infer<typeof schema>;

let loaded: { path: string; config: Config } | undefined;

// read once per file, so editing it needs a restart: requests call this in loops (four times per attachment)
export function getConfig() {
  const path = process.env.ANCHOR_CONFIG ?? './config.toml';
  if (loaded?.path === path) return loaded.config;

  // doing readfilesync so its not a pain to work with.
  const config = schema.parse(TOML.parse(readFileSync(path).toString()));
  // pushes base url because we need that now (don't ask, s3 is black magic)
  config.files.s3_cors_origins.push(config.server.base_url);

  if (config.network.proxy_url) {
    process.env.HTTP_PROXY = config.network.proxy_url;
    process.env.HTTPS_PROXY = config.network.proxy_url;
  }

  loaded = { path, config };
  return config;
}
