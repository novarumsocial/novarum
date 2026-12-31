<script lang="ts">
  import { Pin, PinOff } from '@lucide/svelte';
  import { goto } from '$app/navigation';
  import { toast } from 'svelte-sonner';
  import { chat } from '#lib/chat-state.svelte.ts';
  import { formatDate, formatTime } from '#lib/formatDate.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as Popover from '#lib/components/ui/popover/index.js';
  import { isSuspicious } from 'anchor/e2ee-client';
  import Avatar from './avatar.svelte';
  import EncryptionBadge from './encryption-badge.svelte';
  import Markdown from './markdown.svelte';

  let { channelId }: { channelId: string } = $props();

  let open = $state(false);
  let error = $state<string | null>(null);
  const pins = $derived(chat.pinsByChannel[channelId]);

  $effect(() => {
    if (!open) return;
    error = null;
    chat.loadPins(channelId).catch((e: Error) => (error = e.message));
  });

  function jump(messageId: string) {
    open = false;
    void goto(chat.messagePath(messageId));
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant={open ? 'secondary' : 'ghost'}
        size="icon-lg"
        aria-label={t('chat.pins.title')}
        title={t('chat.pins.title')}
      >
        <Pin class="size-5" />
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="end" class="w-96 max-w-[calc(100vw-1rem)] gap-0 p-0">
    <Popover.Header class="border-b border-border px-3 py-2">
      <Popover.Title class="text-sm font-semibold">{t('chat.pins.title')}</Popover.Title>
    </Popover.Header>
    <div class="max-h-[60vh] overflow-y-auto">
      {#if error}
        <p class="p-4 text-center text-muted-foreground">{error}</p>
      {:else if !pins}
        <p class="p-4 text-center text-muted-foreground">{t('common.loading')}</p>
      {:else if !pins.length}
        <p class="p-4 text-center text-muted-foreground">{t('chat.pins.empty')}</p>
      {:else}
        {#each pins as pin (pin.id)}
          <div class="group flex gap-2 border-b border-border/50 px-3 py-2 last:border-b-0">
            <Avatar
              src={pin.author.avatarUrl}
              name={pin.author.displayName || pin.author.username}
              class="size-7 shrink-0 text-[10px]"
              bgColor={pin.author.avatarColor}
            />
            <button class="min-w-0 flex-1 text-left" onclick={() => jump(pin.id)}>
              <span class="flex items-baseline gap-2">
                <span class="truncate text-xs font-semibold text-foreground">
                  {pin.author.displayName || pin.author.username}
                </span>
                <span class="shrink-0 text-[10px] text-muted-foreground">
                  {t('date.at', {
                    date: formatDate(pin.timestamp),
                    time: formatTime(pin.timestamp),
                  })}
                </span>
                {#if isSuspicious(pin.encryption)}
                  <EncryptionBadge encryption={pin.encryption} class="self-center" />
                {/if}
              </span>
              <span class="line-clamp-3 text-xs text-foreground/90">
                {#if pin.encryption.state === 'failed'}
                  <span class="text-muted-foreground italic">{t('encryption.failed')}</span>
                {:else if pin.content}
                  <Markdown content={pin.content} inline secret={pin.encryption.state !== 'none'} />
                {:else}
                  <span class="text-muted-foreground italic">
                    {t('chat.attachments.count', { count: pin.attachments.length })}
                  </span>
                {/if}
              </span>
            </button>
            {#if chat.canPinInCurrentChannel}
              <Button
                variant="ghost"
                size="icon-xs"
                class="shrink-0 opacity-60 group-hover:opacity-100"
                aria-label={t('chat.message.sheet.unpin')}
                title={t('chat.message.sheet.unpin')}
                onclick={() =>
                  chat
                    .setPinned(channelId, pin.id, false)
                    .catch((e: Error) => toast.error(e.message))}
              >
                <PinOff class="size-3.5" />
              </Button>
            {/if}
          </div>
        {/each}
      {/if}
    </div>
  </Popover.Content>
</Popover.Root>
