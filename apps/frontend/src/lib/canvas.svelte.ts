import * as Y from 'yjs';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import type { RealtimeEvent } from 'anchor';
import { fromBase64, toBase64 } from 'anchor/e2ee';
import { IdentityChangedError } from 'anchor/e2ee-client';
import { toast } from 'svelte-sonner';
import { e2ee } from './e2ee.svelte';

type CanvasEvent = Extract<RealtimeEvent, { type: `canvas.${string}` }>;
export type CanvasMessage =
  | { type: 'canvas.join' | 'canvas.leave'; channelId: string }
  | { type: 'canvas.update'; channelId: string; update: string; replaces?: number }
  | { type: 'canvas.awareness'; channelId: string; update: string; hello?: boolean };

// the canvases open right now, so the realtime socket can route events to them and rejoin after reconnecting
export const openCanvases = new Map<string, CanvasSession>();

// how many updates pile up before a snapshot takes their place
const maxUpdates = 200;

// false for one that isn't a Yjs update, which must not keep the rest of the canvas from opening
function apply(doc: Y.Doc, update: Uint8Array, origin?: unknown) {
  try {
    Y.applyUpdate(doc, update, origin);
    return true;
  } catch (error) {
    console.error('Broken canvas update', error);
    return false;
  }
}

// One open canvas: a Yjs document and everyone's cursors, kept in sync through the realtime socket.
// The homeserver only has a list of updates, which are encrypted unless the guild isn't. A snapshot is
// an update holding the whole document, which replaces the ones before it: to keep the list short, and
// to let people read what was written before they joined.
export class CanvasSession {
  doc = new Y.Doc();
  awareness = new Awareness(this.doc);
  synced = $state(false);
  writable = $state(false);
  // some of it was encrypted before we joined; whoever can read it sends a snapshot when they see us
  incomplete = $state(false);
  // What the server could have made up, left out until someone here says to include it: text from
  // before the canvas was encrypted (from nobody), or by someone who isn't in the channel.
  held = $state.raw<{ from: string | null; update: Uint8Array }[]>([]);
  private lastId = 0;
  private updates = 0;
  private lastSent: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private pending: Uint8Array[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly channelId: string,
    private encrypted: boolean,
    private send: (message: CanvasMessage) => void
  ) {
    // local edits are batched, because each one sent is signed
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      this.pending.push(update);
      this.flushTimer ??= setTimeout(() => this.flush(), 200);
    });
    this.awareness.on(
      'update',
      ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
        if (origin === 'local') this.sendAwareness([...added, ...updated, ...removed]);
      }
    );
    openCanvases.set(channelId, this);
    this.join();
  }

  join() {
    this.send({ type: 'canvas.join', channelId: this.channelId });
  }

  // encrypting takes a moment, so everything sent or received waits for what came before it
  private enqueue(task: () => Promise<void>) {
    this.queue = this.queue.then(task).catch((error) => console.error('Canvas failed', error));
  }

  handle(event: CanvasEvent) {
    this.enqueue(() => this.receive(event));
  }

  // both kinds start with a byte: whether an update is a snapshot, or a sender is missing something
  private async open(kind: 'canvas' | 'canvas.awareness', content: string) {
    if (!this.encrypted) {
      const data = fromBase64(content);
      return {
        handle: null,
        isMember: true,
        readers: [] as string[],
        flag: data[0] === 1,
        update: data.subarray(1),
      };
    }
    const opened = await e2ee.client.openTrusted(this.channelId, { kind, nonce: '' }, content);
    const isMember = await e2ee.client.isMember(this.channelId, opened.handle);
    return { ...opened, isMember, flag: opened.data[0] === 1, update: opened.data.subarray(1) };
  }

  // null when we can't use it, which makes the canvas incomplete
  private openUpdate(update: string) {
    return this.open('canvas', update).catch((error) => {
      if (error instanceof IdentityChangedError) toast.error(error.message, { id: error.handle });
      return null;
    });
  }

  private async seal(
    kind: 'canvas' | 'canvas.awareness',
    flag: boolean,
    update: Uint8Array,
    options?: { deniable: boolean }
  ) {
    const body = Uint8Array.from([flag ? 1 : 0, ...update]);
    if (!this.encrypted) return toBase64(body);
    const context = { kind, nonce: '' };
    return e2ee.client.seal(this.channelId, context, body, { live: true, ...options });
  }

  private async receive(event: CanvasEvent) {
    if (event.type === 'canvas.sync') {
      const { state, updates, writable } = event.data;
      const seenEncrypted = !state || updates.length > 0;
      const plain =
        this.encrypted && e2ee.client.allowsPlainCanvas(this.channelId, seenEncrypted)
          ? state
          : null;
      const opened = await Promise.all(updates.map(({ update }) => this.openUpdate(update)));
      const known = opened.filter((update) => update !== null);
      const stored = new Y.Doc();
      if (!this.encrypted && state) apply(stored, fromBase64(state));
      const broken = known.filter(({ isMember, update }) => isMember && !apply(stored, update));
      Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(stored), this);
      this.held = [
        ...(plain ? [{ from: null, update: fromBase64(plain) }] : []),
        ...known
          .filter(({ isMember }) => !isMember)
          .map(({ handle, update }) => ({ from: handle, update })),
      ];
      this.lastId = updates.at(-1)?.id ?? 0;
      this.updates = updates.length;
      this.incomplete = this.encrypted && known.length - broken.length < updates.length;
      this.writable = writable;
      this.synced = true;

      const now =
        this.encrypted && this.canSnapshot ? await e2ee.client.readers(this.channelId) : [];
      const outdated =
        updates.length > maxUpdates ||
        known.some(({ readers }) => now.some((reader) => !readers.includes(reader)));
      this.pending = [];
      if (outdated && this.canSnapshot) await this.snapshot();
      else {
        // whatever we typed while offline (or before this sync) and the server doesn't have yet
        const missing = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(stored));
        if (this.writable && missing.length > 2) await this.sendUpdate(missing);
      }
      this.sendAwareness([this.doc.clientID], true);
    }
    if (event.type === 'canvas.update') {
      const opened = await this.openUpdate(event.data.update);
      if (this.encrypted) e2ee.client.allowsPlainCanvas(this.channelId, true);
      this.lastId = event.data.id;
      this.updates += 1;
      if (opened && !opened.isMember) {
        this.held = [...this.held, { from: opened.handle, update: opened.update }];
        return;
      }
      if (!opened || !apply(this.doc, opened.update, this)) {
        // a broken one is only skipped when it isn't one we lack the key for
        this.incomplete = this.encrypted;
        return;
      }
      if (opened.flag) {
        this.incomplete = false;
        this.held = [];
      }
      // only whoever wrote the last one, so a full list isn't replaced by everyone at once
      const ours = event.data.update === this.lastSent;
      if (ours && this.updates > maxUpdates && this.canSnapshot) await this.snapshot();
    }
    if (event.type === 'canvas.awareness') {
      const {
        flag: incomplete,
        update,
        isMember,
      } = await this.open('canvas.awareness', event.data.update);
      if (!isMember) return;
      applyAwarenessUpdate(this.awareness, update, 'remote');
      if (!event.data.hello) return;
      // someone just opened the canvas; tell them we're here too
      this.sendAwareness([this.doc.clientID]);
      if (incomplete && this.canSnapshot) await this.snapshot();
    }
  }

  private get canSnapshot() {
    return this.writable && !this.incomplete && !this.held.length;
  }

  private flush() {
    this.flushTimer = null;
    if (!this.synced || !this.pending.length) return;
    const update = Y.mergeUpdates(this.pending);
    this.pending = [];
    this.enqueue(() =>
      this.sendUpdate(update).catch((error) => {
        this.pending.unshift(update);
        throw error;
      })
    );
  }

  private async sendUpdate(update: Uint8Array, replaces?: number) {
    const sealed = await this.seal('canvas', replaces !== undefined, update);
    this.lastSent = sealed;
    this.send({ type: 'canvas.update', channelId: this.channelId, update: sealed, replaces });
  }

  private async snapshot() {
    this.updates = 0;
    await this.sendUpdate(Y.encodeStateAsUpdate(this.doc), this.lastId);
  }

  /** Adds what was held back as ours from now on, or leaves it out for good. */
  settleHeld(include: boolean) {
    this.enqueue(async () => {
      for (const { update } of include ? this.held : []) {
        if (!apply(this.doc, update, this)) this.incomplete = true;
      }
      this.held = [];
      if (this.canSnapshot) await this.snapshot();
    });
  }

  /** Gives up on what nobody here can read, and keeps only what we have. */
  startOver() {
    this.incomplete = false;
    this.held = [];
    this.enqueue(() => this.snapshot());
  }

  private sendAwareness(clients: number[], hello?: boolean) {
    const update = encodeAwarenessUpdate(this.awareness, clients);
    this.enqueue(async () => {
      // cursors move all the time and nobody keeps them, so they aren't worth a signature
      const sealed = await this.seal('canvas.awareness', this.incomplete, update, {
        deniable: true,
      });
      this.send({ type: 'canvas.awareness', channelId: this.channelId, update: sealed, hello });
    });
  }

  destroy() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flush();
    removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
    openCanvases.delete(this.channelId);
    // after what is still being encrypted, unless the canvas was opened again meanwhile
    this.enqueue(async () => {
      if (!openCanvases.has(this.channelId)) {
        this.send({ type: 'canvas.leave', channelId: this.channelId });
      }
    });
    this.awareness.destroy();
    this.doc.destroy();
  }
}
