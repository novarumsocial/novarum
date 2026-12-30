<script lang="ts">
  import { Bot, Heart, Phone, Plus, Users, X, IdCardLanyard } from '@lucide/svelte';
  import { goto } from '$app/navigation';
  import { dms, dmDisplay, dmPath, dmPreviewText } from '#lib/dms.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { chat } from '#lib/chat-state.svelte.ts';
  import Avatar from './avatar.svelte';
  import { useSession } from '#lib/session.svelte.ts';
  import type { DmEntry } from '#lib/dms.svelte.ts';
  import GroupSettingsDialog from './group-settings-dialog.svelte';
  import NewDmDialog from './new-dm-dialog.svelte';
  import { Separator } from '#lib/components/ui/separator/index.js';
  import { device } from '#lib/device.svelte.ts';
  import { notificationSettings } from '#lib/notification-settings.svelte.ts';
  import NotificationMenu from './notification-menu.svelte';
  import * as ContextMenu from '#lib/components/ui/context-menu/index.js';
  import { t } from '#lib/i18n.svelte.ts';

  const entries = $derived(
    [...dms.list].sort(
      (a, b) =>
        new Date(b.lastMessageAt ?? b.joinedAt).getTime() -
        new Date(a.lastMessageAt ?? a.joinedAt).getTime()
    )
  );

  let {
    onCall,
    reserveCard = false,
  }: { onCall?: (channelId: string) => void; reserveCard?: boolean } = $props();

  const me = $derived(useSession().user);
  let newDmOpen = $state(false);
  let settingsGroup = $state<DmEntry | null>(null);

  const itemClass = (active: boolean) =>
    `flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-sm font-medium transition-colors ${
      active
        ? 'bg-background text-sidebar-foreground shadow-xs dark:bg-primary/40 [&>svg]:text-link'
        : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground'
    }`;
</script>

