// Native-only: "Share to", where files, links and text shared from other apps land (see app/+native-intent.ts).
// Picking a conversation puts them in its composer, so you can still write something before sending.
import { Directory, File, Paths } from 'expo-file-system';
import { router, type Href } from 'expo-router';
import { getResolvedSharedPayloadsAsync, getSharedPayloads } from 'expo-sharing';
import { ChevronDown, FileX2, Hash } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, SectionList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '@/components/avatar';
import { CookieBadge } from '@/components/cookie-badge';
import { FileTile } from '@/components/file-tile';
import { ScreenHeader } from '@/components/screen-header';
import { SearchField } from '@/components/search-field';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { guildPath, useChat, type PickedFile } from '@/lib/chat-state';
import { dmDisplay, dmPath, useDms } from '@/lib/dms';
import { drafts } from '@/lib/drafts';
import { useT } from '@/lib/i18n';
import { setIncomingShare, useIncomingShare, type IncomingShare } from '@/lib/incoming-share';
import { goHome } from '@/lib/navigation';
import { cn } from '@/lib/utils';

type Shared = { text: string; files: PickedFile[]; failed: number };
type Target = {
  id: string;
  path: string;
  name: string;
  detail: string;
  label: string;
  icon: ReactNode;
};

const recentDms = 5;

const picked = (file: File, name = file.name, mimeType = file.type): PickedFile => ({
  uri: file.uri,
  name,
  mimeType: mimeType || 'application/octet-stream',
  size: file.size,
});

async function readShare({ file: uri }: IncomingShare): Promise<Shared> {
  if (uri) {
    // iOS never empties the Inbox folder it copies documents to, unlike the cache
    const folder = new Directory(Paths.cache, 'shared', String(Date.now()));
    folder.create({ intermediates: true });
    const file = new File(uri);
    await file.move(folder);
    return { text: '', files: [picked(file)], failed: 0 };
  }

  const payloads = getSharedPayloads();
  // resolving a link would download it, and text is already here
  if (!payloads.some(({ value }) => /^(content|file):/.test(value)))
    return { text: payloads.map(({ value }) => value).join('\n'), files: [], failed: 0 };

  const files = (await getResolvedSharedPayloadsAsync()).flatMap((payload) => {
    const file = payload.contentUri ? new File(payload.contentUri) : null;
    return file?.exists
      ? [picked(file, payload.originalName ?? undefined, payload.contentMimeType ?? undefined)]
      : [];
  });
  return { text: '', files, failed: payloads.length - files.length };
}

