import { Elysia } from 'elysia';
import { getConfig } from '../../utils/config';
import { csrfRejections } from '../../utils/metrics';
import { sessionCookieName } from './provider';

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
const hasSessionCookie = (cookie: string | null) =>
  !!cookie?.split(';').some((c) => c.trim().startsWith(`${sessionCookieName}=`));

// the session cookie is SameSite=None so cross-site clients work, which means browsers attach it
// to requests from any site. Only origins the CORS policy trusts with credentials may use it
// (a '*' policy trusts none, browsers refuse credentials with it). Requests without an Origin
// (native apps, bots, federation) and bearer-token requests can't be forged by a page.
export const csrf = () => {
  const { files, server } = getConfig();
  const trusted = new Set(
    [...files.s3_cors_origins.filter((o) => o !== '*'), new URL(server.base_url).origin].map((o) =>
      o.replace(/\/$/, '')
    )
  );

  return new Elysia({ name: 'csrf' }).onRequest(({ request, status }) => {
    const origin = request.headers.get('origin');
    if (!origin || trusted.has(origin) || request.headers.has('authorization')) return;
    if (safeMethods.has(request.method) && !hasSessionCookie(request.headers.get('cookie'))) return;
    csrfRejections.inc();
    return status(403, { error: 'Cross-origin request not allowed' });
  });
};
