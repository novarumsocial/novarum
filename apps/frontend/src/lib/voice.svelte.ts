import {
  BaseKeyProvider,
  ConnectionState,
  createLocalAudioTrack,
  isE2EESupported,
  Participant,
  Room,
  RoomEvent,
  Track,
  TrackEvent,
} from 'livekit-client';
import {
  LocalAudioTrack,
  type RemoteTrack,
  type RemoteTrackPublication,
  type TrackPublication,
} from 'livekit-client';
import { anchor } from './anchor.svelte';
import { realtime } from './realtime.svelte';
import { e2ee } from './e2ee.svelte';
import { userHandle } from 'anchor/e2ee';
import { IdentityChangedError } from 'anchor/e2ee-client';
import { toast } from 'svelte-sonner';
import E2eeWorker from './call-encryption.worker?worker';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { Sound } from 'svelte-sound';
import { z } from 'zod';

// sounds
import JoinEffect from './sounds/join.opus?url';
import Leave from './sounds/leave.opus?url';
import Mute from './sounds/mute.opus?url';
import Unmute from './sounds/mute-reverse.opus?url';
import Deafen from './sounds/deafen.opus?url';
import Undeafen from './sounds/deafen-reverse.opus?url';
import Camera from './sounds/camera.opus?url';
import CameraOff from './sounds/camera-off.opus?url';
import Screen from './sounds/screen.opus?url';
import ScreenOff from './sounds/screen-off.opus?url';

// guille: no freedesktop? :(

import {
  settings,
  type NoiseSuppressionModel,
  type ScreenShareFrameRate,
  type ScreenShareResolution,
} from './settings.svelte';
import { RnnoiseProcessor } from './rnnoise-processor';
import { DeepFilterProcessor, deepFilterLevel, setDeepFilterLevel } from './deepfilter-processor';

const livekitConnectionTimeoutMs = 15_000;
// every audio track in a call (mic and screen share audio) is sent as 160kbps opus
const audioBitrate = 160_000;

const handleMetadataSchema = z.object({ username: z.string(), homeserver: z.string() });
const safeJson = (text?: string) => {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return null;
  }
};

const participantAudioKey = 'novarum:participant-audio';
const selfAudioKey = 'novarum:self-audio';
const participantAudioSchema = z.object({
  volume: z.number(),
  muted: z.boolean(),
  screenVolume: z.number(),
});
type ParticipantAudio = z.infer<typeof participantAudioSchema>;
const selfAudioSchema = z.object({
  muted: z.boolean(),
  deafened: z.boolean(),
  mutedBeforeDeafen: z.boolean(),
});

function loadStored<T>(key: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return undefined;
  }
}

const storedSelfAudio = loadStored(selfAudioKey, selfAudioSchema);
const noiseProcessor = () =>
  settings.value.noiseSuppressionModel === 'rnnoise'
    ? new RnnoiseProcessor()
    : new DeepFilterProcessor();
const microphoneCaptureOptions = () => ({
  echoCancellation: settings.value.voiceEchoCancellation,
  autoGainControl: settings.value.voiceAutoGainControl,
  noiseSuppression: false,
  channelCount: 1,
  sampleRate: 48000,
  deviceId: settings.value.voiceInputDeviceId,
});

// screen shares go out as h264: it has a hardware encoder almost everywhere, while vp9 is
// software only in chromium and can't keep up with 1080p30+, so frames queue up and get dropped
const screenShareCodec = 'h264';
// h264 bitrates for each screen share quality; low frame rates still get plenty so text stays sharp
const screenShareBitrates: Record<ScreenShareResolution, Record<ScreenShareFrameRate, number>> = {
  '720': { 15: 2_000_000, 30: 3_000_000, 60: 5_000_000 },
  '1080': { 15: 3_500_000, 30: 6_000_000, 60: 9_000_000 },
  '1440': { 15: 6_000_000, 30: 9_000_000, 60: 14_000_000 },
  source: { 15: 7_000_000, 30: 12_000_000, 60: 18_000_000 },
};
const screenShareQuality = () => {
  const { screenShareResolution: resolution, screenShareFrameRate: frameRate } = settings.value;
  // livekit leaves a 0x0 resolution uncapped
  const height = resolution === 'source' ? 0 : Number(resolution);
  // at 15fps sharp text matters most; from 30fps up the user asked for smooth motion, and
  // chromium's screencast mode would drop frames rather than soften the picture to keep it
  const motion = frameRate >= 30;
  return {
    resolution: { width: Math.round((height * 16) / 9), height, frameRate },
    encoding: { maxBitrate: screenShareBitrates[resolution][frameRate], maxFramerate: frameRate },
    contentHint: motion ? ('motion' as const) : ('detail' as const),
    degradationPreference: motion ? ('balanced' as const) : ('maintain-resolution' as const),
  };
};

// another publication of the same source means a track is being swapped for a new one (the
// desktop app republishes its screen share to change quality), so viewers keep watching quietly
const replacesPublication = (publication: TrackPublication, participant: Participant) =>
  [...participant.trackPublications.values()].some(
    (other) => other !== publication && other.source === publication.source
  );

// the fixed device label @vencord/venmic gives the virtual mic it patches system
// audio into on linux - baked into the native addon, not something we control.
export const VENMIC_DEVICE_LABEL = 'vencord-screen-share';

