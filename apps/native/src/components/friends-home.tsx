// Port of apps/frontend/src/lib/components/friends-home.svelte
// Same tabs and actions as the web, with "Add friend" as a sheet from the header (which also shares your own
// handle). Rows open the DM when tapped (long-press or ⋮ for more), pull down to refresh. Opens on Pending when
// someone is waiting on you, else Online if anyone is, else All; Pending splits received and sent requests.
import * as Haptics from 'expo-haptics';
import {
  Check,
  EllipsisVertical,
  MessageSquare,
  Share2,
  UserRoundMinus,
  UserRoundPlus,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  View,
  type TextInput,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { z } from 'zod';
import { Avatar } from '@/components/avatar';
import { ScreenHeader } from '@/components/screen-header';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { SearchField } from '@/components/search-field';
import { Sheet } from '@/components/ui/sheet';
import { SheetItem } from '@/components/ui/sheet-item';
import { Text } from '@/components/ui/text';
import { dms } from '@/lib/dms';
import { friends, useFriends, type FriendEntry } from '@/lib/friends';
import { useT } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { useSettings } from '@/lib/settings';
import { useThemeColors } from '@/lib/theme';
import { cn } from '@/lib/utils';

type Tab = 'online' | 'all' | 'pending';

const tabs: { value: Tab; label: string }[] = [
  { value: 'online', label: 'friends.tabs.online' },
  { value: 'all', label: 'friends.tabs.all' },
  { value: 'pending', label: 'friends.tabs.pending' },
];

// accepts "@name:server" or "name:server"
const handleSchema = z
  .string()
  .trim()
  .regex(/^@?[^:\s@]+:\S+$/);

const nameFor = (entry: FriendEntry) => entry.user.displayName || entry.user.username;
const handleFor = (entry: FriendEntry) => `@${entry.user.username}:${entry.user.homeserver}`;

function Person({ entry, subtitle }: { entry: FriendEntry; subtitle: string }) {
  const circleIcons = useSettings((s) => s.circleIcons);

  return (
    <>
      <View>
        <Avatar
          src={entry.user.avatarUrl}
          name={nameFor(entry)}
          bgColor={entry.user.avatarColor}
          className="size-11"
        />
        <View
          className={cn(
            'absolute -right-1 -bottom-1 size-4 border-[3px] border-background',
            entry.status === 'ONLINE' ? 'bg-emerald-500' : 'bg-muted-foreground/60',
            circleIcons && 'rounded-full'
          )}
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-base font-semibold" numberOfLines={1}>
          {nameFor(entry)}
        </Text>
        <Text className="text-sm text-muted-foreground" numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
    </>
  );
}

function ActionButton({
  label,
  icon,
  onPress,
  className,
  tone = 'text-foreground',
  disabled,
}: {
  label: string;
  icon: LucideIcon;
  onPress: () => void;
  className?: string;
  tone?: string;
  disabled?: boolean;
}) {
  const circleIcons = useSettings((s) => s.circleIcons);
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn('bg-muted', circleIcons && 'rounded-full', className)}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
    >
      <Icon as={icon} size={18} className={tone} />
    </Button>
  );
}

function Empty({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <View className="flex-1 items-center justify-center px-6 py-16">
      <View className="size-20 items-center justify-center bg-muted">
        <Icon as={Users} size={36} className="text-muted-foreground" />
      </View>
      <Text className="mt-5 text-base font-semibold">{title}</Text>
      <Text className="mt-1 max-w-xs text-center text-sm leading-5 text-muted-foreground">
        {body}
      </Text>
      {children}
    </View>
  );
}

