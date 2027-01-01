// Native-only, iPhones: iOS's own call screen. A call push opens it, even with the app closed, and it replaces our
// ringing screen (components/call-ringing.tsx). The Android counterpart is modules/incoming-call.
import type { CallSession } from 'expo-callkit-telecom';
import { AppState, Platform } from 'react-native';
import { z } from 'zod';
import { create } from 'zustand';
import { dms } from './dms';
import { realtime } from './realtime';
import { useVoice, voice } from './voice';

// the module only works on iOS here: it is left out of the Android build
const Calls: typeof import('expo-callkit-telecom') | null =
  Platform.OS === 'ios' ? require('expo-callkit-telecom') : null;

// what Anchor put in the push (notifyCall); `decline` is a signed link that needs no session
const pushSchema = z.object({ channelId: z.string(), decline: z.url().optional() });
const pushOf = (session: CallSession) =>
  pushSchema.safeParse(session.incomingCallEvent?.metadata).data;

type SystemCall = { id: string; channelId: string; answered: boolean };
export const useSystemCalls = create<{ calls: SystemCall[] }>(() => ({ calls: [] }));
const calls = () => useSystemCalls.getState().calls;
const forget = (id: string) =>
  useSystemCalls.setState({ calls: calls().filter((call) => call.id !== id) });

export const selectRingingChannel = (s: { calls: SystemCall[] }) =>
  s.calls.find((call) => !call.answered)?.channelId ?? null;

/** The ring is over, or was answered without the system's screen: that screen goes away. */
export function stopSystemRing() {
  for (const call of calls()) {
    if (call.answered) continue;
    forget(call.id);
    void Calls?.reportCallEnded(call.id, 'remoteEnded');
  }
}

export function watchSystemCalls(onAnswer: (channelId: string) => void) {
  if (!Calls) return;

  const track = (session: CallSession) => {
    const push = pushOf(session);
    if (!push || calls().some((call) => call.id === session.id)) return;
    const { channelId } = push;
    useSystemCalls.setState({
      calls: [...calls(), { id: session.id, channelId, answered: false }],
    });
    if (voice().channelId === channelId) stopSystemRing();
    // iOS woke the app for this, but its socket died while it was suspended; a new one says when the ring ends
    else if (AppState.currentState !== 'active') realtime().reopen();
  };

  const listeners = [
    Calls.addCallSessionAddedListener(({ session }) => track(session)),
    // declined, hung up, or iOS ended it for another call
    Calls.addCallEndedListener(({ id, session }) => {
      forget(id);
      const push = pushOf(session);
      if (!push) return;
      if (session.connectedAt) {
        if (voice().channelId === push.channelId) void voice().leave();
        return;
      }
      if (dms().incomingCall?.channelId === push.channelId) dms().setIncomingCall(null);
      if (push.decline) void fetch(push.decline, { method: 'POST' }).catch(() => null);
    }),
    Calls.addReportedCallEndedListener(({ id }) => forget(id)),
    Calls.addSetMutedActionListener(({ isMuted }) => {
      if (voice().selfMuted !== isMuted) void voice().setMuted(isMuted);
    }),
  ];

  // the push may have started the app, so the call can be older than these listeners
  const ready = Calls.getActiveCallSession().then((session) => session && track(session));

  listeners.push(
    Calls.addCallAnsweredListener(async ({ id, requestId }) => {
      await ready;
      const answered = calls().find((call) => call.id === id);
      if (!answered) return;
      useSystemCalls.setState({
        calls: calls().map((call) => (call.id === id ? { ...call, answered: true } : call)),
      });
      // or our own ringing screen shows until the call connects
      if (dms().incomingCall?.channelId === answered.channelId) dms().setIncomingCall(null);
      onAnswer(answered.channelId);
      if (voice().selfMuted) void Calls.setMuted(id, true).catch(() => null);
      await Calls.fulfillIncomingCallConnected(requestId);
    }),
    // iOS only allows sound from here on, so join now and not when they answer
    Calls.addAudioSessionActivatedListener(() => {
      const call = calls().findLast((call) => call.answered);
      if (call)
        void voice()
          .join(call.channelId)
          .catch(() => null);
    })
  );

  const stopVoice = useVoice.subscribe((state, previous) => {
    const call = calls().find((call) => call.answered && call.channelId === previous.channelId);
    if (!call) return;
    // left from the app, or it could not connect
    if (state.channelId !== call.channelId) {
      forget(call.id);
      void Calls.reportCallEnded(call.id, 'remoteEnded');
    } else if (state.selfMuted !== previous.selfMuted) {
      void Calls.setMuted(call.id, state.selfMuted).catch(() => null);
    }
  });

  return () => {
    for (const listener of listeners) listener.remove();
    stopVoice();
  };
}
