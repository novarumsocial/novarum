// Port of apps/frontend/src/lib/components/chat-area.svelte
// The message list is an inverted FlatList: offset 0 is the latest message, so it paints at the bottom on the
// first frame, older pages append at its end without moving what you're reading, and new messages show up
// in place while you're at the bottom. Native additions: editing a message happens in the composer (with an
// "Editing" bar, like the reply bar), the jump-to-latest button counts what arrived while you were scrolled up,
// the channel topic and a DM's person open from the header, pins, notes and "start a group" sit in its "more" menu so
// the name has room, and a one-time tip points out swipe to reply.
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import {
  BellRing,
  ChevronDown,
  EllipsisVertical,
  Hash,
  Megaphone,
  NotebookPen,
  Pencil,
  Phone,
  Pin,
  Reply,
  RotateCw,
  Search,
  UserPlus,
  Users,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FlatList,
  Pressable,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { Avatar, useIconRadius } from '@/components/avatar';
import { CanvasPanel } from '@/components/canvas-panel';
import { CookieBadge } from '@/components/cookie-badge';
import { SearchPanel } from '@/components/search-panel';
import { Message } from '@/components/message';
import { PinsSheet } from '@/components/pins-sheet';
import { ProfileSheet } from '@/components/profile-card';
import { Sheet } from '@/components/ui/sheet';
import { SheetItem } from '@/components/ui/sheet-item';
import { MessageInput } from '@/components/message-input';
import { NewDmDialog } from '@/components/new-dm-dialog';
import { SystemMessage } from '@/components/system-message';
import { ScreenHeader } from '@/components/screen-header';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import {
  chat,
  selectCanSendInCurrentChannel,
  useChat,
  type PickedFile,
  type TypingInput,
} from '@/lib/chat-state';
import { useDms } from '@/lib/dms';
import { useDraftVersions } from '@/lib/drafts';
import { formatDate } from '@/lib/format-date';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { storage } from '@/lib/storage';
import { toast } from '@/lib/toast';
import type { Channel, Message as ChatMessage } from '@/lib/types/chat';
import { cn } from '@/lib/utils';

type Row =
  | { kind: 'day'; key: string; date: Date }
  | { kind: 'new'; key: string }
  | {
      kind: 'message';
      key: string;
      message: ChatMessage;
      replied: ChatMessage | null;
      grouped: boolean;
    }
  | { kind: 'pending'; key: string; pending: Pending };

// an optimistic message: shown right away, dropped once the server has accepted it, kept for a retry if it failed
type Pending = {
  id: string;
  channelId: string;
  content: string | null;
  files: PickedFile[];
  replyTo: string | null;
  failed: boolean;
};

const noCallers: { name: string | null }[] = [];
const noTyping: TypingInput[] = [];
const GROUP_WINDOW = 5 * 60 * 1000;

function Skeletons({ count }: { count: number }) {
  const iconRadius = useIconRadius();
  return (
    <View className="gap-5 px-3 pt-4">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} className={cn('flex-row gap-3', i > 2 && 'opacity-60')}>
          <View className={cn('mt-0.5 size-9 animate-pulse bg-muted', iconRadius)} />
          <View className="min-w-0 flex-1 gap-2">
            <View className="flex-row items-center gap-2">
              <View className="h-3 w-24 animate-pulse rounded-full bg-muted" />
              <View className="h-2 w-10 animate-pulse rounded-full bg-muted/70" />
            </View>
            <View className="h-3 w-3/4 animate-pulse rounded-full bg-muted" />
            <View className="h-3 w-1/2 animate-pulse rounded-full bg-muted/70" />
          </View>
        </View>
      ))}
    </View>
  );
}

function Dot({ delay }: { delay: number }) {
  const lift = useSharedValue(0);
  useEffect(() => {
    lift.value = withDelay(
      delay,
      withRepeat(
        withSequence(withTiming(-3, { duration: 300 }), withTiming(0, { duration: 300 })),
        -1
      )
    );
  }, [delay, lift]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: lift.value }] }));
  return <Animated.View style={style} className="size-1 rounded-full bg-muted-foreground" />;
}