// the web's "Add friend" tab, as a sheet opened from the header
function AddFriendSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const error = useFriends((s) => s.error);
  const self = useSession((s) => s.user);
  const ownHandle = self ? `@${self.username}:${self.homeserver}` : null;
  const [handle, setHandle] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const input = useRef<TextInput>(null);
  // focused once the sheet is up: autoFocus raises the keyboard before the sheet is presented and hides it
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 400);
    return () => clearTimeout(timer);
  }, []);

  async function sendRequest() {
    const parsed = handleSchema.safeParse(handle);
    if (!parsed.success) {
      setResult({ ok: false, message: t('friends.invalidHandle') });
      return;
    }

    const [username, homeserver] = parsed.data.replace(/^@/, '').split(/:(.*)/);
    const sent = await friends().request(parsed.data, username, homeserver);
    setResult(
      sent
        ? { ok: true, message: t('friends.requestSent', { handle: `@${username}:${homeserver}` }) }
        : { ok: false, message: friends().error ?? t('friends.requestFailed') }
    );
    if (sent) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setHandle('');
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('friends.addFriend')}
      subtitle={t('friends.addSheetDescription')}
    >
      <View className="px-4 pt-1 pb-4">
        <View
          className={cn(
            'mt-4 flex-row items-center gap-2 border bg-background p-1.5 pl-3',
            result ? (result.ok ? 'border-emerald-500' : 'border-destructive') : 'border-border'
          )}
        >
          <Input
            sheet
            ref={input}
            value={handle}
            onChangeText={(text) => {
              setHandle(text);
              setResult(null);
            }}
            onSubmitEditing={() => void sendRequest()}
            placeholder={t('friends.handlePlaceholder')}
            accessibilityLabel={t('friends.handleLabel')}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="send"
            className="min-w-0 flex-1 border-0 bg-transparent px-0"
          />
          <Button disabled={!handle.trim()} onPress={() => void sendRequest()}>
            <Text>{t('common.send')}</Text>
          </Button>
        </View>
        {result || error ? (
          <Text
            accessibilityLiveRegion="polite"
            className={cn('mt-2 text-sm', result?.ok ? 'text-emerald-500' : 'text-destructive')}
          >
            {result?.message ?? error}
          </Text>
        ) : null}
        {ownHandle && (
          <View className="mt-5 flex-row items-center gap-3 border-t border-border pt-4">
            <View className="min-w-0 flex-1">
              <Text className="text-sm text-muted-foreground">{t('friends.yourHandle')}</Text>
              <Text selectable className="text-base font-medium" numberOfLines={1}>
                {ownHandle}
              </Text>
            </View>
            <Button
              variant="secondary"
              onPress={() =>
                void Share.share({
                  message: t('friends.shareMessage', { handle: ownHandle }),
                }).catch(() => null)
              }
            >
              <Icon as={Share2} size={16} className="text-secondary-foreground" />
              <Text>{t('friends.share')}</Text>
            </Button>
          </View>
        )}
      </View>
    </Sheet>
  );
}

