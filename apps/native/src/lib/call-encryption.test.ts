import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { ParticipantEvent, RoomEvent, type Room, type Track } from 'livekit-client';

test('every track is encrypted, and nothing the server announces stops it', async () => {
  class RNE2EEManager {
    createFrameCryptorForSender = (sender: Cryptor) => sender;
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
  encryption.setup(room as unknown as Room);

  const [mic, sound] = [cryptor(), cryptor()];
  const track = {} as Track;
  localParticipant.emit(ParticipantEvent.LocalSenderCreated, mic, track);
  expect(mic).toMatchObject({ enabled: true, index: 3 });

  // the same id as ours, and not encrypted according to the server
  const publication = { trackSid: 'TR_mic', isEncrypted: false };
  localParticipant.emit(ParticipantEvent.LocalTrackPublished, { ...publication, track });
  const theirs = { receiver: sound };
  room.emit(RoomEvent.TrackSubscribed, theirs, publication, { identity: 'bob' });
  expect(sound.enabled).toBe(true);
  room.emit(RoomEvent.TrackUnsubscribed, theirs, publication, { identity: 'bob' });
  expect([mic.enabled, sound.enabled]).toEqual([true, true]);

  await encryption.useKey(4);
  expect([mic.index, sound.index]).toEqual([4, 3]);

  room.emit(RoomEvent.Disconnected);
  expect([mic.enabled, sound.enabled]).toEqual([false, false]);
});
