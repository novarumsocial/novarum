// Hermes lacks some web APIs that Eden, Zod and @noble rely on. Import this first, before anything else.
import 'react-native-url-polyfill/auto';
import { getRandomValues } from 'expo-crypto';

if (!globalThis.crypto?.getRandomValues) {
  globalThis.crypto = Object.assign(globalThis.crypto ?? {}, { getRandomValues });
}
