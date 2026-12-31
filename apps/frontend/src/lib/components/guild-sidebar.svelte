<script lang="ts">
  import { Plus } from '@lucide/svelte';
  import { flip } from 'svelte/animate';
  import { prefersReducedMotion } from 'svelte/motion';
  import { slide } from 'svelte/transition';
  import { untrack } from 'svelte';
  import { dndzone, type DndEvent } from 'svelte-dnd-action';

  import type { Server } from '#lib/types/chat.ts';
  import { goto } from '$app/navigation';
  import { dmDisplay, dmPath, type DmEntry } from '#lib/dms.svelte.ts';

  import Avatar from './avatar.svelte';
  import Logo from './logo.svelte';
  import CreateServerDialog from './create-server-dialog.svelte';
  import NotificationMenu from './notification-menu.svelte';
  import * as ContextMenu from '#lib/components/ui/context-menu/index.js';
  import { moderation } from '#lib/moderation.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let {
    servers,
    activeId,
    mentions,
    unreadDms = [],
    friendRequests = 0,
    onSelect,
    onCreateServer,
    onReorder,
    orientation = 'horizontal',
  }: {
    servers: Server[];
    activeId: string | null;
    mentions: Record<string, number>;
    unreadDms?: DmEntry[];
    friendRequests?: number;
    onSelect: (id?: string) => void;
    onCreateServer?: (server: Server) => void;
    onReorder?: (serverIds: string[]) => Promise<void>;
    orientation?: 'horizontal' | 'vertical';
  } = $props();

  let createOpen = $state(false);
  let reordering = $state(false);

  const flipDurationMs = 150;

  let orderedServers = $state<Server[]>(servers.filter((server) => server.id !== 'home'));

  /*
   * Keep local items synchronized when servers are added, removed, or updated,
   * without resetting the user's current ordering.
   */
  $effect(() => {
    const incomingServers = servers.filter((server) => server.id !== 'home');
    const incomingById = new Map(incomingServers.map((server) => [server.id, server]));

    const currentServers = untrack(() => orderedServers);

    const existingServers = currentServers
      .map((server) => incomingById.get(server.id))
      .filter((server): server is Server => server !== undefined);

    const existingIds = new Set(existingServers.map((server) => server.id));

    const newServers = incomingServers.filter((server) => !existingIds.has(server.id));

    orderedServers = [...existingServers, ...newServers];
  });

  function handleConsider(event: CustomEvent<DndEvent<Server>>) {
    orderedServers = event.detail.items;
  }

  async function handleFinalize(event: CustomEvent<DndEvent<Server>>) {
    orderedServers = event.detail.items;

    reordering = true;
    document.documentElement.classList.toggle('cursor-spinner', true);
    try {
      await onReorder?.(orderedServers.map((server) => server.id));
    } finally {
      document.documentElement.classList.toggle('cursor-spinner', false);
      reordering = false;
    }
  }
</script>

<nav
  class="flex min-w-0 [scrollbar-width:none] {orientation === 'vertical'
    ? 'w-16 shrink-0 flex-col items-center gap-1.5 overflow-x-hidden overflow-y-auto px-2 pt-2 pb-(--floating-cards-space)'
    : 'h-14 flex-1 items-center gap-2 overflow-x-auto px-3'}"
  aria-label={t('guild.sidebar.servers')}
