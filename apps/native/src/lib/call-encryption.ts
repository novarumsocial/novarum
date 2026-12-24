// Counterpart of apps/frontend/src/lib/call-encryption.worker.ts
import { RNE2EEManager, type RNKeyProvider } from '@livekit/react-native';
import type { RTCFrameCryptor } from '@livekit/react-native-webrtc';
import { ParticipantEvent, RoomEvent, type Room, type Track } from 'livekit-client';

// LiveKit starts encrypting a track once it is published, a moment after it starts sending. It also takes the
// media server's word for who encrypts, and finds tracks by ids that server picks. This one encrypts from the
// start, decrypts everyone, and keeps to the tracks themselves.
export class CallEncryption extends RNE2EEManager {
  private cryptors = new Map<Track, RTCFrameCryptor>();
  private sending = new Set<Track>();

  constructor(private keys: RNKeyProvider) {
    super(keys);
  }

  private start(track: Track, identity: string, cryptor: RTCFrameCryptor) {
    void cryptor.setKeyIndex(this.keys.getLatestKeyIndex(identity));
    void cryptor.setEnabled(true);
    this.cryptors.set(track, cryptor);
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
        const { identity } = room.localParticipant;
        const cryptor = this['createFrameCryptorForSender'](
          sender as unknown as Parameters<RNE2EEManager['createFrameCryptorForSender']>[0],
          identity
        );
        this.start(track, identity, cryptor);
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
        this.start(track, identity, cryptor);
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

  async useKey(index: number) {
    await Promise.all(
      [...this.sending].map((track) => this.cryptors.get(track)?.setKeyIndex(index))
    );
  }

  // the media server picks this one, which would let it add sound to a call
  override setSifTrailer() {}
}
