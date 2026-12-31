import { E2eeClient, showOpened, type Encryption } from 'anchor/e2ee-client';
import { openFile, readEnvelope, sealFile, type MessageBody } from 'anchor/e2ee';
import { z } from 'zod';
import { anchor } from './anchor.svelte';
import { t } from './i18n.svelte';
import { getErrorMessage, type SessionUser } from './session.svelte';
import type { Attachment } from './types/chat';

type StoredFile = MessageBody['files'][number];
type Sealed = {
  channelId: string;
  content: string | null;
  nonce?: string | null;
  id: string;
  createdAt?: string | Date;
  author: { username: string; homeserver: string };
  attachments?: Attachment[];
};

async function unwrap<T>(call: Promise<{ data: T | null; error: { value: unknown } | null }>) {
  const { data, error } = await call;
  if (error || !data) throw new Error(getErrorMessage(error?.value, 'Could not reach your keys'));
  return data;
}

const channelKeys = (id: string) => anchor.client.keys.channel({ id });

// Decrypted files open on our own origin, so only types that can't run scripts keep their type.
const safeTypes = /^(image\/(png|jpeg|gif|webp|avif)|(audio|video)\/[\w.+-]+|application\/pdf)$/;

/** An encrypted attachment, downloaded and decrypted the first time something shows its `url`. */
export class EncryptedFile implements Attachment {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string;
  readonly size: number;
  #url = $state('');
  #opening: Promise<void> | null = null;

  constructor(
    readonly file: StoredFile & { key: string },
    private source: string
  ) {
    this.id = file.id;
    this.filename = file.name;
    this.contentType = safeTypes.test(file.type) ? file.type : 'application/octet-stream';
    this.size = file.size;
  }

  get url() {
    this.#opening ??= this.#open().catch((error) => {
      console.error(`Could not decrypt ${this.filename}`, error);
    });
    return this.#url;
  }

  get previewUrl() {
    return this.contentType.startsWith('image/') ? this.url : '';
  }

  async #open() {
    const { url } = z
      .object({ url: z.url() })
      .parse(await (await fetch(`${this.source}&redirect=false`)).json());
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Download failed: ${response.status}`);
    const data = openFile(this.file, new Uint8Array(await response.arrayBuffer()));
    this.#url = URL.createObjectURL(new Blob([data], { type: this.contentType }));
  }
}

class E2eeState {
  // E2eeClient is plain TypeScript, so its getters below read this to update the screen
  #version = $state(0);
  // settles once this device has its keys, or is known not to
  #started: Promise<unknown> = Promise.resolve();
  #files = new Map<string, EncryptedFile>();

  error = $state<string | null>(null);

  client = new E2eeClient(
    {
      identity: ({ username, homeserver }) =>
        unwrap(anchor.client.keys.identity.get({ query: { username, homeserver } })),
      publish: (bundle) => unwrap(anchor.client.keys.identity.put({ bundle })),
      port: (bundle, port) => unwrap(anchor.client.keys.port.post({ bundle, port })),
      sendPort: (from, homeserver) =>
        unwrap(anchor.client.keys.port.send.post({ from, homeserver })),
      members: async (id) => (await unwrap(channelKeys(id).members.get())).members,
      identities: async (id, handles) =>
        (await unwrap(channelKeys(id).identities.post({ handles }))).identities,
      share: (id, key) => unwrap(channelKeys(id).share.post(key)),
      open: async (id, ids) => (await unwrap(channelKeys(id).open.post({ ids }))).keys,
    },
    {
      get: (key) => localStorage.getItem(key),
      set: (key, value) => localStorage.setItem(key, value),
      delete: (key) => localStorage.removeItem(key),
    },
    () => this.#version++
  );

  #read<T>(value: () => T) {
    void this.#version;
    return value();
  }

  status = $derived(this.#read(() => this.client.status));
  recoveryKey = $derived(this.#read(() => this.client.recoveryKey));
  recoveryKeySaved = $derived(this.#read(() => this.client.recoveryKeySaved));
  deniable = $derived(this.#read(() => this.client.deniable));
  movedFrom = $derived(this.#read(() => this.client.movedFrom));
  excluded(channelId: string) {
    return this.#read(() => this.client.excluded.get(channelId) ?? []);
  }

  start(signedIn: Promise<SessionUser | null>) {
    this.error = null;
    this.#started = signedIn
      .then(
        (user) =>
          user &&
          // two tabs opened at once must not both make an identity
          navigator.locks.request('novarum:e2ee', () => this.client.start(user))
      )
      .catch((error) => {
        console.error('Could not start encryption', error);
        this.error = getErrorMessage(error, t('encryption.setupFailed'));
      });
    return this.#started;
  }

  /**
   * What the server sent, readable, with `encryption` saying how far to trust it. `encrypted`:
   * whether it comes from somewhere that is, see `chat.isEncrypted`.
   */
  async decrypt<T extends Sealed>(
    message: T,
    encrypted = true
  ): Promise<T & { encryption: Encryption }> {
    if (!encrypted || !readEnvelope(message.content)) {
      return { ...message, encryption: { state: 'none', missing: encrypted } };
    }
    await this.#started;
    const { text, files, encryption } = await this.client.openMessage({
      ...message,
      nonce: message.nonce ?? null,
    });
    const attachments = files.flatMap((file) => {
      const stored = message.attachments?.find(({ id }) => id === file.id);
      return stored ? [this.#attachment(file, stored)] : [];
    });
    return { ...showOpened(message, { text, encryption }), attachments };
  }

  #attachment({ key, ...file }: StoredFile, stored: Attachment) {
    if (!key) {
      return { ...stored, filename: file.name, contentType: file.type, size: file.size };
    }
    // the same object each time, so a file isn't downloaded again when its message is
    const known = this.#files.get(file.id);
    if (known?.file.key === key && known.file.hash === file.hash) return known;
    const opened = new EncryptedFile({ ...file, key }, stored.url);
    this.#files.set(file.id, opened);
    return opened;
  }

  async encrypt(channelId: string, nonce: string, body: MessageBody, inGuild: boolean) {
    await this.#started;
    return this.client.sealMessage(channelId, nonce, body, inGuild);
  }

  async encryptFile(file: File) {
    const { key, hash, data } = sealFile(new Uint8Array(await file.arrayBuffer()));
    // the server only learns the size
    return { key, hash, file: new File([data], 'encrypted', { type: 'application/octet-stream' }) };
  }
}

export const e2ee = new E2eeState();
