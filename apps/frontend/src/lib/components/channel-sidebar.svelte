<script lang="ts">
  import { cn } from '#lib/utils.ts';
  import {
    ChevronDown,
    ChevronRight,
    Hash,
    LogOut,
    MicOff,
    Video,
    Plus,
    Settings,
    UserRoundPlus,
    Volume2,
    Bell,
    IdCardLanyard,
    HeadphoneOff,
    Eye,
    Pin,
    Pencil,
    Trash2,
    CopyPlus,
    Link,
    Megaphone,
  } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import { flip } from 'svelte/animate';
  import { dndzone, type DndEvent } from 'svelte-dnd-action';
  import type { Author, Channel, ChannelCategory, Server } from '#lib/types/chat.ts';
  import type { Voice } from '#lib/voice.svelte.ts';
  import CreateChannelDialog from './create-channel-dialog.svelte';
  import EditChannelDialog from './edit-channel-dialog.svelte';
  import InviteDialog from './invite-dialog.svelte';
  import GuildSettingsDialog from './guild-settings-dialog.svelte';
  import Avatar from './avatar.svelte';
  import ParticipantContextMenu from './participant-context-menu.svelte';
  import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
  import * as ContextMenu from '#lib/components/ui/context-menu/index.js';
  import { moderation } from '#lib/moderation.svelte.ts';
  import ProfileCard from './profile-card.svelte';
  import NotificationMenu from './notification-menu.svelte';
  import { notificationSettings } from '#lib/notification-settings.svelte.ts';
  import { settings } from '#lib/settings.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let {
    server,
    categories,
    activeChannel,
    onSelectChannel,
    onCreateChannel,
    onReorderChannels,
    onSaveChannelOrder,
    onSetOwnerOnly,
    canReorder = false,
    voice,
    members = [],
    voiceStates = {},
    reserveCard = false,
  }: {
    server: Server;
    categories: ChannelCategory[];
    activeChannel: string | null;
    onSelectChannel: (id: string) => void;
    onCreateChannel?: (channel: Channel) => Promise<Channel | void>;
    onReorderChannels: (channelIds: string[]) => void;
    onSaveChannelOrder: (channelIds: string[]) => Promise<void>;
    onSetOwnerOnly?: (channelId: string, ownerOnly: boolean) => void;
    canReorder?: boolean;
    voice?: Voice | null;
    members?: Author[];
    voiceStates?: Record<string, { userId: string; name: string | null }[]>;
    reserveCard?: boolean;
  } = $props();

  let collapsed = $state<Record<string, boolean>>({});
  let createOpen = $state(false);
  let createCategory = $state<ChannelCategory | null>(null);
  let editOpen = $state(false);
  let editChannel = $state<Channel | null>(null);
  let deleteChannelText = $state<Record<string, string>>({});
  let armedChannelId = $state<string | null>(null);
  let deletingChannel = $state(false);
  let deleteConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  let shiftPressed = $state(false);
  const sidebarLeft = $derived(settings.value.sidebarDirection === 'left');

  let createInviteOpen = $state(false);
  let settingsOpen = $state(false);

  const flipDurationMs = 150;

  let orderedChannels = $state<Record<string, Channel[]>>({});
  let reorderLoading = $state(false);

  $effect(() => {
    const current = untrack(() => orderedChannels);

    orderedChannels = Object.fromEntries(
      categories.map((category) => {
        const incomingById = new Map(category.channels.map((channel) => [channel.id, channel]));

        const existing = (current[category.id] ?? [])
          .map((channel) => incomingById.get(channel.id))
          .filter((channel): channel is Channel => channel !== undefined);

        const existingIds = new Set(existing.map((channel) => channel.id));
        const added = category.channels.filter((channel) => !existingIds.has(channel.id));

        return [category.id, [...existing, ...added]];
      })
    );
  });

  $effect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftPressed = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftPressed = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  });

  function openCreateChannel(category: ChannelCategory) {
    createCategory = category;
    createOpen = true;
  }

  function initialsFor(id: string) {
    return id
      .split(/[^a-zA-Z0-9]/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('')
      .slice(0, 2);
  }

  function nameFor(identity: string) {
    const member = members.find((item) => item.userId === identity);

    return member?.displayName || member?.username || identity;
  }

  function avatarFor(identity: string) {
    return members.find((item) => item.userId === identity)?.avatarUrl;
  }

  function avatarColorFor(identity: string) {
    return members.find((item) => item.userId === identity)?.avatarColor;
  }

  function userFor(identity: string) {
    return members.find((item) => item.userId === identity);
  }

  function voiceUsersFor(channelId: string) {
    const users = [...(voiceStates[channelId] ?? [])];

    if (voice?.channelId === channelId) {
      for (const [userId] of voice.voiceStates) {
        if (!users.some((user) => user.userId === userId)) {
          users.push({
            userId,
            name: nameFor(userId),
          });
        }
      }
    }

    return users;
  }

  function openEditChannel(channel: Channel) {
    editChannel = channel;
    editOpen = true;
  }

  async function deleteChannel(channel: Channel) {
    if (deletingChannel) return;

    if (!shiftPressed && armedChannelId !== channel.id) {
      deleteChannelText[channel.id] = t('channel.sidebar.youSure');
      armedChannelId = channel.id;
      if (deleteConfirmTimer) clearTimeout(deleteConfirmTimer);
      deleteConfirmTimer = setTimeout(() => {
        deleteChannelText[channel.id] = t('channel.sidebar.deleteChannel');
        armedChannelId = null;
      }, 3000);
      return;
    }

    if (deleteConfirmTimer) clearTimeout(deleteConfirmTimer);
    deleteConfirmTimer = null;
    deletingChannel = true;
    deleteChannelText[channel.id] = t('channel.sidebar.deleting');
    // TODO: implement deleteChannel
    deletingChannel = false;
    deleteChannelText[channel.id] = t('channel.sidebar.deleteChannel');
    armedChannelId = null;
  }

  function avatarBg(id: string) {
    const colors = [
      'bg-destructive',
      'bg-sky-600',
      'bg-emerald-600',
      'bg-amber-600',
      'bg-purple-600',
      'bg-cyan-600',
      'bg-pink-600',
      'bg-lime-600',
      'bg-indigo-600',
      'bg-teal-600',
      'bg-orange-600',
      'bg-violet-600',
    ];

    let hash = 0;

    for (let i = 0; i < id.length; i++) {
      hash = id.charCodeAt(i) + ((hash << 5) - hash);
    }

    return colors[Math.abs(hash) % colors.length];
  }

  function selectChannel(channel: Channel) {
    onSelectChannel(channel.id);
  }

  function channelIdsWithOrder(categoryId: string, reordered: Channel[]) {
    return categories.flatMap((category) =>
      (category.id === categoryId
        ? reordered
        : (orderedChannels[category.id] ?? category.channels)
      ).map((channel) => channel.id)
    );
  }

  function handleConsider(categoryId: string, event: CustomEvent<DndEvent<Channel>>) {
    orderedChannels = {
      ...orderedChannels,
      [categoryId]: event.detail.items,
    };
  }

  async function handleFinalize(categoryId: string, event: CustomEvent<DndEvent<Channel>>) {
    orderedChannels = {
      ...orderedChannels,
      [categoryId]: event.detail.items,
    };

    const channelIds = channelIdsWithOrder(categoryId, event.detail.items);

    onReorderChannels(channelIds);

    reorderLoading = true;
    document.documentElement.classList.add('cursor-spinner');

    try {
      await onSaveChannelOrder(channelIds);
    } finally {
      document.documentElement.classList.remove('cursor-spinner');
      reorderLoading = false;
    }
  }
</script>

<aside class="flex w-full flex-col bg-sidebar">
  <!-- Server header -->
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      <div
        class="mx-2 mt-2 flex h-11 shrink-0 cursor-pointer items-center justify-between rounded-xl px-3 transition-colors hover:bg-sidebar-accent {sidebarLeft
          ? ''
          : 'md:mt-0 md:h-9'}"
      >
        <span
          class="truncate text-lg font-semibold text-sidebar-foreground {sidebarLeft
            ? ''
            : 'md:hidden'}"
        >
          {server.name}
        </span>
        <span
          class="{sidebarLeft
            ? 'hidden'
            : 'hidden md:block'} text-sm font-medium text-muted-foreground"
        >
          {#if members.length}{members.length} member{members.length === 1 ? '' : 's'}{/if}
        </span>

        <button
          class="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
          aria-label={t('guild.sidebar.serverSettings')}
        >
          <ChevronDown class="size-4" />
        </button>
      </div>
    </DropdownMenu.Trigger>

    <DropdownMenu.Content class="w-52" align="center">
      <DropdownMenu.Group>
        {#if server.canManageChannels}
          <DropdownMenu.Item onclick={() => (createInviteOpen = true)}>
            {t('guild.sidebar.invite')}

            <DropdownMenu.Shortcut>
              <UserRoundPlus class="size-4" />
            </DropdownMenu.Shortcut>
          </DropdownMenu.Item>
        {/if}

        {#if server.canManageChannels}
          <DropdownMenu.Item onclick={() => (settingsOpen = true)}>
            {t('guild.sidebar.settings')}

            <DropdownMenu.Shortcut>
              <Settings class="size-4" />
            </DropdownMenu.Shortcut>
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Group>

      <DropdownMenu.Separator />
      <DropdownMenu.Item>
        {t('guild.sidebar.notificationSettings')}
        <DropdownMenu.Shortcut>
          <Bell class="size-4" />
        </DropdownMenu.Shortcut>
      </DropdownMenu.Item>
      {#if !server.owner}
        <DropdownMenu.Separator />
        <DropdownMenu.Item
          variant="destructive"
          onclick={() => moderation.ask({ kind: 'leave', server })}
        >
          {t('guild.sidebar.leaveServerMenu')}
          <DropdownMenu.Shortcut>
            <LogOut class="size-4" style="color: var(--destructive);" />
          </DropdownMenu.Shortcut>
        </DropdownMenu.Item>
      {/if}
      <DropdownMenu.Separator />
      <DropdownMenu.Item>
        {t('guild.sidebar.copyGuildId')}
        <DropdownMenu.Shortcut>
          <IdCardLanyard class="size-4" />
        </DropdownMenu.Shortcut>
      </DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Root>

  <!-- Channel list -->
  <div
    class="flex-1 space-y-0.5 overflow-y-auto px-2 pt-2 {reserveCard
      ? 'pb-(--floating-cards-space)'
      : 'pb-2'}"
  >
    {#each categories as cat (cat.id)}
      <div class="flex w-full items-center gap-1 px-1.5 pt-2 pb-1">
        <button
          onclick={() => openCreateChannel(cat)}
          aria-label={t('channel.sidebar.addChannel')}
          class="peer order-2 cursor-pointer text-muted-foreground opacity-70 transition-opacity hover:text-sidebar-foreground hover:opacity-100"
        >
          {#if server.canManageChannels}
            <Plus class="size-4 shrink-0" />
          {/if}
        </button>

        <button
          onclick={() => {
            collapsed[cat.id] = !collapsed[cat.id];
            collapsed = { ...collapsed };
          }}
          class="order-1 flex flex-1 items-center gap-1 text-[13px] font-semibold text-muted-foreground transition-colors hover:text-sidebar-foreground peer-hover:text-sidebar-foreground"
        >
          {#if collapsed[cat.id]}
            <ChevronRight class="size-3 shrink-0" />
          {:else}
            <ChevronDown class="size-3 shrink-0" />
          {/if}

          {cat.label}
        </button>
      </div>

      {#if !collapsed[cat.id]}
        {@const channels = orderedChannels[cat.id] ?? cat.channels}

        <div
          use:dndzone={{
            items: channels,
            type: `channels:${server.id}:${cat.id}`,
            flipDurationMs,
            dragDisabled: !canReorder,
            dropTargetStyle: {
              outline: 'none',
            },
          }}
          onconsider={(event) => handleConsider(cat.id, event)}
          onfinalize={(event) => handleFinalize(cat.id, event)}
          aria-label={t('channel.sidebar.channelOrder', { name: cat.label })}
        >
          {#each channels as ch (ch.id)}
            {@const connectedVoiceUsers = ch.type === 'VOICE' ? voiceUsersFor(ch.id) : []}
            {@const target = { channelId: ch.id, guildId: server.id }}
            {@const showMention = ch.mention > 0 && notificationSettings.showsMentions(target)}
            {@const showUnread = ch.unread && notificationSettings.showsUnread(target)}

            <div animate:flip={{ duration: flipDurationMs }} class="touch-none">
              <ContextMenu.Root>
                <ContextMenu.Trigger>
                  <button
                    onclick={() => selectChannel(ch)}
                    class={cn(
                      'flex w-full items-center gap-2 rounded-full px-3 py-1.5 text-left text-sm font-medium transition-colors cursor-pointer',
                      activeChannel === ch.id &&
                        'bg-background text-sidebar-foreground shadow-xs dark:bg-primary/40 [&>svg]:text-link',
                      activeChannel !== ch.id &&
                        'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground',
                      reorderLoading && 'opacity-70'
                    )}
                  >
                    {#if ch.type === 'VOICE'}
                      <Volume2 class="size-4 shrink-0" />
                    {:else}
                      <Hash
                        class={cn(
                          'size-4 shrink-0',
                          (showUnread || showMention) && 'text-foreground'
                        )}
                      />
                    {/if}

                    <span
                      class={[
                        'flex-1 truncate',
                        (showUnread || showMention) && 'font-semibold text-foreground',
                      ]}
                    >
                      {ch.label || ch.name}
                    </span>

                    {#if showMention}
                      <span class="flex size-5 shrink-0 items-center justify-center">
                        <span
                          class="flex size-5 items-center justify-center rounded-full bg-destructive text-[11px] font-bold text-destructive-foreground"
                        >
                          {ch.mention > 99 ? '99+' : ch.mention}
                        </span>
                      </span>
                    {/if}

                    {#if showUnread && !showMention}
                      <span class="flex size-5 shrink-0 items-center justify-center">
                        <span class="size-2 rounded-full bg-primary"></span>
                      </span>
                    {/if}
                  </button>
                </ContextMenu.Trigger>

                <ContextMenu.Content class="w-56">
                  {#if ch.type === 'TEXT'}
                    <ContextMenu.Item disabled={!ch.unread && ch.mention === 0}>
                      <Eye class="size-4" />
                      {t('channel.sidebar.markAsRead')}
                    </ContextMenu.Item>
                  {/if}
                  <ContextMenu.Item>
                    <UserRoundPlus class="size-4" />
                    {t('channel.sidebar.inviteToChannel')}
                  </ContextMenu.Item>
                  <ContextMenu.Item>
                    <Pin class="size-4" />
                    {t('channel.sidebar.pinChannel')}
                  </ContextMenu.Item>
                  <ContextMenu.Item onclick={() => navigator.clipboard.writeText(ch.id)}>
                    <Link class="size-4" />
                    {t('channel.sidebar.copyLink')}
                  </ContextMenu.Item>

                  <ContextMenu.Separator />

                  <NotificationMenu targetId={ch.id} guildId={server.id} noun="Channel" />

                  <ContextMenu.Separator />

                  <ContextMenu.Item onclick={() => openEditChannel(ch)}>
                    <Pencil class="size-4" />
                    {t('channel.sidebar.editChannel')}
                  </ContextMenu.Item>

                  {#if server.canManageChannels}
                    {#if ch.type === 'TEXT'}
                      <ContextMenu.CheckboxItem
                        checked={ch.ownerOnly ?? false}
                        onCheckedChange={(checked) => onSetOwnerOnly?.(ch.id, checked)}
                      >
                        <Megaphone class="size-4" />
                        {t('channel.sidebar.ownerOnly')}
                      </ContextMenu.CheckboxItem>
                    {/if}
                    <ContextMenu.Item>
                      <CopyPlus class="size-4" />
                      {t('channel.sidebar.duplicateChannel')}
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      variant="destructive"
                      closeOnSelect={false}
                      onclick={() => deleteChannel(ch)}
                      disabled={deletingChannel}
                    >
                      <Trash2 class="size-4" />
                      {deleteChannelText[ch.id] ?? t('channel.sidebar.deleteChannel')}
                    </ContextMenu.Item>
                  {/if}

                  <ContextMenu.Separator />

                  <ContextMenu.Item onclick={() => navigator.clipboard.writeText(ch.id)}>
                    <IdCardLanyard class="size-4" />
                    {t('channel.sidebar.copyChannelId')}
                  </ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Root>

              {#if connectedVoiceUsers.length > 0}
                <div class="ml-6 mt-0.5 space-y-0.5 pb-0.5">
                  {#each connectedVoiceUsers as state (state.userId)}
                    {@const name = state.name || nameFor(state.userId)}
                    {@const live =
                      voice?.channelId === ch.id ? voice.voiceStates.get(state.userId) : undefined}
                    {@const user = userFor(state.userId)!}

                    <ProfileCard {user} class="group flex w-full cursor-auto">
                      <ParticipantContextMenu {voice} identity={state.userId} {name}>
                        <div
                          class="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm text-muted-foreground transition-colors"
                        >
                          <div class="relative shrink-0">
                            <Avatar
                              src={avatarFor(state.userId)}
                              {name}
                              fallback={initialsFor(name)}
                              bgColor={avatarColorFor(state.userId)}
                              class="flex size-6 items-center justify-center text-[10px] font-bold text-white {avatarBg(
                                state.userId
                              )}"
                            />
                            {#if live?.speaking}
                              <div
                                class="pointer-events-none absolute inset-0 rounded-icon"
                                style:box-shadow="inset 0 0 0 1.5px {userFor(state.userId)
                                  ?.speakingRingColor ?? '#00d492'}, inset 0 0 0 2.5px
                                var(--color-sidebar)"
                              ></div>
                            {/if}
                          </div>

                          <span class="min-w-0 flex-1 truncate group-hover:text-sidebar-foreground">
                            {name}
                          </span>

                          {#if live?.selfDeafened}
                            <MicOff
                              class="size-3.5 shrink-0 text-destructive"
                              aria-label={t('channel.sidebar.muted')}
                            />
                            <HeadphoneOff
                              class="size-3.5 shrink-0 text-destructive"
                              aria-label={t('channel.sidebar.deafened')}
                            />
                          {:else if live?.selfMuted}
                            <MicOff
                              class="size-3.5 shrink-0 text-destructive"
                              aria-label={t('channel.sidebar.muted')}
                            />
                          {/if}
                          {#if live?.camera}
                            <Video
                              class="size-3.5 shrink-0"
                              aria-label={t('channel.sidebar.cameraOn')}
                            />
                          {/if}
                          {#if live?.screenShare}
                            <span
                              class="shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-[10px] leading-none font-bold text-destructive-foreground"
                              title={t('channel.sidebar.sharingScreen')}
                            >
                              {t('channel.sidebar.live')}
                            </span>
                          {/if}
                        </div>
                      </ParticipantContextMenu>
                    </ProfileCard>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      {#if cat.channels.length > 0}
        <div class="h-1"></div>
      {/if}
    {/each}
  </div>
</aside>

<CreateChannelDialog
  bind:open={createOpen}
  categoryLabel={createCategory?.label}
  onCreate={async (channel) => {
    if (!createCategory) return;

    const createdChannel = await onCreateChannel?.(channel);

    if (createdChannel) {
      onSelectChannel(createdChannel.id);
    }
  }}
/>

<InviteDialog bind:open={createInviteOpen} guildId={server.id} />

<GuildSettingsDialog bind:open={settingsOpen} {server} />

<EditChannelDialog
  bind:open={editOpen}
  channel={editChannel}
  onSave={(channel, name) => {
    // TODO: implement editChannel
  }}
/>
