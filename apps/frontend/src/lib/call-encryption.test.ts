import { beforeAll, describe, expect, test } from 'bun:test';

// the media server is the homeserver's, so nothing it announces may let sound through unencrypted

describe('the web worker', () => {
  type Frame = { data: ArrayBuffer; timestamp: number; getMetadata: () => object };
  type Handler = (event: { data: { kind: string; data: object } }) => void;
  const scope = globalThis as unknown as { onmessage: Handler | null; postMessage: unknown };
  let worker: Handler;

  const settle = () => Bun.sleep(20);
  const post = (kind: string, data: object) => {
    worker({ data: { kind, data } });
    return settle();
  };
  const text = 'the words that were said';
  const frame = (data: BufferSource = new TextEncoder().encode(text)): Frame => ({
    data: Uint8Array.from(new Uint8Array(data as ArrayBuffer)).buffer,
    timestamp: 1,
    getMetadata: () => ({ synchronizationSource: 1 }),
  });
  const isPlain = ({ data }: Frame) => new TextDecoder().decode(data).includes('words');

  /** One track going through the worker: gives it a frame and returns the ones that came out. */
  async function pipe(kind: 'encode' | 'decode', participantIdentity: string, trackId: string) {
    const input = new TransformStream<Frame, Frame>();
    const output = new TransformStream<Frame, Frame>();
    const out: Frame[] = [];
    void output.readable.pipeTo(new WritableStream({ write: (chunk) => void out.push(chunk) }));
    const streams = { readableStream: input.readable, writableStream: output.writable };
    await post(kind, { ...streams, participantIdentity, trackId });
    const writer = input.writable.getWriter();
    return async (sent = frame()) => {
      out.length = 0;
      void writer.write(sent).catch(() => {});
      await settle();
      return [...out];
    };
  }

  beforeAll(async () => {
    class RTCEncodedAudioFrame {}
    Object.assign(globalThis, { RTCEncodedAudioFrame, postMessage: () => {} });
    await import('./call-encryption.worker');
    worker = scope.onmessage!;
    scope.onmessage = null;

    const keyProviderOptions = { sharedKey: false, keyringSize: 16, ratchetWindowSize: 0 };
    await post('init', { keyProviderOptions, loglevel: 5 });
    const material = await crypto.subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, [
      'deriveBits',
      'deriveKey',
    ]);
    for (const participantIdentity of ['alice', 'bob']) {
      const key = { key: material, keyIndex: 0, updateCurrentKeyIndex: true };
      await post('setKey', { ...key, participantIdentity });
    }
    await post('self', { participantIdentity: 'alice' });
  });

  test('what we send stays encrypted, whatever is said about us or our tracks', async () => {
    // nobody said yet that we encrypt
    const send = await pipe('encode', 'alice', 'mic');
    const isEncrypted = async () => {
      const frames = await send();
      return frames.length === 1 && !frames.some(isPlain);
    };
    expect(await isEncrypted()).toBe(true);

    await post('enable', { enabled: false, participantIdentity: 'alice' });
    expect(await isEncrypted()).toBe(true);
    // a track of someone else with the id of ours, new or on a receiver that had another one
    await pipe('decode', 'mallory', 'mic');
    expect(await isEncrypted()).toBe(true);
    await post('updateCodec', {
      participantIdentity: 'mallory',
      trackId: 'x',
      previousTrackId: 'mic',
    });
    expect(await isEncrypted()).toBe(true);
    await post('removeTransform', { participantIdentity: 'mallory', trackId: 'mic' });
    expect(await isEncrypted()).toBe(true);
  });

  test('nothing is sent under another name, which may have a key the server knows', async () => {
    await post('self', { participantIdentity: 'bob' });
    expect(await (await pipe('encode', 'bob', 'mic-after-reconnecting'))()).toEqual([]);
    expect(await (await pipe('encode', 'alice', 'mic-again'))()).toHaveLength(1);
  });

  test('others are heard only if they encrypt, even if they are said not to', async () => {
    const send = await pipe('encode', 'alice', 'camera');
    await post('enable', { enabled: true, participantIdentity: 'bob' });
    const receive = await pipe('decode', 'bob', 'bob-mic');
    // both have the same key here
    const [sealed] = await send();
    expect((await receive(frame(sealed!.data))).map(isPlain)).toEqual([true]);

    await post('enable', { enabled: false, participantIdentity: 'bob' });
    expect(await receive()).toEqual([]);
    expect((await receive(frame(sealed!.data))).map(isPlain)).toEqual([true]);
  });
});