<aside class="flex w-full flex-col bg-sidebar">
  <div
    class="flex-1 space-y-0.5 overflow-y-auto px-2 pt-2 {reserveCard
      ? 'pb-(--floating-cards-space)'
      : 'pb-2'}"
    class:mt-2={device.isComputer}
  >
    {#if device.isComputer}
      <button class={itemClass(chat.route.kind === 'home')} onclick={() => goto('/guilds')}>
        <Users class="size-4 shrink-0" />
        <span class="flex-1 truncate">{t('dm.sidebar.friends')}</span>
      </button>
    {/if}
    <button
      class={itemClass(chat.route.kind === 'developers')}
      onclick={() => goto('/guilds/developers')}
    >
      <Bot class="size-4 shrink-0" />
      <span class="flex-1 truncate">{t('dm.sidebar.developers')}</span>
    </button>
    <a
      class="group {itemClass(false)}"
      href="https://novarum.me/donate"
      target="_blank"
      rel="noopener noreferrer"
    >
      <Heart
        class="size-4 shrink-0 transition-all duration-300 ease-standard group-hover:scale-115 group-hover:fill-current group-hover:text-link"
      />
      <span class="flex-1 truncate">{t('settings.nav.donate')}</span>
    </a>
    {#if device.isComputer}
      <Separator class="mt-3" />
    {/if}

    <div class="flex items-center justify-between px-2 pt-3 pb-1">
      <span class="text-[13px] font-semibold text-muted-foreground select-none"
        >{t('dm.sidebar.directMessages')}</span
      >
      <button
        class="text-muted-foreground transition-colors hover:text-sidebar-foreground"
        aria-label={t('dm.sidebar.startDm')}
        onclick={() => (newDmOpen = true)}
      >
        <Plus class="size-3.5" />
      </button>
    </div>

    {#each entries as entry (entry.id)}
      {@const display = dmDisplay(entry)}
      {@const other = display.other}
      {@const name = display.name}
      {@const group = entry.type === 'GROUP_DM'}
      {@const preview =
        dmPreviewText(entry) ??
        (group ? t('group.memberCount', { count: entry.participants.length + 1 }) : null)}
      {@const active = chat.route.kind === 'dms' && chat.route.channelId === entry.id}
      {@const unread =
        entry.unread && notificationSettings.showsUnread({ channelId: entry.id, guildId: null })}
      <ContextMenu.Root>
        <ContextMenu.Trigger class="block">
          <div
            role="button"
            tabindex="0"
            class={itemClass(active) + ' group cursor-pointer'}
            onclick={() => goto(`/guilds/dms/${encodeURIComponent(entry.id)}`)}
            onkeydown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                goto(`/guilds/dms/${encodeURIComponent(entry.id)}`);
              }
            }}
          >
            <div class="relative shrink-0">
              <Avatar
                src={display.avatarUrl}
                {name}
                class="size-8 text-xs"
                bgColor={display.avatarColor}
              />
              {#if other && friends.isOnline(other.userId)}
                <span
                  class="rounded-full absolute -right-px -bottom-px size-3 border-2 border-sidebar bg-success"
                ></span>
              {/if}
            </div>
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate" class:font-semibold={unread}>{name}</span>
              {#if preview}
                <span
                  class={[
                    'truncate text-xs font-normal',
                    unread ? 'text-sidebar-foreground' : 'text-muted-foreground',
                  ]}
                >
                  {preview}
                </span>
              {/if}
            </span>
            {#if chat.voiceStates[entry.id]?.length}
              <Phone class="size-3.5 shrink-0 text-success" aria-label={t('dm.sidebar.inCall')} />
            {/if}
            {#if unread}
              <span class="size-2 shrink-0 rounded-full bg-primary"></span>
            {/if}
            <button
              class="shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-sidebar-foreground group-hover:opacity-100"
              aria-label={t('dm.sidebar.closeDm')}
              onclick={(event) => {
                event.stopPropagation();
                void dms.close(entry.id);
                if (active) void goto('/guilds/dms');
              }}
            >
              <X class="size-3.5" />
            </button>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Content class="w-56">
          <NotificationMenu targetId={entry.id} noun="Conversation" />

          <ContextMenu.Separator />

          <ContextMenu.Item class="gap-2" onclick={() => dms.markRead(entry.id)}>
            {t('dm.sidebar.markAsRead')}
          </ContextMenu.Item>

          <ContextMenu.Separator />

          <ContextMenu.Item onclick={() => console.log('not done')}
            >{t('members.menu.profile')}</ContextMenu.Item
          >
          <ContextMenu.Item
            onclick={() => {
              void goto(dmPath(entry.id));
              onCall?.(entry.id);
            }}
          >
            {t('members.menu.startCall')}
          </ContextMenu.Item>
          {#if group}
            {#if entry.ownerId === me?.id}
              <ContextMenu.Item onclick={() => (settingsGroup = entry)}>
                {t('dm.sidebar.groupSettings')}
              </ContextMenu.Item>
            {/if}
            <ContextMenu.Item
              variant="destructive"
              onclick={() => {
                void dms.leave(entry.id);
                if (active) void goto('/guilds/dms');
              }}
            >
              {t('dm.sidebar.leaveGroup')}
            </ContextMenu.Item>
          {:else}
            <ContextMenu.Item
              onclick={() => {
                void dms.close(entry.id);
                if (active) void goto('/guilds/dms');
              }}
            >
              {t('dm.sidebar.closeDmItem')}
            </ContextMenu.Item>
          {/if}

          {#if other && friends.isFriend?.(other.userId)}
            <ContextMenu.Item onclick={() => void friends.remove?.(other.userId)}>
              {t('dm.sidebar.removeFriend')}
            </ContextMenu.Item>
          {/if}

          <ContextMenu.Separator />

          <ContextMenu.Item
            class="gap-2"
            disabled={!other}
            onclick={() => other && navigator.clipboard.writeText(other.userId)}
          >
            <IdCardLanyard />
            {t('dm.sidebar.copyUserId')}
          </ContextMenu.Item>
          <ContextMenu.Item class="gap-2" onclick={() => navigator.clipboard.writeText(entry.id)}>
            <IdCardLanyard />
            {t('channel.sidebar.copyChannelId')}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Root>
    {/each}

    {#each dms.pending as homeserver (homeserver)}
      <div
        class="flex items-center gap-1.5 px-2 py-1"
        role="status"
        aria-label={t('dm.sidebar.loadingFrom', { homeserver })}
        title={homeserver}
      >
        <div class="size-8 shrink-0 animate-pulse rounded-icon bg-muted"></div>
        <div class="flex flex-1 flex-col gap-1.5 py-0.5">
          <div class="h-3 w-24 animate-pulse rounded-full bg-muted"></div>
          <div class="h-2 w-32 animate-pulse rounded-full bg-muted/70"></div>
        </div>
      </div>
    {/each}

    {#if entries.length === 0 && dms.pending.length === 0}
      <p
        class="pointer-events-none mt-4 flex items-center justify-center px-2 text-center text-xs text-muted-foreground select-none"
      >
        {t('dm.sidebar.empty')}
      </p>
    {/if}
  </div>
</aside>

<NewDmDialog bind:open={newDmOpen} />
{#if settingsGroup}
  <GroupSettingsDialog bind:open={() => true, () => (settingsGroup = null)} group={settingsGroup} />
{/if}
