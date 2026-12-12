// Port of the web's settings-dialog.svelte shell: a stack with one page per tab, under the same ScreenHeader as
// every other pushed screen
import { Stack } from 'expo-router';
import { ScreenHeader } from '@/components/screen-header';
import { Text } from '@/components/ui/text';
import { useT } from '@/lib/i18n';
import { useThemeColors } from '@/lib/theme';

export default function SettingsLayout() {
  const colors = useThemeColors();
  const t = useT();
  return (
    <Stack
      screenOptions={{
        header: ({ options }) => (
          <ScreenHeader>
            <Text role="heading" numberOfLines={1} className="text-base font-semibold">
              {options.title}
            </Text>
          </ScreenHeader>
        ),
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="index" options={{ title: t('settings.nav.title') }} />
      <Stack.Screen name="account" options={{ title: t('settings.nav.account') }} />
      <Stack.Screen name="security" options={{ title: t('settings.nav.security') }} />
      <Stack.Screen name="devices" options={{ title: t('settings.nav.devices') }} />
      <Stack.Screen name="appearance" options={{ title: t('settings.nav.appearance') }} />
      <Stack.Screen name="notifications" options={{ title: t('settings.nav.notifications') }} />
      <Stack.Screen name="voice" options={{ title: t('settings.nav.voice') }} />
      <Stack.Screen name="language" options={{ title: t('settings.languageTime.title') }} />
      <Stack.Screen name="updates" options={{ title: t('settings.nav.updates') }} />
    </Stack>
  );
}