const joinSound = new Sound(JoinEffect);
const leaveSound = new Sound(Leave);
const muteSound = new Sound(Mute);
const deafenSound = new Sound(Deafen);
const unmuteSound = new Sound(Unmute);
const undeafenSound = new Sound(Undeafen);
const cameraSound = new Sound(Camera);
const cameraOffSound = new Sound(CameraOff);
const screenSound = new Sound(Screen);
const screenOffSound = new Sound(ScreenOff);

// Everyone in a call encrypts with a key of their own, which they send the others inside the
// channel's encryption, after a byte that says if they are on a phone and one with the key's index.
// Phones can only do AES-128 and nobody can encrypt for them alone, so while one is in the call
// everyone's keys are 16 bytes instead of 32. The worker picks the cipher by how a key is imported.
const callKeyTopic = 'novarum:call-key';
const keyringSize = 16;

class CallKeys extends BaseKeyProvider {
  /** Who is on a phone, by identity. */
  readonly phones = new SvelteSet<string>();
  private index = 0;
  private current: Uint8Array | null = null;
  private renewing: Promise<void> = Promise.resolve();

  constructor(private channelId: string) {
    super({ sharedKey: false, keyringSize, ratchetWindowSize: 0 });
  }

  private async use(identity: string, key: Uint8Array<ArrayBuffer>, index: number) {
    const kdf = key.length === 32 ? 'HKDF' : 'PBKDF2';
    const usages: KeyUsage[] = ['deriveBits', 'deriveKey'];
    const material = await crypto.subtle.importKey('raw', key, kdf, false, usages);
    this.onSetEncryptionKey(material, identity, index);
  }

  /**
   * Makes a new key of ours: when we join, when someone leaves so they can't keep listening, and
   * when a phone joins. One at a time, so the last one made is the one we end up using.
   */
  renew(room: Room) {
    this.renewing = this.renewing
      .catch(() => undefined)
      .then(async () => {
        const key = crypto.getRandomValues(new Uint8Array(this.phones.size ? 16 : 32));
        const index = this.index++ % keyringSize;
        await this.send(room, Uint8Array.from([0, index, ...key]));
        await this.use(room.localParticipant.identity, key, index);
      });
    return this.renewing;
  }

  async send(room: Room, body = this.current, to?: string) {
    if (!body) return;
    this.current = body;
    const context = { kind: 'call', nonce: room.localParticipant.identity };
    const sealed = await e2ee.client.seal(this.channelId, context, body);
    const destinationIdentities = to ? [to] : undefined;
    await room.localParticipant.sendText(sealed, { topic: callKeyTopic, destinationIdentities });
  }

  async receive(room: Room, identity: string, handle: string | null, sealed: string) {
    const context = { kind: 'call', nonce: identity };
    const opened = await e2ee.client.openTrusted(this.channelId, context, sealed, {
      now: true,
    });
    if (opened.handle !== handle) throw new Error(`${opened.handle} is not ${handle}`);
    const [phone, index, ...key] = opened.data;
    await this.use(identity, Uint8Array.from(key), index!);
    // they may have left while we were opening it
    if (!phone || this.phones.has(identity) || !room.remoteParticipants.has(identity)) return;
    this.phones.add(identity);
    if (this.phones.size === 1) await this.renew(room);
  }
}

function showIdentityChange(error: unknown) {
  if (error instanceof IdentityChangedError) toast.error(error.message, { id: error.handle });
}

// LiveKit marks the receivers it decrypts, and leaves out tracks the media server describes badly
const isDecrypted = ({ receiver }: { receiver?: RTCRtpReceiver }) =>
  !receiver || 'lk_e2ee' in receiver;

// a key can get here before we hear that whoever sent it joined
const joined = (room: Room, identity: string) =>
  new Promise<void>((resolve) => {
    if (room.remoteParticipants.has(identity)) return resolve();
    const check = (participant: Participant) => {
      if (participant.identity !== identity) return;
      room.off(RoomEvent.ParticipantConnected, check);
      resolve();
    };
    room.on(RoomEvent.ParticipantConnected, check);
  });

export class Voice {
  room = $state<Room | null>(null);
  private callKeys = $state.raw<CallKeys | null>(null);
  channelId = $state<string | null>(null);
  connectionState = $state<ConnectionState>(ConnectionState.Disconnected);
  private connectionAttempt = 0;

  selfMuted = $state<boolean>(storedSelfAudio?.muted ?? false);
  mutedBeforeDeafen = $state<boolean>(storedSelfAudio?.mutedBeforeDeafen ?? false);
  selfDeafened = $state<boolean>(storedSelfAudio?.deafened ?? false);
  selfCamera = $state<boolean>(false);
  selfScreenShare = $state<boolean>(false);
  audioPlaybackBlocked = $state<boolean>(false);
  linuxSystemAudioAvailable = $state<boolean>(false);

  voiceStates = new SvelteMap<string, VoiceState>();
  // remote screen shares are only subscribed to once the user chooses to watch them
  watchedStreams = new SvelteSet<string>();
  private participantAudio = new SvelteMap<string, ParticipantAudio>(
    Object.entries(
      loadStored(participantAudioKey, z.record(z.string(), participantAudioSchema)) ?? {}
    )
  );
  private remoteAudioElements = new Map<RemoteTrack, HTMLMediaElement>();
  private endedTrackListeners = new WeakSet<VoiceVideoTrack>();

  connected = $derived(this.connectionState === ConnectionState.Connected);
  connecting = $derived(this.connectionState === ConnectionState.Connecting);

