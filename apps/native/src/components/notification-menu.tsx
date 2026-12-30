// Port of apps/frontend/src/lib/components/notification-menu.svelte
import { AtSign, Bell, BellOff, Clock, RotateCcw } from 'lucide-react-native';
import { View } from 'react-native';
import type { NotificationLevel } from 'anchor/notification-level';
import { Separator } from '@/components/ui/separator';
import { Sheet } from '@/components/ui/sheet';
import { SheetItem } from '@/components/ui/sheet-item';
import { Text } from '@/components/ui/text';
import { useNotificationSettings } from '@/lib/notification-settings';
import { useT } from '@/lib/i18n';

const mutes: [string, number | null][] = [
  ['notifications.sheet.oneHour', 1],
  ['notifications.sheet.eightHours', 8],
  ['notifications.sheet.twentyFourHours', 24],
  ['notifications.sheet.untilOn', null],
];

const levels: [string, NotificationLevel, typeof Bell][] = [
  ['notifications.sheet.allMessages', 'ALL', Bell],
  ['notifications.sheet.onlyMentions', 'MENTIONS', AtSign],
  ['notifications.sheet.nothing', 'NONE', BellOff],
];

// the "Mute" and "Notify" entries of a long-press menu, for a guild, channel or DM.
export function NotificationMenu({
  open,
  onClose,
  targetId,
  guildId = null,
  noun,
}: {
  open: boolean;
  onClose: () => void;
  targetId: string;
  guildId?: string | null;
  noun: 'Server' | 'Channel' | 'Conversation';
}) {
  const t = useT();
  // a guild is its own parent here, so it falls back to the guild default (mentions)
  const level = useNotificationSettings((s) =>
    s.level({ channelId: targetId, guildId: noun === 'Server' ? targetId : guildId })
  );
  const muted = useNotificationSettings((s) => s.isMuted(targetId));
  const hasSetting = useNotificationSettings((s) => !!s.entries[targetId]);
  const { mute, unmute, set, reset } = useNotificationSettings.getState();

  // run the change, then close the sheet
  const then = (action: () => unknown) => () => {
    void action();
    onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} title={t('guild.sheet.notificationSettings')}>
      <Text className="px-4 pt-3 pb-1 text-sm text-muted-foreground">
        {t(`notifications.sheet.${muted ? 'muted' : 'mute'}${noun}`)}
      </Text>
      {muted && (
        <SheetItem
          icon={BellOff}
          label={t('notifications.menu.unmute')}
          onPress={then(() => unmute(targetId, level))}
        />
      )}
      {mutes.map(([label, hours]) => (
        <SheetItem
          key={label}
          icon={Clock}
          label={t(label)}
          onPress={then(() => mute(targetId, hours, level))}
        />
      ))}
      <View className="py-1">
        <Separator />
      </View>
      <Text className="px-4 pt-2 pb-1 text-sm text-muted-foreground">
        {t('notifications.menu.notify')}
      </Text>
      {levels.map(([label, value, icon]) => (
        <SheetItem
          key={value}
          icon={icon}
          selected={value === level}
          label={t(label)}
          onPress={then(() => set(targetId, { level: value }, level))}
        />
      ))}
      {hasSetting && (
        <SheetItem
          icon={RotateCcw}
          label={t('notifications.sheet.useDefault')}
          onPress={then(() => reset(targetId))}
        />
      )}
    </Sheet>
  );
}
