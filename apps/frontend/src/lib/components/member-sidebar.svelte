<script lang="ts">
  import BotBadge from './bot-badge.svelte';
  import { Users } from '@lucide/svelte';
  import type { Author } from '#lib/types/chat.ts';
  import Avatar from './avatar.svelte';
  import ProfileCard from './profile-card.svelte';
  import SearchBox from './search-box.svelte';
  import type { Server } from '#lib/types/chat.ts';
  import * as ContextMenu from '#lib/components/ui/context-menu/index.js';
  import { chat } from '#lib/chat-state.svelte.ts';
  import { dms } from '#lib/dms.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { canModerate, moderation } from '#lib/moderation.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let {
    server,
    members,
    loading = false,
    onCall,
  }: {
    server: Server;
    members: Author[];
    loading?: boolean;
    onCall?: (channelId: string) => void;
  } = $props();

  const online = $derived(members.filter((member) => member.status !== 'OFFLINE'));
  const offline = $derived(members.filter((member) => member.status === 'OFFLINE'));

  function nameFor(member: Author) {
    return member.displayName || member.username;
  }

  async function openDm(member: Author) {
    const userId = friends.userIdFor(member.username, member.server);
    if (!userId) return;
    return await dms.open(userId);
  }

  function isFriend(member: Author) {
    return friends.statusFor(member.username, member.server) === 'FRIEND';
  }
</script>

