// Port of apps/frontend/src/lib/components/invite-dialog.svelte, as a bottom sheet with the native share sheet
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Check, Copy, RefreshCw, Share2 } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Platform, Share, View } from 'react-native';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { useAnchor } from '@/lib/anchor';
import { chat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';

const inviteSchema = z.object({ invite: z.object({ code: z.string() }) });

export function InviteDialog({
  open,
  onClose,
  guildId,
}: {
  open: boolean;
  onClose: () => void;
  guildId: string;
}) {
  const t = useT();
  const homeServer = useAnchor((s) => s.homeServer);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);

  const inviteUrl = `https://app.novarum.me/i/${code}@${homeServer}`;

  async function createInvite() {
    setLoading(true);
    const invite = inviteSchema.safeParse(await chat().createGuildInvite(guildId));
    if (invite.success) setCode(invite.data.invite.code);
    setLoading(false);
  }

  async function fetchInvite() {
    setLoading(true);
    const invite = inviteSchema.safeParse(await chat().getGuildInvite(guildId));
    if (invite.success) {
      setCode(invite.data.invite.code);
      setLoading(false);
    } else await createInvite();
  }

  useEffect(() => {
    if (open && !code) void fetchInvite();
    if (!open) {
      setCopied(false);
      setCode('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function copyInvite() {
    await Clipboard.setStringAsync(inviteUrl);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('guild.sheet.invitePeople')}
      subtitle={t('guild.invite.descriptionNative')}
    >
      <View className="gap-4 px-4 pt-3 pb-2">
        <View className="gap-1.5">
          <Text className="text-xs font-medium">{t('guild.invite.link')}</Text>
          <View className="flex-row gap-2">
            <Input
              sheet
              value={code ? inviteUrl : ''}
              editable={false}
              className="flex-1 font-mono text-xs"
            />
            <Button
              variant="outline"
              size="icon"
              accessibilityLabel={t('guild.invite.copyLink')}
              onPress={copyInvite}
              disabled={loading || !code}
            >
              {loading ? <Spinner /> : <Icon as={copied ? Check : Copy} size={18} />}
            </Button>
          </View>
        </View>
        <View className="flex-row gap-2 border-t border-border pt-3">
          <Button
            variant="outline"
            className="mr-auto"
            disabled={loading}
            onPress={() => {
              setCopied(false);
              void createInvite();
            }}
          >
            <Icon as={RefreshCw} />
            <Text>{t('guild.invite.regenerate')}</Text>
          </Button>
          <Button
            disabled={loading || !code}
            // iOS shares a url and a message as two items, so it gets only the url
            onPress={() =>
              void Share.share(Platform.OS === 'ios' ? { url: inviteUrl } : { message: inviteUrl })
            }
          >
            <Icon as={Share2} className="text-primary-foreground" />
            <Text>{t('friends.share')}</Text>
          </Button>
        </View>
      </View>
    </Sheet>
  );
}
