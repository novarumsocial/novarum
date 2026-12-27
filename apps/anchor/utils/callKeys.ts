// How the web and native clients share the keys of a call. Everyone encrypts with a key of their own,
// which they send to each of the others, encrypted for that person alone. The rest of the channel
// isn't involved: it can be a guild without encryption, with any number of members.
//
// The homeserver carries these messages and could keep them, along with what was said. So everyone
// picks a random challenge when they join, and only takes keys sent for it: one from an earlier
// call would let that call be played again as if it were happening now.
//
// The homeserver also says who joined, so it can add people to a call. They have to be in the
// channel, and are shown as whoever we encrypted for.
//
// Phones can only do AES-128 and nobody can encrypt for them alone, so while one is in the call
// everyone's keys are 16 bytes instead of 32.
import { z } from 'zod';
import { fromBase64, toBase64 } from './e2ee';
import { RefusedError, type E2eeClient } from './e2eeClient';
import { parseJson } from './parseJson';

export const callKeyTopic = 'novarum:call-key';
export const keyringSize = 16;

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

const messageSchema = z.union([
  z.object({ from: z.string(), hello: z.string() }),
  z.object({
    from: z.string(),
    sealed: z.string(),
    key: z
      .object({ id: z.string(), header: z.string(), signature: z.string(), share: z.string() })
      .optional(),
  }),
]);
type KeyMessage = Extract<z.infer<typeof messageSchema>, { sealed: string }>;

const keySchema = z.object({
  isPhone: z.boolean(),
  key: z
    .base64url()
    .transform(fromBase64)
    .refine((key) => key.length === 16 || key.length === 32),
  // goes up with each key they make, and says where in the keyring it goes
  count: z.int().nonnegative(),
  challenge: z.string(),
  // the challenge of whoever it is for
  to: z.string(),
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
  // the challenges of whoever has the key our messages to them take
  private introduced = new Set<string>();
  // who everyone says they are, which is who we encrypt for and who their key has to come from
  private handles = new Map<string, string>();
  // the last key of everyone who was here at some point
  private peers = new Map<
    string,
    { challenge: string; count: number; isPhone: boolean; size: number }
  >();

  constructor(
    private client: E2eeClient,
    private channelId: string,
    private isPhone: boolean,
    private call: Call
  ) {}

  /** Who can hear us as `identity`, and whose voice it is. The media server can say it is someone else. */
  handleOf(identity: string) {
    return this.handles.get(identity) ?? null;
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
    // throws if this device can't encrypt
    await this.client.meet(this.channelId, []);
    await this.renew();
    await this.hello();
  }

  /** Asks for the keys of everyone, or of someone who just joined. */
  hello(to?: string) {
    return this.send({ hello: this.challenge }, to);
  }

  private send(message: { hello: string } | Omit<KeyMessage, 'from'>, to?: string) {
    return this.call.send(JSON.stringify({ from: this.client.identity!.handle, ...message }), to);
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

  private async share(identities = [...this.challenges.keys()]) {
    if (!this.current || !identities.length) return;
    const { isPhone, challenge } = this;
    const { key, count } = this.current;
    const people = await this.client.meet(
      this.channelId,
      identities.map((identity) => this.handles.get(identity)!)
    );
    for (const identity of identities) {
      const person = people.get(this.handles.get(identity)!)!;
      const to = this.challenges.get(identity);
      // they left while we were looking them up
      if (!to) continue;
      if (person instanceof RefusedError) {
        // the others can still hear us
        this.call.onError(person);
        continue;
      }
      const body = JSON.stringify({ isPhone, key: toBase64(key), count, challenge, to });
      const context = { kind: 'call', nonce: this.self! };
      const introduce = !this.introduced.has(to);
      await this.send(
        this.client.sealFor(this.channelId, person, context, body, introduce),
        identity
      );
      this.introduced.add(to);
    }
  }

  async receive(identity: string, text: string) {
    // nobody else picks the key we encrypt with, whoever the media server says we are
    if (!this.self || identity === this.self || !this.call.isHere(identity)) return;
    const message = messageSchema.parse(parseJson(text));
    // the first one stays, or we could end up encrypting for someone else than we show
    const known = this.handles.get(identity) ?? message.from;
    if (known !== message.from) throw new Error(`${message.from} is not ${known}`);
    this.handles.set(identity, known);

    if ('sealed' in message) return this.receiveKey(identity, message);
    this.challenges.set(identity, message.hello);
    this.introduced.delete(message.hello);
    this.call.onChange();
    return this.share([identity]);
  }

  // checks who sent a key and that it is for this call. Null when it isn't
  private async openKey(identity: string, message: KeyMessage) {
    const { from } = message;
    // when someone leaves, everyone sends a new one at about the same time
    const person = (await this.client.meet(this.channelId, [from], 10_000)).get(from)!;
    if (person instanceof RefusedError) throw person;
    const context = { kind: 'call', nonce: identity };
    const data = this.client.openFrom(this.channelId, person, context, message);
    if (!data) {
      // the message with the key it takes got lost, so ask for it again
      await this.hello(identity);
      return null;
    }
    const sent = keySchema.parse(parseJson(data));
    // from another call, or sent before they heard of us, and then ours is on its way
    return sent.to === this.challenge ? sent : null;
  }

  private async receiveKey(identity: string, message: KeyMessage) {
    const sent = await this.openKey(identity, message);
    // they may have left while we were opening it
    if (!sent || !this.call.isHere(identity)) return;

    const { isPhone, key, count, challenge } = sent;
    const known = this.peers.get(identity);
    if (known?.challenge === challenge) {
      // arrived late, after a newer one
      if (count < known.count) return;
    } else if (known) {
      // they left and came back, so what they sent before that is old
      if (this.replacedChallenges.has(challenge)) return;
      this.replacedChallenges.add(known.challenge);
    }

    const hasOurs = this.challenges.get(identity) === challenge;
    this.peers.set(identity, { challenge, count, isPhone, size: key.length });
    this.challenges.set(identity, challenge);
    this.call.onChange();
    // on a phone, a 32 byte one is from before they knew about us, and its replacement is on its way
    if (!this.isPhone || key.length === 16) {
      await this.call.use(identity, key, count % keyringSize);
    }
    if (isPhone && this.current?.key.length === 32) await this.renew();
    else if (!hasOurs) await this.share([identity]);
  }
}
