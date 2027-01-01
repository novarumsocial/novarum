// Port of apps/frontend/src/lib/push.ts
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { z } from 'zod';
import { anchor } from './anchor';
import { storage } from './storage';
import { t } from './i18n';

// push when the app is closed: UnifiedPush on Android (expo-unified-push), through Google's FCM or an app like ntfy,
// and Apple's on iPhones (apple-push.ts). Web push does not exist here.
// the session cookie is per homeserver, so a homeserver is an account: each gets its own subscription
const subscriptionIdKey = () => `novarum:push-subscription-id:${anchor().homeServer}`;

const subscriptionSchema = z.object({
  endpoint: z.string(),
  keys: z.object({ p256dh: z.string(), auth: z.string() }),
});

const isAndroid = Platform.OS === 'android';
// the module only exists on Android: a plain import would crash the iOS app on start
const {
  default: UnifiedPush,
  requestPermissions,
  subscribeDistributorMessages,
}: typeof import('expo-unified-push') = isAndroid ? require('expo-unified-push') : {};
// and these only on iOS
const { appleSubscription }: typeof import('./apple-push') = isAndroid
  ? {}
  : require('./apple-push');

// the server pushes to this device for the account on the current homeserver
export const hasPushSubscription = () => Boolean(storage.getString(subscriptionIdKey()));

async function vapidKey() {
  const result = await anchor().client.notifications['vapid-key'].get();
  if (result.error || !result.data) throw new Error(t('auth.push.unreachable'));
  return result.data.publicKey;
}

// like 'Google Pixel 8' or 'samsung SM-S921B', to tell phones apart in the device list
function deviceName() {
  if (Platform.OS !== 'android') return undefined;
  const { Manufacturer, Model } = Platform.constants;
  const named = Model.toLowerCase().startsWith(Manufacturer.toLowerCase());
  return named ? Model : `${Manufacturer} ${Model}`;
}

// fails when another account on this device still owns the endpoint
async function saveSubscription(
  subscription: z.infer<typeof subscriptionSchema> & {
    kind: 'UNIFIEDPUSH' | 'APNS';
    name?: string;
    callEndpoint?: string;
  }
) {
  const result = await anchor().client.notifications.subscriptions.post(subscription);
  if (result.status === 409) throw new Error(t('auth.push.deviceTaken'));
  if (result.error || !result.data) {
    const reason = z.object({ error: z.string() }).safeParse(result.error?.value);
    throw new Error(reason.success ? reason.data.error : t('auth.push.rejected'));
  }
  storage.set(subscriptionIdKey(), result.data.id);
}

async function saveEndpoint(data: { url: string; pubKey: string; auth: string }) {
  const subscription = subscriptionSchema.safeParse({
    endpoint: data.url,
    keys: { p256dh: data.pubKey, auth: data.auth },
  });
  if (subscription.success)
    await saveSubscription({ kind: 'UNIFIEDPUSH', name: deviceName(), ...subscription.data });
}

// resolves once the distributor has handed us an endpoint, which comes back as an event
function register(vapid: string, instance: string, isGoogle?: boolean) {
  return new Promise<{ url: string; pubKey: string; auth: string }>((resolve, reject) => {
    const stop = subscribeDistributorMessages(({ action, data }) => {
      if (action === 'registered' && data.instance === instance) {
        cleanUp();
        resolve(data);
      } else if (action === 'registrationFailed' && data.instance === instance) {
        // Google's only fails this way when the phone has no Google services
        const noGoogle = isGoogle && data.reason === 'ACTION_REQUIRED';
        fail(
          t(noGoogle ? 'auth.push.noDistributor' : 'auth.push.refused', { reason: data.reason })
        );
      }
    });
    const timeout = setTimeout(() => fail(t('auth.push.noAnswer')), 20_000);
    const cleanUp = () => {
      clearTimeout(timeout);
      stop();
    };
    const fail = (message: string) => {
      cleanUp();
      reject(new Error(message));
    };

    UnifiedPush.registerDevice(vapid, instance).catch((error: Error) =>
      fail(error.message || t('auth.push.registerFailed'))
    );
  });
}

