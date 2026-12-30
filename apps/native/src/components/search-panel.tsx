// Port of apps/frontend/src/lib/components/search-panel.svelte
// Native: the query is typed in the panel itself (the header has no room for a search box), and it takes the
// place of the chat like the canvas does; Android's back closes it.
import { Hash, Paperclip } from 'lucide-react-native';
import {
  applySearchSuggestion,
  exampleSearchFilters,
  highlightMatches,
  searchSuggestions,
  searchWords,
} from 'anchor/message-search';
import { useEffect, useRef, useState } from 'react';
import { BackHandler, FlatList, Pressable, View } from 'react-native';
import { Avatar } from '@/components/avatar';
import { SearchField } from '@/components/search-field';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Spinner } from '@/components/ui/spinner';
import { Text } from '@/components/ui/text';
import { chat, useChat } from '@/lib/chat-state';
import { formatDate } from '@/lib/format-date';
import { useT } from '@/lib/i18n';

type Result = NonNullable<
  Awaited<ReturnType<ReturnType<typeof chat>['searchMessages']>>['data']
>['messages'][number];

export function SearchPanel({
  guildId,
  channel,
  onClose,
}: {
  guildId: string | null;
  channel: { id: string; name: string };
  onClose: () => void;
}) {
  const t = useT();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [wholeGuild, setWholeGuild] = useState(true);
  const [results, setResults] = useState<Result[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [took, setTook] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState('');
  // how far back an encrypted chat was searched, unless that is all of it
  const [searchedTo, setSearchedTo] = useState<Date | null>(null);
  const request = useRef(0);
  const scope = guildId && wholeGuild ? { guildId } : { channelId: channel.id };
  const words = searchWords(searched);
  const members = useChat((s) => s.members);
  // hints for the word being typed, hidden once that text has been searched
  const suggestions = text === query ? [] : searchSuggestions(text, guildId ? members : []);

  // a new query or scope starts over; older answers arriving late are dropped
  async function run(cursor: string | null = null) {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    const start = performance.now();
    const result = await chat().searchMessages(scope, query, cursor);
    if (id !== request.current) return;
    setLoading(false);
    if (result.error || !result.data) {
      const value = result.error?.value as { error?: string } | undefined;
      setError(value?.error ?? t('chat.search.failed'));
      if (!cursor) setResults([]);
      return;
    }
    const data = result.data;
    setSearched(query);
    setResults((previous) => (cursor ? [...previous, ...data.messages] : data.messages));
    setNextCursor(data.nextCursor);
    const elapsed = Math.round(performance.now() - start);
    setSearchedTo('searchedTo' in data ? data.searchedTo : null);
    if ('searchedTo' in data) {
      setTotal((previous) => (cursor ? previous : 0) + data.messages.length);
      setTook((previous) => (cursor ? previous : 0) + elapsed);
    } else if (data.total !== null) {
      setTotal(data.total);
      setTook(elapsed);
    }
  }

  useEffect(() => {
    if (query.trim()) void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, wholeGuild]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose]);

  function open(result: Result) {
    onClose();
    void chat().jumpToMessage(result.channelId, result.id);
  }

  const more = nextCursor ? (
    <View className="gap-2 p-3">
      {searchedTo && (
        <Text className="text-center text-xs text-muted-foreground">
          {t('encryption.search.searchedTo', { date: formatDate(searchedTo) })}
        </Text>
      )}
      <Button variant="outline" disabled={loading} onPress={() => run(nextCursor)}>
        <Text>
          {loading
            ? t('common.loading')
            : t(searchedTo ? 'encryption.search.further' : 'chat.search.loadMore')}
        </Text>
      </Button>
    </View>
  ) : null;

  return (
    <View className="min-h-0 flex-1 bg-background">
      <View className="gap-2 border-b border-border p-3">
        <SearchField
          value={text}
          onChangeText={setText}
          placeholder={guildId ? t('chat.search.guild') : t('common.search')}
          onSubmitEditing={() => setQuery(text.trim())}
          autoFocus
        />
        {suggestions.length ? (
          <View className="border border-border bg-popover">
            {suggestions.map((suggestion) => {
              const detail = suggestion.hint
                ? t(`chat.search.hint.${suggestion.hint}`)
                : (suggestion.detail ?? '');
              return (
                <Pressable
                  key={suggestion.value}
                  accessibilityRole="button"
                  accessibilityLabel={`${suggestion.label} ${detail}`}
                  onPress={() => setText(applySearchSuggestion(text, suggestion))}
                  className="min-h-11 flex-row items-center gap-2 px-3 active:bg-accent"
                >
                  <Text className="font-medium">{suggestion.label}</Text>
                  <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>
                    {detail}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {guildId ? (
          <View className="flex-row gap-1" accessibilityRole="radiogroup">
            <Button
              variant={wholeGuild ? 'secondary' : 'ghost'}
              size="sm"
              accessibilityState={{ selected: wholeGuild }}
              onPress={() => setWholeGuild(true)}
            >
              <Text>{t('chat.search.wholeGuild')}</Text>
            </Button>
            <Button
              variant={wholeGuild ? 'ghost' : 'secondary'}
              size="sm"
              accessibilityState={{ selected: !wholeGuild }}
              onPress={() => setWholeGuild(false)}
            >
              <Text>#{channel.name}</Text>
            </Button>
          </View>
        ) : null}
      </View>

      {!query ? (
        <Text className="p-4 text-sm text-muted-foreground">
          {t('chat.search.intro', { filters: exampleSearchFilters.join(', ') })}
        </Text>
      ) : error ? (
        <Text className="p-4 text-sm text-destructive">{error}</Text>
      ) : loading && !results.length ? (
        <View className="items-center p-6">
          <Spinner />
        </View>
      ) : !results.length ? (
        <View className="p-4">
          <Text className="font-medium">{t('chat.search.empty')}</Text>
          <Text className="mt-1 text-sm text-muted-foreground">
            {t('chat.search.emptyHint', { filters: exampleSearchFilters.join(', ') })}
          </Text>
          {more}
        </View>
      ) : (
        <FlatList
          data={results}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <Text className="px-3 pt-3 pb-1 text-xs text-muted-foreground">
              {t('chat.search.resultCountTook', {
                count: total,
                total: total.toLocaleString(),
                ms: took,
              })}
            </Text>
          }
          ItemSeparatorComponent={() => <View className="h-px bg-border" />}
          renderItem={({ item }) => {
            const name = item.author.displayName || item.author.username;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${name}: ${item.content ?? ''}`}
                onPress={() => open(item)}
                className="flex-row gap-3 px-3 py-3 active:bg-accent"
              >
                <Avatar
                  src={item.author.avatarUrl}
                  name={name}
                  className="size-9"
                  bgColor={item.author.avatarColor}
                />
                <View className="min-w-0 flex-1">
                  <View className="flex-row items-center gap-2">
                    <Text className="shrink font-semibold" numberOfLines={1}>
                      {name}
                    </Text>
                    {item.guildId ? (
                      <View className="flex-row items-center">
                        <Icon as={Hash} size={12} className="text-muted-foreground" />
                        <Text className="text-xs text-muted-foreground">{item.channelName}</Text>
                      </View>
                    ) : null}
                    <Text className="ml-auto text-xs text-muted-foreground">
                      {formatDate(new Date(item.createdAt))}
                    </Text>
                  </View>
                  {item.content ? (
                    <Text className="text-sm" numberOfLines={3}>
                      {highlightMatches(item.content, words).map((piece, i) =>
                        piece.match ? (
                          <Text key={i} className="bg-amber-400/35 text-sm">
                            {piece.text}
                          </Text>
                        ) : (
                          piece.text
                        )
                      )}
                    </Text>
                  ) : null}
                  {item.attachments.length ? (
                    <View className="mt-0.5 flex-row items-center gap-1">
                      <Icon as={Paperclip} size={12} className="text-muted-foreground" />
                      <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                        {item.attachments.map((attachment) => attachment.filename).join(', ')}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </Pressable>
            );
          }}
          ListFooterComponent={more}
        />
      )}
    </View>
  );
}
