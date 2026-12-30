// Native-only: something shared into Novarum from another app, waiting for the share screen
// (app/(app)/guilds/share.tsx) to read it. Set by app/+native-intent.ts, so like call-link it imports nothing else.
import { create } from 'zustand';

// `file` is the document iOS handed over; on Android expo-sharing holds what was shared
export type IncomingShare = { file?: string };

export const useIncomingShare = create<{ share: IncomingShare | null }>(() => ({ share: null }));

export const setIncomingShare = (share: IncomingShare | null) =>
  useIncomingShare.setState({ share });
