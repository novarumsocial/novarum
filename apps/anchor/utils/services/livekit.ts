import type {
  AccessToken as AccessTokenType,
  RoomServiceClient as RoomServiceClientType,
  WebhookReceiver as WebhookReceiverType,
} from 'livekit-server-sdk';
import { getConfig } from '../config';
import { liveGaugeBy } from '../metrics';
import type { VoicePresence } from '../types';

// livekit-server-sdk pulls in ~19 MB of protocol/crypto code and is only used for voice, so it (and
// its clients) load on the first voice call instead of at boot. The voice-presence state below is
// plain data and stays eager, since the realtime snapshot reads it on every socket open.
let serviceClient: Promise<RoomServiceClientType> | undefined;
export const livekitServiceClient = () =>
  (serviceClient ??= import('livekit-server-sdk').then(({ RoomServiceClient }) => {
    const { livekit_url, livekit_key, livekit_secret } = getConfig().voice;
    return new RoomServiceClient(livekit_url, livekit_key, livekit_secret);
  }));

let webhookReceiver: Promise<WebhookReceiverType> | undefined;
export const livekitWebhookReceiver = () =>
  (webhookReceiver ??= import('livekit-server-sdk').then(({ WebhookReceiver }) => {
    const { livekit_key, livekit_secret } = getConfig().voice;
    return new WebhookReceiver(livekit_key, livekit_secret);
  }));

export const loadAccessToken = (): Promise<typeof AccessTokenType> =>
  import('livekit-server-sdk').then((m) => m.AccessToken);

const voicePresenceByUser = new Map<string, VoicePresence>();

function countVoice(key: 'userId' | 'channelId') {
  const states = [...voicePresenceByUser.values()];
  const count = (where: VoicePresence[]) => new Set(where.map((state) => state[key])).size;
  return {
    guild: count(states.filter((state) => state.guildId)),
    dm: count(states.filter((state) => !state.guildId)),
  };
}
liveGaugeBy('channel', 'anchor_voice_users', 'Users in a call hosted here', () =>
  countVoice('userId')
);
liveGaugeBy('channel', 'anchor_voice_calls', 'Channels hosted here with someone in a call', () =>
  countVoice('channelId')
);

// told about every channel whose callers changed: DM calls are logged (modules/dm/calls.ts) and
// rings stop once answered (modules/dm/ringing.ts)
const presenceListeners = new Set<(channelId: string) => void>();
const onPresenceChange = (channelId: string) => {
  for (const listener of presenceListeners) listener(channelId);
};
export const watchVoicePresence = (listener: (channelId: string) => void) => {
  presenceListeners.add(listener);
};

export function setVoicePresence(state: VoicePresence) {
  const previous = voicePresenceByUser.get(state.userId);
  voicePresenceByUser.set(state.userId, state);
  if (previous && previous.channelId !== state.channelId) onPresenceChange(previous.channelId);
  onPresenceChange(state.channelId);
}

export function getVoicePresence(userId: string) {
  return voicePresenceByUser.get(userId);
}

export function removeVoicePresence(userId: string) {
  const state = voicePresenceByUser.get(userId) ?? null;
  voicePresenceByUser.delete(userId);
  if (state) onPresenceChange(state.channelId);

  return state;
}

export function voicePresenceForGuilds(guildIds: string[]) {
  const allowedGuilds = new Set(guildIds);

  return [...voicePresenceByUser.values()].filter(
    (state) => state.guildId && allowedGuilds.has(state.guildId)
  );
}

export function voicePresenceForChannels(channelIds: string[]) {
  const allowedChannels = new Set(channelIds);

  return [...voicePresenceByUser.values()].filter((state) => allowedChannels.has(state.channelId));
}
