<script lang="ts">
  import { goto } from '$app/navigation';
  import { Crown, LogOut, Settings, UserPlus, Users } from '@lucide/svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as ContextMenu from '#lib/components/ui/context-menu/index.js';
  import { dms, type DmEntry } from '#lib/dms.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { cn } from '#lib/utils.js';
  import { useSession } from '#lib/session.svelte.ts';
  import type { Author } from '#lib/types/chat.ts';
  import Avatar from './avatar.svelte';
  import BotBadge from './bot-badge.svelte';
  import ProfileCard from './profile-card.svelte';
  import NewDmDialog from './new-dm-dialog.svelte';
  import GroupSettingsDialog from './group-settings-dialog.svelte';
  import { t } from '#lib/i18n.svelte.ts';

  let { group, onCall }: { group: DmEntry; onCall?: (channelId: string) => void } = $props();

  const me = $derived(useSession().user);
  const isOwner = $derived(!!me && group.ownerId === me.id);
  const members = $derived<Author[]>([
    ...(me ? [{ ...me, userId: me.id, server: me.homeserver }] : []),
    ...group.participants.map(({ homeserver, ...user }) => ({ ...user, server: homeserver })),
  ] as Author[]);

  let addOpen = $state(false);
  let settingsOpen = $state(false);
  let error = $state<string | null>(null);

  async function act(action: Promise<string | null>) {
    error = await action;
  }

  async function leave() {
    error = await dms.leave(group.id);
    if (!error) void goto('/guilds/dms');
  }
</script>

<aside class="flex size-full flex-col bg-background">
  <div class="flex h-12 shrink-0 items-center gap-1 px-2 pt-2">
    <Button
      variant="ghost"
      size="icon"
      aria-label={t('group.members.addPeople')}
      onclick={() => (addOpen = true)}
    >
      <UserPlus class="size-4" />
    </Button>
    {#if isOwner}
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('group.members.settings')}
        onclick={() => (settingsOpen = true)}
      >
        <Settings class="size-4" />
      </Button>
    {/if}
    <span class="flex-1"></span>
    <Button
      variant="ghost"
      size="icon"
      aria-label={t('group.members.leave')}
      title={t('group.members.leave')}
      onclick={leave}
    >
      <LogOut class="size-4" />
    </Button>
  </div>
  <div class="flex-1 space-y-2 overflow-y-auto px-2 py-3">
    <div class="flex items-center gap-1 px-2 text-[13px] font-semibold text-muted-foreground">
      <Users class="size-3.5" />
      {t('group.members.count', { count: members.length })}
    </div>
    {#if error}<p class="text-xs text-destructive">{error}</p>{/if}
    <div class="space-y-0.5">
      {#each members as member (member.userId)}
        {@const name = member.displayName || member.username}
        {@const self = member.userId === me?.id}
        {@const offline = !self && !friends.isOnline(member.userId)}
        <ContextMenu.Root>
          <ContextMenu.Trigger>
            <ProfileCard
              user={member}
              {onCall}
              class={cn(
                'group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60',
                offline && 'opacity-50'
              )}
            >
              <div class="relative">
                <Avatar
                  src={member.avatarUrl}
                  {name}
                  class="size-8 text-xs"
                  bgColor={member.avatarColor}
                />
                {#if self || friends.isOnline(member.userId)}
                  <span
                    class="rounded-full absolute -right-px -bottom-px size-3 border-2 border-background bg-success"
                  ></span>
                {/if}
              </div>
              <div class="flex min-w-0 flex-1 items-center">
                <span class="block truncate text-sm text-foreground">{name}</span>
                {#if member.isBot}<BotBadge class="ml-1.5 shrink-0" />{/if}
                {#if member.userId === group.ownerId}
                  <Crown
                    class="ml-1.5 size-3.5 shrink-0 text-warning"
                    aria-label={t('group.members.owner')}
                  />
                {/if}
              </div>
            </ProfileCard>
          </ContextMenu.Trigger>
          <ContextMenu.Content>
            <ContextMenu.Item onclick={() => navigator.clipboard.writeText(member.userId)}>
              {t('dm.sidebar.copyUserId')}
            </ContextMenu.Item>
            {#if isOwner && !self}
              <ContextMenu.Separator />
              {#if !member.isBot}
                <ContextMenu.Item onclick={() => act(dms.transferOwner(group.id, member.userId))}>
                  {t('group.members.makeOwner')}
                </ContextMenu.Item>
              {/if}
              <ContextMenu.Item
                variant="destructive"
                onclick={() => act(dms.kick(group.id, member.userId))}
              >
                {t('group.members.removeFromGroup')}
              </ContextMenu.Item>
            {/if}
          </ContextMenu.Content>
        </ContextMenu.Root>
      {/each}
    </div>
  </div>
</aside>

<NewDmDialog bind:open={addOpen} addTo={group} />
{#if isOwner}
  <GroupSettingsDialog bind:open={settingsOpen} {group} />
{/if}
