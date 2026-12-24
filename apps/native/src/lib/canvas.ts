// Port of apps/frontend/src/lib/canvas.svelte.ts
// The Yjs document lives in the canvas WebView (canvas-editor/). This side encrypts what goes between it and the
// socket, and keeps track of the server's list of updates.
import type { RealtimeEvent } from 'anchor';
import { fromBase64, toBase64 } from 'anchor/e2ee';
import { IdentityChangedError } from 'anchor/e2ee-client';
import type { CanvasInbound } from '../../canvas-editor';
import { e2ee } from './e2ee';
import { toast } from './toast';

export type CanvasEvent = Extract<RealtimeEvent, { type: `canvas.${string}` }>;
export type CanvasMessage =
  | { type: 'canvas.join' | 'canvas.leave'; channelId: string }
  | { type: 'canvas.update'; channelId: string; update: string; replaces?: number }
  | { type: 'canvas.awareness'; channelId: string; update: string; hello?: boolean };
export type CanvasAccess = { writable: boolean; incomplete: boolean };

// the canvases open right now, so the realtime socket can route events to them and rejoin after reconnecting
export const openCanvases = new Map<string, CanvasSession>();

// how many updates pile up before a snapshot takes their place
const maxUpdates = 200;

export class CanvasSession {
  private access: CanvasAccess = { writable: false, incomplete: false };
  private lastId = 0;
  private updates = 0;
  private queue: Promise<unknown> = Promise.resolve();
  // Edits the editor made that aren't sent yet. Each one sent is signed, so the editor merges them first.
  private pending: string[] = [];
  // set until the editor has answered, so it merges one batch at a time
  private merging: ReturnType<typeof setTimeout> | null = null;
  // our presence set to null, ready to send when the canvas closes
  private goodbye: string | null = null;

  constructor(
    readonly channelId: string,
    private send: (message: CanvasMessage) => void,
    private toEditor: (message: CanvasInbound) => void,
    private onAccess: (access: CanvasAccess) => void
  ) {}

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
    const opened = await e2ee().client.openTrusted(this.channelId, { kind, nonce: '' }, content);
    return {
      ...opened,
      flag: opened.data[0] === 1,
      update: toBase64(opened.data.subarray(1)),
    };
  }

  // null when we can't use it, which makes the canvas incomplete
  private openUpdate(update: string) {
    return this.open('canvas', update).catch((error) => {
      if (error instanceof IdentityChangedError) toast(error.message, { tone: 'error' });
      return null;
    });
  }

  private seal(
    kind: 'canvas' | 'canvas.awareness',
    flag: boolean,
    update: string,
    options?: { deniable: boolean }
  ) {
    const body = Uint8Array.from([flag ? 1 : 0, ...fromBase64(update)]);
    const context = { kind, nonce: '' };
    return e2ee().client.seal(this.channelId, context, body, { live: true, ...options });
  }

  private setAccess(change: Partial<CanvasAccess>) {
    this.access = { ...this.access, ...change };
    this.toEditor({ type: 'editable', editable: this.canSnapshot });
    this.onAccess(this.access);
  }

  private async receive(event: CanvasEvent) {
    if (event.type === 'canvas.sync') {
      const { state, updates, writable } = event.data;
      const isEncrypted = !state || updates.length > 0;
      const plain = e2ee().client.allowsPlainCanvas(this.channelId, isEncrypted) ? state : null;
      const opened = await Promise.all(updates.map(({ update }) => this.openUpdate(update)));
      const known = opened.filter((update) => update !== null);
      this.lastId = updates.at(-1)?.id ?? 0;
      this.updates = updates.length;
      const stored = [...(plain ? [plain] : []), ...known.map(({ update }) => update)];
      this.toEditor({ type: 'sync', updates: stored, writable });
      this.setAccess({ writable, incomplete: known.length < updates.length });

      const now = this.canSnapshot ? await e2ee().client.readers(this.channelId) : [];
      const outdated =
        !!plain ||
        updates.length > maxUpdates ||
        known.some(({ readers }) => now.some((reader) => !readers.includes(reader)));
      if (outdated) this.snapshot();
    }
    if (event.type === 'canvas.update') {
      const opened = await this.openUpdate(event.data.update);
      e2ee().client.allowsPlainCanvas(this.channelId, true);
      this.lastId = event.data.id;
      this.updates += 1;
      if (!opened) return this.setAccess({ incomplete: true });

      this.toEditor({ type: 'update', update: opened.update });
      if (opened.flag && this.access.incomplete) this.setAccess({ incomplete: false });
      // only whoever wrote the last one, so a full list isn't replaced by everyone at once
      const ours = opened.handle === e2ee().client.identity?.handle;
      if (ours && this.updates > maxUpdates) this.snapshot();
    }
    if (event.type === 'canvas.awareness') {
      const { flag: incomplete, update } = await this.open('canvas.awareness', event.data.update);
      this.toEditor({ type: 'awareness', update, hello: event.data.hello });
      if (event.data.hello && incomplete) this.snapshot();
    }
  }

  private get canSnapshot() {
    return this.access.writable && !this.access.incomplete;
  }

  // the editor answers with the whole document, which by then holds everything up to `lastId`
  private snapshot() {
    if (!this.canSnapshot) return;
    this.updates = 0;
    this.toEditor({ type: 'snapshot', replaces: this.lastId });
  }

  /** Gives up on what nobody here can read, and keeps only what we have. */
  startOver() {
    this.setAccess({ incomplete: false });
    this.snapshot();
  }

  /** An edit made here. */
  edited(update: string) {
    this.pending.push(update);
    this.merge();
  }

  private merge() {
    this.merging ??= setTimeout(() => this.toEditor({ type: 'merge', updates: this.pending }), 200);
  }

  /** The editor merged the first `count` pending edits. */
  merged(update: string, count: number) {
    this.pending.splice(0, count);
    this.merging = null;
    if (this.pending.length) this.merge();
    this.enqueue(() =>
      this.sendUpdate(update).catch((error) => {
        // goes out with the next edit
        this.pending.push(update);
        throw error;
      })
    );
  }

  /** The whole document, taking the place of every update up to `replaces`. */
  snapshotted(update: string, replaces: number) {
    this.enqueue(() => this.sendUpdate(update, replaces));
  }

  private async sendUpdate(update: string, replaces?: number) {
    const sealed = await this.seal('canvas', replaces !== undefined, update);
    this.send({ type: 'canvas.update', channelId: this.channelId, update: sealed, replaces });
  }

  presence(update: string, goodbye: string | null, hello?: boolean) {
    this.goodbye = goodbye;
    this.enqueue(async () => {
      // cursors move all the time and nobody keeps them, so they aren't worth a signature
      const { incomplete } = this.access;
      const sealed = await this.seal('canvas.awareness', incomplete, update, { deniable: true });
      this.send({ type: 'canvas.awareness', channelId: this.channelId, update: sealed, hello });
    });
  }

  /** The editor is already gone, so what it hadn't merged yet goes out as it is. */
  close() {
    if (this.merging) clearTimeout(this.merging);
    this.toEditor = () => {};
    for (const update of this.pending) this.enqueue(() => this.sendUpdate(update));
    if (this.goodbye) this.presence(this.goodbye, null);
    if (openCanvases.get(this.channelId) === this) openCanvases.delete(this.channelId);
    // unless the canvas was opened again meanwhile
    this.enqueue(async () => {
      if (!openCanvases.has(this.channelId)) {
        this.send({ type: 'canvas.leave', channelId: this.channelId });
      }
    });
  }
}