  noiseCancellationEnabled = $state<boolean>(settings.value.noiseCancellation);
  audioLoopbackTesting = $state(false);
  audioLoopbackStream = $state<MediaStream | null>(null);
  private noiseProcessorTrack: LocalAudioTrack | null = null;
  private noiseCancellationOperation: Promise<void> = Promise.resolve();
  private captureSettingsOperation: Promise<void> = Promise.resolve();
  private audioLoopbackTrack: LocalAudioTrack | null = null;
  private audioLoopbackElement: HTMLMediaElement | null = null;
  private audioLoopbackContext: AudioContext | null = null;
  private audioLoopbackDeafenedBefore = false;
  private audioLoopbackOperation: Promise<void> = Promise.resolve();

  private screenShareAudioTrack: MediaStreamTrack | null = null;
  private screenShareAudioStream: MediaStream | null = null;

  constructor() {
    void this.detectLinuxSystemAudio();
  }

  private async detectLinuxSystemAudio() {
    try {
      this.linuxSystemAudioAvailable = (await window.electron?.venmic.isAvailable()) ?? false;
    } catch {
      this.linuxSystemAudioAvailable = false;
    }
  }

  /** Who makes this call use AES-128 instead of AES-256, by being on a phone. */
  get phones() {
    return this.room ? [...(this.callKeys?.phones ?? [])] : [];
  }

  get participantCount() {
    return this.voiceStates.size;
  }

  /** Federated users join with their id on the call's host, so match them by handle instead. */
  participantHandle(identity: string) {
    const metadata = this.room?.getParticipantByIdentity(identity)?.metadata;
    const parsed = handleMetadataSchema.safeParse(safeJson(metadata));
    return parsed.success ? parsed.data : null;
  }

  get localIdentity(): string | null {
    return this.room?.localParticipant.identity ?? null;
  }

  async join(channelId: string) {
    if (this.channelId === channelId && (this.connected || this.connecting)) return;

    if (this.room) {
      if (this.channelId === channelId) return;
      await this.leave();
      leaveSound.play();
    }

    await this.setAudioLoopbackTesting(false);
    joinSound.play();
    const connectionAttempt = ++this.connectionAttempt;
    this.channelId = channelId;
    this.connectionState = ConnectionState.Connecting;

    const { data, error } = await anchor.client.channel({ id: channelId }).call.token.get();
    if (this.connectionAttempt !== connectionAttempt) return;

    if (error) {
      this.connectionState = ConnectionState.Disconnected;
      throw error;
    }

    if (!isE2EESupported()) {
      this.connectionState = ConnectionState.Disconnected;
      throw new Error('This browser cannot encrypt calls');
    }
    const keys = new CallKeys(channelId);
    const room = new Room({
      // `encryption` would also encrypt data messages, which is how the keys arrive
      e2ee: { keyProvider: keys, worker: new E2eeWorker() },
      webAudioMix: true,
      audioCaptureDefaults: microphoneCaptureOptions(),
      audioOutput: { deviceId: settings.value.voiceOutputDeviceId },
      videoCaptureDefaults: { deviceId: settings.value.videoInputDeviceId },
      publishDefaults: {
        videoCodec: 'vp9',
        backupCodec: false,
        audioPreset: { maxBitrate: audioBitrate },
      },
    });
    this.room = room;
    this.callKeys = keys;
    this.bindRoomEvents(room, channelId);
    this.exchangeKeys(room, keys);

    const connectPromise = room
      .setE2EEEnabled(true)
      .then(() => room.connect(data.serverUrl, data.token, { autoSubscribe: false }))
      // nothing is published before we have a key to encrypt it with
      .then(() => keys.renew(room));
    connectPromise.catch(() => null);

    try {
      await Promise.race([
        connectPromise,
        new Promise<never>((_, reject) => {
          setTimeout(
            () => reject(new Error('Voice connection timed out')),
            livekitConnectionTimeoutMs
          );
        }),
      ]);
    } catch (error) {
      void room.disconnect().catch(() => null);
      if (this.connectionAttempt !== connectionAttempt || this.room !== room) return;

      showIdentityChange(error);
      this.room = null;
      this.channelId = null;
      this.connectionState = ConnectionState.Disconnected;
      throw error;
    }

    if (this.connectionAttempt !== connectionAttempt || this.room !== room) {
      await room.disconnect().catch(() => null);
      return;
    }

    this.connectionState = ConnectionState.Connected;
    this.audioPlaybackBlocked = !room.canPlaybackAudio;

    await this.syncLocalMicrophone(room);
    if (this.connectionAttempt !== connectionAttempt || this.room !== room) {
      await room.disconnect().catch(() => null);
      return;
    }

    this.syncParticipant(room.localParticipant, channelId);
    realtime.joinVoice(channelId);
    for (const participant of room.remoteParticipants.values()) {
      this.syncParticipant(participant, channelId);
      for (const publication of participant.trackPublications.values()) {
        this.syncSubscription(publication, participant.identity);
      }
    }
  }

  private exchangeKeys(room: Room, keys: CallKeys) {
    const report = (error: unknown) => {
      showIdentityChange(error);
      console.error('Call key exchange failed', error);
    };
    room.registerTextStreamHandler(callKeyTopic, async (reader, { identity }) => {
      const sealed = await reader.readAll();
      await joined(room, identity);
      const user = this.participantHandle(identity);
      await keys.receive(room, identity, user && userHandle(user), sealed).catch(report);
    });
    room
      .on(RoomEvent.ParticipantConnected, ({ identity }) => {
        void keys.send(room, undefined, identity).catch(report);
      })
      .on(RoomEvent.ParticipantDisconnected, ({ identity }) => {
        keys.phones.delete(identity);
        void keys.renew(room).catch(report);
      });
  }

