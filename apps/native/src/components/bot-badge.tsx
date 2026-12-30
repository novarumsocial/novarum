// Port of apps/frontend/src/lib/components/bot-badge.svelte
import { View } from 'react-native';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { Text } from './ui/text';

export function BotBadge({ className }: { className?: string }) {
  const t = useT();
  return (
    <View
      className={cn('h-4 shrink-0 justify-center rounded bg-primary px-1', className)}
      accessibilityLabel={t('chat.botBadge.label')}
    >
      <Text className="text-[10px] font-semibold leading-3 text-primary-foreground">
        {t('chat.botBadge.label')}
      </Text>
    </View>
  );
}
