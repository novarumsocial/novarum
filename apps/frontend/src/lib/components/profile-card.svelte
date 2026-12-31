<script lang="ts">
  import BotBadge from './bot-badge.svelte';
  import type { Snippet } from 'svelte';
  import type { Author } from '#lib/types/chat.ts';
  import * as Popover from '#lib/components/ui/popover/index.js';
  import * as Drawer from '#lib/components/ui/drawer/index.js';
  import { device } from '#lib/device.svelte.ts';
  import { settings, settingsDialog } from '#lib/settings.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { dms } from '#lib/dms.svelte.ts';
  import { chat } from '#lib/chat-state.svelte.ts';
  import { useSession } from '#lib/session.svelte.ts';
  import { Button } from '#lib/components/ui/button/index.ts';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Separator } from '#lib/components/ui/separator/index.js';
  import {
    MessageCircle,
    Phone,
    UserRoundArrowLeft,
    UserRoundCheck,
    UserRoundCog,
    UserRoundMinus,
    UserRoundPlus,
  } from '@lucide/svelte';
  import Avatar from './avatar.svelte';
  import AnimatedImage from './animated-image.svelte';
  import AttachmentViewer from './attachment-viewer.svelte';
  import IdentityCheck from './identity-check.svelte';
  import Markdown from './markdown.svelte';
  import { t } from '#lib/i18n.svelte.ts';

  let {
    user,
    children,
    class: className = '',
    onCall,
  }: {
    user: Author;
    children: Snippet;
    class?: string;
    onCall?: (channelId: string) => void;
  } = $props();

  const session = useSession();
  const name = $derived(user.displayName || user.username);
  const friendStatus = $derived(friends.statusFor(user.username, user.server));
  const friendshipUserId = $derived(friends.userIdFor(user.username, user.server));
  const isSelf = $derived(
    Boolean(session.user) &&
      user.username === session.user?.username &&
      user.server === session.user?.homeserver
  );
  const busy = $derived(
    friends.busyUserIds.includes(user.userId) ||
      (friendshipUserId ? friends.busyUserIds.includes(friendshipUserId) : false)
  );
  const canAddFriend = $derived(
    Boolean(user.userId) && user.userId !== session.user?.id && !user.isBot
  );
  const friendAction = $derived.by(() => {
    switch (friendStatus) {
      case 'INCOMING':
        return {
          label: t('profile.acceptRequest'),
          run: () => friendshipUserId && friends.accept(friendshipUserId),
        };
      case 'OUTGOING':
        return {
          label: t('profile.cancelRequest'),
          run: () => friendshipUserId && friends.remove(friendshipUserId),
        };
      case 'FRIEND':
        return {
          label: t('friends.removeFriend'),
          run: () => friendshipUserId && friends.remove(friendshipUserId),
        };
      default:
        return {
          label: t('friends.addFriend'),
          run: () => friends.request(user.userId, user.username, user.server),
        };
    }
  });

  async function openDm() {
    if (!friendshipUserId) return;
    await dms.open(friendshipUserId);
  }

  async function call() {
    if (!friendshipUserId) return;
    const channelId = await dms.open(friendshipUserId);
    if (channelId && onCall) onCall(channelId);
  }

  let open = $state(false);
  let avatarOpen = $state(false);
  let dmDraft = $state('');
  let sendingDm = $state(false);

  async function sendDm() {
    const content = dmDraft.trim();
    if (!content || sendingDm || !friendshipUserId) return;
    sendingDm = true;
    try {
      const channelId = await dms.open(friendshipUserId);
      if (!channelId) return;
      await chat.sendMessage(channelId, content);
      dmDraft = '';
    } finally {
      sendingDm = false;
    }
  }

  function viewAvatar() {
    if (user.avatarUrl) avatarOpen = true;
  }

  function editProfile() {
    open = false;
    settingsDialog.open = true;
  }
</script>

