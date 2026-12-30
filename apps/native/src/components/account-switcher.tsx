// Port of the account popover in apps/frontend/src/lib/components/user-area.svelte, as a bottom sheet
import { router } from 'expo-router';
import { Check, Plus, X } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { useAnchor } from '@/lib/anchor';
import { useT } from '@/lib/i18n';
import { session, useSession } from '@/lib/session';
import { Avatar } from './avatar';
import { Icon } from './ui/icon';
import { Sheet } from './ui/sheet';
import { Text } from './ui/text';

export function AccountSwitcher({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const accounts = useSession((s) => s.accounts);
  const homeServer = useAnchor((s) => s.homeServer);

  // switching re-boots the app shell on the new homeserver (the web reloads the page); go home first,
  // while the shell can still navigate, so the old account's channel is not the route that comes back
  const switchTo = async (server: string) => {
    onClose();
    router.replace('/guilds');
    await session().switchAccount(server);
  };

  return (
    <Sheet open={open} onClose={onClose} title={t('settings.accounts.title')}>
      {accounts.map((account) => {
        const active = account.homeServer === homeServer;
        return (
          <View key={account.homeServer} className="flex-row items-center">
            <Pressable
              accessibilityRole="button"
              disabled={active}
              onPress={() => switchTo(account.homeServer)}
              className={`mx-2 min-h-14 flex-1 flex-row items-center gap-3 rounded-xl px-3 ${active ? 'bg-accent/50' : 'active:bg-accent'}`}
            >
              <Avatar
                src={account.avatarUrl}
                name={account.displayName || account.username}
                bgColor={account.avatarColor}
                className="size-9"
              />
              <View className="flex-1">
                <Text className="text-sm font-medium" numberOfLines={1}>
                  {account.displayName || account.username}
                </Text>
                <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                  {account.homeServer}
                </Text>
              </View>
              {active && <Icon as={Check} size={18} className="text-link" />}
            </Pressable>
            {!active && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('settings.accounts.forget', { server: account.homeServer })}
                onPress={() => session().forget(account.homeServer)}
                className="mr-2 h-14 w-12 items-center justify-center rounded-xl active:bg-accent"
              >
                <Icon as={X} size={16} className="text-muted-foreground" />
              </Pressable>
            )}
          </View>
        );
      })}
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          onClose();
          router.push('/login?add=1');
        }}
        className="mx-2 min-h-14 flex-row items-center gap-3 rounded-xl px-3 active:bg-accent"
      >
        <View className="size-9 items-center justify-center">
          <Icon as={Plus} size={18} className="text-muted-foreground" />
        </View>
        <Text className="text-sm">{t('settings.accounts.add')}</Text>
      </Pressable>
    </Sheet>
  );
}
