// Native-only (the plan's "mini call view"): a compact bar under the ScreenHeader while you are in a call
// somewhere else, so it takes its own space instead of covering the chat. Tap it to go back to the call; mute and leave work from here. The hub has no bar,
// its user area already shows the call.
import { Mic, MicOff, PhoneOff, Volume2 } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { channelPath, selectActiveChannel, useChannelName, useChat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';
import { goto } from '@/lib/navigation';
import { selectConnected, useVoice, voice } from '@/lib/voice';

export function MiniCall() {
  const t = useT();
  const channelId = useVoice((s) => s.channelId);
  const name = useChannelName(channelId) ?? t('userArea.voiceChannel');
  // the hub, or the call's own channel, is on screen
  const hidden = useChat((s) => s.route.kind === 'home' || selectActiveChannel(s) === channelId);
  const connected = useVoice(selectConnected);
  const selfMuted = useVoice((s) => s.selfMuted);

  if (!connected || hidden || !channelId) return null;

  return (
    <View className="mx-2 mb-2 flex-row items-center border border-border bg-card rounded-full pl-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('voice.miniCall.returnToCall', { name })}
        onPress={() => goto(channelPath(channelId))}
        className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2 px-3 active:opacity-70"
      >
        <Icon as={Volume2} size={16} className="text-success" />
        <Text className="min-w-0 flex-1 text-sm font-medium" numberOfLines={1}>
          {name}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={selfMuted ? t('voice.controls.unmute') : t('voice.controls.mute')}
        accessibilityState={{ selected: selfMuted }}
        onPress={() => void voice().setMuted(!selfMuted)}
        className="size-11 items-center justify-center active:bg-accent rounded-full"
      >
        <Icon
          as={selfMuted ? MicOff : Mic}
          size={18}
          className={selfMuted ? 'text-destructive' : 'text-muted-foreground'}
        />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('voice.controls.leaveCall')}
        onPress={() => void voice().leave()}
        className="size-11 items-center justify-center active:bg-destructive/15 rounded-full"
      >
        <Icon as={PhoneOff} size={18} className="text-destructive" />
      </Pressable>
    </View>
  );
}
