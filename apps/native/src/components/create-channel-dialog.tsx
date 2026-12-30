// Port of apps/frontend/src/lib/components/create-channel-dialog.svelte, as a bottom sheet
import { Hash, Plus, Volume2 } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { useT } from '@/lib/i18n';
import type { Channel } from '@/lib/types/chat';
import { cn } from '@/lib/utils';

const channelSlug = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-\s]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 32);

export function CreateChannelDialog({
  open,
  onClose,
  categoryLabel,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  categoryLabel?: string;
  onCreate?: (channel: Channel) => Promise<unknown>;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const [type, setType] = useState<Channel['type']>('TEXT');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setName('');
      setType('TEXT');
      setError('');
    }
  }, [open]);

  async function submit() {
    const slug = channelSlug(name);
    if (slug.length < 2) {
      setError(t('channel.create.nameLength'));
      return;
    }
    setLoading(true);
    try {
      await onCreate?.({
        id: `chn-${Date.now()}`,
        name: slug,
        unread: false,
        lastReadMessageId: null,
        mention: 0,
        type,
      });
      onClose();
    } catch {
      setError(t('channel.create.failed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('channel.sheet.create')}
      subtitle={
        categoryLabel
          ? t('channel.create.description', { category: categoryLabel })
          : t('channel.create.descriptionServer')
      }
    >
      <View className="gap-4 px-5 pt-1 pb-2">
        <View className="gap-1.5">
          <Text className="text-xs font-medium">{t('channel.create.name')}</Text>
          <Input
            sheet
            value={name}
            onChangeText={setName}
            placeholder={t('channel.create.placeholder')}
            maxLength={32}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={submit}
          />
        </View>
        <View className="gap-2">
          <Text className="text-xs font-medium">{t('channel.create.type')}</Text>
          <View className="flex-row gap-2">
            {(
              [
                ['TEXT', 'channel.create.text', Hash],
                ['VOICE', 'channel.create.voice', Volume2],
              ] as const
            ).map(([value, label, icon]) => (
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ selected: type === value }}
                key={value}
                onPress={() => setType(value)}
                className={cn(
                  'min-h-12 flex-1 flex-row items-center gap-2 rounded-xl border border-border px-3 active:bg-accent',
                  type === value && 'border-primary bg-primary/15'
                )}
              >
                <Icon
                  as={icon}
                  className={type === value ? 'text-link' : 'text-muted-foreground'}
                />
                <Text className="text-sm">{t(label)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        {error ? <Text className="text-sm text-destructive">{error}</Text> : null}
        <View className="flex-row gap-2 border-t border-border pt-3">
          <Button variant="ghost" className="mr-auto" onPress={onClose}>
            <Text>{t('common.cancel')}</Text>
          </Button>
          <Button disabled={loading || !name.trim()} onPress={submit}>
            {loading ? <Spinner /> : <Icon as={Plus} className="text-primary-foreground" />}
            <Text>{loading ? t('guild.create.creating') : t('channel.sheet.create')}</Text>
          </Button>
        </View>
      </View>
    </Sheet>
  );
}
