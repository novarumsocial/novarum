// Port of apps/frontend/src/lib/components/app-shell.svelte, the boot part
import { router, Stack, type Href } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { InitialLoader } from '@/components/initial-loader';
import { chat } from '@/lib/chat-state';
import { friends } from '@/lib/friends';
import { dms } from '@/lib/dms';
import { useIncomingShare } from '@/lib/incoming-share';
import { notificationSettings } from '@/lib/notification-settings';
import { setBadgeCount } from '@/lib/notifications';
import { syncPush, watchNotificationTaps } from '@/lib/push';
import { realtime } from '@/lib/realtime';
import { session, useSession } from '@/lib/session';
import { useSettings } from '@/lib/settings';
import { useUnreadTotal } from '@/lib/unread';
import { voice } from '@/lib/voice';

const screenOptions = { headerShown: false };

// the app icon badge, in its own component so unread changes don't re-render the whole app
function BadgeSync() {
  const unreadTotal = useUnreadTotal();
  useEffect(() => {
    void setBadgeCount(unreadTotal);
  }, [unreadTotal]);
  return null;
}

export default function AppLayout() {
  const user = useSession((s) => s.user);
  const epoch = useSession((s) => s.epoch);
  const pushNotifications = useSettings((s) => s.pushNotifications);
  const [booting, setBooting] = useState(true);
  const [bootFinished, setBootFinished] = useState(false);
  const pushSynced = useRef(false);

  // runs again when the account changes (`epoch`): the web reloads the page, here every store is reset
  useEffect(() => {
    let cancelled = false;
    setBooting(true);
    setBootFinished(false);
    pushSynced.current = false;

    async function boot() {
      // everything starts at once: waiting for the session first cost a whole round trip on every launch
      const signedIn = session().refresh();
      const loading = Promise.all([
        chat().loadInitialData(signedIn),
        friends().load(),
        notificationSettings().load(),
      ]);
      if (!(await signedIn)) {
        // dismissTo: opened over the login screen, go back to that one instead of stacking a second one
        if (!cancelled) router.dismissTo('/login');
        return;
      }

      await loading;
      if (cancelled) return;
      setBootFinished(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (!cancelled) setBooting(false);
    }

    const disconnect = realtime().connect();
    void boot();

    return () => {
      cancelled = true;
      disconnect();
      void voice().leave();
      chat().reset();
      dms().reset();
      friends().reset();
      notificationSettings().clear();
      void setBadgeCount(0);
    };
  }, [epoch]);

  // push subscriptions go stale (endpoints change, sessions get replaced), so renew them once per start
  useEffect(() => {
    if (booting || pushSynced.current || !pushNotifications) return;
    pushSynced.current = true;
    void syncPush();
  }, [booting, pushNotifications]);

  // a share that had to wait for you to sign in; otherwise its screen is already open
  useEffect(() => {
    if (!booting && useIncomingShare.getState().share) router.navigate('/guilds/share');
  }, [booting]);

  // navigate (not push): expo-router already opens the same link when it launched or resumed the app
  useEffect(() => watchNotificationTaps((url) => router.navigate(url as Href)), []);

  if (booting) return <InitialLoader finished={bootFinished} />;
  if (!user) return null;
  return (
    <>
      <BadgeSync />
      <Stack screenOptions={screenOptions} />
    </>
  );
}
