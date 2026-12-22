import { createHash } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';
import type { RunningAnchor } from './anchor';

// same values as test/config.toml [voice]
export const livekitKey = 'devkey';
export const livekitSecret = 'test-livekit-secret-not-real-0123456789';

/** what livekit does: POST the event body with a JWT whose sha256 claim is the body's base64 sha256 */
export async function livekitWebhook(
  anchor: Pick<RunningAnchor, 'url'>,
  event: object,
  signWith = livekitSecret,
  tamperBody = false
) {
  const body = JSON.stringify({
    id: crypto.randomUUID(),
    createdAt: Math.floor(Date.now() / 1000),
    ...event,
  });
  const token = new AccessToken(livekitKey, signWith);
  token.sha256 = createHash('sha256').update(body).digest('base64');
  return fetch(`${anchor.url}/channel/livekit/webhook`, {
    method: 'POST',
    headers: { authorization: await token.toJwt(), 'content-type': 'application/webhook+json' },
    body: tamperBody ? `${body} ` : body,
  });
}

/** livekit telling anchor that `userId` joined the call of `channelId` */
export const joinedCall = (anchor: Pick<RunningAnchor, 'url'>, userId: string, channelId: string) =>
  livekitWebhook(anchor, {
    event: 'participant_joined',
    room: { name: `voice:${channelId}` },
    participant: { identity: userId, name: 'Caller', metadata: JSON.stringify({ channelId }) },
  });
