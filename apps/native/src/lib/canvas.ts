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
// What the server could have made up, left out until someone here says to include it: text from
// before the canvas was encrypted (from nobody), or by someone who isn't in the channel.
type Held = { from: string | null; update: string };
export type CanvasAccess = { writable: boolean; incomplete: boolean; held: Held[] };

// the canvases open right now, so the realtime socket can route events to them and rejoin after reconnecting
export const openCanvases = new Map<string, CanvasSession>();

// how many updates pile up before a snapshot takes their place
const maxUpdates = 200;

export class CanvasSession {
  private access: CanvasAccess = { writable: false, incomplete: false, held: [] };
  private lastId = 0;
  private updates = 0;
  private lastSent: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  // Edits the editor made that aren't sent yet. Each one sent is signed, so the editor merges them first.
  private pending: string[] = [];
  // set until the editor has answered, so it merges one batch at a time
  private merging: ReturnType<typeof setTimeout> | null = null;
  // our presence set to null, ready to send when the canvas closes
  private goodbye: string | null = null;

  constructor(
    readonly channelId: string,
    private encrypted: boolean,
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
    if (!this.encrypted) {
      const data = fromBase64(content);
      const update = toBase64(data.subarray(1));
      return { handle: null, isMember: true, readers: [] as string[], flag: data[0] === 1, update };
    }
    const opened = await e2ee().client.openTrusted(this.channelId, { kind, nonce: '' }, content);
    return {
      ...opened,
      isMember: await e2ee().client.isMember(this.channelId, opened.handle),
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

  private async seal(
    kind: 'canvas' | 'canvas.awareness',
    flag: boolean,
    update: string,
    options?: { deniable: boolean }
  ) {
    const body = Uint8Array.from([flag ? 1 : 0, ...fromBase64(update)]);
    if (!this.encrypted) return toBase64(body);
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
      const seenEncrypted = !state || updates.length > 0;
      const plain =
        this.encrypted && e2ee().client.allowsPlainCanvas(this.channelId, seenEncrypted)
          ? state
          : null;
      const opened = await Promise.all(updates.map(({ update }) => this.openUpdate(update)));
      const known = opened.filter((update) => update !== null);
      this.lastId = updates.at(-1)?.id ?? 0;
      this.updates = updates.length;
      const stored = known.filter(({ isMember }) => isMember).map(({ update }) => update);
      if (!this.encrypted && state) stored.unshift(state);
      this.toEditor({ type: 'sync', updates: stored, writable });
      const held = [
        ...(plain ? [{ from: null, update: plain }] : []),
        ...known
          .filter(({ isMember }) => !isMember)
          .map(({ handle, update }) => ({ from: handle, update })),
      ];
      const incomplete = this.encrypted && known.length < updates.length;
      this.setAccess({ writable, incomplete, held });

      const now =
        this.encrypted && this.canSnapshot ? await e2ee().client.readers(this.channelId) : [];
      const outdated =
        updates.length > maxUpdates ||
        known.some(({ readers }) => now.some((reader) => !readers.includes(reader)));
      if (outdated) this.snapshot();
    }
    if (event.type === 'canvas.update') {
      const opened = await this.openUpdate(event.data.update);
      if (this.encrypted) e2ee().client.allowsPlainCanvas(this.channelId, true);
      this.lastId = event.data.id;
      this.updates += 1;
      if (!opened) return this.broken();

      const { handle, update, flag: whole } = opened;
      if (!opened.isMember) {
        return this.setAccess({ held: [...this.access.held, { from: handle, update }] });
      }
      this.toEditor({ type: 'update', update, whole });
      if (whole) this.setAccess({ incomplete: false, held: [] });
      // only whoever wrote the last one, so a full list isn't replaced by everyone at once
      const ours = event.data.update === this.lastSent;
      if (ours && this.updates > maxUpdates) this.snapshot();
    }
    if (event.type === 'canvas.awareness') {
      const {
        flag: incomplete,
        update,
        isMember,
      } = await this.open('canvas.awareness', event.data.update);
      if (!isMember) return;
      this.toEditor({ type: 'awareness', update, hello: event.data.hello });
      if (event.data.hello && incomplete) this.snapshot();
    }
  }

  private get canSnapshot() {
    const { writable, incomplete, held } = this.access;
    return writable && !incomplete && !held.length;
  }

  // the editor answers with the whole document, which by then holds everything up to `lastId`
  private snapshot(startOver = false) {
    if (!this.canSnapshot) return;
    this.updates = 0;
    // without encryption nobody can read what we can't, so there is nothing to wait for
    const force = startOver || !this.encrypted;
    this.toEditor({ type: 'snapshot', replaces: this.lastId, startOver: force });
  }

  /** We, or the editor, were given something that can't be used. */
  broken() {
    this.setAccess({ incomplete: this.encrypted });
  }

  /** Adds what was held back as ours from now on, or leaves it out for good. */
  settleHeld(include: boolean) {
    for (const { update } of include ? this.access.held : []) {
      this.toEditor({ type: 'update', update });
    }
    this.setAccess({ held: [] });
    this.snapshot();
  }

  /** Gives up on what nobody here can read, and keeps only what we have. */
  startOver() {
    this.setAccess({ incomplete: false, held: [] });
    this.snapshot(true);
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
    this.lastSent = sealed;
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
