<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { useSession } from '#lib/session.svelte.ts';
  import { chat } from '#lib/chat-state.svelte.ts';
  import { realtime } from '#lib/realtime.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { e2ee } from '#lib/e2ee.svelte.ts';
  import { dms, dmDisplay, dmPath } from '#lib/dms.svelte.ts';
  import { device } from '#lib/device.svelte.ts';
  import { settings } from '#lib/settings.svelte.ts';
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
  import UserArea from './user-area.svelte';
  import FriendsHome from './friends-home.svelte';
  import DevelopersHome from './developers-home.svelte';
  import DmSidebar from './dm-sidebar.svelte';
  import CallRinging from './call-ringing.svelte';
  import ModerationDialog from './moderation-dialog.svelte';
  import { moderation } from '#lib/moderation.svelte.ts';
  import { X } from '@lucide/svelte';
  import { ConnectionState } from 'livekit-client';
  import { t } from '#lib/i18n.svelte.ts';

  const session = useSession();

  const currentUser = $derived(session.user);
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
    void e2ee.start(signedIn);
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

{#if booting}
  {#if !window.electron?.behindSplash}
    <InitialLoader finished={bootFinished} />
  {/if}
{:else if currentUser}
  <div class="flex h-svh overflow-hidden bg-background">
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
      class="fixed inset-y-0 left-0 z-40 flex max-w-[calc(100vw-3rem)] shrink-0 flex-col bg-sidebar transition-transform md:static md:z-auto md:max-w-none md:translate-x-0"
      class:-translate-x-full={!mobileNavigationOpen}
    >
      <div class="flex min-h-0 flex-1">
        <ServerSidebar
          servers={chat.servers}
          activeId={chat.activeServer}
          mentions={guildMentions}
          {unreadDms}
          friendRequests={friends.incoming.length}
          onSelect={selectServer}
          onCreateServer={(server) => chat.createServer(server)}
          onReorder={async (guilds) => await chat.reorderGuilds(guilds)}
        />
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
            onReorderChannels={(channelIds) => chat.reorderChannels(currentServer.id, channelIds)}
            onSaveChannelOrder={async (channelIds) =>
              await chat.saveChannelOrder(currentServer.id, channelIds)}
            onSetOwnerOnly={(channelId, ownerOnly) =>
              void chat.setOwnerOnly(currentServer.id, channelId, ownerOnly)}
            canReorder={currentServer.canManageChannels}
            {voice}
            members={chat.members}
            voiceStates={chat.voiceStates}
          />
        {/if}
        {#if chat.route.kind === 'home' || chat.route.kind === 'dms' || chat.route.kind === 'developers'}
          <DmSidebar onCall={startCall} />
        {/if}
      </div>
      <UserArea {voice} user={currentUser} {voiceChannelName} onLeaveVoice={leaveVoice} />
    </div>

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
          class="absolute top-3 left-3 min-h-10 border border-border px-3 text-sm font-medium md:hidden"
          onclick={() => (mobileNavigationOpen = true)}
        >
          {t('shell.browseChannels')}
        </button>
        <div class="max-w-sm text-center">
          {#if chat.route.kind === 'dms'}
            <p class="text-sm font-medium text-foreground">{t('shell.noConversationSelected')}</p>
            <p class="mt-1 text-sm text-muted-foreground">{t('shell.pickDirectMessage')}</p>
          {:else}
            <p class="text-sm font-medium text-foreground">{t('shell.noChannelSelected')}</p>
            <p class="mt-1 text-sm text-muted-foreground">{t('shell.pickServer')}</p>
          {/if}
        </div>
      </main>
    {/if}
    {#if showMembers}
      <div
        class="fixed inset-y-0 right-0 z-40 w-56 transition-transform lg:static lg:z-auto lg:translate-x-0 {settings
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
          <MemberSidebar server={currentServer!} members={chat.members} onCall={startCall} />
        {/if}
      </div>
    {/if}
  </div>
  <ModerationDialog />
  <CallRinging
    {voice}
    onAccept={(id) => {
      void goto(dmPath(id));
      startCall(id);
    }}
  />
{/if}
