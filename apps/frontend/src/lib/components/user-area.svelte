<script lang="ts">
  import { Mic, MicOff, Headphones, HeadphoneOff, Settings, Check, Plus } from '@lucide/svelte';
  import type { Voice } from '#lib/voice.svelte.ts';
  import { cn } from '#lib/utils.ts';
  import Avatar from './avatar.svelte';
  import * as Popover from '#lib/components/ui/popover/index.js';
  import { settingsDialog } from '#lib/settings.svelte.ts';
  import { session, type SessionUser } from '#lib/session.svelte.ts';
  import { anchor } from '#lib/anchor.svelte.ts';
  import { goto } from '$app/navigation';
  import { t } from '#lib/i18n.svelte.ts';

  let {
    voice,
    user,
    compact = false,
    floating = false,
  }: {
    voice: Voice;
    user: SessionUser;
    compact?: boolean;
    floating?: boolean;
  } = $props();
  let acctSwitcherOpen = $state(false);
  const otherAccounts = $derived(
    session.accounts.filter((account) => account.homeServer !== anchor.homeServer)
  );
</script>

<div
  class="flex h-14 shrink-0 items-center gap-1 px-2 {floating
    ? 'absolute right-2 bottom-2 left-2 z-10 rounded-[8px] border border-border bg-sidebar shadow-sm'
    : ''} {compact ? '' : 'md:flex-row-reverse md:px-0'}"
>
  <Popover.Root bind:open={acctSwitcherOpen}>
    <Popover.Trigger
      class="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-sidebar-accent {compact
        ? ''
        : 'md:max-w-44'}"
      aria-label={t('userArea.switchAccount')}
    >
      <div class="relative shrink-0">
        <Avatar
          src={user.avatarUrl}
          name={user.displayName || user.username}
          bgColor={user.avatarColor}
          class="size-8 text-xs"
        />
        <span
          class="rounded-full absolute -right-px -bottom-px size-3 border-2 border-sidebar bg-success"
        ></span>
      </div>
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium leading-tight text-sidebar-foreground">
          {user.displayName || user.username}
        </p>
        <p class="truncate text-[11px] text-muted-foreground">
          @{user.username}:{user.homeserver}
        </p>
      </div>
    </Popover.Trigger>
    <Popover.Content side="bottom" align="end" class="w-64 gap-0 p-1">
      <p class="px-2 py-1.5 text-[11px] font-medium text-muted-foreground">
        {t('userArea.accounts')}
      </p>
      <div class="flex items-center gap-2.5 rounded-lg bg-accent/50 px-2 py-1.5">
        <Avatar
          src={user.avatarUrl}
          name={user.displayName || user.username}
          bgColor={user.avatarColor}
          class="size-7 text-[11px]"
        />
        <div class="min-w-0 flex-1">
          <p class="truncate text-xs font-medium">{user.displayName || user.username}</p>
          <p class="truncate text-[11px] text-muted-foreground">{user.homeserver}</p>
        </div>
        <Check class="size-4 text-link" />
      </div>
      {#each otherAccounts as account (account.homeServer)}
        <button
          type="button"
          class="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
          onclick={() => {
            session.switchAccount(account.homeServer);
            acctSwitcherOpen = false;
          }}
        >
          <Avatar
            src={account.avatarUrl}
            name={account.displayName || account.username}
            bgColor={account.avatarColor}
            class="size-7 text-[11px]"
          />
          <div class="min-w-0 flex-1">
            <p class="truncate text-xs font-medium">{account.displayName || account.username}</p>
            <p class="truncate text-[11px] text-muted-foreground">{account.homeServer}</p>
          </div>
        </button>
      {/each}
      <div class="my-1 border-t border-border"></div>
      <button
        type="button"
        class="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
        onclick={() => goto('/login?add')}
      >
        <span class="flex size-7 items-center justify-center text-muted-foreground">
          <Plus class="size-4" />
        </span>
        {t('userArea.addAccount')}
      </button>
    </Popover.Content>
  </Popover.Root>
  <div class="flex items-center gap-0.5">
    <button
      class={cn(
        'flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-foreground/8',
        voice.selfMuted && !voice.selfDeafened
          ? 'text-destructive hover:text-destructive/80'
          : voice.selfDeafened
            ? 'text-destructive hover:text-destructive/80'
            : 'text-muted-foreground hover:text-sidebar-foreground'
      )}
      onclick={() =>
        voice.selfDeafened ? voice.setDeafened(false) : voice.setMuted(!voice.selfMuted)}
      aria-label={t(
        voice.selfDeafened
          ? 'voice.controls.undeafen'
          : voice.selfMuted
            ? 'voice.controls.unmute'
            : 'voice.controls.mute'
      )}
    >
      {#if voice.selfMuted}
        <MicOff class="size-4" />
      {:else}
        <Mic class="size-4" />
      {/if}
    </button>
    <button
      class={cn(
        'flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-foreground/8',
        voice.selfDeafened
          ? 'text-destructive hover:text-destructive/80'
          : 'text-muted-foreground hover:text-sidebar-foreground'
      )}
      onclick={() => voice.setDeafened(!voice.selfDeafened)}
      disabled={voice.audioLoopbackTesting}
      aria-label={t(voice.selfDeafened ? 'voice.controls.undeafen' : 'voice.controls.deafen')}
    >
      {#if voice.selfDeafened}
        <HeadphoneOff class="size-4" />
      {:else}
        <Headphones class="size-4" />
      {/if}
    </button>
    <button
      class="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-sidebar-foreground"
      aria-label={t('userArea.userSettings')}
      onclick={() => (settingsDialog.open = true)}
    >
      <Settings class="size-4" />
    </button>
  </div>
</div>