export function FriendsHome() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const circleIcons = useSettings((s) => s.circleIcons);
  const accepted = useFriends((s) => s.accepted);
  const incoming = useFriends((s) => s.incoming);
  const outgoing = useFriends((s) => s.outgoing);
  const loading = useFriends((s) => s.loading);
  const error = useFriends((s) => s.error);
  const busyUserIds = useFriends((s) => s.busyUserIds);

  // requests waiting on you are the first thing to see, then whoever is online, else everyone
  const [tab, setTab] = useState<Tab>(() =>
    incoming.length
      ? 'pending'
      : accepted.some((entry) => entry.status === 'ONLINE')
        ? 'online'
        : 'all'
  );
  const [query, setQuery] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // the entry stays set while the sheet slides away, so its content doesn't vanish early
  const [menuFor, setMenuFor] = useState<FriendEntry | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const openMenu = (entry: FriendEntry) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setMenuFor(entry);
    setMenuOpen(true);
  };

  const busy = (id: string) => busyUserIds.includes(id);
  const online = useMemo(() => accepted.filter((entry) => entry.status === 'ONLINE'), [accepted]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (tab === 'online' ? online : accepted)
      .filter(
        (entry) =>
          !q ||
          nameFor(entry).toLowerCase().includes(q) ||
          handleFor(entry).toLowerCase().includes(q)
      )
      .sort((a, b) => Number(b.status === 'ONLINE') - Number(a.status === 'ONLINE'));
  }, [tab, online, accepted, query]);
  const pending = useMemo(
    () => [
      ...incoming.map((entry) => ({ entry, incoming: true })),
      ...outgoing.map((entry) => ({ entry, incoming: false })),
    ],
    [incoming, outgoing]
  );
  const tabCount = (value: Tab) =>
    value === 'online' ? online.length : value === 'all' ? accepted.length : pending.length;

  async function refresh() {
    setRefreshing(true);
    await friends().load();
    setRefreshing(false);
  }

  const confirmRemove = (entry: FriendEntry) =>
    Alert.alert(t('friends.removeTitle', { name: nameFor(entry) }), t('friends.removeMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.remove'),
        style: 'destructive',
        onPress: () => void friends().remove(entry.user.userId),
      },
    ]);

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={() => void refresh()}
      tintColor={colors['muted-foreground']}
      colors={[colors.primary]}
    />
  );

  const sectionLabel = (text: string) => (
    <Text className="px-4 pt-5 pb-2 text-xs font-bold tracking-wider text-muted-foreground uppercase">
      {text}
    </Text>
  );

  const errorText = error && (
    <Text className="mx-4 my-4 border-l-2 border-destructive pl-3 text-xs leading-5 text-destructive">
      {error}
    </Text>
  );

  const addButton = (
    <Button className="mt-6" onPress={() => setAddOpen(true)}>
      <Icon as={UserRoundPlus} size={16} className="text-primary-foreground" />
      <Text>{t('friends.addFriend')}</Text>
    </Button>
  );

  return (
    <View className="min-w-0 flex-1 bg-background" style={{ paddingBottom: insets.bottom }}>
      <ScreenHeader
        actions={
          <Button
            variant="ghost"
            size="icon"
            accessibilityLabel={t('friends.addFriend')}
            onPress={() => setAddOpen(true)}
          >
            <Icon as={UserRoundPlus} size={20} />
          </Button>
        }
      >
        <Text role="heading" className="text-base font-semibold">
          {t('friends.title')}
        </Text>
      </ScreenHeader>

      <View
        accessibilityRole="tablist"
        className={cn('mx-3 mt-3 flex-row bg-muted p-1', circleIcons && 'rounded-full')}
      >
        {tabs.map((item) => (
          <Pressable
            key={item.value}
            accessibilityRole="tab"
            accessibilityLabel={t('friends.tabLabel', {
              label: t(item.label),
              count: tabCount(item.value),
            })}
            accessibilityState={{ selected: tab === item.value }}
            onPress={() => {
              void Haptics.selectionAsync();
              setTab(item.value);
            }}
            className={cn(
              'min-h-11 flex-1 flex-row items-center justify-center gap-1.5',
              tab === item.value && 'bg-primary',
              circleIcons && 'rounded-full'
            )}
          >
            <Text
              className={cn(
                'text-sm font-medium',
                tab === item.value ? 'text-primary-foreground' : 'text-muted-foreground'
              )}
            >
              {t(item.label)}
            </Text>
            {item.value === 'pending' && incoming.length > 0 && (
              <View
                className={cn(
                  'h-5 min-w-5 items-center justify-center bg-sidebar-primary px-1',
                  circleIcons && 'rounded-full'
                )}
              >
                <Text className="text-xs leading-none font-bold text-sidebar-primary-foreground">
                  {incoming.length > 99 ? '99+' : incoming.length}
                </Text>
              </View>
            )}
          </Pressable>
        ))}
      </View>

      {tab === 'online' || tab === 'all' ? (
        loading && accepted.length === 0 ? (
          <Text className="px-6 py-8 text-sm text-muted-foreground">{t('friends.loading')}</Text>
        ) : accepted.length === 0 ? (
          <ScrollView refreshControl={refreshControl} contentContainerClassName="flex-grow">
            <Empty
              title={t('friends.empty.noFriendsTitle')}
              body={t('friends.empty.noFriendsBody')}
            >
              {addButton}
            </Empty>
          </ScrollView>
        ) : tab === 'online' && online.length === 0 ? (
          <ScrollView refreshControl={refreshControl} contentContainerClassName="flex-grow">
            <Empty title={t('friends.empty.noOneTitle')} body={t('friends.empty.noOneBody')} />
          </ScrollView>
        ) : (
          <FlatList
            data={list}
            keyExtractor={(entry) => entry.user.userId}
            refreshControl={refreshControl}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerClassName="pb-6"
            ListHeaderComponent={
              <>
                <SearchField
                  placeholder={t('guild.invite.searchFriends')}
                  value={query}
                  onChangeText={setQuery}
                  className="mx-3 mt-3"
                />
                {sectionLabel(
                  t(tab === 'online' ? 'friends.onlineCount' : 'friends.allCount', {
                    count: list.length,
                  })
                )}
              </>
            }
            ListEmptyComponent={
              <Text className="px-4 py-8 text-sm text-muted-foreground">
                {t('friends.noMatch', { query: query.trim() })}
              </Text>
            }
            ListFooterComponent={errorText || null}
            renderItem={({ item: entry }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('friends.message', { name: nameFor(entry) })}
                accessibilityHint={t('friends.longPressHint')}
                onPress={() => void dms().open(entry.user.userId)}
                onLongPress={() => openMenu(entry)}
                className="min-h-16 flex-row items-center gap-3 px-4 py-2 active:bg-accent"
              >
                <Person
                  entry={entry}
                  subtitle={
                    entry.status === 'ONLINE'
                      ? t('friends.onlineHandle', { handle: handleFor(entry) })
                      : handleFor(entry)
                  }
                />
                <ActionButton
                  label={t('friends.moreOptions', { name: nameFor(entry) })}
                  icon={EllipsisVertical}
                  tone="text-muted-foreground"
                  onPress={() => openMenu(entry)}
                />
              </Pressable>
            )}
          />
        )
      ) : pending.length === 0 ? (
        <ScrollView refreshControl={refreshControl} contentContainerClassName="flex-grow">
          <Empty title={t('friends.empty.noPendingTitle')} body={t('friends.empty.noPendingBody')}>
            {addButton}
          </Empty>
        </ScrollView>
      ) : (
        <ScrollView refreshControl={refreshControl} contentContainerClassName="pb-6">
          {pending.map(({ entry, incoming: isIncoming }, index) => (
            <View key={entry.user.userId}>
              {index === 0 &&
                isIncoming &&
                sectionLabel(t('friends.receivedCount', { count: incoming.length }))}
              {!isIncoming &&
                index === incoming.length &&
                sectionLabel(t('friends.sentCount', { count: outgoing.length }))}
              <View className="min-h-16 flex-row items-center gap-3 px-4 py-2">
                <Person entry={entry} subtitle={handleFor(entry)} />
                {isIncoming ? (
                  <>
                    <ActionButton
                      label={t('friends.accept', { name: nameFor(entry) })}
                      icon={Check}
                      tone="text-emerald-500"
                      className="bg-emerald-500/15"
                      disabled={busy(entry.user.userId)}
                      onPress={() => void friends().accept(entry.user.userId)}
                    />
                    <ActionButton
                      label={t('friends.ignore', { name: nameFor(entry) })}
                      icon={X}
                      tone="text-destructive"
                      className="bg-destructive/15"
                      disabled={busy(entry.user.userId)}
                      onPress={() => void friends().decline(entry.user.userId)}
                    />
                  </>
                ) : (
                  <ActionButton
                    label={t('friends.cancelRequest', { name: nameFor(entry) })}
                    icon={X}
                    tone="text-muted-foreground"
                    disabled={busy(entry.user.userId)}
                    onPress={() => void friends().remove(entry.user.userId)}
                  />
                )}
              </View>
            </View>
          ))}
          {errorText}
        </ScrollView>
      )}

      {addOpen && <AddFriendSheet open onClose={() => setAddOpen(false)} />}

      <Sheet
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        title={menuFor ? nameFor(menuFor) : undefined}
        subtitle={menuFor ? handleFor(menuFor) : undefined}
      >
        {menuFor && (
          <>
            <SheetItem
              icon={MessageSquare}
              label={t('members.menu.message')}
              onPress={() => {
                setMenuOpen(false);
                void dms().open(menuFor.user.userId);
              }}
            />
            <SheetItem
              icon={UserRoundMinus}
              label={t('friends.removeFriend')}
              destructive
              disabled={busy(menuFor.user.userId)}
              onPress={() => {
                setMenuOpen(false);
                confirmRemove(menuFor);
              }}
            />
          </>
        )}
      </Sheet>
    </View>
  );
}