{#snippet card()}
  <div class="relative aspect-[3/1] overflow-hidden" style:background-color={user.avatarColor}>
    {#if user.bannerUrl}
      <AnimatedImage
        src={user.bannerUrl}
        alt=""
        class="size-full select-none"
        focused={false}
        fit="contain"
      />
    {:else}
      <div
        class="absolute inset-0 opacity-20"
        style="background-image: repeating-linear-gradient(135deg, transparent 0 10px, currentColor 10px 11px)"
      ></div>
    {/if}
  </div>

  <div class="relative px-4 pb-4">
    {#if canAddFriend && !user.isBot}
      <Button
        variant="outline"
        size="icon"
        class={`group absolute right-3 ${!device.isComputer ? 'top-3' : 'top-1'}`}
        disabled={busy}
        aria-label={friendAction.label}
        onclick={friendAction.run}
      >
        {#if friendStatus === 'INCOMING'}
          <UserRoundArrowLeft />
        {:else if friendStatus === 'OUTGOING'}
          <UserRoundCog />
        {:else if friendStatus === 'FRIEND'}
          <div class="group-hover:hidden">
            <UserRoundCheck />
          </div>
          <div class="hidden group-hover:block text-destructive">
            <UserRoundMinus />
          </div>
        {:else}
          <UserRoundPlus />
        {/if}
      </Button>
    {/if}

    <div class="relative -mt-8 w-fit">
      {#if user.avatarUrl}
        <button
          type="button"
          class="cursor-pointer"
          aria-label={t('profile.viewAvatar', { name })}
          onclick={viewAvatar}
        >
          <Avatar
            src={user.avatarUrl}
            {name}
            class="size-16 border-4 border-popover text-xl"
            bgColor={user.avatarColor}
          />
        </button>
      {:else}
        <Avatar
          src={user.avatarUrl}
          {name}
          class="size-16 border-4 border-popover text-xl"
          bgColor={user.avatarColor}
        />
      {/if}
      {#if user.status}
        <span
          class="absolute bottom-0 right-0 size-3.5 border-[3px] border-popover {user.status ===
          'ONLINE'
            ? 'bg-emerald-500'
            : 'bg-neutral-900 ring-3 ring-inset ring-neutral-500'}"
          class:rounded-full={settings.value.circleIcons}
          class:size-5={settings.value.circleIcons}
          class:mr-0.25={settings.value.circleIcons}
          class:mb-0.25={settings.value.circleIcons}
          class:border-[4px]={settings.value.circleIcons}
          aria-label={user.status === 'ONLINE'
            ? t('friends.status.online')
            : t('friends.status.offline')}
        ></span>
      {/if}
    </div>

    <div class="mt-2 flex items-center gap-2">
      <Popover.Title class="truncate text-base font-semibold">{name}</Popover.Title>
      {#if user.isBot}<BotBadge />{/if}
    </div>
    <Popover.Description class="flex items-center gap-1 truncate font-mono text-[11px]">
      <span class="truncate">@{user.username}:{user.server}</span>
      <!-- TODO: pronouns
        {#if user.pronouns
        <span class="flex shrink-0 items-center gap-1 text-muted-foreground">
          <span aria-hidden="true">•</span>
          <span class="rounded-full bg-muted px-1.5 py-0.5 mb-1 text-[10px] font-medium">
            pro/nouns
          </span>
        </span>
        {/if}
        -->
    </Popover.Description>
    {#if isSelf}
      <div class="mt-3 grid grid-cols-2 gap-2">
        <Button variant="secondary" class="w-full" onclick={editProfile}>
          <UserRoundCog class="size-4" />
          {t('profile.edit')}
        </Button>
        <Button
          variant="secondary"
          class="w-full"
          onclick={() => session.user && void dms.open(session.user.id)}
        >
          <MessageCircle class="size-4" />
          {t('members.menu.message')}
        </Button>
      </div>
    {:else if user.username && friendStatus === 'FRIEND' && !device.isComputer}
      <div class="mt-3 grid grid-cols-2 gap-2">
        <Button variant="secondary" class="w-full" onclick={() => void openDm()}>
          <MessageCircle class="size-4" />
          {t('members.menu.message')}
        </Button>
        <Button variant="secondary" class="w-full" onclick={() => void call()}>
          <Phone class="size-4" />
          {t('profile.call')}
        </Button>
      </div>
    {/if}
    {#if user.about}
      <div class="mt-3 space-y-1.5">
        <div class="flex items-center gap-2">
          <span class="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            {t('profile.bio')}
          </span>
          <Separator class="flex-1" />
        </div>
        <div class="line-clamp-6 text-xs leading-relaxed text-foreground/80">
          <Markdown content={user.about.trim()} links compact />
        </div>
      </div>
    {/if}
    {#if user.username && !isSelf && !user.isBot}
      <IdentityCheck username={user.username} homeserver={user.server} {name} />
    {/if}
    {#if user.username && !isSelf && friendStatus === 'FRIEND' && device.isComputer}
      <Input
        id="direct-message-person"
        placeholder={t('profile.messagePlaceholder', {
          handle: `@${user.username}:${user.server}`,
        })}
        class="mt-2.5"
        autocomplete="off"
        spellcheck="false"
        bind:value={dmDraft}
        onkeydown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void sendDm();
          }
        }}
      />
    {/if}
  </div>
  {#if user.avatarUrl}
    <AttachmentViewer
      bind:open={avatarOpen}
      index={0}
      attachments={[
        {
          id: `${user.userId}-avatar`,
          filename: `${name} avatar.png`,
          contentType: 'image/png',
          size: 0,
          url: user.avatarUrl,
          previewUrl: user.avatarUrl,
        },
      ]}
      author={user}
      timestamp={new Date()}
      plain
    />
  {/if}
{/snippet}

{#if !device.isComputer}
  <Drawer.Root bind:open>
    <Drawer.Trigger class="cursor-pointer text-left {className}">
      {@render children()}
    </Drawer.Trigger>
    <Drawer.Content class="pb-6">{@render card()}</Drawer.Content>
  </Drawer.Root>
{:else}
  <Popover.Root bind:open>
    <Popover.Trigger class="cursor-pointer text-left {className}">
      {@render children()}
    </Popover.Trigger>
    <Popover.Content align="start" side="right" class="w-72 overflow-hidden mx-2 p-0">
      {@render card()}
    </Popover.Content>
  </Popover.Root>
{/if}
