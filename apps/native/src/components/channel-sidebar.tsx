// Port of apps/frontend/src/lib/components/channel-sidebar.svelte
// Differences: long-press a channel for a sheet (the web's right-click menu); channels move with "Move up /
// Move down" instead of drag and drop; web stubs (leave guild, delete, pin, duplicate, mark as read) are hidden.
// Every server action lives in the sheet under the server name (only Invite gets a shortcut); "Copy … ID" needs
// developer mode; collapsed categories are remembered per server.
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  ChevronDown,
  ChevronRight,
  Hash,
  Lock,
  HeadphoneOff,
  IdCardLanyard,
  Link,
  Megaphone,
  MicOff,
  Pencil,
  Plus,
  Settings,
  UserRoundPlus,
  Video,
  Volume2,
  LogOut,
} from 'lucide-react-native';
import { memo, useEffect, useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '@/components/avatar';
import { CreateChannelDialog } from '@/components/create-channel-dialog';
import { EditChannelDialog } from '@/components/edit-channel-dialog';
import { InviteDialog } from '@/components/invite-dialog';
import { NotificationMenu } from '@/components/notification-menu';
import { ProfileCard } from '@/components/profile-card';
import { Icon } from '@/components/ui/icon';
import { Sheet } from '@/components/ui/sheet';
import { SheetItem } from '@/components/ui/sheet-item';
import { Text } from '@/components/ui/text';
import { chat, guildPath, lastGuildChannel, useChat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';
import { moderation } from '@/lib/moderation';
import { goto } from '@/lib/navigation';
import { useNotificationSettings } from '@/lib/notification-settings';
import { useSettings } from '@/lib/settings';
import { storage } from '@/lib/storage';
import { toast } from '@/lib/toast';
import type { Author, Channel, ChannelCategory, Server } from '@/lib/types/chat';
import { fallbackAvatarBg, initialsFor } from '@/lib/voice-layout';
import { useVoice } from '@/lib/voice';
import { cn } from '@/lib/utils';

const collapsedKey = (serverId: string) => `collapsed-categories:${serverId}`;
const loadCollapsed = (serverId: string): Record<string, boolean> =>
  Object.fromEntries(
    (storage.getString(collapsedKey(serverId)) ?? '')
      .split(',')
      .filter(Boolean)
      .map((id) => [id, true])
  );

type Row =
  | { kind: 'category'; category: ChannelCategory }
  | { kind: 'channel'; channel: Channel; category: ChannelCategory };
type Menu = 'guild' | 'guildNotify' | 'channel' | 'channelNotify' | 'invite' | 'create' | 'edit';

// memo: see GuildSidebar
export const ChannelSidebar = memo(function ChannelSidebar({
  server,
  categories,
  onSelectChannel,
  members = [],
  voiceStates = {},
}: {
  server: Server;
  categories: ChannelCategory[];
  onSelectChannel: (id: string) => void;
  members?: Author[];
  voiceStates?: Record<string, { userId: string; name: string | null }[]>;
}) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const circleIcons = useSettings((s) => s.circleIcons);
  const developerMode = useSettings((s) => s.developerMode);
  const voiceChannelId = useVoice((s) => s.channelId);
  const voiceUserStates = useVoice((s) => s.voiceStates);
  const levels = useNotificationSettings((s) => s.entries); // re-render when levels change
  useChat((s) => s.route); // re-render when you come back from a channel, to mark it as the last one
  const lastChannel = lastGuildChannel(server.id);
  const [collapsed, setCollapsed] = useState(() => loadCollapsed(server.id));
  useEffect(() => setCollapsed(loadCollapsed(server.id)), [server.id]);
  const toggleCategory = (id: string) =>
    setCollapsed((current) => {
      const next = { ...current, [id]: !current[id] };
      const ids = Object.keys(next).filter((key) => next[key]);
      storage.set(collapsedKey(server.id), ids.join(','));
      return next;
    });
  const [menu, setMenu] = useState<Menu | null>(null);
  const [category, setCategory] = useState<ChannelCategory | null>(null);
  const [channel, setChannel] = useState<Channel | null>(null);
  const closeIf = (name: Menu) => () => setMenu((current) => (current === name ? null : current));
  const open = (name: Menu, next?: { channel?: Channel; category?: ChannelCategory }) => {
    if (next?.channel) setChannel(next.channel);
    if (next?.category) setCategory(next.category);
    setMenu(name);
  };

  const rows: Row[] = categories.flatMap((cat) => [
    { kind: 'category' as const, category: cat },
    ...(collapsed[cat.id]
      ? []
      : cat.channels.map((ch) => ({ kind: 'channel' as const, channel: ch, category: cat }))),
  ]);

  const memberFor = (userId: string) => members.find((member) => member.userId === userId);
  const nameFor = (userId: string) => {
    const member = memberFor(userId);
    return member?.displayName || member?.username || userId;
  };

  function voiceUsersFor(channelId: string) {
    const users = [...(voiceStates[channelId] ?? [])];
    if (voiceChannelId === channelId) {
      for (const userId of voiceUserStates.keys()) {
        if (!users.some((user) => user.userId === userId)) {
          users.push({ userId, name: nameFor(userId) });
        }
      }
    }
    return users;
  }

  // swap a channel with its neighbour inside its category, then save the order of all channels
  function move(by: -1 | 1) {
    if (!channel || !category) return;
    const ids = categories.flatMap((cat) => {
      const list = cat.channels.map((item) => item.id);
      const index = list.indexOf(channel.id);
      if (cat.id === category.id && list[index + by]) {
        [list[index], list[index + by]] = [list[index + by]!, list[index]!];
      }
      return list;
    });
    chat().reorderChannels(server.id, ids);
    void chat().saveChannelOrder(server.id, ids);
    setMenu(null);
  }

  const copy = (text: string, message: string) => {
    void Clipboard.setStringAsync(text);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    toast(message);
    setMenu(null);
  };

  // locks or unlocks the channel for everyone, so it asks first
  const toggleOwnerOnly = (target: Channel) => {
    setMenu(null);
    const lock = !target.ownerOnly;
    Alert.alert(
      t(lock ? 'channel.sheet.lockTitle' : 'channel.sheet.unlockTitle', {
        name: target.label || target.name,
      }),
      t(lock ? 'channel.sheet.lockMessage' : 'channel.sheet.unlockMessage'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t(lock ? 'channel.sheet.lock' : 'channel.sheet.unlock'),
          style: lock ? 'destructive' : 'default',
          onPress: () => void chat().setOwnerOnly(server.id, target.id, lock),
        },
      ]
    );
  };

  const siblings = category?.channels ?? [];
  const position = channel ? siblings.findIndex((item) => item.id === channel.id) : -1;

  function renderChannel({ channel: ch }: { channel: Channel }) {
    const target = { channelId: ch.id, guildId: server.id };
    const showMention = ch.mention > 0 && useNotificationSettings.getState().showsMentions(target);
    const showUnread = ch.unread && useNotificationSettings.getState().showsUnread(target);
    const highlighted = showUnread || showMention;
    const current = ch.id === lastChannel || ch.id === voiceChannelId;
    const connected = ch.type === 'VOICE' ? voiceUsersFor(ch.id) : [];

    return (
      <View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(
            `channel.sidebar.a11y.${ch.type === 'VOICE' ? 'voice' : 'channel'}${showMention ? 'Mentions' : showUnread ? 'Unread' : ''}`,
            { name: ch.label || ch.name, count: ch.mention }
          )}
          onPress={() => onSelectChannel(ch.id)}
          onLongPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            open('channel', {
              channel: ch,
              category: categories.find((cat) => cat.channels.some((item) => item.id === ch.id)),
            });
          }}
          className={cn(
            'mx-2 min-h-11 flex-row items-center gap-2.5 px-2.5 active:bg-accent',
            current && 'bg-accent'
          )}
        >
          {highlighted && !current && (
            <View
              pointerEvents="none"
              className="absolute top-1/2 -left-2 -mt-1 h-2 w-1 rounded-r-full bg-foreground"
            />
          )}
          <Icon
            as={ch.type === 'VOICE' ? Volume2 : Hash}
            size={20}
            className={
              current || highlighted ? 'text-sidebar-foreground' : 'text-muted-foreground/70'
            }
          />
          <Text
            numberOfLines={1}
            className={cn(
              'flex-1 text-[15px]',
              current || highlighted ? 'text-sidebar-foreground' : 'text-muted-foreground',
              (highlighted || current) && 'font-semibold'
            )}
          >
            {ch.label || ch.name}
          </Text>
          {ch.ownerOnly && (
            <Icon
              as={Lock}
              size={14}
              className="text-muted-foreground"
              accessibilityLabel={t('channel.sidebar.locked')}
            />
          )}
          {showMention ? (
            <View
              className={cn(
                'h-5 min-w-5 items-center justify-center bg-sidebar-primary px-1',
                circleIcons && 'rounded-full'
              )}
            >
              <Text className="text-xs font-bold text-sidebar-primary-foreground">
                {ch.mention > 99 ? '99+' : ch.mention}
              </Text>
            </View>
          ) : showUnread ? (
            <View className={cn('size-2 bg-foreground/80', circleIcons && 'rounded-full')} />
          ) : null}
        </Pressable>

        {connected.map((state) => {
          const name = state.name || nameFor(state.userId);
          const user = memberFor(state.userId);
          const voiceState =
            voiceChannelId === ch.id ? voiceUserStates.get(state.userId) : undefined;
          const row = (
            <View className="min-h-10 flex-row items-center gap-2 pr-2 pl-11">
              <View>
                <Avatar
                  src={user?.avatarUrl}
                  name={name}
                  fallback={initialsFor(state.userId)}
                  bgColor={user?.avatarColor ?? fallbackAvatarBg(state.userId)}
                  className="size-6"
                />
                {voiceState?.speaking && (
                  <View
                    pointerEvents="none"
                    className={cn('absolute inset-0 border-2', circleIcons && 'rounded-full')}
                    style={{ borderColor: user?.speakingRingColor ?? '#00d492' }}
                  />
                )}
              </View>
              <Text numberOfLines={1} className="flex-1 text-sm text-muted-foreground">
                {name}
              </Text>
              {voiceState?.selfMuted && (
                <Icon
                  as={MicOff}
                  size={14}
                  className="text-rose-400"
                  accessibilityLabel={t('channel.sidebar.muted')}
                />
              )}
              {voiceState?.selfDeafened && (
                <Icon
                  as={HeadphoneOff}
                  size={14}
                  className="text-rose-400"
                  accessibilityLabel={t('channel.sidebar.deafened')}
                />
              )}
              {voiceState?.camera && (
                <Icon
                  as={Video}
                  size={14}
                  className="text-muted-foreground"
                  accessibilityLabel={t('channel.sidebar.cameraOn')}
                />
              )}
              {voiceState?.screenShare && (
                <View
                  className={cn('bg-rose-600 px-1 py-px', circleIcons && 'rounded-full')}
                  accessibilityLabel={t('channel.sidebar.sharingScreen')}
                >
                  <Text className="text-[10px] font-bold text-white">
                    {t('channel.sidebar.live')}
                  </Text>
                </View>
              )}
            </View>
          );
          return user ? (
            <ProfileCard key={state.userId} user={user}>
              {row}
            </ProfileCard>
          ) : (
            <View key={state.userId}>{row}</View>
          );
        })}
      </View>
    );
  }

  return (
    <View className="flex-1 bg-sidebar">
      <View
        className="shrink-0 flex-row items-center border-b border-border pr-1"
        style={{ paddingTop: insets.top }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('guild.sidebar.serverOptions', { name: server.name })}
          onPress={() => open('guild')}
          className="min-h-14 min-w-0 flex-1 flex-row items-center gap-1 pl-4 active:opacity-70"
        >
          <Text
            numberOfLines={1}
            className="shrink text-lg font-bold tracking-tight text-sidebar-foreground"
          >
            {server.name}
          </Text>
          <Icon as={ChevronDown} size={18} className="text-muted-foreground" />
        </Pressable>
        {server.canManageChannels && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('guild.sheet.invitePeople')}
            onPress={() => open('invite')}
            className="size-12 items-center justify-center active:bg-accent"
          >
            <Icon as={UserRoundPlus} size={20} className="text-muted-foreground" />
          </Pressable>
        )}
      </View>

      {/* a plain list: a server's channels are few, and FlashList's extra layout passes made switching slow */}
      <FlatList
        data={rows}
        extraData={[
          collapsed,
          voiceChannelId,
          voiceUserStates,
          voiceStates,
          members,
          levels,
          circleIcons,
        ]}
        keyExtractor={(row) => (row.kind === 'category' ? `c:${row.category.id}` : row.channel.id)}
        contentContainerStyle={{ paddingBottom: 16 }}
        renderItem={({ item }) =>
          item.kind === 'channel' ? (
            renderChannel(item)
          ) : (
            <View className="mt-3 min-h-11 flex-row items-center pr-1 pl-3">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={item.category.label}
                accessibilityState={{ expanded: !collapsed[item.category.id] }}
                onPress={() => toggleCategory(item.category.id)}
                className="min-h-11 flex-1 flex-row items-center gap-1"
              >
                <Icon
                  as={collapsed[item.category.id] ? ChevronRight : ChevronDown}
                  size={12}
                  className="text-muted-foreground"
                />
                <Text className="text-xs font-bold tracking-wider text-muted-foreground uppercase">
                  {item.category.label}
                </Text>
              </Pressable>
              {server.canManageChannels && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('channel.sidebar.addChannelTo', {
                    name: item.category.label,
                  })}
                  onPress={() => open('create', { category: item.category })}
                  className="size-12 items-center justify-center active:bg-accent"
                >
                  <Icon as={Plus} size={18} className="text-muted-foreground" />
                </Pressable>
              )}
            </View>
          )
        }
      />

      <Sheet open={menu === 'guild'} onClose={closeIf('guild')} title={server.name}>
        {server.canManageChannels && (
          <>
            <SheetItem
              icon={UserRoundPlus}
              label={t('guild.sheet.invitePeople')}
              onPress={() => open('invite')}
            />
            <SheetItem
              icon={Plus}
              label={t('channel.sheet.create')}
              disabled={categories.length === 0}
              onPress={() => {
                setCategory(null);
                open('create');
              }}
            />
            <SheetItem
              icon={Settings}
              label={t('guild.sidebar.serverSettings')}
              onPress={() => {
                setMenu(null);
                goto(`/guilds/server-settings?id=${encodeURIComponent(server.id)}`);
              }}
            />
          </>
        )}
        <SheetItem
          icon={Bell}
          label={t('guild.sheet.notificationSettings')}
          onPress={() => open('guildNotify')}
        />
        {developerMode && (
          <SheetItem
            icon={IdCardLanyard}
            label={t('guild.sheet.copyServerId')}
            onPress={() => copy(server.id, t('guild.sheet.serverIdCopied'))}
          />
        )}
        {!server.owner && (
          <SheetItem
            icon={LogOut}
            label={t('guild.sidebar.leaveServer')}
            destructive
            onPress={() => {
              setMenu(null);
              moderation().ask({ kind: 'leave', server });
            }}
          />
        )}
      </Sheet>
      <NotificationMenu
        open={menu === 'guildNotify'}
        onClose={closeIf('guildNotify')}
        targetId={server.id}
        noun="Server"
      />

      <Sheet
        open={menu === 'channel'}
        onClose={closeIf('channel')}
        title={
          channel
            ? `${channel.type === 'VOICE' ? '' : '#'}${channel.label || channel.name}`
            : undefined
        }
      >
        <SheetItem
          icon={Link}
          label={t('channel.sheet.copyLink')}
          onPress={() =>
            channel &&
            copy(
              `https://app.novarum.me${guildPath(server.id, channel.id)}`,
              t('channel.sheet.linkCopied')
            )
          }
        />
        <SheetItem
          icon={Bell}
          label={t('guild.sheet.notificationSettings')}
          onPress={() => open('channelNotify')}
        />
        {server.canManageChannels && (
          <>
            <SheetItem icon={Pencil} label={t('channel.sheet.edit')} onPress={() => open('edit')} />
            <SheetItem
              icon={ArrowUp}
              label={t('channel.sheet.moveUp')}
              disabled={position <= 0}
              onPress={() => move(-1)}
            />
            <SheetItem
              icon={ArrowDown}
              label={t('channel.sheet.moveDown')}
              disabled={position < 0 || position >= siblings.length - 1}
              onPress={() => move(1)}
            />
            {channel?.type === 'TEXT' && (
              <SheetItem
                icon={channel.ownerOnly ? Megaphone : Lock}
                label={t(
                  channel.ownerOnly ? 'channel.sheet.letEveryoneSend' : 'channel.sheet.ownerOnly'
                )}
                onPress={() => toggleOwnerOnly(channel)}
              />
            )}
          </>
        )}
        {developerMode && (
          <SheetItem
            icon={IdCardLanyard}
            label={t('channel.sheet.copyChannelId')}
            onPress={() => channel && copy(channel.id, t('channel.sheet.channelIdCopied'))}
          />
        )}
      </Sheet>
      {channel && (
        <NotificationMenu
          open={menu === 'channelNotify'}
          onClose={closeIf('channelNotify')}
          targetId={channel.id}
          guildId={server.id}
          noun="Channel"
        />
      )}

      <CreateChannelDialog
        open={menu === 'create'}
        onClose={closeIf('create')}
        categoryLabel={category?.label}
        onCreate={async (created) => {
          const result = await chat().createChannel(
            server.id,
            created,
            created.type === 'VOICE' ? 'VOICE' : 'TEXT'
          );
          if (result) onSelectChannel(result.id);
        }}
      />
      <InviteDialog open={menu === 'invite'} onClose={closeIf('invite')} guildId={server.id} />
      <EditChannelDialog open={menu === 'edit'} onClose={closeIf('edit')} channel={channel} />
    </View>
  );
});