<aside class="flex size-full flex-col bg-background">
  <!-- below lg the member list is a drawer, so the channel header keeps the box -->
  <div class="hidden shrink-0 px-2 pt-3 lg:block">
    <SearchBox placeholder={t('chat.search.server', { name: server.name })} />
  </div>
  {#if loading}
    <!-- fades in late, so quick loads never show it -->
    <div
      class="animate-in space-y-3.5 px-4 py-12 delay-200 duration-300 fill-mode-both fade-in"
      role="status"
      aria-label={t('members.loading')}
    >
      {#each ['w-24', 'w-16', 'w-28', 'w-20'] as width (width)}
        <div class="flex items-center gap-2.5">
          <div class="size-8 shrink-0 animate-pulse rounded-icon bg-muted"></div>
          <div class="h-3 animate-pulse rounded-full bg-muted {width}"></div>
        </div>
      {/each}
    </div>
  {:else}
    <div class="flex-1 space-y-2 overflow-y-auto px-2 py-3">
      <div class="flex items-center gap-1 px-2 text-[13px] font-semibold text-muted-foreground">
        <Users class="size-3.5" />
        {t('members.online', { count: online.length })}
      </div>
      <div class="space-y-0.5">
        {#each online as member}
          {@const name = nameFor(member)}
          <ContextMenu.Root>
            <ContextMenu.Trigger>
              <ProfileCard
                user={member}
                {onCall}
                class="group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60"
              >
                <div class="relative">
                  <Avatar
                    src={member.avatarUrl}
                    {name}
                    class="size-8 text-xs"
                    bgColor={member.avatarColor}
                  />
                  <span
                    class="rounded-full absolute -right-px -bottom-px size-3 border-2 border-background bg-success"
                  ></span>
                  <!-- TODO: fix dependency for user.status -->
                </div>
                <div class="flex min-w-0 flex-1">
                  <span class="block truncate text-sm text-foreground">{name}</span>
                  {#if member.isBot}<BotBadge class="mt-0.5 ml-1.5 shrink-0" />{/if}
                  <span
                    class="block min-w-0 shrink-[100] truncate text-[10px] text-muted-foreground ml-1 mt-0.5 opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    ({member.server})
                  </span>
                </div>
              </ProfileCard>
            </ContextMenu.Trigger>
            <ContextMenu.Content>
              <ContextMenu.Item>{t('members.menu.profile')}</ContextMenu.Item>
              <ContextMenu.Item onclick={() => chat.requestMention(member)}
                >{t('members.menu.mention')}</ContextMenu.Item
              >
              {#if isFriend(member)}
                <ContextMenu.Item onclick={() => void openDm(member)}
                  >{t('members.menu.message')}</ContextMenu.Item
                >
                <!-- intentionally left out incase we wanna add personal notes like on signal -->
                <ContextMenu.Item
                  onclick={() =>
                    void openDm(member).then((channelId) => {
                      if (channelId && onCall) onCall(channelId);
                    })}>{t('members.menu.startCall')}</ContextMenu.Item
                >
              {/if}
              <ContextMenu.Separator />
              <ContextMenu.Item>{t('members.menu.mute')}</ContextMenu.Item>
              <ContextMenu.Item variant="destructive">{t('members.menu.block')}</ContextMenu.Item>
              {#if server.canManageChannels}
                <ContextMenu.Separator />
                <ContextMenu.Item>{t('members.menu.roles')}</ContextMenu.Item>
              {/if}
              {#if canModerate(server, member)}
                <ContextMenu.Separator />
                <ContextMenu.Item
                  variant="destructive"
                  onclick={() => moderation.ask({ kind: 'kick', server, member })}
                  >{t('members.menu.kick', { name: member.username })}</ContextMenu.Item
                >
                <ContextMenu.Item
                  variant="destructive"
                  onclick={() => moderation.ask({ kind: 'ban', server, member })}
                  >{t('members.menu.ban', { name: member.username })}</ContextMenu.Item
                >
              {/if}
            </ContextMenu.Content>
          </ContextMenu.Root>
        {/each}
      </div>

      {#if offline.length > 0}
        <div class="mt-4 px-2 text-[13px] font-semibold text-muted-foreground">
          {t('members.offline', { count: offline.length })}
        </div>
        <div class="space-y-0.5 opacity-60">
          {#each offline as member}
            {@const name = nameFor(member)}
            <ContextMenu.Root>
              <ContextMenu.Trigger>
                <ProfileCard
                  user={member}
                  {onCall}
                  class="group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60"
                >
                  <div class="relative">
                    <Avatar
                      src={member.avatarUrl}
                      {name}
                      class="size-8 text-xs"
                      bgColor={member.avatarColor}
                    />
                  </div>
                  <div class="flex min-w-0 flex-1">
                    <span class="block truncate text-sm text-foreground">{name}</span>
                    <span
                      class="block min-w-0 shrink-[100] truncate text-[10px] text-muted-foreground ml-1 mt-0.5 opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      ({member.server})
                    </span>
                  </div>
                  <!-- TODO: when hide online status is available => highlight user's profile with grey offline status circle -->
                </ProfileCard>
              </ContextMenu.Trigger>
              <ContextMenu.Content>
                <ContextMenu.Item>{t('members.menu.profile')}</ContextMenu.Item>
                <ContextMenu.Item onclick={() => chat.requestMention(member)}
                  >{t('members.menu.mention')}</ContextMenu.Item
                >
                {#if isFriend(member)}
                  <ContextMenu.Item onclick={() => void openDm(member)}
                    >{t('members.menu.message')}</ContextMenu.Item
                  >
                  <!-- intentionally left out Message from !isSelf incase we wanna add personal notes like on signal -->
                  <ContextMenu.Item
                    onclick={() =>
                      void openDm(member).then((channelId) => {
                        if (channelId && onCall) onCall(channelId);
                      })}>{t('members.menu.startCall')}</ContextMenu.Item
                  >
                {/if}
                <ContextMenu.Separator />
                <ContextMenu.Item>{t('members.menu.mute')}</ContextMenu.Item>
                <ContextMenu.Item variant="destructive">{t('members.menu.block')}</ContextMenu.Item>
                {#if server.canManageChannels}
                  <ContextMenu.Separator />
                  <ContextMenu.Item>{t('members.menu.roles')}</ContextMenu.Item>
                {/if}
                {#if canModerate(server, member)}
                  <ContextMenu.Separator />
                  <ContextMenu.Item
                    variant="destructive"
                    onclick={() => moderation.ask({ kind: 'kick', server, member })}
                    >{t('members.menu.kick', { name: member.username })}</ContextMenu.Item
                  >
                  <ContextMenu.Item
                    variant="destructive"
                    onclick={() => moderation.ask({ kind: 'ban', server, member })}
                    >{t('members.menu.ban', { name: member.username })}</ContextMenu.Item
                  >
                {/if}
              </ContextMenu.Content>
            </ContextMenu.Root>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</aside>