  watchStream(identity: string) {
    this.watchedStreams.add(identity);
    this.syncStreamSubscriptions(identity);
  }

  stopWatchingStream(identity: string) {
    this.watchedStreams.delete(identity);
    this.syncStreamSubscriptions(identity);
  }

  private syncStreamSubscriptions(identity: string) {
    const participant = this.room?.remoteParticipants.get(identity);
    for (const publication of participant?.trackPublications.values() ?? []) {
      this.syncSubscription(publication, identity);
    }
  }

  private syncSubscription(publication: RemoteTrackPublication, identity: string) {
    const isStream =
      publication.source === Track.Source.ScreenShare ||
      publication.source === Track.Source.ScreenShareAudio;
    // everyone encrypts, so anything else is not from them
    publication.setSubscribed(
      publication.isEncrypted && (!isStream || this.watchedStreams.has(identity))
    );
  }

  async leave() {
    this.connectionAttempt++;

    const room = this.room;
    const channelId = this.channelId;
    await this.setAudioLoopbackTesting(false);
    await this.removeNoiseCancellation();
    await this.stopScreenShareAudio();
    this.room = null;
    this.channelId = null;
    this.connectionState = ConnectionState.Disconnected;
    this.audioPlaybackBlocked = false;
    this.selfCamera = false;
    this.selfScreenShare = false;
    this.voiceStates.clear();
    this.watchedStreams.clear();
    this.detachRemoteAudio();

    if (!room) return;

    room.removeAllListeners();
    await room.disconnect().catch(() => null);
    if (channelId) realtime.leaveVoice();
    leaveSound.play();
  }

  private saveSelfAudio() {
    localStorage.setItem(
      selfAudioKey,
      JSON.stringify({
        muted: this.selfMuted,
        deafened: this.selfDeafened,
        mutedBeforeDeafen: this.mutedBeforeDeafen,
      })
    );
  }

  async setMuted(muted: boolean) {
    this.selfMuted = muted;
    this.saveSelfAudio();
    if (muted) {
      muteSound.play();
    } else {
      unmuteSound.play();
    }

    if (!this.room) return;

    await this.syncLocalMicrophone(this.room);

    // keep the local participant in sync
    this.syncParticipant(this.room.localParticipant, this.channelId!);
  }

  async setDeafened(deafened: boolean) {
    this.selfDeafened = deafened;
    this.updateRemoteAudioMuted();

    // deafening also mutes
    if (deafened) {
      deafenSound.play();
      this.mutedBeforeDeafen = this.selfMuted;
      this.selfMuted = true;
    } else {
      undeafenSound.play();
      this.selfMuted = this.mutedBeforeDeafen;
    }
    this.saveSelfAudio();

    if (!this.room) return;

    await this.syncLocalMicrophone(this.room);

    this.syncParticipant(this.room.localParticipant, this.channelId!);
  }

  async startAudio() {
    if (!this.room) return;

    await this.room.startAudio();
    this.audioPlaybackBlocked = !this.room.canPlaybackAudio;
  }

  async setAudioLoopbackTesting(testing: boolean) {
    if (this.audioLoopbackTesting === testing) return this.audioLoopbackOperation;

    this.audioLoopbackTesting = testing;
    this.audioLoopbackOperation = this.audioLoopbackOperation
      .catch(() => undefined)
      .then(() =>
        this.audioLoopbackTesting ? this.startAudioLoopback() : this.stopAudioLoopback()
      );

    return this.audioLoopbackOperation;
  }

  private async startAudioLoopback() {
    const room = this.room;
    this.audioLoopbackDeafenedBefore = this.selfDeafened;
    if (room && !this.selfDeafened) await this.setDeafened(true);

    try {
      await this.removeNoiseCancellation();
      const track = await createLocalAudioTrack(microphoneCaptureOptions());
      this.audioLoopbackTrack = track;
      this.audioLoopbackStream = new MediaStream([track.mediaStreamTrack]);

      if (this.noiseCancellationEnabled) {
        const audioContext = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
        this.audioLoopbackContext = audioContext;
        track.setAudioContext(audioContext);
        await this.setNoiseProcessor(track);
      }

      if (!this.audioLoopbackTesting || this.room !== room) {
        await this.stopAudioLoopback();
        return;
      }

      const element = document.createElement('audio');
      element.autoplay = true;
      element.srcObject = new MediaStream([track.mediaStreamTrack]);
      element.style.display = 'none';
      document.body.appendChild(element);
      this.audioLoopbackElement = element;
      await this.setElementOutputDevice(element, settings.value.voiceOutputDeviceId);
      await element.play();
    } catch (error) {
      console.error('could not start microphone test', error);
      this.audioLoopbackTesting = false;
      await this.stopAudioLoopback();
      throw error;
    }
  }

  private async stopAudioLoopback() {
    const track = this.audioLoopbackTrack;
    const audioContext = this.audioLoopbackContext;
    this.audioLoopbackTrack = null;
    this.audioLoopbackStream = null;
    this.audioLoopbackContext = null;
    if (this.audioLoopbackElement) {
      this.audioLoopbackElement.srcObject = null;
      this.audioLoopbackElement.remove();
    }
    this.audioLoopbackElement = null;

    if (track) {
      await track.stopProcessor().catch(() => undefined);
      track.stop();
    }
    await audioContext?.close().catch(() => undefined);

    if (!this.audioLoopbackDeafenedBefore && this.selfDeafened) await this.setDeafened(false);
  }

  participantVolume(identity: string) {
    return this.participantAudio.get(identity)?.volume ?? 1;
  }

