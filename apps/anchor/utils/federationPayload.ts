import { z } from 'zod';
import { and, eq, sql } from 'drizzle-orm';
import { db, users } from '../src/db';
import { discoverRemoteAnchor } from './discovery';
import { federationFetch } from './safePost';
import { publicUser, publicUserSchema, remoteProfile } from './publicUser';
import { randomString } from './randomString';
import { readJson } from './parseJson';
import { portSchema } from './e2ee';

export const federationUserSchema = publicUserSchema.omit({ userId: true });
export type FederationUserPayload = z.infer<typeof federationUserSchema>;

export function federationUserPayload(session: { user: Parameters<typeof publicUser>[0] }) {
  const { userId: _, ...user } = publicUser(session.user);
  return { ...user, homeserver: user.homeserver.toLowerCase() };
}

export async function fetchFederatedUser(homeserver: string, username: string) {
  const expectedHomeserver = homeserver.toLowerCase();
  const remote = await discoverRemoteAnchor(expectedHomeserver);
  const url = new URL(`/federation/users/${encodeURIComponent(username)}`, remote.baseUrl);
  const response = await federationFetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) return null;

  const result = z.object({ user: federationUserSchema }).safeParse(await readJson(response));
  if (
    !result.success ||
    result.data.user.username !== username ||
    result.data.user.homeserver.toLowerCase() !== expectedHomeserver
  ) {
    return null;
  }
  return { ...result.data.user, homeserver: expectedHomeserver };
}

// `ports` are the accounts they had before (see utils/e2ee.ts), which older homeservers don't send
export const publishedIdentitySchema = z.object({
  bundle: z.string().nullable(),
  ports: z.array(portSchema).max(20).catch([]),
});

/** The encryption identity a homeserver publishes for its user, null when they have none. */
export async function fetchFederatedIdentity(homeserver: string, username: string) {
  const remote = await discoverRemoteAnchor(homeserver);
  const path = `/federation/users/${encodeURIComponent(username)}/identity`;
  const response = await federationFetch(new URL(path, remote.baseUrl), {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) return null;
  return publishedIdentitySchema.parse(await readJson(response));
}

export async function upsertFederatedUser(input: FederationUserPayload) {
  const now = new Date();
  const userInput = { ...input, homeserver: input.homeserver.toLowerCase() };
  const [existing] = await db
    .select()
    .from(users)
    .where(
      and(
        eq(users.username, userInput.username),
        sql`lower(${users.homeserver}) = ${userInput.homeserver}`
      )
    )
    .limit(1);
  if (existing) {
    const [updated] = await db
      .update(users)
      .set({ ...remoteProfile(userInput), updatedAt: now })
      .where(eq(users.id, existing.id))
      .returning();
    if (!updated) throw new Error('Could not update federated user');
    return updated;
  }

  const [user] = await db
    .insert(users)
    .values({
      id: randomString(),
      ...userInput,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [users.username, users.homeserver],
      set: { ...remoteProfile(userInput), updatedAt: now },
    })
    .returning();

  if (!user) throw new Error('Could not upsert federated user');
  return user;
}
