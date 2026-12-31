// Port of apps/frontend/src/lib/e2ee.svelte.ts
// Files go through the phone's own AES (expo-crypto) and the disk, in the format of `sealFile` / `openFile`.
import {
  AESEncryptionKey,
  AESKeySize,
  AESSealedData,
  CryptoDigestAlgorithm,
  aesDecryptAsync,
  aesEncryptAsync,
  digest,
  randomUUID,
} from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { E2eeClient, showOpened, type Encryption } from 'anchor/e2ee-client';
import { fromBase64, readEnvelope, toBase64, userHandle, type MessageBody } from 'anchor/e2ee';
import { anchor } from './anchor';
import { t } from './i18n';
import { getErrorMessage, type SessionUser } from './session';
import { storage } from './storage';
import type { Attachment } from './types/chat';

export type Sealed = {
  id: string;
  createdAt?: string | Date;
  channelId: string;
  content: string | null;
  nonce?: string | null;
  author: { username: string; homeserver: string };
  attachments?: Attachment[];
};
export type Opened<T> = T & { encryption: Encryption; sealed?: string };
// what `E2eeClient.openMessage` gives
type OpenedBody = Awaited<ReturnType<E2eeClient['openMessage']>>;

async function unwrap<T>(call: Promise<{ data: T | null; error: { value: unknown } | null }>) {
  const { data, error } = await call;
  if (error || !data) throw new Error(getErrorMessage(error?.value, 'Could not reach your keys'));
  return data;
}

const channelKeys = (id: string) => anchor().client.keys.channel({ id });

const client = new E2eeClient(
  {
    identity: ({ username, homeserver }) =>
      unwrap(anchor().client.keys.identity.get({ query: { username, homeserver } })),
    publish: (bundle) => unwrap(anchor().client.keys.identity.put({ bundle })),
    port: (bundle, port) => unwrap(anchor().client.keys.port.post({ bundle, port })),
    sendPort: (from, homeserver) =>
      unwrap(anchor().client.keys.port.send.post({ from, homeserver })),
    members: async (id) => (await unwrap(channelKeys(id).members.get())).members,
    identities: async (id, handles) =>
      (await unwrap(channelKeys(id).identities.post({ handles }))).identities,
    share: (id, key) => unwrap(channelKeys(id).share.post(key)),
    open: async (id, ids) => (await unwrap(channelKeys(id).open.post({ ids }))).keys,
  },
  {
    get: (key) => storage.getString(key) ?? null,
    set: (key, value) => storage.set(key, value),
    delete: (key) => storage.remove(key),
  },
  () => useE2ee.setState(snapshot())
);

// E2eeClient is plain TypeScript, so the screen follows a copy of what it shows
const snapshot = () => ({
  status: client.status,
  recoveryKey: client.recoveryKey,
  recoveryKeySaved: client.recoveryKeySaved,
  deniable: client.deniable,
  movedFrom: client.movedFrom,
  excluded: Object.fromEntries(client.excluded) as Record<string, string[] | undefined>,
});

// settles once this device has its keys, or is known not to
let started: Promise<unknown> = Promise.resolve();
// Checking signatures is slow on a phone, so a message is opened once. Its place is part of the key: the
// server could send the same content again as someone else's message.
const openedBodies = new Map<string, OpenedBody>();
const openedKey = ({ id, channelId, nonce, author, createdAt }: Sealed, content: string) => {
  const time = createdAt && new Date(createdAt).getTime();
  return JSON.stringify([id, channelId, nonce ?? '', userHandle(author), time, content]);
};

/** An attachment as its message's envelope describes it. */
export const toFile = (attachment: Attachment): MessageBody['files'][number] => ({
  id: attachment.id,
  key: attachment.key ?? null,
  hash: attachment.hash ?? null,
  name: attachment.filename,
  type: attachment.contentType,
  size: attachment.size,
  width: attachment.width,
  height: attachment.height,
});

type E2eeState = ReturnType<typeof snapshot> & {
  client: E2eeClient;
  error: string | null;
  start: (signedIn: Promise<SessionUser | null>) => Promise<unknown>;
  decrypt: <T extends Sealed>(message: T, encrypted?: boolean) => Promise<Opened<T>>;
  /** Native-only: messages kept from the last launch are already decrypted. */
  restore: (messages: Opened<Sealed>[]) => void;
  encrypt: (
    channelId: string,
    nonce: string,
    body: MessageBody,
    inGuild: boolean
  ) => Promise<string>;
  /** Takes the keys off this phone, and what was decrypted with them. */
  forget: (userId: string) => void;
};