>
  <button
    onclick={() => onSelect(undefined)}
    class="guild-icon relative flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-icon transition-colors hover:bg-sidebar-accent {activeId ===
    null
      ? 'bg-sidebar-accent'
      : ''}"
    aria-current={activeId === null ? 'page' : undefined}
    aria-label={friendRequests
      ? t('guild.sidebar.homePending', { count: friendRequests })
      : t('guild.sidebar.home')}
  >
    <Logo class="size-7" />

    {#if friendRequests > 0}
      <span
        class="absolute -right-1.5 -bottom-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-bold text-destructive-foreground ring-2 ring-sidebar"
      >
        {friendRequests > 99 ? '99+' : friendRequests}
      </span>
    {/if}
  </button>

  {#each unreadDms as dm (dm.id)}
    {@const display = dmDisplay(dm)}
    {@const name = display.name}
    <button
      onclick={() => goto(dmPath(dm.id))}
      class="relative size-10 shrink-0 cursor-pointer transition-transform hover:scale-105"
      aria-label={t('guild.sidebar.unreadDm', { name })}
      title={name}
    >
      <Avatar src={display.avatarUrl} {name} class="size-full" />
      <span
        class="absolute -right-0.5 -bottom-0.5 size-3 rounded-full bg-destructive ring-2 ring-sidebar"
      ></span>
    </button>
  {/each}

  <div
    class={orientation === 'vertical'
      ? 'my-0.5 h-px w-7 shrink-0 bg-border'
      : 'mx-1 h-6 w-px shrink-0 bg-border'}
  ></div>

  <div
    class={`flex shrink-0 items-center ${orientation === 'vertical' ? 'flex-col gap-1.5' : 'gap-2'} ${reordering ? 'opacity-70' : ''}`}
    use:dndzone={{
      items: orderedServers,
      flipDurationMs,
      dropTargetStyle: {
        outline: 'none',
      },
    }}
    onconsider={handleConsider}
    onfinalize={handleFinalize}
    aria-label={t('guild.sidebar.serverOrder')}
  >
    {#each orderedServers as server (server.id)}
      <div
        animate:flip={{ duration: flipDurationMs }}
        class={orientation === 'vertical' ? 'size-10 touch-none' : 'h-10 touch-none'}
      >
        <ContextMenu.Root>
          <ContextMenu.Trigger
            class={orientation === 'vertical' ? 'block size-full' : 'block h-full'}
          >
            <button
              onclick={() => onSelect(server.id)}
              class="relative flex cursor-pointer items-center rounded-xl transition-colors {orientation ===
              'vertical'
                ? 'size-10 justify-center'
                : 'h-full'} {activeId === server.id
                ? 'bg-background text-foreground shadow-xs ring-1 ring-border'
                : 'text-sidebar-foreground hover:bg-sidebar-accent'}"
              class:opacity-40={server.down}
              class:cursor-not-allowed={server.down}
              disabled={server.down}
              title={server.name}
              aria-current={activeId === server.id ? 'page' : undefined}
              aria-label={mentions[server.id]
                ? t('guild.sidebar.unreadMentions', {
                    name: server.name,
                    count: mentions[server.id],
                  })
                : server.name}
            >
              <Avatar
                src={server.avatarUrl}
                name={server.name}
                fallback={server.initials}
                guild
                class="size-9 shrink-0 text-xs font-semibold {activeId === server.id
                  ? 'bg-primary! text-primary-foreground!'
                  : 'bg-sidebar-accent! text-sidebar-foreground!'}"
                focused={activeId === server.id}
              />
              {#if orientation === 'horizontal' && activeId === server.id}
                <span
                  class="hidden max-w-44 truncate pr-2.5 pl-2 text-sm font-semibold md:block"
                  transition:slide={{ axis: 'x', duration: prefersReducedMotion.current ? 0 : 240 }}
                >
                  {server.name}
                </span>
              {/if}

              {#if mentions[server.id] > 0}
                <span
                  class="absolute -right-1.5 -bottom-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-bold text-destructive-foreground ring-2 ring-sidebar"
                >
                  {mentions[server.id] > 99 ? '99+' : mentions[server.id]}
                </span>
              {/if}
            </button>
          </ContextMenu.Trigger>
          <ContextMenu.Content class="w-56">
            <NotificationMenu targetId={server.id} noun="Server" />
            {#if !server.owner}
              <ContextMenu.Separator />
              <ContextMenu.Item
                variant="destructive"
                onclick={() => moderation.ask({ kind: 'leave', server })}
                >{t('guild.sidebar.leaveServer')}</ContextMenu.Item
              >
            {/if}
          </ContextMenu.Content>
        </ContextMenu.Root>
      </div>
    {/each}
  </div>

  <button
    class="flex shrink-0 cursor-pointer items-center justify-center rounded-icon text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground {orientation ===
    'vertical'
      ? 'mt-auto size-10'
      : 'size-8'}"
    aria-label={t('guild.sidebar.addServer')}
    title={t('guild.sidebar.addServer')}
    onclick={() => (createOpen = true)}
  >
    <Plus class="size-5" />
  </button>
</nav>

<CreateServerDialog bind:open={createOpen} onCreate={onCreateServer} />
