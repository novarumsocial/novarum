<script lang="ts">
  import { Check, Menu, Search, Users, X, MessageSquare, EllipsisVertical } from '@lucide/svelte';
  import { z } from 'zod';
  import * as Tabs from '#lib/components/ui/tabs/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import type { FriendEntry } from '#lib/friends.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { dms } from '#lib/dms.svelte.ts';
  import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
  import { Button } from '#lib/components/ui/button/index.ts';
  import Avatar from './avatar.svelte';
  import { cn } from '#lib/utils.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let { onOpenNavigation }: { onOpenNavigation: () => void } = $props();

  let tab = $state<'online' | 'all' | 'pending' | 'add'>('online');
  let query = $state('');
  let handle = $state('');
  let addResult = $state<{ ok: boolean; message: string } | null>(null);

  // accepts "@name:server" or "name:server"
  const handleSchema = z
    .string()
    .trim()
    .regex(/^@?[^:\s@]+:\S+$/);

  function nameFor(entry: FriendEntry) {
    return entry.user.displayName || entry.user.username;
  }

  function handleFor(entry: FriendEntry) {
    return `@${entry.user.username}:${entry.user.homeserver}`;
  }

  function busy(id: string) {
    return friends.busyUserIds.includes(id);
  }

  async function sendRequest(event: SubmitEvent) {
    event.preventDefault();
    const parsed = handleSchema.safeParse(handle);
    if (!parsed.success) {
      addResult = { ok: false, message: t('friends.invalidHandle') };
      return;
    }
    const [username, homeserver] = parsed.data.replace(/^@/, '').split(/:(.*)/);
    const sent = await friends.request(parsed.data, username, homeserver);
    addResult = sent
      ? { ok: true, message: t('friends.requestSent', { handle: `@${username}:${homeserver}` }) }
      : { ok: false, message: friends.error ?? t('friends.requestFailed') };
    if (sent) handle = '';
  }

  const online = $derived(friends.accepted.filter((e) => e.status === 'ONLINE'));
  const pendingCount = $derived(friends.incoming.length + friends.outgoing.length);
  const list = $derived(
    (tab === 'online' ? online : friends.accepted)
      .filter((entry) => {
        const q = query.trim().toLowerCase();
        return (
          !q ||
          nameFor(entry).toLowerCase().includes(q) ||
          handleFor(entry).toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(b.status === 'ONLINE') - Number(a.status === 'ONLINE'))
  );
  const pending = $derived([
    ...friends.incoming.map((entry) => ({ entry, incoming: true })),
    ...friends.outgoing.map((entry) => ({ entry, incoming: false })),
  ]);
</script>

{#snippet person(entry: FriendEntry, subtitle: string, avatarClass = 'size-10')}
  {@const name = nameFor(entry)}
  <div class="relative shrink-0">
    <Avatar
      src={entry.user.avatarUrl}
      {name}
      class={cn(avatarClass, 'text-sm')}
      bgColor={entry.user.avatarColor}
    />
    <span
      class={cn(
        'absolute -right-1 -bottom-1 size-3.5 rounded-full border-[3px] border-background group-hover:border-card',
        entry.status === 'ONLINE' ? 'bg-success' : 'bg-neutral-500'
      )}
    ></span>
  </div>
  <div class="min-w-0 flex-1 leading-tight select-none">
    <p class="truncate text-sm font-semibold">
      {name}
      <span class="ml-1 hidden text-[10px] font-normal text-muted-foreground group-hover:inline"
        >({entry.user.homeserver})</span
      >
    </p>
    <p class="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</p>
  </div>
{/snippet}

{#snippet action(label: string, onclick: () => void, Icon: typeof X, tone = '', disabled = false)}
  <Button
    variant="ghost"
    size="icon"
    class={cn('size-9 bg-background text-muted-foreground', tone)}
    aria-label={label}
    title={label}
    {disabled}
    {onclick}
  >
    <Icon class="size-4" />
  </Button>
{/snippet}

{#snippet sectionLabel(text: string)}
  <h2 class="px-3 pt-4 pb-2 text-xs font-semibold text-muted-foreground select-none">
    {text}
  </h2>
{/snippet}

{#snippet empty(title: string, body: string)}
  <div class="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
    <span
      class="shape-cookie flex size-24 items-center justify-center bg-primary text-primary-foreground"
    >
      <Users class="size-9" />
    </span>
    <h2 class="mt-5 text-xl font-semibold">{title}</h2>
    <p class="mt-1 max-w-xs text-sm leading-6 text-muted-foreground">{body}</p>
  </div>
{/snippet}

<main class="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
  <Tabs.Root bind:value={tab} class="flex min-h-0 flex-1 flex-col gap-0">
    <header class="flex h-14 shrink-0 items-center gap-4 border-b px-4 sm:px-5">
      <Button
        variant="ghost"
        size="icon-sm"
        class="md:hidden"
        onclick={onOpenNavigation}
        aria-label={t('friends.openChannels')}
      >
        <Menu class="size-5" />
      </Button>
      <div class="flex shrink-0 items-center gap-2 font-heading text-lg font-semibold">
        <Users class="size-5 text-muted-foreground" />
        <span class="hidden sm:inline">{t('friends.title')}</span>
      </div>
      <div class="h-6 w-px shrink-0 bg-border"></div>
      <Tabs.List
        class="h-auto min-w-0 justify-start gap-2 overflow-x-auto overflow-y-hidden bg-transparent p-0 [scrollbar-width:none]"
      >
        {#each [{ value: 'online', label: t('friends.tabs.online') }, { value: 'all', label: t('friends.tabs.all') }, { value: 'pending', label: t('friends.tabs.pending') }] as item (item.value)}
          <Tabs.Trigger
            value={item.value}
            class="h-8 flex-none gap-1.5 border-transparent! px-2.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground data-active:bg-muted! data-active:text-foreground"
          >
            {item.label}
            {#if item.value === 'pending' && friends.incoming.length > 0}
              <span
                class="min-w-4 rounded-full bg-destructive px-1 text-[11px] leading-4 font-bold text-destructive-foreground"
              >
                {friends.incoming.length > 99 ? '99+' : friends.incoming.length}
              </span>
            {/if}
          </Tabs.Trigger>
        {/each}
        <Tabs.Trigger
          value="add"
          class="h-8 flex-none border-transparent! bg-primary! px-2.5 text-sm font-medium text-primary-foreground! hover:bg-primary/85! data-active:bg-primary/15! data-active:text-link!"
        >
          {t('friends.addFriend')}
        </Tabs.Trigger>
      </Tabs.List>
    </header>

    <div class="flex min-h-0 flex-1">
      <div class="flex min-w-0 flex-1 flex-col overflow-y-auto px-3 pt-4 pb-6 sm:px-6">
        {#if tab === 'online' || tab === 'all'}
          {#if friends.loading && friends.accepted.length === 0}
            <p class="px-3 py-8 text-sm text-muted-foreground">{t('friends.loading')}</p>
          {:else if friends.accepted.length === 0}
            {@render empty(t('friends.empty.noFriendsTitle'), t('friends.empty.noFriendsBody'))}
            <Button class="mx-auto -mt-10 mb-16" onclick={() => (tab = 'add')}
              >{t('friends.addFriend')}</Button
            >
          {:else if tab === 'online' && online.length === 0}
            {@render empty(t('friends.empty.noOneTitle'), t('friends.empty.noOneBody'))}
          {:else}
            <div class="relative">
              <Input
                placeholder={t('common.search')}
                class="border-transparent bg-card pr-9 dark:bg-card"
                bind:value={query}
              />
              <Search
                class="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
            </div>

            {@render sectionLabel(
              t(tab === 'online' ? 'friends.onlineCount' : 'friends.allCount', {
                count: list.length,
              })
            )}

            <div class="grid gap-0.5">
              {#each list as entry (entry.user.userId)}
                {@const name = nameFor(entry)}
                <div
                  class="group relative flex items-center gap-3 rounded-md bg-card/60 first:rounded-t-2xl last:rounded-b-2xl px-3 py-2.5 transition-colors hover:bg-card has-[button:focus-visible]:bg-card"
                >
                  <!-- the whole row opens the DM; the action buttons sit above it -->
                  <button
                    type="button"
                    class="absolute inset-0 cursor-pointer outline-none"
                    aria-label={t('friends.message', { name })}
                    onclick={() => dms.open(entry.user.userId)}
                  ></button>
                  <div class="pointer-events-none flex min-w-0 flex-1 items-center gap-3">
                    {@render person(
                      entry,
                      entry.status === 'ONLINE'
                        ? t('friends.status.online')
                        : t('friends.status.offline')
                    )}
                  </div>
                  <div class="relative flex shrink-0 items-center gap-2">
                    {@render action(
                      t('friends.message', { name }),
                      () => dms.open(entry.user.userId),
                      MessageSquare
                    )}
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        {#snippet child({ props })}
                          <Button
                            {...props}
                            variant="ghost"
                            size="icon"
                            class="size-9 bg-background text-muted-foreground"
                            aria-label={t('friends.moreOptions', { name })}
                            title={t('friends.more')}
                          >
                            <EllipsisVertical class="size-4" />
                          </Button>
                        {/snippet}
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content class="w-48" align="end">
                        <DropdownMenu.Item
                          variant="destructive"
                          disabled={busy(entry.user.userId)}
                          onclick={() => friends.remove(entry.user.userId)}
                        >
                          {t('friends.removeFriend')}
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  </div>
                </div>
              {:else}
                <p class="px-3 py-8 text-sm text-muted-foreground">
                  {t('friends.noMatch', { query: query.trim() })}
                </p>
              {/each}
            </div>
          {/if}
        {:else if tab === 'pending'}
          {#if pending.length === 0}
            {@render empty(t('friends.empty.noPendingTitle'), t('friends.empty.noPendingBody'))}
          {:else}
            {@render sectionLabel(t('friends.pendingCount', { count: pending.length }))}
            <div class="grid gap-0.5">
              {#each pending as { entry, incoming } (entry.user.userId)}
                {@const name = nameFor(entry)}
                <div
                  class="group flex items-center gap-3 rounded-md bg-card/60 first:rounded-t-2xl last:rounded-b-2xl px-3 py-2.5 transition-colors hover:bg-card"
                >
                  {@render person(
                    entry,
                    incoming ? t('friends.incomingRequest') : t('friends.outgoingRequest')
                  )}
                  <div class="flex shrink-0 items-center gap-2">
                    {#if incoming}
                      {@render action(
                        t('friends.accept', { name }),
                        () => friends.accept(entry.user.userId),
                        Check,
                        'hover:text-success',
                        busy(entry.user.userId)
                      )}
                      {@render action(
                        t('friends.ignore', { name }),
                        () => friends.decline(entry.user.userId),
                        X,
                        'hover:text-destructive',
                        busy(entry.user.userId)
                      )}
                    {:else}
                      {@render action(
                        t('friends.cancelRequest', { name }),
                        () => friends.remove(entry.user.userId),
                        X,
                        'hover:text-destructive',
                        busy(entry.user.userId)
                      )}
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        {:else}
          <section class="border-b pb-6">
            <h2 class="text-2xl font-semibold">{t('friends.addFriend')}</h2>
            <p class="mt-1 text-sm text-muted-foreground">
              {t('friends.addDescription')}
            </p>
            <form
              class={cn(
                'mt-4 flex items-center gap-2 rounded-xl border bg-card p-1.5 pl-4 focus-within:border-ring',
                addResult && (addResult.ok ? 'border-success' : 'border-destructive')
              )}
              onsubmit={sendRequest}
            >
              <input
                bind:value={handle}
                oninput={() => (addResult = null)}
                placeholder={t('friends.handlePlaceholder')}
                aria-label={t('friends.handleLabel')}
                autocomplete="off"
                spellcheck="false"
                class="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                {@attach (input) => input.focus()}
              />
              <Button type="submit" size="sm" disabled={!handle.trim()}>
                <span class="hidden sm:inline">{t('friends.sendRequest')}</span>
                <span class="sm:hidden">{t('common.send')}</span>
              </Button>
            </form>
            {#if addResult}
              <p
                class={cn('mt-2 text-xs', addResult.ok ? 'text-success' : 'text-destructive')}
                aria-live="polite"
              >
                {addResult.message}
              </p>
            {/if}
          </section>
          {@render empty(t('friends.empty.showUpTitle'), t('friends.empty.showUpBody'))}
        {/if}

        {#if friends.error && tab !== 'add'}
          <p class="my-4 border-l-2 border-destructive pl-3 text-xs leading-5 text-destructive">
            {friends.error}
          </p>
        {/if}
      </div>

      <aside class="hidden w-80 shrink-0 overflow-y-auto border-l p-4 xl:block">
        <h2 class="text-lg font-semibold">{t('friends.activeNow')}</h2>
        {#if online.length === 0}
          <div class="mt-4 text-center">
            <p class="text-sm font-medium">{t('friends.quiet')}</p>
            <p class="mt-1 text-xs leading-5 text-muted-foreground">
              {t('friends.quietBody')}
            </p>
          </div>
        {:else}
          <div class="mt-4 grid gap-2">
            {#each online as entry (entry.user.userId)}
              <button
                type="button"
                class="group flex w-full cursor-pointer items-center gap-3 rounded-2xl bg-card p-3 text-left transition-colors hover:bg-muted"
                onclick={() => dms.open(entry.user.userId)}
              >
                {@render person(entry, t('friends.status.online'), 'size-10')}
              </button>
            {/each}
          </div>
        {/if}
      </aside>
    </div>
  </Tabs.Root>
</main>