export const useE2ee = create<E2eeState>((set) => ({
  ...snapshot(),
  client,
  error: null,

  start(signedIn) {
    openedBodies.clear();
    openedFiles.clear();
    // one after another: the account can change while the last one is still starting
    started = Promise.allSettled([started, signedIn])
      .then(() => signedIn)
      .then(async (user) => {
        set({ error: null });
        if (decryptedFiles.exists) decryptedFiles.delete();
        if (user) await client.start(user);
      })
      .catch((error) => {
        console.error('Could not start encryption', error);
        set({ error: getErrorMessage(error, t('encryption.setupFailed')) });
      });
    return started;
  },

  /**
   * What the server sent, readable, with `encryption` saying how far to trust it. `encrypted`:
   * whether it comes from somewhere that is, see `chat().isEncrypted`.
   */
  async decrypt(message, encrypted = true) {
    const { content } = message;
    if (!encrypted || !content || !readEnvelope(content)) {
      return { ...message, encryption: { state: 'none', missing: encrypted } };
    }
    await started;

    const key = openedKey(message, content);
    const body =
      openedBodies.get(key) ??
      (await client.openMessage({ ...message, nonce: message.nonce ?? null }));
    const { text, files } = body;
    let { encryption } = body;
    if (encryption.state === 'ok') {
      openedBodies.set(key, body);
      // the author may have been verified or replaced since we opened it
      const trust = client.identity
        ? client.trust(userHandle(message.author), encryption.fingerprint)
        : encryption.trust;
      encryption = { ...encryption, trust };
    }

    const attachments = files.flatMap((file) => {
      const stored = message.attachments?.find(({ id }) => id === file.id);
      if (!stored) return [];
      const { id, key, hash, name: filename, type: contentType, size, width, height } = file;
      const signed = { id, filename, contentType, size, width, height, url: stored.url };
      return [key ? { ...signed, key, hash, previewUrl: '' } : { ...stored, ...signed }];
    });
    return { ...showOpened(message, { text, encryption }), attachments, sealed: content };
  },

  restore(messages) {
    for (const message of messages) {
      const { content: text, attachments, encryption, sealed } = message;
      if (!sealed || encryption?.state !== 'ok') continue;
      if (client.isRepeated({ ...message, nonce: message.nonce ?? null })) continue;
      const files = (attachments ?? []).map(toFile);
      openedBodies.set(openedKey(message, sealed), { text, files, encryption });
    }
  },

  async encrypt(channelId, nonce, body, inGuild) {
    await started;
    return client.sealMessage(channelId, nonce, body, inGuild);
  },

  forget(userId) {
    client.forget();
    openedBodies.clear();
    openedFiles.clear();
    if (decryptedFiles.exists) decryptedFiles.delete();
    // messages kept for the next launch, see `messagesKey` in chat-state.ts
    for (const key of storage.getAllKeys()) {
      if (key.startsWith(`messages:${userId}:`)) storage.remove(key);
    }
  },
}));

// Same name as on the web, for code that runs outside React: `e2ee().decrypt(message)`
export const e2ee = useE2ee.getState;

// --- files

const decryptedFiles = new Directory(Paths.cache, 'decrypted');
const openedFiles = new Map<string, Promise<string>>();

/** Encrypts a file into another one, to be deleted once it is uploaded. */
export async function encryptFile(uri: string) {
  const key = await AESEncryptionKey.generate(AESKeySize.AES256);
  const sealed = await aesEncryptAsync(await new File(uri).bytes(), key);
  const data = new Uint8Array(await sealed.combined());
  const file = new File(Paths.cache, `${randomUUID()}.encrypted`);
  file.write(data);
  return { key: toBase64(await key.bytes()), hash: await hashOf(data), file };
}

const hashOf = async (data: Uint8Array<ArrayBuffer>) =>
  toBase64(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA512, data)));

async function decryptFile({ id, filename, url, hash }: Attachment, key: string) {
  decryptedFiles.create({ idempotent: true });
  // whoever sent it picked the name, so it must not lead to another folder
  const name = `${id}-${filename.slice(-80)}`.replace(/[^\w.-]+/g, '_');
  const sealed = await File.downloadFileAsync(url, new File(decryptedFiles, `${name}.encrypted`), {
    idempotent: true,
  });
  try {
    const bytes = await sealed.bytes();
    if ((await hashOf(bytes)) !== hash) throw new Error('Not the file that was sent');
    const data = await aesDecryptAsync(
      AESSealedData.fromCombined(bytes),
      await AESEncryptionKey.import(fromBase64(key))
    );
    const file = new File(decryptedFiles, name);
    file.write(data);
    return file.uri;
  } finally {
    sealed.delete();
  }
}

/** Where an attachment can be read from: its url, or a decrypted copy on this device. */
export function openAttachment(attachment: Attachment) {
  const { id, key, hash, url } = attachment;
  if (!key) return Promise.resolve(url);
  const openedAs = `${id}:${key}:${hash}`;
  const known = openedFiles.get(openedAs);
  if (known) return known;

  const opening = decryptFile(attachment, key);
  openedFiles.set(openedAs, opening);
  opening.catch(() => openedFiles.delete(openedAs));
  return opening;
}

/** The attachment with urls that can be shown. An encrypted one has none until it is decrypted. */
export function useOpened(attachment: Attachment): Attachment {
  const [uri, setUri] = useState('');
  useEffect(() => {
    if (!attachment.key) return;
    let current = true;
    setUri('');
    openAttachment(attachment)
      .then((opened) => current && setUri(opened))
      .catch((error) => console.error(`Could not decrypt ${attachment.filename}`, error));
    return () => {
      current = false;
    };
    // the same file keeps its id and key when the message around it changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachment.id, attachment.key, attachment.hash]);

  if (!attachment.key) return attachment;
  const previewUrl = attachment.contentType.startsWith('image/') ? uri : '';
  return { ...attachment, url: uri, previewUrl };
}
