import { createHmac } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, messages } from '../src/db';
import { embedSchema, type Embed } from './botSchemas';
import { getConfig } from './config';
import { messageExtras } from './messagePayload';
import { linkPreviews as linkPreviewRequests, timed } from './metrics';
import { publishToChannel } from './publishRealtime';
import { rateLimiter } from './rateLimit';

export const maxPreviewsPerMessage = 5;
const timeoutMs = 20_000;
const allowPreview = rateLimiter(30);
const responseSchema = z.object({ embed: embedSchema.nullable() });

/** The links of a message to preview: not the ones in code, nor the ones written as `<https://...>`. */
export function previewableLinks(content: string | null) {
  const text = (content ?? '')
    .replace(/(`{1,3})[\s\S]*?\1/g, ' ')
    .replace(/<https?:\/\/[^\s<>]+>/gi, ' ');
  const links = [...text.matchAll(/https?:\/\/[^\s<>|]+/gi)].flatMap(([raw]) => {
    let link = raw.replace(/[.,;:!?'"*_~]+$/, '');
    // "(see https://a.b/c)" and "[text](https://a.b)", but not https://a.b/c_(d)
    while (link.endsWith(')') && link.split(')').length > link.split('(').length) {
      link = link.slice(0, -1).replace(/[.,;:!?'"*_~]+$/, '');
    }
    return link.length <= 2048 && URL.canParse(link) ? [new URL(link).href] : [];
  });
  return [...new Set(links)].slice(0, maxPreviewsPerMessage);
}

// we never contact the site ourselves, the worker does: whoever owns it would learn our address
async function fetchPreview(link: string, { worker_url, secret }: PreviewConfig) {
  const exp = String(Math.floor(Date.now() / 1000) + 60);
  const sig = createHmac('sha256', secret).update(`preview:${exp}:${link}`).digest('hex');
  const res = await fetch(
    `${worker_url.replace(/\/$/, '')}/preview?${new URLSearchParams({ url: link, exp, sig })}`,
    { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }
  );
  if (!res.ok) throw new Error(`Link preview worker answered ${res.status}`);
  return responseSchema.parse(await res.json()).embed;
}

type PreviewConfig = NonNullable<ReturnType<typeof getConfig>['link_previews']>;

/**
 * Looks up the links of a message that was just sent or edited and, once they are in, saves their
 * previews and tells the channel. Only the homeserver that hosts the channel does this.
 */
export function previewLinksInBackground(
  server: Parameters<typeof publishToChannel>[0] | null | undefined,
  channel: { id: string; guildId: string | null },
  message: { id: string; authorId: string; content: string | null; embeds: Embed[] | null }
) {
  const config = getConfig().link_previews;
  if (!config || !message.content || message.embeds?.length) return;
  const { id, authorId, content } = message;
  const links = previewableLinks(content).filter(() => allowPreview(authorId));
  if (!links.length) return;

  void (async () => {
    const found = await Promise.allSettled(
      links.map((link) =>
        timed(
          linkPreviewRequests,
          {},
          () => fetchPreview(link, config),
          (embed) => (embed ? 'ok' : 'empty')
        )
      )
    );
    const failed = found.find((result) => result.status === 'rejected');
    if (failed) console.warn('Link preview failed:', String(failed.reason));
    const linkPreviews = found.flatMap((result) =>
      result.status === 'fulfilled' && result.value ? [result.value] : []
    );
    if (!linkPreviews.length) return;

    // the content may have been edited meanwhile; that edit brings its own previews. A preview is
    // not an edit, so updatedAt stays as it is
    const [updated] = await db
      .update(messages)
      .set({ linkPreviews, updatedAt: sql`${messages.updatedAt}` })
      .where(and(eq(messages.id, id), eq(messages.content, content)))
      .returning();
    if (!updated || !server) return;
    await publishToChannel(server, channel, {
      type: 'message.embeds.updated',
      data: {
        id,
        channelId: channel.id,
        guildId: channel.guildId,
        embeds: messageExtras(updated).embeds,
      },
    });
  })().catch((error) => console.error('Failed to save link previews', error));
}
