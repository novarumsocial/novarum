// Port of the nav and footer of apps/frontend/src/lib/components/settings-dialog.svelte
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import {
  Bell,
  ChevronRight,
  Download,
  Languages,
  LogOut,
  Palette,
  ShieldCheck,
  Smartphone,
  User,
  Volume2,
  type LucideIcon,
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, View } from 'react-native';
import { AccountSwitcher } from '@/components/account-switcher';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '@/components/avatar';
import { SettingsGroup } from '@/components/settings-group';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { anchor } from '@/lib/anchor';
import { getAnchorInfo } from '@/lib/api';
import { e2ee, useE2ee } from '@/lib/e2ee';
import { session, useSession } from '@/lib/session';

const groups: { label: string; pages: { href: string; title: string; icon: LucideIcon }[] }[] = [
  {
    label: 'You',
    pages: [
      { href: '/settings/account', title: 'Account', icon: User },
      { href: '/settings/security', title: 'Privacy & security', icon: ShieldCheck },
      { href: '/settings/devices', title: 'Devices', icon: Smartphone },
    ],
  },
  {
    label: 'App',
    pages: [
      { href: '/settings/appearance', title: 'Appearance', icon: Palette },
      { href: '/settings/notifications', title: 'Notifications', icon: Bell },
      { href: '/settings/voice', title: 'Voice & audio', icon: Volume2 },
      { href: '/settings/language', title: 'Language & time', icon: Languages },
      { href: '/settings/updates', title: 'Updates', icon: Download },
    ],
  },
];

const row = 'min-h-14 flex-row items-center gap-3 px-4 active:bg-accent';

export default function Settings() {
  const user = useSession((s) => s.user);
  const hasKey = useE2ee((s) => !!s.recoveryKey);
  const keySaved = useE2ee((s) => s.recoveryKeySaved);
  const insets = useSafeAreaInsets();
  const [anchorVersion, setAnchorVersion] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const appVersion = Application.nativeApplicationVersion ?? Constants.expoConfig?.version;
  const gitCommit: string = (Constants.expoConfig?.extra?.gitCommitHash ?? 'unknown').slice(0, 7);

  useEffect(() => {
    void getAnchorInfo(anchor().homeServer)
      .then((info) => setAnchorVersion(info.version ?? null))
      .catch(() => {});
  }, []);

  const signInAgain = `You will need to sign in again to use ${user?.homeserver ?? 'this account'}.`;
  const confirmLogout = () =>
    Alert.alert(
      'Log out?',
      hasKey
        ? `${signInAgain} Your encryption key stays on this phone unless you remove it.`
        : signInAgain,
      [
        { text: 'Cancel', style: 'cancel' },
        ...(hasKey ? [{ text: 'Remove key too', onPress: confirmForget }] : []),
        { text: 'Log out', style: 'destructive', onPress: () => void logout() },
      ]
    );

  const confirmForget = () =>
    Alert.alert(
      'Remove your encryption key?',
      keySaved
        ? 'You will need your recovery key to read your messages here again.'
        : "You haven't saved your recovery key. Without it, or another device that has it, your messages are lost. You can find it in Privacy & security.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove and log out', style: 'destructive', onPress: () => void logout(true) },
      ]
    );

  async function logout(forgetKey = false) {
    setLoggingOut(true);
    try {
      if (forgetKey && user) e2ee().forget(user.id);
      await session().logout();
      session().forget(anchor().homeServer);
      router.replace('/login');
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentContainerStyle={{ gap: 24, padding: 16, paddingBottom: insets.bottom + 32 }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Switch accounts"
        onPress={() => setSwitcherOpen(true)}
        className="min-h-16 flex-row items-center gap-3 px-1 active:opacity-70"
      >
        <Avatar
          src={user?.avatarUrl}
          bgColor={user?.avatarColor}
          name={user?.displayName || user?.username || '?'}
        />
        <View className="min-w-0 flex-1">
          <Text className="text-sm font-medium" numberOfLines={1}>
            {user?.displayName || user?.username || 'You'}
          </Text>
          <Text className="text-xs text-muted-foreground" numberOfLines={1}>
            {user?.handle || `@${user?.username ?? 'you'}`}
          </Text>
        </View>
        <Text className="text-sm text-link">Switch</Text>
      </Pressable>
      <AccountSwitcher open={switcherOpen} onClose={() => setSwitcherOpen(false)} />

      {groups.map((group) => (
        <SettingsGroup key={group.label} title={group.label}>
          {group.pages.map((page) => (
            <Pressable
              key={page.href}
              accessibilityRole="button"
              className={row}
              onPress={() => router.push(page.href as never)}
            >
              <Icon as={page.icon} size={18} className="text-muted-foreground" />
              <Text className="flex-1 text-base">{page.title}</Text>
              <Icon as={ChevronRight} size={16} className="text-muted-foreground" />
            </Pressable>
          ))}
        </SettingsGroup>
      ))}

      <SettingsGroup>
        <Pressable
          accessibilityRole="button"
          className={row}
          disabled={loggingOut}
          onPress={confirmLogout}
        >
          {loggingOut ? <Spinner /> : <Icon as={LogOut} size={18} className="text-destructive" />}
          <Text className="flex-1 text-base text-destructive">Log out</Text>
        </Pressable>
      </SettingsGroup>

      <View className="gap-0.5 px-1">
        <Text className="text-[11px] text-muted-foreground">
          Novarum v{appVersion} · Anchor {anchorVersion ?? 'unknown'}
        </Text>
        <Text
          className="self-start font-mono text-[11px] text-muted-foreground underline"
          onPress={() =>
            Linking.openURL(`https://github.com/novarumsocial/novarum/commit/${gitCommit}`)
          }
        >
          {gitCommit}
        </Text>
      </View>
    </ScrollView>
  );
}