  participantMuted(identity: string) {
    return this.participantAudio.get(identity)?.muted ?? false;
  }

  participantScreenVolume(identity: string) {
    return this.participantAudio.get(identity)?.screenVolume ?? 1;
  }

  private setParticipantAudio(identity: string, patch: Partial<ParticipantAudio>) {
    this.participantAudio.set(identity, {
      volume: this.participantVolume(identity),
      muted: this.participantMuted(identity),
      screenVolume: this.participantScreenVolume(identity),
      ...patch,
    });
    localStorage.setItem(
      participantAudioKey,
      JSON.stringify(Object.fromEntries(this.participantAudio))
    );
    this.updateParticipantAudio(identity);
  }

  setParticipantVolume(identity: string, volume: number) {
    this.setParticipantAudio(identity, { volume: Math.max(0, Math.min(3, volume)) });
  }

  setParticipantMuted(identity: string, muted: boolean) {
    this.setParticipantAudio(identity, { muted });
  }

  setParticipantScreenVolume(identity: string, volume: number) {
    this.setParticipantAudio(identity, { screenVolume: Math.max(0, Math.min(3, volume)) });
  }

  async setCamera(enabled: boolean) {
    if (!this.room) return;

    try {
      await this.room.localParticipant.setCameraEnabled(enabled);
      this.selfCamera = enabled;
      if (enabled) {
        cameraSound.play();
      } else {
        cameraOffSound.play();
      }
    } catch {
      cameraOffSound.play();
      this.selfCamera = false;
    }

    this.syncParticipant(this.room.localParticipant, this.channelId!);
  }

  async setScreenShare(enabled: boolean) {
    if (!this.room) return;

    try {
      if (enabled) {
        const { resolution, encoding, contentHint, degradationPreference } = screenShareQuality();
        await this.room.localParticipant.setScreenShareEnabled(
          true,
          {
            audio: settings.value.screenShareSystemAudio && { restrictOwnAudio: true },
            resolution,
            contentHint,
          },
          { screenShareEncoding: encoding, videoCodec: screenShareCodec, degradationPreference }
        );
        await this.applyScreenShareQuality();
        await this.startScreenShareAudio();
      } else {
        await this.stopScreenShareAudio();
        await this.room.localParticipant.setScreenShareEnabled(false);
      }

      this.selfScreenShare = enabled;
      if (enabled) {
        screenSound.play();
      } else {
        screenOffSound.play();
      }
    } catch {
      await this.stopScreenShareAudio();
      screenOffSound.play();
      this.selfScreenShare = false;
    }

    this.syncParticipant(this.room.localParticipant, this.channelId!);
  }

  setScreenShareSystemAudio(enabled: boolean) {
    settings.value.screenShareSystemAudio = enabled;
  }

  async setScreenShareQuality(resolution: ScreenShareResolution, frameRate: ScreenShareFrameRate) {
    settings.value.screenShareResolution = resolution;
    settings.value.screenShareFrameRate = frameRate;
    await this.applyScreenShareQuality();
  }

  // changes a live share in place, so the screen picker doesn't come up again
  private async applyScreenShareQuality() {
    const publication = this.room?.localParticipant.getTrackPublication(Track.Source.ScreenShare);
    const track = publication?.videoTrack;
    if (!track) return;

    const { resolution, encoding, contentHint, degradationPreference } = screenShareQuality();
    try {
      track.mediaStreamTrack.contentHint = contentHint;
      await track.setDegradationPreference(degradationPreference);
      await track.mediaStreamTrack.applyConstraints(
        resolution.height
          ? {
              width: { ideal: resolution.width },
              height: { ideal: resolution.height },
              frameRate: resolution.frameRate,
            }
          : { frameRate: resolution.frameRate }
      );
      if (!track.sender) return;
      const parameters = track.sender.getParameters();
      for (const layer of parameters.encodings) {
        layer.maxFramerate = encoding.maxFramerate;
        // livekit's smaller simulcast layer gets bitrate in proportion to its size
        const scale = layer.scaleResolutionDownBy ?? 1;
        layer.maxBitrate = Math.max(150_000, encoding.maxBitrate / scale ** 2);
      }
      await track.sender.setParameters(parameters);
    } catch (error) {
      console.error('could not change screen share quality', error);
    }
  }

