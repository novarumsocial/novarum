// How the web and native clients share the keys of a call. Everyone encrypts with a key of their own,
// which they send the others inside the channel's encryption.
//
// The homeserver carries these messages and could keep them, along with what was said. So everyone
// picks a random challenge when they join, and only takes keys signed for it: one from an earlier
// call would let that call be played again as if it were happening now.
//
// Phones can only do AES-128 and nobody can encrypt for them alone, so while one is in the call
// everyone's keys are 16 bytes instead of 32.
import { z } from 'zod';
import { fromBase64, readEnvelope, toBase64 } from './e2ee';
import type { E2eeClient } from './e2eeClient';
import { parseJson } from './parseJson';

export const callKeyTopic = 'novarum:call-key';
export const keyringSize = 16;

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

const helloSchema = z.object({ hello: z.string() });
const keySchema = z.object({
  isPhone: z.boolean(),
  key: z
    .base64url()
    .transform(fromBase64)
    .refine((key) => key.length === 16 || key.length === 32),
  // goes up with each key they make, and says where in the keyring it goes
  count: z.int().nonnegative(),
  challenge: z.string(),
  // the challenges of whoever it is for
  to: z.array(z.string()),
});

/** What the call itself does. People go by the identity the media server gives them. */
type Call = {
  send(message: string, to?: string): Promise<unknown>;
  isHere(identity: string): boolean;
  use(identity: string, key: Uint8Array<ArrayBuffer>, index: number): Promise<unknown>;
  onChange(): void;
  onError(error: unknown): void;
};

export class CallKeys {
  /** Who we are in the call, which doesn't change. */
  self: string | null = null;
  private challenge = toBase64(random(16));
  private current: { key: Uint8Array<ArrayBuffer>; count: number } | null = null;
  private count = 0;
  // the size of the key we encrypt with, which stays the old one until the others have the next
  private size = 0;
  private renewing: Promise<void> = Promise.resolve();
  private closed = false;
  // the challenges of everyone who is here
  private challenges = new Map<string, string>();
  private replacedChallenges = new Set<string>();
  // the last key of everyone who was here at some point
  private peers = new Map<
    string,
    { handle: string; challenge: string; count: number; isPhone: boolean; size: number }
  >();

  constructor(
    private client: E2eeClient,
    private channelId: string,
    private isPhone: boolean,
    private call: Call
  ) {}

  /** Who signed the key `identity` is heard with. The media server can say it is someone else. */
  signer(identity: string) {
    return this.peers.get(identity)?.handle ?? null;
  }

  /** Who else is on a phone. */
  get phones() {
    return [...this.challenges.keys()].filter((identity) => this.peers.get(identity)?.isPhone);
  }

  /** Whether anyone's key is only good for AES-128. */
  get isWeak() {
    const others = [...this.challenges.keys()].map((identity) => this.peers.get(identity)?.size);
    return [this.size, ...others].includes(16);
  }

  async join(self: string) {
    this.self = self;
    // throws if someone's identity changed, like writing in the channel does
    await this.client.readers(this.channelId);
    await this.renew();
    await this.hello();
  }

  /** Asks for the keys of everyone, or of someone who just joined. */
  hello(to?: string) {
    return this.call.send(JSON.stringify({ hello: this.challenge }), to);
  }

  /** Someone left, so they shouldn't be able to keep listening. */
  left(identity: string) {
    this.challenges.delete(identity);
    this.call.onChange();
    return this.renew();
  }

  close() {
    this.closed = true;
  }

  // one at a time, so the last one made is the one we end up using
  private renew() {
    this.renewing = this.renewing.then(async () => {
      const key = random(this.isPhone || this.phones.length ? 16 : 32);
      this.current = { key, count: this.count++ };
      // Tries until the others have it: the old one may be weaker than it has to be, or known to
      // someone who left.
      for (let wait = 1000; !this.closed; wait = Math.min(wait * 2, 30_000)) {
        try {
          await this.share();
          await this.call.use(this.self!, key, this.current.count % keyringSize);
          this.size = key.length;
          return this.call.onChange();
        } catch (error) {
          if (wait === 1000) this.call.onError(error);
          await new Promise((resolve) => setTimeout(resolve, wait));
        }
      }
    });
    return this.renewing;
  }

  private async share(identity?: string) {
    const to = identity ? [this.challenges.get(identity)!] : [...this.challenges.values()];
    if (!this.current || !to.length) return;
    const { isPhone, challenge } = this;
    const { key, count } = this.current;
    const body = JSON.stringify({ isPhone, key: toBase64(key), count, challenge, to });
    const context = { kind: 'call', nonce: this.self! };
    await this.call.send(await this.client.seal(this.channelId, context, body), identity);
  }

  async receive(identity: string, message: string) {
    // nobody else picks the key we encrypt with, whoever the media server says we are
    if (!this.self || identity === this.self || !this.call.isHere(identity)) return;
    if (readEnvelope(message)) return this.receiveKey(identity, message);
    this.challenges.set(identity, helloSchema.parse(parseJson(message)).hello);
    return this.share(identity);
  }

  // checks who signed a key and that it is for this call. Null when it isn't
  private async openKey(identity: string, message: string) {
    const context = { kind: 'call', nonce: identity };
    const { data, handle } = await this.client.openTrusted(this.channelId, context, message, {
      now: true,
    });
    const sent = keySchema.parse(parseJson(new TextDecoder().decode(data)));
    // from another call, or sent before they heard of us, and then ours is on its way
    if (!sent.to.includes(this.challenge)) return null;
    if (!(await this.client.isMember(this.channelId, handle))) {
      throw new Error(`${handle} is in the call but not in the channel`);
    }
    return { ...sent, handle };
  }

  private async receiveKey(identity: string, message: string) {
    const sent = await this.openKey(identity, message);
    // they may have left while we were opening it
    if (!sent || !this.call.isHere(identity)) return;

    const { handle, isPhone, key, count, challenge } = sent;
    const known = this.peers.get(identity);
    // we may still have a key of whoever it was before, which would be heard as this one
    if (known && known.handle !== handle) throw new Error(`${handle} is not ${known.handle}`);
    if (known?.challenge === challenge) {
      // arrived late, after a newer one
      if (count < known.count) return;
    } else if (known) {
      // they left and came back, so what they sent before that is old
      if (this.replacedChallenges.has(challenge)) return;
      this.replacedChallenges.add(known.challenge);
    }

    const hasOurs = this.challenges.get(identity) === challenge;
    this.peers.set(identity, { handle, challenge, count, isPhone, size: key.length });
    this.challenges.set(identity, challenge);
    this.call.onChange();
    // on a phone, a 32 byte one is from before they knew about us, and its replacement is on its way
    if (!this.isPhone || key.length === 16) {
      await this.call.use(identity, key, count % keyringSize);
    }
    if (isPhone && this.current?.key.length === 32) await this.renew();
    else if (!hasOurs) await this.share(identity);
  }
}
