// Port of the nav and footer of apps/frontend/src/lib/components/settings-dialog.svelte
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import {
  Bell,
  ChevronRight,
  Download,
  Heart,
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
import { CookieBadge } from '@/components/cookie-badge';
import { SettingsGroup } from '@/components/settings-group';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { anchor } from '@/lib/anchor';
import { getAnchorInfo } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { openLink } from '@/lib/navigation';
import { session, useSession } from '@/lib/session';
import { useThemeColors } from '@/lib/theme';

const groups: { label: string; pages: { href: string; title: string; icon: LucideIcon }[] }[] = [
  {
    label: 'settings.nav.you',
    pages: [
      { href: '/settings/account', title: 'settings.nav.account', icon: User },
      { href: '/settings/security', title: 'settings.nav.security', icon: ShieldCheck },
      { href: '/settings/devices', title: 'settings.nav.devices', icon: Smartphone },
    ],
  },
  {
    label: 'settings.nav.app',
    pages: [
      { href: '/settings/appearance', title: 'settings.nav.appearance', icon: Palette },
      { href: '/settings/notifications', title: 'settings.nav.notifications', icon: Bell },
      { href: '/settings/voice', title: 'settings.nav.voice', icon: Volume2 },
      { href: '/settings/language', title: 'settings.languageTime.title', icon: Languages },
      { href: '/settings/updates', title: 'settings.nav.updates', icon: Download },
    ],
  },
];

const row = 'min-h-14 flex-row items-center gap-3 px-4 active:bg-accent';

export default function Settings() {
  const t = useT();
  const user = useSession((s) => s.user);
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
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

  const confirmLogout = () =>
    Alert.alert(
      t('settings.nav.logOutTitle'),
      user?.homeserver
        ? t('settings.nav.logOutMessage', { server: user.homeserver })
        : t('settings.nav.logOutMessageFallback'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('settings.nav.logOut'), style: 'destructive', onPress: () => void logout() },
      ]
    );

  async function logout() {
    setLoggingOut(true);
    try {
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
        accessibilityHint={t('settings.nav.switchAccounts')}
        onPress={() => setSwitcherOpen(true)}
        className="min-h-16 flex-row items-center gap-3 rounded-leaf bg-card p-4 active:bg-accent"
      >
        <Avatar
          src={user?.avatarUrl}
          bgColor={user?.avatarColor}
          name={user?.displayName || user?.username || '?'}
          className="size-12"
          textClassName="text-lg"
        />
        <View className="min-w-0 flex-1">
          <Text className="text-base font-semibold" numberOfLines={1}>
            {user?.displayName || user?.username || t('settings.nav.you')}
          </Text>
          <Text className="text-xs text-muted-foreground" numberOfLines={1}>
            {user?.handle || `@${user?.username ?? 'you'}`}
          </Text>
        </View>
        <Text className="text-sm font-medium text-link">{t('settings.nav.switch')}</Text>
      </Pressable>
      <AccountSwitcher open={switcherOpen} onClose={() => setSwitcherOpen(false)} />

      {groups.map((group) => (
        <SettingsGroup key={group.label} title={t(group.label)}>
          {group.pages.map((page) => (
            <Pressable
              key={page.href}
              accessibilityRole="button"
              className={row}
              onPress={() => router.push(page.href as never)}
            >
              <Icon as={page.icon} size={18} className="text-muted-foreground" />
              <Text className="flex-1 text-base">{t(page.title)}</Text>
              <Icon as={ChevronRight} size={16} className="text-muted-foreground" />
            </Pressable>
          ))}
        </SettingsGroup>
      ))}

      <Pressable
        accessibilityRole="link"
        onPress={() => openLink('https://novarum.me/donate')}
        className="flex-row items-center gap-3 rounded-xl bg-primary/15 p-3 active:scale-[0.97] active:bg-primary/25 dark:bg-primary/30 dark:active:bg-primary/45"
      >
        <CookieBadge icon={Heart} size={44} iconSize={18} fill={colors['primary-foreground']} />
        <View className="min-w-0 flex-1">
          <Text className="font-semibold">{t('settings.nav.donate')}</Text>
          <Text className="text-xs text-muted-foreground">{t('settings.nav.donateHint')}</Text>
        </View>
      </Pressable>

      <SettingsGroup>
        <Pressable
          accessibilityRole="button"
          className={row}
          disabled={loggingOut}
          onPress={confirmLogout}
        >
          {loggingOut ? <Spinner /> : <Icon as={LogOut} size={18} className="text-destructive" />}
          <Text className="flex-1 text-base text-destructive">{t('settings.nav.logOut')}</Text>
        </Pressable>
      </SettingsGroup>

      <View className="gap-0.5 px-1">
        <Text className="text-[11px] text-muted-foreground">
          {t('settings.nav.appVersions', {
            version: appVersion ?? '',
            anchor: anchorVersion ?? t('settings.nav.unknown'),
          })}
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
