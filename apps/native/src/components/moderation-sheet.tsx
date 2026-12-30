// Port of apps/frontend/src/lib/components/moderation-dialog.svelte
import { useState } from 'react';
import { View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { Text } from '@/components/ui/text';
import { useT } from '@/lib/i18n';
import { moderation, useModeration } from '@/lib/moderation';

export function ModerationSheet() {
  const t = useT();
  const pending = useModeration((s) => s.pending);
  const busy = useModeration((s) => s.busy);
  const error = useModeration((s) => s.error);
  const [reason, setReason] = useState('');

  const who =
    pending && pending.kind !== 'leave'
      ? pending.member.displayName || pending.member.username
      : '';
  const copy = !pending
    ? { title: '', description: '', action: '' }
    : pending.kind === 'leave'
      ? {
          title: t('moderation.leave.title', { name: pending.server.name }),
          description: t('moderation.leave.description'),
          action: t('guild.sidebar.leaveServer'),
        }
      : pending.kind === 'kick'
        ? {
            title: t('moderation.kick.title', { name: who }),
            description: t('moderation.kick.description', {
              name: who,
              server: pending.server.name,
            }),
            action: t('guild.settings.kick'),
          }
        : {
            title: t('moderation.ban.title', { name: who }),
            description: t('moderation.ban.descriptionNative', {
              name: who,
              server: pending.server.name,
            }),
            action: t('guild.settings.ban'),
          };

  const close = () => {
    moderation().cancel();
    setReason('');
  };

  return (
    <Sheet open={!!pending} onClose={close} title={copy.title} subtitle={copy.description}>
      <View className="gap-3 px-4 pt-3 pb-2">
        {pending?.kind === 'ban' && (
          <Input
            sheet
            value={reason}
            onChangeText={setReason}
            maxLength={512}
            placeholder={t('moderation.reasonOptional')}
            accessibilityLabel={t('moderation.banReason')}
          />
        )}
        {error ? (
          <Text className="text-sm text-destructive" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <Button
          variant="destructive"
          disabled={busy}
          onPress={async () => {
            await moderation().confirm(reason.trim());
            if (!moderation().pending) setReason('');
          }}
        >
          <Text>{copy.action}</Text>
        </Button>
        <Button variant="outline" onPress={close}>
          <Text>{t('common.cancel')}</Text>
        </Button>
      </View>
    </Sheet>
  );
}
