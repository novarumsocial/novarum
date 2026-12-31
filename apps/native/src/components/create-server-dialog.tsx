// Port of apps/frontend/src/lib/components/create-server-dialog.svelte, as a bottom sheet
import { Plus } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Text } from '@/components/ui/text';
import { chat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';
import { useSettings } from '@/lib/settings';
import { cn } from '@/lib/utils';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');

export function CreateServerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const circleIcons = useSettings((s) => s.circleIcons);
  const [name, setName] = useState('');
  const [encrypted, setEncrypted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setName('');
      setEncrypted(false);
      setError('');
    }
  }, [open]);

  async function submit() {
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 32) {
      setError(t('guild.create.nameLength'));
      return;
    }
    setLoading(true);
    try {
      await chat().createServer({
        id: `srv-${Date.now()}`,
        name: trimmed,
        initials: initials(trimmed),
        down: false,
        canManageChannels: true,
        encrypted,
      });
      onClose();
    } catch {
      setError(t('guild.create.failed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('guild.sidebar.createServer')}
      subtitle={t('guild.create.subtitle')}
    >
      <View className="gap-4 px-4 pt-3 pb-2">
        <View className="items-center gap-3">
          <View
            className={cn(
              'size-16 items-center justify-center bg-primary',
              circleIcons && 'rounded-full'
            )}
          >
            <Text className="text-lg font-bold text-white">{initials(name) || 'N'}</Text>
          </View>
          <View className="w-full gap-1.5">
            <Text className="text-xs font-medium">{t('guild.create.name')}</Text>
            <Input
              sheet
              value={name}
              onChangeText={setName}
              placeholder={t('guild.create.placeholder')}
              maxLength={32}
              autoComplete="off"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={submit}
            />
          </View>
        </View>
        <View className="gap-1.5 border-t border-border pt-3">
          <View className="min-h-11 flex-row items-center justify-between gap-3">
            <Text className="text-sm font-medium">{t('encryption.guild.title')}</Text>
            <Switch
              value={encrypted}
              onValueChange={setEncrypted}
              accessibilityLabel={t('encryption.guild.title')}
            />
          </View>
          <Text className="text-xs text-muted-foreground">
            {t(encrypted ? 'encryption.guild.on' : 'encryption.guild.off')}{' '}
            {t('encryption.guild.permanent')}
          </Text>
        </View>
        {error ? <Text className="text-sm text-destructive">{error}</Text> : null}
        <View className="flex-row gap-2 border-t border-border pt-3">
          <Button variant="ghost" className="mr-auto" onPress={onClose}>
            <Text>{t('common.cancel')}</Text>
          </Button>
          <Button disabled={loading || !name.trim()} onPress={submit}>
            {loading ? <Spinner /> : <Icon as={Plus} className="text-primary-foreground" />}
            <Text>{loading ? t('guild.create.creating') : t('guild.create.title')}</Text>
          </Button>
        </View>
      </View>
    </Sheet>
  );
}
