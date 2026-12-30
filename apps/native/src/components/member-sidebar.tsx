// Port of apps/frontend/src/lib/components/member-sidebar.svelte
// Differences: a search field filters by name or handle, and each row shows the handle (display names repeat);
// the web's right-click menu is a long-press sheet with just Kick and Ban, shown to those who may use them
import { FlashList } from '@shopify/flash-list';
import * as Haptics from 'expo-haptics';
import { Ban, UserRoundX, Users } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar, useIconRadius } from '@/components/avatar';
import { ProfileCard } from '@/components/profile-card';
import { SearchField } from '@/components/search-field';
import { Icon } from '@/components/ui/icon';
import { Sheet } from '@/components/ui/sheet';
import { SheetItem } from '@/components/ui/sheet-item';
import { Text } from '@/components/ui/text';
import { BotBadge } from '@/components/bot-badge';
import { selectCurrentServer, useChat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';
import { canModerate, moderation } from '@/lib/moderation';
import type { Author } from '@/lib/types/chat';
import { cn } from '@/lib/utils';

type Row = { kind: 'title'; label: string; online: boolean } | { kind: 'member'; member: Author };

const handle = (member: Author) => `@${member.username}:${member.server}`;

// the members screen on phones, the right column next to the chat on tablets
export function MemberSidebar({ members }: { members: Author[] }) {
  const t = useT();
  const iconRadius = useIconRadius();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const server = useChat(selectCurrentServer);
  const [target, setTarget] = useState<Author | null>(null);
  const act = (kind: 'kick' | 'ban') => {
    if (server && target) moderation().ask({ kind, server, member: target });
    setTarget(null);
  };

  const needle = query.trim().toLowerCase();
  const matching = needle
    ? members.filter((member) =>
        `${member.displayName ?? ''} ${handle(member)}`.toLowerCase().includes(needle)
      )
    : members;
  const online = matching.filter((member) => member.status !== 'OFFLINE');
  const offline = matching.filter((member) => member.status === 'OFFLINE');
  const rows: Row[] = [
    { kind: 'title', label: t('members.online', { count: online.length }), online: true },
    ...online.map((member) => ({ kind: 'member' as const, member })),
    ...(offline.length > 0
      ? [
          {
            kind: 'title' as const,
            label: t('members.offline', { count: offline.length }),
            online: false,
          },
          ...offline.map((member) => ({ kind: 'member' as const, member })),
        ]
      : []),
  ];

  // you are always one of them, so none at all means they haven't arrived yet
  if (members.length === 0) {
    return (
      <View
        accessibilityLabel={t('members.loading')}
        className="flex-1 gap-6 bg-background px-5 pt-14"
      >
        {['w-32', 'w-24', 'w-40', 'w-28'].map((width) => (
          <View key={width} className="flex-row items-center gap-3">
            <View className={cn('size-9 animate-pulse bg-muted', iconRadius)} />
            <View className={cn('h-3.5 animate-pulse rounded-full bg-muted', width)} />
          </View>
        ))}
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <FlashList
        data={rows}
        getItemType={(row) => row.kind}
        keyExtractor={(row) => (row.kind === 'title' ? row.label : row.member.userId)}
        contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 12 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListHeaderComponent={
          members.length > 8 ? (
            <SearchField
              placeholder={t('members.search')}
              value={query}
              onChangeText={setQuery}
              className="mb-2"
            />
          ) : null
        }
        renderItem={({ item }) => {
          if (item.kind === 'title') {
            return (
              <View
                className={cn('min-h-9 flex-row items-center gap-1.5 px-2', !item.online && 'mt-3')}
              >
                {item.online && <Icon as={Users} size={14} className="text-muted-foreground" />}
                <Text className="text-[13px] font-semibold text-muted-foreground">
                  {item.label}
                </Text>
              </View>
            );
          }
          const { member } = item;
          const name = member.displayName || member.username;
          const offline = member.status === 'OFFLINE';
          return (
            <ProfileCard
              user={member}
              className="rounded-xl active:bg-muted/60"
              onLongPress={
                server && canModerate(server, member)
                  ? () => {
                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                      setTarget(member);
                    }
                  : undefined
              }
            >
              <View className="min-h-14 flex-row items-center gap-3 px-2">
                <View className={cn(offline && 'opacity-60')}>
                  <Avatar
                    src={member.avatarUrl}
                    name={name}
                    bgColor={member.avatarColor}
                    className="size-9"
                  />
                  {!offline && (
                    <View className="absolute -right-0.5 -bottom-0.5 size-3.5 rounded-full border-2 border-background bg-success" />
                  )}
                </View>
                <View className="min-w-0 flex-1">
                  <View className="flex-row items-center gap-1.5">
                    <Text
                      numberOfLines={1}
                      className={cn('shrink text-base', offline && 'text-muted-foreground')}
                    >
                      {name}
                    </Text>
                    {member.isBot && <BotBadge />}
                  </View>
                  <Text numberOfLines={1} className="text-xs text-muted-foreground">
                    {handle(member)}
                  </Text>
                </View>
              </View>
            </ProfileCard>
          );
        }}
      />
      <Sheet
        open={!!target}
        onClose={() => setTarget(null)}
        title={target ? target.displayName || target.username : undefined}
      >
        <SheetItem
          icon={UserRoundX}
          label={t('guild.settings.kick')}
          destructive
          onPress={() => act('kick')}
        />
        <SheetItem
          icon={Ban}
          label={t('guild.settings.ban')}
          destructive
          onPress={() => act('ban')}
        />
      </Sheet>
    </View>
  );
}
