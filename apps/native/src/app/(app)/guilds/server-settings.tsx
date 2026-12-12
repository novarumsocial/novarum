// A server's settings, pushed over the channel list (the web's guild settings dialog)
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { GuildSettings } from '@/components/guild-settings';
import { ScreenHeader } from '@/components/screen-header';
import { Text } from '@/components/ui/text';
import { useChat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';

export default function ServerSettings() {
  const t = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const server = useChat((s) => s.servers.find((item) => item.id === id));

  return (
    <View className="flex-1 bg-background">
      <ScreenHeader>
        <Text role="heading" numberOfLines={1} className="text-base font-semibold">
          {server
            ? t('guild.settings.nameSettings', { name: server.name })
            : t('guild.sidebar.serverSettings')}
        </Text>
      </ScreenHeader>
      {server ? (
        <GuildSettings server={server} />
      ) : (
        <Text className="p-6 text-center text-sm text-muted-foreground">
          {t('guild.settings.unavailable')}
        </Text>
      )}
    </View>
  );
}
