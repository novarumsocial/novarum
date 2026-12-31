import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { ParticipantEvent, RoomEvent, type Room, type Track } from 'livekit-client';

test('every track is encrypted, and nothing the server announces stops it', async () => {
  class RNE2EEManager {
    createFrameCryptorForSender = (sender: Cryptor, identity: string) =>
      Object.assign(sender, { identity });
    createFrameCryptorForReceiver = (receiver: Cryptor) => receiver;
    setParticipantCryptorEnabled = () => {};
  }
  void mock.module('@livekit/react-native', () => ({ RNE2EEManager }));
  const { CallEncryption } = await import('./call-encryption');

  type Cryptor = ReturnType<typeof cryptor>;
  const cryptor = () => ({
    enabled: false,
    index: -1,
    async setEnabled(enabled: boolean) {
      this.enabled = enabled;
    },
    async setKeyIndex(index: number) {
      this.index = index;
    },
    // what iOS does
    async dispose() {
      this.enabled = false;
    },
  });
  const localParticipant = Object.assign(new EventEmitter(), { identity: 'alice' });
  const room = Object.assign(new EventEmitter(), { localParticipant });
  const keys = { getLatestKeyIndex: () => 3 };
  const encryption = new CallEncryption(keys as never);
  const engine = new EventEmitter();
  encryption.setup(room as unknown as Room);
  encryption.setupEngine(engine as unknown as Room['engine']);
  encryption.self = 'alice';
  // after a reconnect, the server says we are someone else
  localParticipant.identity = 'mallory';

  const [mic, sound] = [cryptor(), cryptor()];
  const track = {} as Track;
  localParticipant.emit(ParticipantEvent.LocalSenderCreated, mic, track);
  expect(mic).toMatchObject({ enabled: true, index: 3, identity: 'alice' });

  // the same id as ours, and not encrypted according to the server
  const publication = { trackSid: 'TR_mic', isEncrypted: false };
  localParticipant.emit(ParticipantEvent.LocalTrackPublished, { ...publication, track });
  // one from nobody we know, which LiveKit never subscribes to, stays silent
  const [mediaStreamTrack, stray] = [{ enabled: true }, { enabled: true }];
  for (const incoming of [mediaStreamTrack, stray]) engine.emit('mediaTrackAdded', incoming);
  const theirs = { receiver: sound, mediaStreamTrack, isMuted: false };
  expect(mediaStreamTrack.enabled).toBe(false);
  room.emit(RoomEvent.TrackSubscribed, theirs, publication, { identity: 'bob' });
  expect(sound.enabled).toBe(true);
  await Bun.sleep(0);
  expect([mediaStreamTrack.enabled, stray.enabled]).toEqual([true, false]);
  room.emit(RoomEvent.TrackUnsubscribed, theirs, publication, { identity: 'bob' });
  expect([mic.enabled, sound.enabled]).toEqual([true, true]);

  await encryption.useKey(4);
  expect([mic.index, sound.index]).toEqual([4, 3]);

  room.emit(RoomEvent.Disconnected);
  expect([mic.enabled, sound.enabled]).toEqual([false, false]);
});