  /**
   * On windows/macOS, chromium captures system audio itself (granted as loopback
   * by the main process), so `setScreenShareEnabled(true, { audio: true })` above
   * is enough. Linux has no such loopback support, so instead we ask the main
   * process to patch system audio into a venmic virtual mic, then publish that as
   * a second, separate track.
   */
  private async startScreenShareAudio() {
    if (!this.room) return;
    if (!settings.value.screenShareSystemAudio) return;
    if (window.electron?.platform !== 'linux' || !this.linuxSystemAudioAvailable) return;

    try {
      if (!(await window.electron.venmic.link())) return;

      // venmic creates its virtual source asynchronously after link() returns
      let device: MediaDeviceInfo | undefined;
      for (let attempt = 0; attempt < 30 && !device; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
        device = (await navigator.mediaDevices.enumerateDevices()).find(
          (d) => d.kind === 'audioinput' && d.label === VENMIC_DEVICE_LABEL
        );
      }
      if (!device) {
        console.warn('venmic virtual source never appeared, sharing screen without audio');
        await window.electron.venmic.unlink();
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: device.deviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const track = stream.getAudioTracks()[0];
      if (!track) {
        stream.getTracks().forEach((t) => t.stop());
        await window.electron.venmic.unlink();
        return;
      }

      this.screenShareAudioStream = stream;
      this.screenShareAudioTrack = track;
      await this.room.localParticipant.publishTrack(track, {
        name: 'screen-share-audio',
        source: Track.Source.ScreenShareAudio,
      });
    } catch (error) {
      console.error('could not capture linux system audio for screen share', error);
      await window.electron?.venmic.unlink().catch(() => undefined);
    }
  }

  private async stopScreenShareAudio() {
    const track = this.screenShareAudioTrack;
    const stream = this.screenShareAudioStream;
    this.screenShareAudioTrack = null;
    this.screenShareAudioStream = null;

    if (track && this.room) {
      await this.room.localParticipant.unpublishTrack(track).catch(() => undefined);
    }
    stream?.getTracks().forEach((t) => t.stop());

    if (window.electron?.platform === 'linux') {
      await window.electron.venmic.unlink().catch(() => undefined);
    }
  }

  private async syncLocalMicrophone(room: Room) {
    const enabled = !this.selfMuted && !this.selfDeafened;

    try {
      await room.localParticipant.setMicrophoneEnabled(enabled, microphoneCaptureOptions());
    } catch {
      if (this.room === room && enabled) {
        this.selfMuted = true;
      }
      return;
    }

    // the first deepfilternet load downloads the model, so don't hold up joining on it
    if (enabled && this.noiseCancellationEnabled) {
      this.ensureNoiseCancellation(room).catch((error) =>
        console.error('could not enable noise suppression', error)
      );
    }
  }

  private async ensureNoiseCancellation(room: Room) {
    if (this.room !== room || !this.noiseCancellationEnabled) return;

    const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track as
      | LocalAudioTrack
      | undefined;
    if (!(track instanceof LocalAudioTrack)) return;
    if (this.noiseProcessorTrack === track) return;

    await this.removeNoiseCancellation();
    if (this.room !== room || !this.noiseCancellationEnabled) return;

    if (await this.setNoiseProcessor(track)) this.noiseProcessorTrack = track;
  }

  // a processor that can't start (e.g. no WebAssembly) turns noise suppression off, so the toggle never lies
  private async setNoiseProcessor(track: LocalAudioTrack) {
    try {
      await track.setProcessor(noiseProcessor());
      return true;
    } catch (error) {
      console.error('could not enable noise suppression', error);
      settings.value.noiseCancellation = false;
      this.noiseCancellationEnabled = false;
      return false;
    }
  }

  async setNoiseCancellation(enabled: boolean) {
    const previous = this.noiseCancellationEnabled;
    settings.value.noiseCancellation = enabled;
    this.noiseCancellationEnabled = enabled;

    const room = this.room;
    if (!room) return;

    this.noiseCancellationOperation = this.noiseCancellationOperation
      .catch(() => undefined)
      .then(() =>
        enabled && !this.selfMuted && !this.selfDeafened
          ? this.ensureNoiseCancellation(room)
          : this.removeNoiseCancellation()
      );

    try {
      await this.noiseCancellationOperation;
    } catch (error) {
      console.error('could not change noise cancellation', error);
      settings.value.noiseCancellation = previous;
      this.noiseCancellationEnabled = previous;
    }
  }

  async setNoiseSuppressionModel(model: NoiseSuppressionModel) {
    settings.value.noiseSuppressionModel = model;
    const room = this.room;
    if (!room || !this.noiseCancellationEnabled || this.selfMuted || this.selfDeafened) return;

    this.noiseCancellationOperation = this.noiseCancellationOperation
      .catch(() => undefined)
      .then(() => this.removeNoiseCancellation())
      .then(() => this.ensureNoiseCancellation(room));
    await this.noiseCancellationOperation;
  }

  setNoiseSuppressionLevel(level: number) {
    settings.value.noiseSuppressionLevel = level;
    setDeepFilterLevel(level);
  }

  setNoiseSuppressionAuto(auto: boolean) {
    settings.value.noiseSuppressionAuto = auto;
    // start manual mode where auto left off so the voice doesn't suddenly change
    if (!auto)
      this.setNoiseSuppressionLevel(deepFilterLevel() ?? settings.value.noiseSuppressionLevel);
  }

  async setEchoCancellation(enabled: boolean) {
    settings.value.voiceEchoCancellation = enabled;
    await this.applyCaptureSettings();
  }

  async setAutoGainControl(enabled: boolean) {
    settings.value.voiceAutoGainControl = enabled;
    await this.applyCaptureSettings();
  }

  async setInputDevice(deviceId: string) {
    const previous = settings.value.voiceInputDeviceId;
    settings.value.voiceInputDeviceId = deviceId;

    try {
      if (this.room) {
        await this.room.switchActiveDevice('audioinput', deviceId, deviceId !== 'default');
      }
      if (this.audioLoopbackTrack) {
        await this.audioLoopbackTrack.restartTrack(microphoneCaptureOptions());
        if (this.audioLoopbackElement) {
          this.audioLoopbackElement.srcObject = new MediaStream([
            this.audioLoopbackTrack.mediaStreamTrack,
          ]);
          await this.audioLoopbackElement.play();
        }
      }
    } catch (error) {
      settings.value.voiceInputDeviceId = previous;
      console.error('could not change microphone', error);
      throw error;
    }
  }

  async setOutputDevice(deviceId: string) {
    const previous = settings.value.voiceOutputDeviceId;
    settings.value.voiceOutputDeviceId = deviceId;

    try {
      if (this.room) await this.room.switchActiveDevice('audiooutput', deviceId);
      if (this.audioLoopbackElement) {
        await this.setElementOutputDevice(this.audioLoopbackElement, deviceId);
      }
    } catch (error) {
      settings.value.voiceOutputDeviceId = previous;
      console.error('could not change audio output', error);
      throw error;
    }
  }

  async setCameraDevice(deviceId: string) {
    const previous = settings.value.videoInputDeviceId;
    settings.value.videoInputDeviceId = deviceId;

    try {
      if (this.room) {
        await this.room.switchActiveDevice('videoinput', deviceId, deviceId !== 'default');
      }
    } catch (error) {
      settings.value.videoInputDeviceId = previous;
      console.error('could not change camera', error);
      throw error;
    }
  }

  private async applyCaptureSettings() {
    const room = this.room;
    if (!room || this.selfMuted || this.selfDeafened) return;

    this.captureSettingsOperation = this.captureSettingsOperation
      .catch(() => undefined)
      .then(async () => {
        const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track as
          | LocalAudioTrack
          | undefined;
        if (this.room !== room || !(track instanceof LocalAudioTrack)) return;

        await this.removeNoiseCancellation();
        await track.restartTrack(microphoneCaptureOptions());
        if (this.noiseCancellationEnabled) await this.ensureNoiseCancellation(room);
      });

    try {
      await this.captureSettingsOperation;
    } catch (error) {
      console.error('could not apply microphone settings', error);
    }
  }

  private async removeNoiseCancellation() {
    const track = this.noiseProcessorTrack;
    this.noiseProcessorTrack = null;
    await track?.stopProcessor().catch(() => undefined);
  }

  private async setElementOutputDevice(element: HTMLMediaElement, deviceId: string) {
    if ('setSinkId' in element) {
      await element.setSinkId(deviceId);
    }
  }

  private bindRoomEvents(room: Room, channelId: string) {
    room
      .on(RoomEvent.ConnectionStateChanged, (state) => {
        this.connectionState = state;
      })
      .on(RoomEvent.Disconnected, () => {
        if (this.room !== room) return;

        void this.setAudioLoopbackTesting(false);
        void this.removeNoiseCancellation();
        void this.stopScreenShareAudio();
        this.room = null;
        this.channelId = null;
        this.connectionState = ConnectionState.Disconnected;
        this.audioPlaybackBlocked = false;
        this.selfCamera = false;
        this.selfScreenShare = false;
        this.voiceStates.clear();
        this.watchedStreams.clear();
        this.detachRemoteAudio();
        realtime.leaveVoice();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        this.audioPlaybackBlocked = !room.canPlaybackAudio;
      })
      .on(RoomEvent.ParticipantConnected, (participant) => {
        this.syncParticipant(participant, channelId);
        if (settings.value.othersCallSounds) joinSound.play();
      })
      .on(RoomEvent.ParticipantDisconnected, (participant) => {
        this.voiceStates.delete(participant.identity);
        this.watchedStreams.delete(participant.identity);
        if (settings.value.othersCallSounds) leaveSound.play();
      })
      .on(RoomEvent.TrackMuted, (publication, participant) => {
        if (!participant.isLocal) this.playRemoteSound(publication.source, false);
        // livekit mutes the mic on its own when the device drops out (sleep, unplug, bluetooth),
        // so turn it back on, or show the user as muted if that fails
        else if (
          publication.source === Track.Source.Microphone &&
          !this.selfMuted &&
          !this.selfDeafened
        ) {
          void this.syncLocalMicrophone(room).then(() => {
            if (this.room === room) this.syncParticipant(participant, channelId);
          });
        }
        this.syncParticipant(participant, channelId);
      })
      .on(RoomEvent.TrackUnmuted, (publication, participant) => {
        if (!participant.isLocal) this.playRemoteSound(publication.source, true);
        this.syncParticipant(participant, channelId);
      })
      .on(RoomEvent.TrackPublished, (publication, participant) => {
        if (!replacesPublication(publication, participant)) {
          this.playRemoteSound(publication.source, true, true);
        }
        this.syncSubscription(publication, participant.identity);
        this.syncParticipant(participant, channelId);
      })
      .on(RoomEvent.TrackUnpublished, (publication, participant) => {
        if (!replacesPublication(publication, participant)) {
          this.playRemoteSound(publication.source, false, true);
          if (publication.source === Track.Source.ScreenShare) {
            this.watchedStreams.delete(participant.identity);
          }
        }
        this.syncParticipant(participant, channelId);
      })
      .on(RoomEvent.LocalTrackUnpublished, (publication, participant) => {
        this.syncParticipant(participant, channelId);
      })
      .on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        this.attachRemoteAudio(track, participant.identity);
        this.syncParticipant(participant, channelId);
      })
      .on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
        this.detachRemoteAudio(track);
        this.syncParticipant(participant, channelId);
      })
      .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        const speakingSet = new Set(speakers.map((s) => s.identity));
        for (const [identity, state] of this.voiceStates) {
          const speaking = speakingSet.has(identity);
          if (state.speaking === speaking) continue;
          this.voiceStates.set(identity, { ...state, speaking });
        }
      });
  }

  // on = the track turned on (unmuted / published); video sources only react to publish changes too
  private playRemoteSound(source: Track.Source, on: boolean, published = false) {
    if (!settings.value.othersCallSounds) return;
    if (source === Track.Source.Microphone && !published) (on ? unmuteSound : muteSound).play();
    if (source === Track.Source.Camera) (on ? cameraSound : cameraOffSound).play();
    if (source === Track.Source.ScreenShare) (on ? screenSound : screenOffSound).play();
  }

  private syncParticipant(participant: Participant, channelId: string) {
    const micPub = participant.getTrackPublication(Track.Source.Microphone);
    const screenPub = this.screenPublication(participant);
    const cameraPub = participant.getTrackPublication(Track.Source.Camera);

    const isLocal = participant.isLocal;
    const micMuted = isLocal ? this.selfMuted : !micPub || micPub.isMuted;
    const cameraTrack = this.activeVideoTrack(cameraPub?.isMuted, cameraPub?.track);
    const screenTrack = this.activeVideoTrack(screenPub?.isMuted, screenPub?.track);

    if (screenTrack) {
      this.syncWhenTrackEnds(screenTrack, participant, channelId);
    }

    if (isLocal) {
      this.selfCamera = !!cameraTrack;
      this.selfScreenShare = !!screenTrack;
    }

    if (isLocal && micMuted && !this.selfMuted) {
      muteSound.play();
    }
    if (isLocal && !micMuted && this.selfMuted) {
      unmuteSound.play();
    }

    if (isLocal && cameraTrack && !this.selfCamera) {
      cameraSound.play();
    }
    if (isLocal && !cameraTrack && this.selfCamera) {
      cameraOffSound.play();
    }

    if (isLocal && screenTrack && !this.selfScreenShare) {
      screenSound.play();
    }
    if (isLocal && !screenTrack && this.selfScreenShare) {
      screenOffSound.play();
    }

    this.voiceStates.set(participant.identity, {
      userId: participant.identity,
      channelId,
      selfMuted: micMuted,
      selfDeafened: isLocal ? this.selfDeafened : false,
      serverMuted: false,
      camera: !!cameraTrack,
      cameraTrack,
      screenShare: !!screenTrack || (!isLocal && !!screenPub && !screenPub.isMuted),
      screenTrack,
      speaking: participant.isSpeaking,
    });
  }

  // a share moved to a new track (the desktop app changing quality) briefly has two
  // publications, so show whichever is actually streaming
  private screenPublication(participant: Participant) {
    const shares = [...participant.trackPublications.values()].filter(
      (publication) => publication.source === Track.Source.ScreenShare
    );
    return (
      shares.findLast((publication) =>
        this.activeVideoTrack(publication.isMuted, publication.track)
      ) ?? shares[0]
    );
  }

  private activeVideoTrack(isMuted: boolean | undefined, track: unknown): VoiceVideoTrack | null {
    if (
      isMuted ||
      !(track && typeof track === 'object') ||
      (track as { kind?: Track.Kind }).kind !== Track.Kind.Video ||
      !isDecrypted(track)
    ) {
      return null;
    }

    const videoTrack = track as VoiceVideoTrack;
    return videoTrack.mediaStreamTrack?.readyState === 'ended' ? null : videoTrack;
  }

  private syncWhenTrackEnds(track: VoiceVideoTrack, participant: Participant, channelId: string) {
    if (!track.on || this.endedTrackListeners.has(track)) return;

    this.endedTrackListeners.add(track);
    track.on(TrackEvent.Ended, () => {
      if (this.channelId !== channelId) return;

      // the user can also stop sharing from the OS/browser's own share bar,
      // which ends this track without going through setScreenShare(false)
      if (participant.isLocal) void this.stopScreenShareAudio();
      this.syncParticipant(participant, channelId);
    });
  }

  private attachRemoteAudio(track: RemoteTrack, identity: string) {
    if (track.kind !== Track.Kind.Audio || !isDecrypted(track)) return;
    if (this.selfDeafened) return;
    if (this.remoteAudioElements.has(track)) return;

    const element = track.attach();
    element.autoplay = true;
    element.style.display = 'none';
    document.body.appendChild(element);
    this.remoteAudioElements.set(track, element);
    this.updateParticipantAudio(identity);
  }

  private updateParticipantAudio(identity: string) {
    const participant = this.room?.remoteParticipants.get(identity);
    if (!participant) return;

    const muted = this.participantMuted(identity);
    participant.setVolume(muted ? 0 : this.participantVolume(identity), Track.Source.Microphone);
    participant.setVolume(
      muted ? 0 : this.participantScreenVolume(identity),
      Track.Source.ScreenShareAudio
    );
  }

  private detachRemoteAudio(track?: RemoteTrack) {
    const tracks = track ? [track] : [...this.remoteAudioElements.keys()];

    for (const remoteTrack of tracks) {
      for (const element of remoteTrack.detach()) element.remove();
      this.remoteAudioElements.delete(remoteTrack);
    }
  }

  private updateRemoteAudioMuted() {
    if (this.selfDeafened) {
      this.detachRemoteAudio();
      return;
    }

    for (const participant of this.room?.remoteParticipants.values() ?? []) {
      for (const publication of participant.trackPublications.values()) {
        if (publication.track) this.attachRemoteAudio(publication.track, participant.identity);
      }
    }
  }
}

export interface VoiceState {
  userId: string;
  channelId: string;

  selfMuted: boolean;
  selfDeafened: boolean;
  serverMuted: boolean;

  camera: boolean;
  cameraTrack: VoiceVideoTrack | null;
  screenShare: boolean;
  screenTrack: VoiceVideoTrack | null;
  speaking: boolean;
}

export type VoiceVideoTrack = {
  kind?: Track.Kind;
  mediaStreamTrack?: MediaStreamTrack;
  on?(event: TrackEvent.Ended, callback: () => void): void;
  attach(element?: HTMLMediaElement): HTMLMediaElement;
  detach(element?: HTMLMediaElement): HTMLMediaElement[];
};