async function subscribeUnifiedPush() {
  const instance = anchor().homeServer;
  if ((await requestPermissions()) !== 'granted') throw new Error(t('auth.push.blocked'));
  const vapid = await vapidKey();

  const distributors = UnifiedPush.getDistributors();
  const connected = distributors.find((d) => d.isConnected);
  if (connected) return saveEndpoint(await register(vapid, instance, connected.isInternal));

  // Google first: the library's built-in distributor gets the same encrypted Web Push messages through FCM.
  // It is listed on phones without Google too and fails there, so then try the UnifiedPush apps (ntfy, ...)
  let error = new Error(t('auth.push.noDistributor'));
  distributors.sort((a, b) => Number(b.isInternal) - Number(a.isInternal));
  for (const { id, isInternal } of distributors) {
    // forget the previous one first, or its late `unregistered` broadcast erases the new choice
    UnifiedPush.saveDistributor(null);
    UnifiedPush.saveDistributor(id);
    const endpoint = await register(vapid, instance, isInternal).catch((cause: Error) => {
      error = cause;
    });
    if (endpoint) return saveEndpoint(endpoint);
  }
  UnifiedPush.saveDistributor(null);
  throw error;
}

async function subscribeApple() {
  const { granted } = await Notifications.requestPermissionsAsync();
  if (!granted) throw new Error(t('auth.push.blocked'));
  const subscription = await appleSubscription(await vapidKey());
  if (subscription) await saveSubscription(subscription);
}

// throws a message fit to show the user when this device can't be set up
export const enablePush = () => (isAndroid ? subscribeUnifiedPush() : subscribeApple());

export async function disablePush() {
  const id = storage.getString(subscriptionIdKey());
  storage.remove(subscriptionIdKey());
  if (id)
    await anchor()
      .client.notifications.subscriptions({ id })
      .delete()
      .catch(() => null);

  if (isAndroid) UnifiedPush.unregisterDevice(anchor().homeServer);
}

// subscriptions go stale: endpoints change and sessions get replaced, so re-send them on start.
// registerDevice re-checks the distributor connection and replays the `registered` event, which we save.
// If the UnifiedPush app was uninstalled, this moves the device to another distributor.
export async function syncPush() {
  try {
    await enablePush();
  } catch (error) {
    console.warn('Could not refresh push subscription', error);
  }
}

export const chatPathSchema = z.string().regex(/^\/guilds(\/[^/?#\\]+)*$/);

// the path of a tapped notification's url: a bare `/guilds/...` path, `https://app.novarum.me/guilds/...`
// or `novarum://guilds/...`
function pathOf(url: string) {
  const { scheme, hostname, path } = Linking.parse(url);
  return '/' + [scheme === 'novarum' ? hostname : null, path].filter(Boolean).join('/');
}

// a tapped notification opens the chat it came from, whether the app was open, backgrounded or closed
//
// expo-unified-push builds its native notification with a PendingIntent that is an ACTION_VIEW intent on the
// payload's `url` (flags NEW_TASK | CLEAR_TASK, ExpoUPService.getOpenUrlIntent), or the plain launch intent when
// the payload has no `url`. It sends nothing to JS when tapped, so the only signal is the launch URL, which
// we read with expo-linking. Android only delivers it to us if the url is absolute and matches an intent filter
// of the app (`https://app.novarum.me/guilds...` or `novarum://...`): a relative `/guilds/...` payload url like
// the web's Web Push one can not be resolved by Android, so the backend must send an absolute url for UnifiedPush.
let coldStartHandled = false;

export function watchNotificationTaps(openUrl: (url: string) => void) {
  const open = (url: string | null | undefined) => {
    const path = chatPathSchema.safeParse(url && pathOf(url));
    if (path.success) openUrl(path.data);
  };

  // only once per app start: the shell can mount again (account switch) and must not reopen an old tap
  if (!coldStartHandled) {
    coldStartHandled = true;
    // CLEAR_TASK restarts the activity, so a tap normally arrives as the initial url
    void Linking.getInitialURL().then(open);
    // cold start from a local notification (warm taps are routed in notifications.ts)
    void Notifications.getLastNotificationResponseAsync().then((response) =>
      open(z.string().safeParse(response?.notification.request.content.data?.url).data)
    );
  }
  const link = Linking.addEventListener('url', ({ url }) => open(url));

  return () => link.remove();
}
