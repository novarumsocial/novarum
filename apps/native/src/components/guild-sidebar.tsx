// Port of apps/frontend/src/lib/components/guild-sidebar.svelte
// Differences: reordering is a "Reorder servers" sheet with up/down buttons per server instead of drag and drop;
// unread DMs light up Home (with a count) instead of being added to the rail, so the rail never reshuffles;
// "Add a server" offers create or join with an invite link; a server whose homeserver is down says so on tap.
import * as Haptics from 'expo-haptics';
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Bell,
  Link,
  LogOut,
  Plus,
  WifiOff,
} from 'lucide-react-native';
import { memo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '@/components/avatar';
import { CreateServerDialog } from '@/components/create-server-dialog';
import { JoinServerDialog } from '@/components/join-server-dialog';
import { Logo } from '@/components/logo';
import { NotificationMenu } from '@/components/notification-menu';
import { Icon } from '@/components/ui/icon';
import { Sheet } from '@/components/ui/sheet';
import { SheetItem } from '@/components/ui/sheet-item';
import { Text } from '@/components/ui/text';
import { chat, useChat } from '@/lib/chat-state';
import { useT } from '@/lib/i18n';
import { moderation } from '@/lib/moderation';
import type { DmEntry } from '@/lib/dms';
import { toast } from '@/lib/toast';
import type { Server } from '@/lib/types/chat';
import { cn } from '@/lib/utils';

// the short bar at the rail's edge: something unread (the open server has its own tile instead)
const UnreadBar = () => (
  <View
    pointerEvents="none"
    className="absolute top-1/2 left-0 -mt-1.5 h-3 w-1 rounded-r-full bg-foreground"
  />
);

const Badge = ({ count }: { count: number }) => (
  <View
    pointerEvents="none"
    className="absolute right-1.5 -bottom-1 h-6 min-w-6 items-center justify-center rounded-full border-[3px] border-sidebar bg-destructive px-1"
  >
    <Text className="text-[11px] leading-none font-bold text-destructive-foreground">
      {count > 99 ? '99+' : count}
    </Text>
  </View>
);

// memo: the hub stays drawn under a chat (for the swipe back), so it shouldn't redo the rail on every store change
export const GuildSidebar = memo(function GuildSidebar({
  servers,
  activeId,
  mentions,
  unread = {},
  unreadDms = [],
  onSelect,
}: {
  servers: Server[];
  activeId: string | null;
  mentions: Record<string, number>;
  unread?: Record<string, boolean>;
  unreadDms?: DmEntry[];
  onSelect: (id?: string) => void;
}) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [menuServer, setMenuServer] = useState<Server | null>(null);
  const [menu, setMenu] = useState<
    'actions' | 'notify' | 'reorder' | 'add' | 'create' | 'join' | null
  >(null);
  const closeIf = (name: typeof menu) => () =>
    setMenu((current) => (current === name ? null : current));

  const ordered = servers.filter((server) => server.id !== 'home');

  // the web drags tiles; here the reorder sheet swaps a server with its neighbour
  const move = (index: number, by: -1 | 1) => {
    const next = [...ordered];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    useChat.setState({ servers: next });
    void chat().reorderGuilds(next.map((server) => server.id));
    void Haptics.selectionAsync();
  };

  const homeActive = activeId === null;

  return (
    <View
      className="w-[72px] items-center gap-2 bg-sidebar pb-3"
      style={{ paddingTop: insets.top + 8 }}
    >
      <View className="w-full items-center">
        {!homeActive && unreadDms.length > 0 && <UnreadBar />}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: homeActive }}
          onPress={() => onSelect(undefined)}
          accessibilityLabel={
            unreadDms.length
              ? t('guild.sidebar.dmsUnread', { count: unreadDms.length })
              : t('guild.sidebar.directMessages')
          }
          className={cn(
            'size-12 items-center justify-center rounded-2xl active:bg-sidebar-accent',
            homeActive && 'bg-sidebar-accent'
          )}
        >
          <Logo size={30} />
        </Pressable>
        {unreadDms.length > 0 && <Badge count={unreadDms.length} />}
      </View>

      <View className="h-px w-8 bg-border" />

      <ScrollView
        className="w-full flex-1"
        contentContainerClassName="gap-2 pb-2"
        showsVerticalScrollIndicator={false}
      >
        {ordered.map((server) => {
          const active = activeId === server.id;
          const mention = mentions[server.id] ?? 0;
          return (
            <View key={server.id} className="w-full items-center">
              {!active && unread[server.id] && <UnreadBar />}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() =>
                  server.down
                    ? toast(t('guild.sidebar.unreachableToast', { name: server.name }), {
                        tone: 'error',
                      })
                    : onSelect(server.id)
                }
                onLongPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  setMenuServer(server);
                  setMenu('actions');
                }}
                accessibilityHint={t('guild.sidebar.longPressHint')}
                accessibilityLabel={[
                  server.name,
                  server.down && t('guild.sidebar.unreachable'),
                  mention && t('guild.sidebar.mentionsCount', { count: mention }),
                  !mention && unread[server.id] && t('guild.sidebar.unread'),
                ]
                  .filter(Boolean)
                  .join(', ')}
                className={cn(
                  'size-12 items-center justify-center rounded-2xl border active:bg-sidebar-accent',
                  active ? 'border-border bg-background' : 'border-transparent'
                )}
              >
                <Avatar
                  src={server.avatarUrl}
                  name={server.name}
                  fallback={server.initials}
                  guild
                  className={cn(
                    'size-10',
                    active ? 'bg-primary' : 'bg-sidebar-accent',
                    server.down && 'opacity-40'
                  )}
                  textClassName={cn(
                    'text-sm',
                    active ? 'text-primary-foreground' : 'text-sidebar-foreground'
                  )}
                  focused={active}
                />
                {server.down && (
                  <View className="absolute inset-0 items-center justify-center">
                    <Icon as={WifiOff} size={20} className="text-destructive" />
                  </View>
                )}
              </Pressable>
              {mention > 0 && <Badge count={mention} />}
            </View>
          );
        })}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('guild.sidebar.addServerSheet')}
          onPress={() => setMenu('add')}
          className="size-12 items-center justify-center self-center rounded-2xl active:bg-sidebar-accent"
        >
          <Icon as={Plus} size={22} className="text-muted-foreground" />
        </Pressable>
      </ScrollView>

      <Sheet
        open={menu === 'add'}
        onClose={closeIf('add')}
        title={t('guild.sidebar.addServerSheet')}
      >
        <SheetItem
          icon={Plus}
          label={t('guild.sidebar.createServer')}
          onPress={() => setMenu('create')}
        />
        <SheetItem
          icon={Link}
          label={t('guild.sidebar.joinWithInvite')}
          onPress={() => setMenu('join')}
        />
      </Sheet>
      <CreateServerDialog open={menu === 'create'} onClose={closeIf('create')} />
      <JoinServerDialog open={menu === 'join'} onClose={closeIf('join')} />

      <Sheet open={menu === 'actions'} onClose={closeIf('actions')} title={menuServer?.name}>
        <SheetItem
          icon={Bell}
          label={t('guild.sheet.notificationSettings')}
          onPress={() => setMenu('notify')}
        />
        {ordered.length > 1 && (
          <SheetItem
            icon={ArrowDownUp}
            label={t('guild.sidebar.reorder')}
            onPress={() => setMenu('reorder')}
          />
        )}
        {menuServer && !menuServer.owner && (
          <SheetItem
            icon={LogOut}
            label={t('guild.sidebar.leaveServer')}
            destructive
            onPress={() => {
              setMenu(null);
              moderation().ask({ kind: 'leave', server: menuServer });
            }}
          />
        )}
      </Sheet>
      {menuServer && (
        <NotificationMenu
          open={menu === 'notify'}
          onClose={closeIf('notify')}
          targetId={menuServer.id}
          noun="Server"
        />
      )}

      <Sheet
        open={menu === 'reorder'}
        onClose={closeIf('reorder')}
        title={t('guild.sidebar.reorder')}
      >
        {ordered.map((server, index) => (
          <View key={server.id} className="min-h-14 flex-row items-center gap-3 pr-1 pl-4">
            <Avatar
              src={server.avatarUrl}
              name={server.name}
              fallback={server.initials}
              guild
              className="size-9 bg-sidebar-accent"
              textClassName="text-sm"
            />
            <Text numberOfLines={1} className="flex-1 text-base">
              {server.name}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('guild.sidebar.moveUp', { name: server.name })}
              disabled={index === 0}
              onPress={() => move(index, -1)}
              className={cn(
                'size-12 items-center justify-center rounded-full active:bg-accent',
                index === 0 && 'opacity-30'
              )}
            >
              <Icon as={ArrowUp} size={20} className="text-muted-foreground" />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('guild.sidebar.moveDown', { name: server.name })}
              disabled={index === ordered.length - 1}
              onPress={() => move(index, 1)}
              className={cn(
                'size-12 items-center justify-center rounded-full active:bg-accent',
                index === ordered.length - 1 && 'opacity-30'
              )}
            >
              <Icon as={ArrowDown} size={20} className="text-muted-foreground" />
            </Pressable>
          </View>
        ))}
      </Sheet>
    </View>
  );
});
