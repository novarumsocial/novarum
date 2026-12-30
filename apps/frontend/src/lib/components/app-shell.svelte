<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount, untrack } from 'svelte';
  import { prefersReducedMotion } from 'svelte/motion';
  import { MediaQuery } from 'svelte/reactivity';
  import { useSession } from '#lib/session.svelte.ts';
  import { chat } from '#lib/chat-state.svelte.ts';
  import { realtime } from '#lib/realtime.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { dms, dmDisplay, dmPath } from '#lib/dms.svelte.ts';
  import { device } from '#lib/device.svelte.ts';
  import { settings, settingsDialog } from '#lib/settings.svelte.ts';
  import { syncPush, watchNotificationTaps } from '#lib/push.ts';
  import { notificationSettings } from '#lib/notification-settings.svelte.ts';
  import { Voice } from '#lib/voice.svelte.ts';
  import ServerSidebar from './guild-sidebar.svelte';
  import ChannelSidebar from './channel-sidebar.svelte';
  import ChatArea from './chat-area.svelte';
  import VoiceArea from './voice-area.svelte';
  import InitialLoader from './initial-loader.svelte';
  import MemberSidebar from './member-sidebar.svelte';
  import GroupMembers from './group-members.svelte';
  import type { Channel } from '#lib/types/chat.ts';
  import Logo from './logo.svelte';
  import UserArea from './user-area.svelte';
  import VoicePanel from './voice-panel.svelte';
  import FriendsHome from './friends-home.svelte';
  import DevelopersHome from './developers-home.svelte';
  import DmSidebar from './dm-sidebar.svelte';
  import CallRinging from './call-ringing.svelte';
  import ModerationDialog from './moderation-dialog.svelte';
  import SettingsDialog from './settings-dialog.svelte';
  import { moderation } from '#lib/moderation.svelte.ts';
  import { X } from '@lucide/svelte';
  import { ConnectionState } from 'livekit-client';
  import { t } from '#lib/i18n.svelte.ts';

  const session = useSession();

  const currentUser = $derived(session.user);
  const wide = new MediaQuery('min-width: 768px');
  const sidebarLeft = $derived(settings.value.sidebarDirection === 'left');
  const desktopLeft = $derived(wide.current && sidebarLeft);
  let booting = $state(true);
  let bootFinished = $state(false);
  let mobileNavigationOpen = $state(false);
  let mobileMembersOpen = $state(false);
  let swipeStart: { x: number; y: number } | null = null;

  const currentServer = $derived(chat.currentServer);
  const currentCategories = $derived(chat.currentCategories);
  const currentChannel = $derived(chat.currentChannel);
  const currentMessages = $derived(chat.currentMessages);
  const currentMessagesLoading = $derived(chat.currentMessagesLoading);
  const guildMentions = $derived(
    Object.fromEntries(
      Object.entries(chat.channelsByServer).map(([guildId, categories]) => [
        guildId,
        categories
          .flatMap((category) => category.channels)
          .reduce(
            (sum, channel) =>
              notificationSettings.showsMentions({ channelId: channel.id, guildId })
                ? sum + channel.mention
                : sum,
            0
          ),
      ])
    )
  );
  const unreadDms = $derived(
    dms.list
      .filter(
        (dm) => dm.unread && notificationSettings.showsUnread({ channelId: dm.id, guildId: null })
      )
      .sort(
        (a, b) =>
          new Date(b.lastMessageAt ?? b.joinedAt).getTime() -
          new Date(a.lastMessageAt ?? a.joinedAt).getTime()
      )
  );

  // shown in the tab title and, on desktop, as the app badge
  const unreadTotal = $derived(
    Object.values(guildMentions).reduce((sum, count) => sum + count, 0) + unreadDms.length
  );

  // push subscriptions go stale (endpoints change, sessions get replaced), so renew them once per start
  let pushSynced = false;
  $effect(() => {
    if (booting || pushSynced || !settings.value.pushNotifications) return;
    pushSynced = true;
    void syncPush();
  });

  $effect(() => watchNotificationTaps((url) => void goto(url)));

  $effect(() => {
    document.title = unreadTotal ? `(${unreadTotal}) Novarum` : 'Novarum';
    void window.electron?.setBadgeCount(unreadTotal);
  });

  const callMembers = $derived(
    chat.route.kind === 'dms' && currentUser
      ? [
          { ...currentUser, userId: currentUser.id, server: currentUser.homeserver },
          ...(dms
            .get(chat.activeChannel ?? '')
            ?.participants.map(({ homeserver, ...user }) => ({ ...user, server: homeserver })) ??
            []),
        ]
      : chat.members
  );

  const voice = new Voice();
  let callExpanded = $state(false);

  function startCall(id: string) {
    // phones have no room for the call and the chat side by side, so start it expanded.
    if (!device.isComputer) callExpanded = true;
    const ring = !chat.voiceStates[id]?.length;
    void voice
      .join(id)
      .then(() => {
        if (ring && voice.channelId === id) realtime.ringCall(id);
      })
      .catch(() => null);
  }

  const voiceChannelName = $derived(
    Object.values(chat.channelsByServer)
      .flatMap((categories) => categories)
      .flatMap((category) => category.channels)
      .find((channel) => channel.id === voice.channelId)?.name ??
      (voice.channelId && dms.get(voice.channelId)
        ? dmDisplay(dms.get(voice.channelId)!).name
        : null) ??
      null
  );

  // a voice channel's call takes the whole width, so it has no member list
  const currentGroup = $derived(
    chat.route.kind === 'dms' && dms.get(chat.activeChannel ?? '')?.type === 'GROUP_DM'
      ? dms.get(chat.activeChannel ?? '')
      : null
  );
  const showMembers = $derived(
    (chat.route.kind === 'guild' && currentChannel?.type !== 'VOICE') || !!currentGroup
  );
  $effect(() => {
    if (!showMembers) mobileMembersOpen = false;
  });

  $effect(() => {
    if (!booting) chat.syncActiveChannel();
  });

  async function boot() {
    // everything starts at once: waiting for the session first cost a whole round trip on every load
    const signedIn = session.refresh();
    const loading = Promise.all([
      chat.loadInitialData(signedIn),
      friends.load(),
      notificationSettings.load(),
    ]);

    if (!(await signedIn)) {
      await goto('/login');
      window.electron?.appReady();
      return;
    }

    await loading;
    bootFinished = true;
    await new Promise((resolve) => setTimeout(resolve, 100));
    booting = false;
    // let the loader's fade-out finish before the desktop app reveals this window
    setTimeout(() => window.electron?.appReady(), 150);
  }

  $effect(() => {
    if (voice.channelId && moderation.removedChannelIds.includes(voice.channelId)) leaveVoice();
  });

  function leaveVoice() {
    void voice.leave();
  }

  let sidebar = $state<HTMLElement>();
  let floatingCardsHeight = $state(0);
  let panel = $state<HTMLElement>();
  let membersPanel = $state<HTMLElement>();
  let shownServer = chat.activeServer;

  // slides a server's content in from the side its tab is on
  $effect(() => {
    const next = chat.activeServer;
    if (next === shownServer) return;
    const [from, to] = untrack(() =>
      [shownServer, next].map((id) => chat.servers.findIndex((server) => server.id === id))
    );
    shownServer = next;
    if (prefersReducedMotion.current) return;
    for (const element of [sidebar, panel, membersPanel]) {
      element?.firstElementChild?.animate(
        [{ opacity: 0, transform: `translateX(${to > from ? 32 : -32}px)` }, {}],
        { duration: 280, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
      );
    }
  });

  function selectServer(id?: string) {
    chat.selectServer(id);
  }

  function selectChannel(id: string) {
    const channel = currentCategories
      .flatMap((category) => category.channels)
      .find((channel) => channel.id === id)!;

    mobileNavigationOpen = false;
    // if you squint you'll understand...
    if (
      channel.type !== 'VOICE' ||
      (voice.connectionState !== ConnectionState.Disconnected && voice.channelId === id)
    ) {
      chat.selectChannel(id);
    }
    if (channel.type === 'VOICE') void voice.join(id).catch(() => null);
  }

  function startSwipe(event: TouchEvent) {
    const touch = event.touches[0];
    if (
      !touch ||
      !(event.target instanceof Element) ||
      event.target.closest(
        'input, textarea, select, [contenteditable="true"], .touch-none, .overflow-x-auto, [data-slot^="dialog-"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="carousel-content"]'
      )
    ) {
      return;
    }

    swipeStart = { x: touch.clientX, y: touch.clientY };
  }

  function finishSwipe(event: TouchEvent) {
    const touch = event.changedTouches[0];
    if (!swipeStart || !touch) return;

    const start = swipeStart;
    swipeStart = null;
    const x = touch.clientX - start.x;
    const y = touch.clientY - start.y;
    if (Math.abs(x) < 56 || Math.abs(x) < Math.abs(y) * 1.25) return;

    if (mobileNavigationOpen && x < 0) mobileNavigationOpen = false;
    else if (mobileMembersOpen && x > 0) mobileMembersOpen = false;
    else if (x > 0 && window.innerWidth < 768) openNavigation();
    else if (x < 0 && window.innerWidth < 1024 && showMembers) {
      openMembers();
    }
  }

  function openNavigation() {
    mobileMembersOpen = false;
    mobileNavigationOpen = true;
  }

  function openMembers() {
    mobileNavigationOpen = false;
    mobileMembersOpen = true;
  }

  function toggleMembers() {
    if (window.innerWidth >= 1024) settings.value.showMemberList = !settings.value.showMemberList;
    else openMembers();
  }

  onMount(() => {
    const disconnect = realtime.connect();
    void boot();

    return () => {
      disconnect();
      void voice.leave();
    };
  });
</script>

<svelte:window
  ontouchstart={startSwipe}
  ontouchend={finishSwipe}
  ontouchcancel={() => (swipeStart = null)}
/>

{#snippet serverTabs(orientation: 'horizontal' | 'vertical' = 'horizontal')}
  <ServerSidebar
    {orientation}
    servers={chat.servers}
    activeId={chat.activeServer}
    mentions={guildMentions}
    {unreadDms}
    friendRequests={friends.incoming.length}
    onSelect={selectServer}
    onCreateServer={(server) => chat.createServer(server)}
    onReorder={async (guilds) => await chat.reorderGuilds(guilds)}
  />
{/snippet}

{#if booting}
  {#if !window.electron?.behindSplash}
    <InitialLoader finished={bootFinished} />
  {/if}
{:else if currentUser}
  <div class="flex h-svh overflow-hidden bg-background md:bg-sidebar" class:flex-col={!desktopLeft}>
    {#if wide.current && !sidebarLeft}
      <header class="flex shrink-0 items-center gap-2 border-b border-border pr-3">
        {@render serverTabs()}
        <UserArea {voice} user={currentUser} />
      </header>
    {/if}
    <div class="flex min-h-0 min-w-0 flex-1">
      {#if mobileNavigationOpen}
        <button
          class="fixed inset-0 z-30 bg-black/60 md:hidden"
          aria-label={t('shell.closeNavigation')}
          onclick={() => {
            mobileNavigationOpen = false;
          }}
        ></button>
      {/if}
      {#if mobileMembersOpen}
        <button
          class="fixed inset-0 z-30 bg-black/60 lg:hidden"
          aria-label={t('shell.closeMemberList')}
          onclick={() => (mobileMembersOpen = false)}
        ></button>
      {/if}
      <div
        class="fixed inset-y-0 left-0 z-40 flex w-76 max-w-[calc(100vw-3rem)] shrink-0 flex-col overflow-hidden border-r border-border bg-sidebar transition-transform md:z-auto md:max-w-none md:translate-x-0 md:rounded-none {desktopLeft
          ? 'md:relative md:w-auto md:flex-row'
          : 'md:static md:w-60'}"
        class:-translate-x-full={!mobileNavigationOpen}
        style:--floating-cards-space={`${floatingCardsHeight + 16}px`}
      >
        {#if desktopLeft}
          {@render serverTabs('vertical')}
        {/if}
        <div
          class="flex min-h-0 min-w-0 flex-1 flex-col {desktopLeft
            ? 'md:w-60 md:flex-none md:overflow-hidden md:rounded-tl-[8px] md:border-t md:border-l md:border-border'
            : ''}"
        >
          {#if !wide.current}
            <div class="flex shrink-0">{@render serverTabs()}</div>
          {/if}
          <div class="flex min-h-0 flex-1" bind:this={sidebar}>
            {#if currentServer}
              <ChannelSidebar
                server={currentServer}
                categories={currentCategories}
                activeChannel={chat.activeChannel}
                onSelectChannel={selectChannel}
                onCreateChannel={async (channel: Channel) =>
                  await chat.createChannel(
                    currentServer.id,
                    channel,
                    channel.type === 'VOICE' ? 'VOICE' : 'TEXT'
                  )}
                onReorderChannels={(channelIds) =>
                  chat.reorderChannels(currentServer.id, channelIds)}
                onSaveChannelOrder={async (channelIds) =>
                  await chat.saveChannelOrder(currentServer.id, channelIds)}
                onSetOwnerOnly={(channelId, ownerOnly) =>
                  void chat.setOwnerOnly(currentServer.id, channelId, ownerOnly)}
                canReorder={currentServer.canManageChannels}
                {voice}
                members={chat.members}
                voiceStates={chat.voiceStates}
                reserveCard={desktopLeft}
              />
            {/if}
            {#if chat.route.kind === 'home' || chat.route.kind === 'dms' || chat.route.kind === 'developers'}
              <DmSidebar onCall={startCall} reserveCard={desktopLeft} />
            {/if}
          </div>
          {#if !desktopLeft}
            <VoicePanel {voice} {voiceChannelName} onLeaveVoice={leaveVoice} class="m-2" />
          {/if}
        </div>
        {#if desktopLeft}
          <div
            class="absolute inset-x-2 bottom-2 z-10 flex flex-col gap-2"
            bind:clientHeight={floatingCardsHeight}
          >
            <VoicePanel {voice} {voiceChannelName} onLeaveVoice={leaveVoice} />
            <UserArea {voice} user={currentUser} compact floating />
          </div>
        {:else if !wide.current}
          <UserArea {voice} user={currentUser} />
        {/if}
      </div>

      <div
        bind:this={panel}
        class="flex min-w-0 flex-1 overflow-hidden bg-background md:m-2 md:rounded-3xl md:shadow-sm md:ring-1 md:ring-border"
      >
        {#if chat.route.kind === 'home'}
          <FriendsHome onOpenNavigation={() => (mobileNavigationOpen = true)} />
        {:else if chat.route.kind === 'developers'}
          <DevelopersHome onOpenNavigation={() => (mobileNavigationOpen = true)} />
        {:else if currentChannel && (currentChannel.type === 'TEXT' || currentChannel.type === 'DM')}
          <ChatArea
            channel={currentChannel}
            messages={currentMessages}
            loading={currentMessagesLoading}
            onSend={(content, files, replyTo) =>
              chat.sendMessage(currentChannel.id, content, files, replyTo)}
            onDelete={(messageId) => chat.deleteMessage(currentChannel.id, messageId)}
            onEdit={(messageId, content) => chat.editMessage(currentChannel.id, messageId, content)}
            onOpenNavigation={() => (mobileNavigationOpen = true)}
            onToggleMembers={toggleMembers}
            onCall={() => startCall(currentChannel.id)}
            onRing={() => realtime.ringCall(currentChannel.id)}
            onProfileCall={startCall}
            call={currentChannel.type === 'DM' && voice.channelId === currentChannel.id
              ? dmCall
              : undefined}
            {callExpanded}
          />
          {#snippet dmCall()}
            <VoiceArea
              channel={currentChannel!}
              {voice}
              members={callMembers}
              onJoin={() => startCall(currentChannel!.id)}
              onLeave={() => {
                callExpanded = false;
                leaveVoice();
              }}
              embedded
              expanded={callExpanded}
              onToggleExpand={() => (callExpanded = !callExpanded)}
            />
          {/snippet}
        {:else if currentChannel && currentChannel.type === 'VOICE'}
          <VoiceArea
            channel={currentChannel}
            {voice}
            members={chat.members}
            onJoin={() => voice.join(currentChannel.id).catch(() => null)}
            onLeave={leaveVoice}
            onOpenNavigation={() => (mobileNavigationOpen = true)}
          />
        {:else}
          <main class="relative flex min-w-0 flex-1 items-center justify-center bg-background px-6">
            <button
              class="absolute top-3 left-3 min-h-10 rounded-xl border border-border px-4 text-sm font-medium md:hidden"
              onclick={() => (mobileNavigationOpen = true)}
            >
              {t('shell.browseChannels')}
            </button>
            <div class="flex max-w-sm flex-col items-center text-center">
              <Logo class="mb-4 size-16" />
              {#if chat.route.kind === 'dms'}
                <h2 class="text-xl font-semibold text-foreground">
                  {t('shell.noConversationSelected')}
                </h2>
                <p class="mt-1 text-sm text-muted-foreground">
                  {t('shell.pickDirectMessage')}
                </p>
              {:else}
                <h2 class="text-xl font-semibold text-foreground">
                  {t('shell.noChannelSelected')}
                </h2>
                <p class="mt-1 text-sm text-muted-foreground">
                  {t('shell.pickServer')}
                </p>
              {/if}
            </div>
          </main>
        {/if}
      </div>
      {#if showMembers}
        <div
          bind:this={membersPanel}
          class="fixed inset-y-0 right-0 z-40 w-60 overflow-hidden rounded-l-3xl transition-transform lg:static lg:z-auto lg:my-2 lg:mr-2 lg:translate-x-0 lg:rounded-3xl lg:shadow-sm lg:ring-1 lg:ring-border {settings
            .value.showMemberList
            ? ''
            : 'lg:hidden'}"
          class:translate-x-full={!mobileMembersOpen}
        >
          <!--
        <button
          class="absolute top-1.5 right-2 z-10 flex size-9 items-center justify-center text-muted-foreground hover:text-foreground lg:hidden"
          aria-label={t('shell.closeMemberList')}
          onclick={() => (mobileMembersOpen = false)}
        >
          <X class="size-5" />
        </button>
        -->
          {#if currentGroup}
            <GroupMembers group={currentGroup} onCall={startCall} />
          {:else}
            <MemberSidebar
              server={currentServer!}
              members={chat.members}
              loading={chat.membersLoading}
              onCall={startCall}
            />
          {/if}
        </div>
      {/if}
    </div>
  </div>
  <ModerationDialog />
  <SettingsDialog bind:open={settingsDialog.open} {voice} />
  <CallRinging
    {voice}
    onAccept={(id) => {
      void goto(dmPath(id));
      startCall(id);
    }}
  />
{/if}
