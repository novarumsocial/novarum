// Native-only, iPhones: what push.ts subscribes with. Apple only takes pushes signed with our key, so homeservers
// send theirs to our relay (worker/src/push-relay.ts), encrypted for the key pair kept here.
import { p256 } from '@noble/curves/nist';
import { getVoIPPushToken, addVoIPPushTokenUpdatedListener } from 'expo-callkit-telecom';
import { getRandomBytes } from 'expo-crypto';
import { modelName } from 'expo-device';
import { getDevicePushTokenAsync } from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';
import { t } from './i18n';

const relayUrl = 'https://push.novarum.me/subscriptions';

const keysSchema = z.object({ privateKey: z.string(), auth: z.string() });
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

// one key pair per homeserver, in the keychain: modules/web-push/ios opens pushes with it while the app is closed,
// also on a locked phone
async function loadKeys(serverKey: string) {
  const options = {
    keychainService: 'push',
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  };
  const saved = await SecureStore.getItemAsync(serverKey, options);
  if (saved) return keysSchema.parse(JSON.parse(saved));

  const keys = { privateKey: toBase64(getRandomBytes(32)), auth: toBase64(getRandomBytes(16)) };
  await SecureStore.setItemAsync(serverKey, JSON.stringify(keys), options);
  return keys;
}

// iOS hands it over soon after the app starts
function callToken() {
  const current = getVoIPPushToken();
  if (current) return current.token;
  return new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      listener.remove();
      reject(new Error(t('auth.push.noAnswer')));
    }, 20_000);
    const listener = addVoIPPushTokenUpdatedListener(({ token }) => {
      if (!token) return;
      clearTimeout(timeout);
      listener.remove();
      resolve(token);
    });
  });
}

async function relayEndpoint(token: string, serverKey: string, voip: boolean) {
  const response = await fetch(relayUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, serverKey, voip }),
  }).catch(() => null);
  if (!response?.ok) throw new Error(t('auth.push.noAnswer'));
  return z.object({ endpoint: z.string() }).parse(await response.json()).endpoint;
}

// null when Apple gives this build no token, like the sideloaded ones: it then only notifies while it runs
export async function appleSubscription(serverKey: string) {
  const token = await getDevicePushTokenAsync().catch(() => null);
  if (!token) return null;

  const [endpoint, callEndpoint, keys] = await Promise.all([
    relayEndpoint(token.data, serverKey, false),
    Promise.resolve(callToken()).then((voip) => relayEndpoint(voip, serverKey, true)),
    loadKeys(serverKey),
  ]);
  return {
    kind: 'APNS' as const,
    name: modelName ?? undefined, // like 'iPhone 15 Pro'
    endpoint,
    callEndpoint,
    keys: {
      p256dh: toBase64(p256.getPublicKey(fromBase64(keys.privateKey), false)),
      auth: keys.auth,
    },
  };
}