function PendingMessage({
  pending,
  onRetry,
  onDiscard,
}: {
  pending: Pending;
  onRetry: (pending: Pending) => void;
  onDiscard: (pending: Pending) => void;
}) {
  const t = useT();
  const self = useSession((s) => s.user);
  const name = self?.displayName || self?.username || t('chat.chatArea.you');
  const attachments = t('chat.attachments.count', { count: pending.files.length });

  return (
    <View className="mt-4 flex-row gap-3 px-3 py-0.5">
      <Avatar
        src={self?.avatarUrl}
        name={name}
        bgColor={self?.avatarColor}
        className="mt-0.5 size-9"
      />
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-semibold" numberOfLines={1}>
          {name}
        </Text>
        <View className={pending.failed ? undefined : 'opacity-60'}>
          {pending.content ? (
            <Text className="text-[15px] leading-[22px] text-foreground/90">{pending.content}</Text>
          ) : null}
          {pending.files.length > 0 && (
            <Text className="text-xs text-muted-foreground">{attachments}</Text>
          )}
        </View>
        {pending.failed && (
          <View className="flex-row items-center">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('chat.chatArea.failedTapLabel')}
              onPress={() => onRetry(pending)}
              className="min-h-11 flex-1 flex-row items-center gap-1.5 active:opacity-70"
            >
              <Icon as={RotateCw} size={14} className="text-destructive" />
              <Text className="shrink text-xs text-destructive">
                {t('chat.chatArea.failedTap')}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('chat.chatArea.discard')}
              onPress={() => onDiscard(pending)}
              className="size-11 items-center justify-center rounded-full active:bg-accent"
            >
              <Icon as={X} size={16} className="text-muted-foreground" />
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

const DayDivider = ({ date }: { date: Date }) => (
  <View accessibilityRole="header" className="my-4 flex-row items-center gap-3 px-3">
    <View className="h-px flex-1 bg-border" />
    <Text className="text-xs font-medium text-muted-foreground">{formatDate(date)}</Text>
    <View className="h-px flex-1 bg-border" />
  </View>
);

function NewDivider() {
  const t = useT();
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={t('chat.chatArea.newMessages')}
      className="my-3 flex-row items-center gap-2 px-3"
    >
      <View className="h-px flex-1 bg-primary/50" />
      <View className="rounded-full bg-primary px-2 py-0.5">
        <Text className="text-xs font-semibold text-primary-foreground">
          {t('chat.chatArea.new')}
        </Text>
      </View>
    </View>
  );
}

// the start of the history
function Welcome({ channel }: { channel: Channel }) {
  const t = useT();
  const { name } = channel;
  return (
    <View className="mb-2 items-start gap-3 px-4 pt-6">
      {channel.type === 'DM' ? (
        <Avatar
          src={channel.avatarUrl}
          name={name}
          className="size-20"
          textClassName="text-3xl"
          bgColor={channel.avatarColor}
        />
      ) : (
        <CookieBadge icon={Hash} />
      )}
      <View>
        <Text role="heading" className="text-2xl font-semibold">
          {channel.group
            ? t('chat.chatArea.welcomeGroup', { name })
            : channel.type === 'DM'
              ? name
              : t('chat.chatArea.welcomeChannel', { name })}
        </Text>
        <Text className="mt-1 text-sm text-muted-foreground">
          {t(
            channel.group
              ? 'chat.chatArea.groupStart'
              : channel.type === 'DM'
                ? 'chat.chatArea.dmStart'
                : 'chat.chatArea.channelStart',
            { name }
          )}
        </Text>
      </View>
    </View>
  );
}

export function ChatArea({
  channel,
  messages,
  loading = false,
  activeMessage = null,
  onSend,
  onDelete,
  onEdit,
  onOpenMembers,
  onCall,
  onRing,
  call,
  callExpanded = false,
}: {
  channel: Channel;
  messages: ChatMessage[];
  loading?: boolean;
  // the message the link points at: scrolled to and flashed
  activeMessage?: string | null;
  onSend?: (
    content: string | null,
    files: PickedFile[],
    replyTo: string | null
  ) => void | Promise<void>;
  onDelete: (messageId: string) => void | Promise<void>;
  onEdit: (messageId: string, content: string | null) => void | Promise<void>;
  // members of a guild channel (phones open them over the chat)
  onOpenMembers?: () => void;
  onCall?: () => void;
  onRing?: () => void;
  // the embedded DM call (the web's `call` snippet)
  call?: ReactNode;
  callExpanded?: boolean;
}) {
  const t = useT();
  const { height } = useWindowDimensions();
  const selfHandle = useSession((s) => s.user?.handle.toLowerCase());
  const typing = useChat((s) => s.typingByChannel[channel.id] ?? noTyping);
  const canSend = useChat(selectCanSendInCurrentChannel);
  const draftVersion = useDraftVersions((s) => s[channel.id] ?? 0);
  // after a jump far back, the newest messages aren't below: they have to be loaded
  const hasNewer = useChat((s) => s.hasNewerMessages(channel.id));
  const wasDetached = useRef(false);
  const firstMessageId = useRef<string | null>(null);
  const hasOlder = useChat((s) => s.hasMoreMessages(channel.id));
  const olderLoading = useChat((s) => s.loadingOlderByChannel[channel.id] ?? false);
  const callers = useChat((s) =>
    channel.type === 'DM' ? (s.voiceStates[channel.id] ?? noCallers) : noCallers
  );
  const ringing = useDms((s) => !!call && s.outgoingCall === channel.id);
  const dmEntry = useDms((s) => (channel.type === 'DM' ? s.get(channel.id) : null));
  const selfId = useSession((s) => s.user?.id);
  const selfDm = dmEntry?.type === 'DM' && dmEntry.participants[0]?.userId === selfId;
  const [menu, setMenu] = useState<'more' | 'pins' | 'addPeople' | null>(null);
  const closeIf = (name: typeof menu) => () =>
    setMenu((current) => (current === name ? null : current));

  const list = useRef<FlatList<Row>>(null);
  const lastMessageId = useRef<string | null>(null);
  const [away, setAway] = useState(false);
  const awayRef = useRef(false);
  awayRef.current = away;
  const [unreadBoundary, setUnreadBoundary] = useState<{
    channelId: string;
    lastReadMessageId: string | null;
  } | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [topicOpen, setTopicOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // messages that arrived while you were scrolled up, for the jump button
  const [missed, setMissed] = useState(0);
  const editingId = useChat((s) => (s.editingMessage ? s.editingMessageId : null));
  const editing = editingId ? (messages.find((message) => message.id === editingId) ?? null) : null;
  const stopEditing = useCallback(
    () => useChat.setState({ editingMessage: false, editingMessageId: null }),
    []
  );
  // a group has no one person to show, so its title opens the members instead
  const dmUser = useDms((s) =>
    channel.type === 'DM' && !channel.group
      ? s.list.find((item) => item.id === channel.id)?.participants[0]
      : undefined
  );
  const closeCanvas = useCallback(() => setCanvasOpen(false), []);
  const [searchOpen, setSearchOpen] = useState(false);
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const guildId = useChat((s) => (s.route.kind === 'guild' ? s.route.serverId : null));
  // canvases live on our own text and DM channels; federated ones would need their homeserver to host them
  const canvasSupported = channel.type !== 'VOICE' && !channel.id.startsWith('fed:');

  // the call panel's height, dragged with its bottom handle
  const callHeight = useSharedValue(320);
  const callStart = useSharedValue(320);
  const callStyle = useAnimatedStyle(() => ({ height: callHeight.value }));
  const resizeCall = Gesture.Pan()
    .onBegin(() => {
      callStart.value = callHeight.value;
    })
    .onUpdate((event) => {
      callHeight.value = Math.min(
        Math.max(callStart.value + event.translationY, 160),
        height * 0.7
      );
    });

  // new channel: the "New" divider and the reply bar start over (same as the web's effect)
  useEffect(() => {
    setUnreadBoundary(
      channel.unread
        ? { channelId: channel.id, lastReadMessageId: channel.lastReadMessageId }
        : null
    );
    setReplyingTo(null);
    lastMessageId.current = null;
    setAway(false);
    setMissed(0);
    // only when the channel changes, not on every unread update
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id]);

  const rows = useMemo(() => {
    const byId = new Map(messages.map((message) => [message.id, message]));
    let firstUnreadIndex = -1;
    if (unreadBoundary?.channelId === channel.id) {
      const lastRead = unreadBoundary.lastReadMessageId
        ? messages.findIndex((message) => message.id === unreadBoundary.lastReadMessageId)
        : -1;
      firstUnreadIndex =
        lastRead < 0 ? (hasNewer ? -1 : 0) : lastRead < messages.length - 1 ? lastRead + 1 : -1;
    }

    const result: Row[] = [];
    messages.forEach((message, i) => {
      const prev = messages[i - 1];
      const firstUnread = i === firstUnreadIndex;
      const grouped =
        !firstUnread &&
        prev !== undefined &&
        !message.interaction &&
        !message.ephemeral &&
        !message.system &&
        !prev.system &&
        prev.author.username === message.author.username &&
        prev.author.server === message.author.server &&
        message.timestamp.getTime() - prev.timestamp.getTime() < GROUP_WINDOW;

      if (!prev || message.timestamp.toDateString() !== prev.timestamp.toDateString()) {
        result.push({ kind: 'day', key: `day-${message.id}`, date: message.timestamp });
      }
      if (firstUnread) result.push({ kind: 'new', key: `new-${channel.id}` });
      result.push({
        kind: 'message',
        key: message.id,
        message,
        replied: (message.replyTo && byId.get(message.replyTo)) || null,
        grouped,
      });
    });
    for (const item of pending) {
      if (item.channelId === channel.id) {
        result.push({ kind: 'pending', key: `pending-${item.id}`, pending: item });
      }
    }
    // newest first, for the inverted list
    return result.reverse();
  }, [messages, pending, unreadBoundary, channel.id, hasNewer]);

  const typingText =
    typing.length === 0
      ? null
      : typing.length === 1
        ? t('chat.chatArea.typingOne', { name: typing[0].name })
        : typing.length === 2
          ? t('chat.chatArea.typingTwo', { first: typing[0].name, second: typing[1].name })
          : t('chat.chatArea.typingMany');

  // jump to the message the route points at (links, notifications, tapping a reply)
  useEffect(() => {
    if (!activeMessage || loading) return;
    const index = rows.findIndex((row) => row.kind === 'message' && row.key === activeMessage);
    if (index >= 0) list.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
  }, [activeMessage, loading, rows]);

  const scrollToLatest = (animated = true) => list.current?.scrollToOffset({ offset: 0, animated });

  // your own new message always scrolls into view, even when you were reading further up
  useEffect(() => {
    const last = messages.at(-1);
    // a loaded newer page isn't a message that just arrived
    const loadedPage = hasNewer || wasDetached.current;
    // back at the latest messages through a full load, not by scrolling down to them
    const reloaded = wasDetached.current && !hasNewer && messages[0]?.id !== firstMessageId.current;
    wasDetached.current = hasNewer;
    firstMessageId.current = messages[0]?.id ?? null;
    if (reloaded) requestAnimationFrame(() => scrollToLatest(false));
    if (!last || last.id === lastMessageId.current) return;
    const first = lastMessageId.current === null;
    lastMessageId.current = last.id;
    const handle = `@${last.author.username}:${last.author.server}`.toLowerCase();
    if (loadedPage) return;
    if (!first && handle === selfHandle) scrollToLatest();
    else if (!first && awayRef.current) setMissed((count) => count + 1);
  }, [messages, selfHandle, hasNewer]);

  // a one-time tip, the first time a chat with messages opens
  useEffect(() => {
    if (loading || messages.length === 0 || storage.getBoolean('tip:swipe-reply')) return;
    storage.set('tip:swipe-reply', true);
    toast(t('chat.chatArea.tip'));
  }, [loading, messages.length, t]);

  // the shell may pass new functions on every render; rows get stable ones
  const handlers = useRef({ onDelete, onEdit, onSend });
  handlers.current = { onDelete, onEdit, onSend };
  const deleteMessage = useCallback((id: string) => handlers.current.onDelete(id), []);
  const editMessage = useCallback(
    (id: string, content: string | null) => handlers.current.onEdit(id, content),
    []
  );
  // the web clears the id off the url once the flash is over (so tapping the same reply flashes again)
  const flashEnd = useCallback(() => router.setParams({ rest: [channel.id] }), [channel.id]);

  // sends in the background: the composer clears right away and the message waits in the list as "sending"
  const send = useCallback(async (item: Pending) => {
    setPending((list) => list.map((p) => (p.id === item.id ? { ...p, failed: false } : p)));
    try {
      await chat().showLatest(item.channelId);
      await handlers.current.onSend?.(item.content, item.files, item.replyTo);
      setPending((list) => list.filter((p) => p.id !== item.id));
    } catch {
      setPending((list) => list.map((p) => (p.id === item.id ? { ...p, failed: true } : p)));
    }
  }, []);
  const discard = useCallback(
    (item: Pending) => setPending((list) => list.filter((p) => p.id !== item.id)),
    []
  );

  function sendMessage(content: string | null, files: PickedFile[]) {
    const item: Pending = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      channelId: channel.id,
      content,
      files,
      replyTo: replyingTo?.id ?? null,
      failed: false,
    };
    setPending((list) => [...list, item]);
    setUnreadBoundary(null);
    setReplyingTo(null);
    void send(item);
  }

  // a new pending message scrolls into view, like your own sent messages do
  const pendingCount = pending.filter((item) => item.channelId === channel.id).length;
  useEffect(() => {
    if (pendingCount > 0) scrollToLatest();
  }, [pendingCount]);

  // inverted: the offset is the distance from the latest message
  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const next = event.nativeEvent.contentOffset.y > 400;
    setAway(next);
    if (!next) setMissed(0);
  }

  const renderItem = useCallback(
    ({ item }: { item: Row }) => {
      if (item.kind === 'day') {
        return <DayDivider date={item.date} />;
      }
      if (item.kind === 'new') {
        return <NewDivider />;
      }
      if (item.kind === 'pending') {
        return <PendingMessage pending={item.pending} onRetry={send} onDiscard={discard} />;
      }

      if (item.message.system) {
        return <SystemMessage message={{ ...item.message, system: item.message.system }} />;
      }

      return (
        <Message
          message={item.message}
          repliedMessage={item.replied}
          grouped={item.grouped}
          onDelete={deleteMessage}
          onReply={setReplyingTo}
          flash={item.message.id === activeMessage}
          onFlashEnd={flashEnd}
        />
      );
    },
    [activeMessage, deleteMessage, flashEnd, send, discard]
  );

  const callerNames = callers.map((state) => state.name ?? t('chat.chatArea.someone')).join(', ');

  return (
    <View className="min-h-0 min-w-0 flex-1 bg-background">
      <ScreenHeader
        actions={
          <>
            {channel.type !== 'VOICE' && (
              <Button
                variant={searchOpen ? 'secondary' : 'ghost'}
                size="icon"
                accessibilityLabel={t(searchOpen ? 'chat.search.close' : 'chat.search.messages')}
                accessibilityState={{ selected: searchOpen }}
                onPress={() => {
                  setSearchOpen((open) => !open);
                  setCanvasOpen(false);
                }}
              >
                <Icon as={Search} size={20} />
              </Button>
            )}
            {canvasOpen && (
              <Button
                variant="secondary"
                size="icon"
                accessibilityLabel={t('canvas.closeNotes')}
                onPress={closeCanvas}
              >
                <Icon as={NotebookPen} size={20} />
              </Button>
            )}
            {channel.type === 'DM' &&
              !selfDm &&
              (!call ? (
                <Button
                  variant="ghost"
                  size="icon"
                  accessibilityLabel={t('chat.chatArea.startCall')}
                  onPress={onCall}
                >
                  <Icon as={Phone} size={20} />
                </Button>
              ) : callers.length <= 1 && !ringing ? (
                <Button
                  variant="ghost"
                  size="icon"
                  accessibilityLabel={t('chat.chatArea.ring')}
                  onPress={onRing}
                >
                  <Icon as={BellRing} size={20} />
                </Button>
              ) : null)}
            {onOpenMembers && (
              <Button
                variant="ghost"
                size="icon"
                accessibilityLabel={t('chat.chatArea.openMembers')}
                onPress={onOpenMembers}
              >
                <Icon as={Users} size={20} />
              </Button>
            )}
            {channel.type !== 'VOICE' && (
              <Button
                variant="ghost"
                size="icon"
                accessibilityLabel={t('friends.moreOptions', { name: channel.name })}
                onPress={() => setMenu('more')}
              >
                <Icon as={EllipsisVertical} size={20} />
              </Button>
            )}
          </>
        }
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            channel.group
              ? t('chat.chatArea.showMembers', { name: channel.name })
              : channel.type === 'DM'
                ? t('chat.chatArea.openProfile', { name: channel.name })
                : channel.topic
                  ? t('chat.chatArea.showTopic', { name: channel.name })
                  : channel.name
          }
          disabled={
            channel.group ? !onOpenMembers : channel.type === 'DM' ? !dmUser : !channel.topic
          }
          onPress={() =>
            channel.group
              ? onOpenMembers?.()
              : channel.type === 'DM'
                ? setProfileOpen(true)
                : setTopicOpen(true)
          }
          className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
        >
          {channel.type === 'DM' ? (
            <Avatar
              src={channel.avatarUrl}
              name={channel.name}
              className="size-8"
              bgColor={channel.avatarColor}
            />
          ) : (
            <Icon as={Hash} size={20} className="text-muted-foreground" />
          )}
          <View className="min-w-0 flex-1">
            <Text className="text-lg leading-6 font-semibold" numberOfLines={1}>
              {channel.name}
            </Text>
            {channel.topic ? (
              <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                {channel.topic}
              </Text>
            ) : null}
          </View>
        </Pressable>
      </ScreenHeader>

      <Sheet open={menu === 'more'} onClose={closeIf('more')} title={channel.name}>
        <SheetItem icon={Pin} label={t('chat.pins.title')} onPress={() => setMenu('pins')} />
        {canvasSupported && !canvasOpen && (
          <SheetItem
            icon={NotebookPen}
            label={t('canvas.openNotes')}
            onPress={() => {
              setMenu(null);
              setSearchOpen(false);
              setCanvasOpen(true);
            }}
          />
        )}
        {dmEntry && !channel.group && !selfDm && (
          <SheetItem
            icon={UserPlus}
            label={t('chat.chatArea.startGroup')}
            onPress={() => setMenu('addPeople')}
          />
        )}
      </Sheet>
      <PinsSheet channelId={channel.id} open={menu === 'pins'} onClose={closeIf('pins')} />

      {channel.topic ? (
        <Sheet open={topicOpen} onClose={() => setTopicOpen(false)} title={`#${channel.name}`}>
          <Text selectable className="px-5 pb-2 text-base leading-6">
            {channel.topic}
          </Text>
        </Sheet>
      ) : null}
      {dmUser && (
        <ProfileSheet
          user={{ ...dmUser, server: dmUser.homeserver }}
          open={profileOpen}
          onClose={() => setProfileOpen(false)}
        />
      )}

      {!call && callers.length > 0 && (
        <View className="flex-row items-center gap-2 border-b border-border bg-primary/5 px-4 py-2">
          <Icon as={Phone} size={16} className="text-success" />
          <Text className="min-w-0 flex-1 text-sm" numberOfLines={1}>
            {t('chat.chatArea.inCall', { count: callers.length, names: callerNames })}
          </Text>
          <Button size="sm" className="rounded-full bg-success" onPress={onCall}>
            <Text className="text-background">{t('common.join')}</Text>
          </Button>
        </View>
      )}

      {call && (
        <Animated.View
          style={callExpanded ? undefined : callStyle}
          className={cn('border-b border-border', callExpanded ? 'flex-1' : 'shrink-0')}
        >
          {call}
          {ringing && (
            <View pointerEvents="none" className="absolute inset-x-0 top-3 z-10 items-center px-4">
              <View className="flex-row items-center gap-2 rounded-full border border-border bg-sidebar/90 py-1.5 pr-3 pl-1.5">
                <Avatar
                  src={channel.avatarUrl}
                  name={channel.name}
                  className="size-6 animate-pulse"
                  bgColor={channel.avatarColor}
                />
                <Text className="text-sm" numberOfLines={1}>
                  {t('chat.chatArea.ringing', { name: channel.name })}
                </Text>
              </View>
            </View>
          )}
          {!callExpanded && (
            <GestureDetector gesture={resizeCall}>
              <View
                accessibilityRole="adjustable"
                accessibilityLabel={t('chat.chatArea.resizeCall')}
                hitSlop={{ top: 8, bottom: 8 }}
                className="absolute inset-x-0 -bottom-5 z-10 h-10 items-center justify-center"
              >
                <View className="h-1.5 w-14 rounded-full bg-muted-foreground/60" />
              </View>
            </GestureDetector>
          )}
        </Animated.View>
      )}

      {canvasOpen && canvasSupported && !(call && callExpanded) && (
        <CanvasPanel key={channel.id} channelId={channel.id} onClose={closeCanvas} />
      )}
      {searchOpen && !(call && callExpanded) && (
        <SearchPanel guildId={guildId} channel={channel} onClose={closeSearch} />
      )}

      <KeyboardAvoidingView
        behavior="padding"
        style={
          (call && callExpanded) || (canvasOpen && canvasSupported) || searchOpen
            ? { display: 'none' }
            : { flex: 1, minHeight: 0 }
        }
      >
        <View className="min-h-0 flex-1">
          {loading ? (
            <View className="flex-1 justify-end pb-4">
              <Skeletons count={5} />
            </View>
          ) : (
            <FlatList
              key={channel.id}
              ref={list}
              inverted
              // an inverted list draws its scrollbar on the left on Android
              showsVerticalScrollIndicator={false}
              data={rows}
              extraData={activeMessage}
              keyExtractor={(row) => row.key}
              renderItem={renderItem}
              // keeps what you're reading still when a new message arrives. Off at the bottom: there iOS would shift
              // the list up by the new row and then animate back down, instead of the row just appearing
              maintainVisibleContentPosition={
                away || hasNewer ? { minIndexForVisible: 0 } : undefined
              }
              onEndReached={() => void chat().loadOlderMessages(channel.id)}
              onEndReachedThreshold={1.5}
              onStartReached={() => void chat().loadNewerMessages(channel.id)}
              onStartReachedThreshold={1}
              onScroll={onScroll}
              scrollEventThrottle={64}
              initialNumToRender={10}
              maxToRenderPerBatch={10}
              // a few screens of history around you; more is rendered in the background, which blocks taps and swipes
              windowSize={9}
              updateCellsBatchingPeriod={80}
              onScrollToIndexFailed={({ index, averageItemLength }) => {
                list.current?.scrollToOffset({
                  offset: index * averageItemLength,
                  animated: false,
                });
                setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.5 }), 100);
              }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="interactive"
              ListHeaderComponent={<View className="h-6" />}
              ListFooterComponent={
                olderLoading ? (
                  <View className="items-center py-3">
                    <Spinner />
                  </View>
                ) : hasOlder ? null : (
                  <Welcome channel={channel} />
                )
              }
            />
          )}

          {(away || hasNewer) && !loading && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                missed
                  ? t('chat.chatArea.newCountJump', { count: missed })
                  : t('chat.chatArea.jumpToLatest')
              }
              onPress={() => {
                void Haptics.selectionAsync();
                if (hasNewer) void chat().showLatest(channel.id);
                else scrollToLatest();
              }}
              className={cn(
                'absolute right-3 bottom-8 min-h-12 min-w-12 flex-row items-center justify-center gap-1.5 rounded-full border px-3 shadow-md active:opacity-80',
                missed ? 'border-primary bg-primary' : 'border-border bg-popover'
              )}
            >
              {missed ? (
                <Text className="text-sm font-semibold text-primary-foreground">
                  {t('chat.chatArea.newCount', { count: missed > 99 ? '99+' : missed })}
                </Text>
              ) : null}
              <Icon
                as={ChevronDown}
                size={20}
                className={missed ? 'text-primary-foreground' : 'text-foreground'}
              />
            </Pressable>
          )}

          {typingText && (
            <View
              pointerEvents="none"
              accessibilityLiveRegion="polite"
              className="absolute inset-x-0 bottom-0 h-6 flex-row items-center gap-2.5 bg-background/90 px-3"
            >
              <View className="flex-row items-center gap-0.5">
                <Dot delay={0} />
                <Dot delay={150} />
                <Dot delay={300} />
              </View>
              <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                {typingText}
              </Text>
            </View>
          )}
        </View>

        {canSend ? (
          <MessageInput
            key={draftVersion}
            channelId={channel.id}
            editing={editing ? { id: editing.id, content: editing.content ?? '' } : null}
            onSaveEdit={async (content) => {
              if (editing) await editMessage(editing.id, content);
            }}
            onCancelEdit={stopEditing}
            placeholder={
              channel.group
                ? t('chat.chatArea.messageGroup', { name: channel.name })
                : channel.type === 'DM'
                  ? t('chat.chatArea.messageDm', { name: channel.name })
                  : t('chat.chatArea.messageChannel', { name: channel.name })
            }
            onSend={sendMessage}
            onTyping={() => void chat().onTyping()}
            focusOn={replyingTo?.id ?? null}
            context={
              editing ? (
                <View className="flex-row items-center gap-2 pl-3">
                  <Icon as={Pencil} size={16} className="text-link" />
                  <View className="min-w-0 flex-1 border-l-2 border-primary/50 py-1.5 pl-2">
                    <Text className="text-sm font-semibold">
                      {t('chat.chatArea.editingMessage')}
                    </Text>
                    <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                      {editing.content}
                    </Text>
                  </View>
                  <Button
                    variant="ghost"
                    size="icon"
                    accessibilityLabel={t('chat.chatArea.cancelEdit')}
                    onPress={stopEditing}
                  >
                    <Icon as={X} size={18} />
                  </Button>
                </View>
              ) : replyingTo ? (
                <View className="flex-row items-center gap-2 pl-3">
                  <Icon as={Reply} size={16} className="text-link" />
                  <View className="min-w-0 flex-1 border-l-2 border-primary/50 py-1.5 pl-2">
                    <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                      {t('chat.chatArea.replyingTo')}{' '}
                      <Text className="text-sm font-semibold text-foreground">
                        {replyingTo.author.displayName || replyingTo.author.username}
                      </Text>
                    </Text>
                    <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                      {replyingTo.content ||
                        t('chat.attachments.count', { count: replyingTo.attachments.length })}
                    </Text>
                  </View>
                  <Button
                    variant="ghost"
                    size="icon"
                    accessibilityLabel={t('chat.chatArea.cancelReply')}
                    onPress={() => setReplyingTo(null)}
                  >
                    <Icon as={X} size={16} />
                  </Button>
                </View>
              ) : undefined
            }
          />
        ) : (
          <View className="min-h-12 flex-row items-center justify-center gap-2 border-t border-border px-3">
            <Icon as={Megaphone} size={16} className="text-muted-foreground" />
            <Text className="text-sm text-muted-foreground">{t('chat.chatArea.ownerOnly')}</Text>
          </View>
        )}
      </KeyboardAvoidingView>
      {dmEntry && (
        <NewDmDialog open={menu === 'addPeople'} onClose={closeIf('addPeople')} addTo={dmEntry} />
      )}
    </View>
  );
}
