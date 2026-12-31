import { readIdentity, type Port } from '../../utils/e2ee';
import { E2eeClient, type KeysApi } from '../../utils/e2eeClient';

export const homeserver = 'example.test';
export const channel = 'channel';

/** The /keys routes in memory: identities, who is in the channel, and the keys shared for it. */
export function homeserverWith(...usernames: string[]) {
  const bundles = new Map<string, string>();
  const ports = new Map<string, Port[]>();
  // what it says of a bundle it can't read either
  const fingerprints = new Map<string, string>();
  const members = new Set(usernames);
  const shared: Parameters<KeysApi['share']>[1][] = [];
  const asked: string[] = [];
  const handleOf = (username: string) => `@${username}:${homeserver}`;

  const apiFor = (username: string): KeysApi => ({
    identity: async (user) => ({
      bundle: bundles.get(user.username) ?? null,
      ports: ports.get(user.username) ?? [],
    }),
    publish: async (bundle) => bundles.set(username, bundle),
    // what Anchor does: the new account takes the old one's place, and its shares
    port: async (bundle, port) => {
      bundles.set(username, bundle);
      ports.set(username, [port]);
      members.delete(port.from.slice(1).split(':')[0]!);
      members.add(username);
      for (const { shares } of shared) {
        if (shares[port.from]) shares[handleOf(username)] = shares[port.from]!;
      }
      return { homeservers: ['found.test'] };
    },
    sendPort: async (_from, homeserver) => {
      asked.push(homeserver);
      if (homeserver === 'dead.test') throw new Error('Could not reach remote homeserver');
      return { requests: 1, dms: 0, guilds: 0, homeservers: [`named-by-${homeserver}`] };
    },
    members: async () =>
      [...members].map((name) => {
        const bundle = bundles.get(name);
        const handle = handleOf(name);
        const fingerprint =
          fingerprints.get(name) ?? (bundle ? readIdentity(handle, bundle).fingerprint : null);
        const movedFrom = (ports.get(name) ?? []).map(({ from }) => from);
        return { handle, fingerprint, isBot: name === 'bot', movedFrom };
      }),
    identities: async (_channel, handles) =>
      [...bundles]
        .filter(([name]) => members.has(name) && handles.includes(handleOf(name)))
        .map(([name, bundle]) => ({
          handle: handleOf(name),
          bundle,
          ports: ports.get(name) ?? [],
        })),
    share: async (_channel, key) => shared.push(key),
    open: async (_channel, ids) =>
      shared.flatMap((key) => {
        const share = key.shares[handleOf(username)];
        return ids.includes(key.id) && share ? [{ ...key, share }] : [];
      }),
  });

  async function device(username: string, storage = new Map<string, string>()) {
    const client = new E2eeClient(apiFor(username), {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => storage.set(key, value),
      delete: (key) => storage.delete(key),
    });
    await client.start({ username, homeserver });
    const user = { username, homeserver };
    const write = async (text: string, nonce = 'n', sentAt = Date.now()) => ({
      id: crypto.randomUUID(),
      channelId: channel,
      content: await client.sealMessage(channel, nonce, { text, sentAt, files: [] }, false),
      nonce,
      author: user,
      createdAt: new Date(sentAt),
    });
    return { client, storage, user, write };
  }

  return { device, members, shared, bundles, ports, fingerprints, asked, handleOf };
}
