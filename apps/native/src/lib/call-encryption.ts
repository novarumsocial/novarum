// Counterpart of apps/frontend/src/lib/call-encryption.worker.ts
import { RNE2EEManager, type RNKeyProvider } from '@livekit/react-native';
import type { RTCFrameCryptor } from '@livekit/react-native-webrtc';
import { ParticipantEvent, RoomEvent, type Room, type Track } from 'livekit-client';

// LiveKit starts encrypting a track once it is published, a moment after it starts sending. It also takes the
// media server's word for who encrypts, and finds tracks by ids that server picks. This one encrypts from the
// start, decrypts everyone, and keeps to the tracks themselves.
export class CallEncryption extends RNE2EEManager {
  // Set once we joined. The server can say later that we are someone whose key it knows, so what we
  // send goes by this instead.
  self = '';
  private cryptors = new Map<Track, RTCFrameCryptor>();
  private sending = new Set<Track>();

  constructor(private keys: RNKeyProvider) {
    super(keys);
  }

  private start(track: Track, identity: string, cryptor: RTCFrameCryptor) {
    void cryptor.setKeyIndex(this.keys.getLatestKeyIndex(identity));
    this.cryptors.set(track, cryptor);
    return cryptor.setEnabled(true);
  }

  private stop(track?: Track) {
    if (!track) return;
    void this.cryptors.get(track)?.dispose();
    this.cryptors.delete(track);
    this.sending.delete(track);
  }

  // instead of LiveKit's own listeners, not next to them
  override setup(room: Room) {
    this['room'] = room;
    room.localParticipant
      .on(ParticipantEvent.LocalSenderCreated, (sender, track) => {
        const cryptor = this['createFrameCryptorForSender'](
          sender as unknown as Parameters<RNE2EEManager['createFrameCryptorForSender']>[0],
          this.self
        );
        void this.start(track, this.self, cryptor);
        this.sending.add(track);
      })
      .on(ParticipantEvent.LocalTrackUnpublished, ({ track }) => this.stop(track));
    room
      .on(RoomEvent.TrackSubscribed, (track, _publication, { identity }) => {
        const cryptor = this['createFrameCryptorForReceiver'](
          track.receiver as unknown as Parameters<
            RNE2EEManager['createFrameCryptorForReceiver']
          >[0],
          identity
        );
        void this.start(track, identity, cryptor).then(() => {
          track.mediaStreamTrack.enabled = !track.isMuted;
        });
      })
      // not when they stop sending: iOS plays what comes in after that without decrypting it
      .on(RoomEvent.Disconnected, () =>
        [...this.cryptors.keys()].forEach((track) => this.stop(track))
      )
      .on(RoomEvent.SignalConnected, () => {
        const { isE2EEEnabled, identity } = room.localParticipant;
        this.setParticipantCryptorEnabled(isE2EEEnabled, identity);
      });
  }

  // A phone plays a track as soon as it comes in, encrypted or not. So each one is silent until it is
  // being decrypted, which never happens to those LiveKit ignores because of who they claim to be from.
  override setupEngine(engine: Room['engine']) {
    engine.on('mediaTrackAdded' as Parameters<typeof engine.on>[0], (track: MediaStreamTrack) => {
      track.enabled = false;
    });
  }

  async useKey(index: number) {
    await Promise.all(
      [...this.sending].map((track) => this.cryptors.get(track)?.setKeyIndex(index))
    );
  }

  // the media server picks this one, which would let it add sound to a call
  override setSifTrailer() {}
}