export default function Share() {
  const t = useT();
  const insets = useSafeAreaInsets();
  const share = useIncomingShare((s) => s.share);
  const dms = useDms((s) => s.list);
  const servers = useChat((s) => s.servers);
  const channelsByServer = useChat((s) => s.channelsByServer);
  const [shared, setShared] = useState<Shared | null>(null);
  const [query, setQuery] = useState('');
  const [allDms, setAllDms] = useState(false);

  useEffect(() => {
    let current = true;
    setShared(null);
    if (share) {
      void readShare(share)
        .catch((error) => {
          console.error('Could not read the share', error);
          return { text: '', files: [], failed: 1 };
        })
        .then((result) => current && setShared(result));
    }
    return () => {
      current = false;
      // unless another share just replaced it
      if (useIncomingShare.getState().share === share) setIncomingShare(null);
    };
  }, [share]);

  const needle = query.trim().toLowerCase();
  const matches = (...values: string[]) =>
    values.some((value) => value.toLowerCase().includes(needle));

  const people = [...dms]
    .sort(
      (a, b) =>
        new Date(b.lastMessageAt ?? b.joinedAt).getTime() -
        new Date(a.lastMessageAt ?? a.joinedAt).getTime()
    )
    .filter((dm) =>
      matches(
        dmDisplay(dm).name,
        ...dm.participants.map(
          (user) => `${user.displayName ?? ''} @${user.username}:${user.homeserver}`
        )
      )
    )
    .map((dm): Target => {
      const { name, avatarUrl, avatarColor, other } = dmDisplay(dm);
      return {
        id: dm.id,
        path: dmPath(dm.id),
        name,
        detail: other
          ? `@${other.username}:${other.homeserver}`
          : t('group.memberCount', { count: dm.participants.length + 1 }),
        label: name,
        icon: <Avatar src={avatarUrl} name={name} bgColor={avatarColor} />,
      };
    });
  const collapsed = !needle && !allDms && people.length > recentDms;

  const sections = [
    {
      key: 'dms',
      title: t('guild.sidebar.directMessages'),
      data: collapsed ? people.slice(0, recentDms) : people,
    },
    ...servers.map((server) => ({
      key: server.id,
      title: server.name,
      data: (channelsByServer[server.id] ?? [])
        .flatMap((category) => category.channels)
        .filter(
          (channel) =>
            channel.type === 'TEXT' &&
            (!channel.ownerOnly || server.canManageChannels) &&
            matches(channel.label || channel.name, server.name)
        )
        .map((channel): Target => {
          const name = channel.label || channel.name;
          return {
            id: channel.id,
            path: guildPath(server.id, channel.id),
            name,
            detail: '',
            label: t('dm.sidebar.channelIn', { channel: name, server: server.name }),
            icon: (
              <View className="size-10 items-center justify-center rounded-xl bg-muted">
                <Icon as={Hash} size={18} className="text-muted-foreground" />
              </View>
            ),
          };
        }),
    })),
  ].filter((section) => section.data.length > 0);

  const pick = (target: Target) => {
    if (!shared) return;
    drafts.addShared(target.id, shared);
    // goes back to the channel when it is already open below, else takes this screen's place
    router.dismissTo(target.path as Href);
  };

  const header = (
    <ScreenHeader>
      <Text role="heading" className="text-lg font-semibold">
        {t('share.title')}
      </Text>
    </ScreenHeader>
  );

  if (shared ? !shared.text && shared.files.length === 0 : !share) {
    return (
      <View className="flex-1 bg-background">
        {header}
        <View className="flex-1 items-center justify-center px-6">
          <CookieBadge icon={FileX2} />
          <Text role="heading" className="mt-5 text-center text-xl font-semibold">
            {t('share.failedTitle')}
          </Text>
          <Text className="mt-1 max-w-xs text-center text-sm leading-5 text-muted-foreground">
            {t('share.failedBody')}
          </Text>
          <Button className="mt-5" onPress={goHome}>
            <Text>{t('common.close')}</Text>
          </Button>
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      {header}
      <View className="gap-3 border-b border-border py-3">
        {!shared ? (
          <View className="h-20 flex-row items-center justify-center gap-2.5">
            <Spinner />
            <Text className="text-sm text-muted-foreground">{t('share.reading')}</Text>
          </View>
        ) : shared.text ? (
          <View className="mx-4 rounded-xl border border-border bg-card px-3 py-2.5">
            <Text className="text-sm" numberOfLines={3}>
              {shared.text}
            </Text>
          </View>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="grow-0">
            <View className="flex-row gap-2 px-4">
              {shared.files.map((file) => (
                <FileTile key={file.uri} file={file} />
              ))}
            </View>
          </ScrollView>
        )}
        {shared?.failed ? (
          <Text className="px-4 text-sm text-destructive">
            {t('share.someFailed', { count: shared.failed })}
          </Text>
        ) : null}
        <SearchField
          className="mx-4"
          placeholder={t('share.search')}
          value={query}
          onChangeText={setQuery}
        />
      </View>
      <SectionList
        sections={sections}
        keyExtractor={(target) => target.id}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingTop: 4, paddingBottom: insets.bottom + 16 }}
        renderSectionHeader={({ section }) => (
          <Text
            role="heading"
            className="px-4 pt-3 pb-1 text-[13px] font-semibold text-muted-foreground"
          >
            {section.title}
          </Text>
        )}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{ disabled: !shared }}
            disabled={!shared}
            onPress={() => pick(item)}
            className={cn(
              'mx-2 min-h-14 flex-row items-center gap-3 rounded-2xl px-2 active:bg-accent',
              !shared && 'opacity-50'
            )}
          >
            {item.icon}
            <View className="min-w-0 flex-1">
              <Text numberOfLines={1} className="text-base font-medium">
                {item.name}
              </Text>
              {item.detail ? (
                <Text numberOfLines={1} className="text-sm text-muted-foreground">
                  {item.detail}
                </Text>
              ) : null}
            </View>
          </Pressable>
        )}
        renderSectionFooter={({ section }) =>
          section.key === 'dms' && collapsed ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setAllDms(true)}
              className="mx-2 min-h-12 flex-row items-center gap-3 rounded-2xl px-2 active:bg-accent"
            >
              <View className="w-10 items-center">
                <Icon as={ChevronDown} size={18} className="text-link" />
              </View>
              <Text className="text-sm font-medium text-link">
                {t('share.showAll', { count: people.length })}
              </Text>
            </Pressable>
          ) : null
        }
        ListEmptyComponent={
          <Text className="mt-6 px-6 text-center text-sm text-muted-foreground">
            {needle ? t('dm.sidebar.noMatch', { query: query.trim() }) : t('share.empty')}
          </Text>
        }
      />
    </View>
  );
}
