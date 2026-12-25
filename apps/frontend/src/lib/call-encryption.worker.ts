// LiveKit only knows one key size for a whole call, and always derives with SHA-256. Ours depend on the
// key: AES-256 with SHA-512, or the AES-128 from PBKDF2 that phones are limited to.
import 'livekit-client/e2ee-worker';

const deriveKey = crypto.subtle.deriveKey.bind(crypto.subtle);
crypto.subtle.deriveKey = (kdf, material, _size, extractable, usages) =>
  material.algorithm.name === 'HKDF'
    ? deriveKey(
        { ...(kdf as HkdfParams), hash: 'SHA-512' },
        material,
        { name: 'AES-GCM', length: 256 },
        extractable,
        usages
      )
    : deriveKey(kdf, material, { name: 'AES-GCM', length: 128 }, extractable, usages);

// LiveKit takes the media server's word for who encrypts, and finds tracks by ids that server can pick.
// So nothing turns encryption off here, and nothing meant for someone else touches a track we send.
// It also says who we are, and could say we are someone whose key it knows. We tell the worker that
// ourselves, once, and it sends nothing for anyone else.
type Message = { kind: string; data: Record<string, unknown> };
const sentTracks = new Map<unknown, unknown>();
let ourselves: unknown;

function isAllowed({ kind, data }: Message) {
  if (kind === 'enable') return data.enabled;
  if (kind === 'encode') {
    if (!ourselves || data.participantIdentity !== ourselves) return false;
    sentTracks.set(data.trackId, ourselves);
  }
  return [data.trackId, data.previousTrackId].every(
    (id) => !sentTracks.has(id) || sentTracks.get(id) === data.participantIdentity
  );
}

const scope = self as unknown as {
  onmessage: (event: { data: Message }) => void;
  onrtctransform?: (event: { transformer: { options: { kind: string } } }) => void;
};
const { onmessage, onrtctransform } = scope;

function guard(message: Message, run: () => void) {
  if (!isAllowed(message)) return;
  if (message.kind === 'encode') {
    const { participantIdentity } = message.data;
    onmessage({ data: { kind: 'enable', data: { enabled: true, participantIdentity } } });
  }
  run();
}

scope.onmessage = (event) => {
  if (event.data.kind === 'self') ourselves ??= event.data.data.participantIdentity;
  else guard(event.data, () => onmessage(event));
};
if (onrtctransform) {
  scope.onrtctransform = (event) => {
    const { options } = event.transformer;
    guard({ kind: options.kind, data: options }, () => onrtctransform(event));
  };
}
