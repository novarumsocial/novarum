// Port of apps/frontend/src/lib/components/encryption-notice.svelte
import { router } from 'expo-router';
import { KeyRound, ShieldAlert, Users, type LucideIcon } from 'lucide-react-native';
import { View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useE2ee } from '@/lib/e2ee';
import { useT } from '@/lib/i18n';

type Notice = { icon: LucideIcon; text: string; action?: string };

export function EncryptionNotice({ channelId }: { channelId: string }) {
  const t = useT();
  const error = useE2ee((s) => s.error);
  const status = useE2ee((s) => s.status);
  const recoveryKeySaved = useE2ee((s) => s.recoveryKeySaved);
  const excluded = useE2ee((s) => s.excluded[channelId]);

  const describe = (): Notice | null => {
    if (error) return { icon: ShieldAlert, text: t('encryption.notice.error', { error }) };
    if (status === 'locked') {
      return {
        icon: ShieldAlert,
        text: t('encryption.notice.locked'),
        action: t('encryption.notice.enterKey'),
      };
    }
    if (!recoveryKeySaved) {
      return {
        icon: KeyRound,
        text: t('encryption.notice.saveKey'),
        action: t('encryption.notice.showKey'),
      };
    }
    if (excluded?.length) {
      const first = excluded.slice(0, 3).join(', ');
      const more = excluded.length - 3;
      const names = more > 0 ? t('encryption.notice.more', { names: first, more }) : first;
      return {
        icon: Users,
        text: t('encryption.notice.excluded', { names }),
      };
    }
    return null;
  };

  const notice = describe();
  if (!notice) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      className="flex-row items-center gap-3 border-t border-border bg-muted/30 px-3 py-2"
    >
      <Icon as={notice.icon} size={16} className="text-muted-foreground" />
      <Text className="min-w-0 flex-1 text-xs text-muted-foreground">{notice.text}</Text>
      {notice.action && (
        <Button variant="outline" size="sm" onPress={() => router.push('/settings/security')}>
          <Text>{notice.action}</Text>
        </Button>
      )}
    </View>
  );
}
