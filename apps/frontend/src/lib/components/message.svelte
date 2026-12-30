<script lang="ts">
  import { isDirectImage } from 'anchor/bot-schemas';
  import type { Message } from '#lib/types/chat.ts';
  import { chat, maxMessageLength } from '#lib/chat-state.svelte.ts';
  import { isSelf, useSession } from '#lib/session.svelte.ts';
  import { Button, type ButtonVariant } from '#lib/components/ui/button/index.js';
  import {
    Reply,
    Ellipsis,
    Trash2,
    Pencil,
    Link,
    Copy,
    IdCardLanyard,
    LoaderCircle,
    SquareSlash,
    EyeOff,
    LockOpen,
    Pin,
    PinOff,
    SmilePlus,
  } from '@lucide/svelte';
  import { toast } from 'svelte-sonner';
  import ReactionPicker from './reaction-picker.svelte';
  import EmojiText from './emoji-text.svelte';
  import type { Reaction } from '#lib/types/chat.ts';
  import BotBadge from './bot-badge.svelte';
  import MessageEmbed from './message-embed.svelte';
  import MessageComponents from './message-components.svelte';
  import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
  import AttachmentViewer from './attachment-viewer.svelte';
  import { cn, mentionsEveryone } from '#lib/utils.ts';
  import VideoPlayer from './video-player.svelte';
  import EncryptionBadge from './encryption-badge.svelte';
  import { isSuspicious } from 'anchor/e2ee-client';
  import { EncryptedFile } from '#lib/e2ee.svelte.ts';
  import FileAttachment from './file-attachment.svelte';
  import AudioPlayer from './audio-player.svelte';
  import Avatar from './avatar.svelte';
  import ProfileCard from './profile-card.svelte';
  import Markdown from './markdown.svelte';
  import * as ButtonGroup from '#lib/components/ui/button-group/index.js';
  import type { LucideProps } from '@lucide/svelte';
  import type { Component } from 'svelte';
  import { goto } from '$app/navigation';
  import { settings } from '#lib/settings.svelte.ts';
  import Textarea from './ui/textarea/textarea.svelte';
  import * as Tooltip from '#lib/components/ui/tooltip/index.js';
  import { formatDate, formatTime } from '#lib/formatDate.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import * as ContextMenu from '#lib/components/ui/context-menu/index.js';

  let {
    message,
    repliedMessage,
    grouped,
    onDelete,
    onReply,
    onEdit,
    onProfileCall,
  }: {
    message: Message;
    repliedMessage: Message | null;
    grouped: boolean;
    onDelete: (messageId: string) => void | Promise<void>;
    onReply: () => void;
    onEdit: (messageId: string, content: string | null) => void | Promise<void>;
    onProfileCall?: (channelId: string) => void;
  } = $props();

  let shiftPressed = $state(false);

  let hovered = $state(false);
  let dropdownOpen = $state(false);
  let contextMenuOpen = $state(false);
  let deleting = $state(false);
  let deleteState = $state<'idle' | 'confirm' | 'deleting'>('idle');
  let deleteFirstClick = $state(false);
  let editContent = $state('');
  let editMsgTextarea = $state<HTMLTextAreaElement | null>(null);
  let savingEdit = $state(false);
  let pickerOpen = $state(false);
  let chipPickerOpen = $state(false);

  $effect(() => {
    if (!chat.editingMessage || chat.editingMessageId !== message.id) return;
    editContent = message.content;
    setTimeout(() => editMsgTextarea?.focus(), 0);
  });

  // ephemeral answers and "thinking…" only exist on this screen: nothing to reply to, link or delete
  const localOnly = $derived(!!message.ephemeral || !!message.thinking);
  const channelId = $derived(chat.activeChannel ?? '');
  // files from before their message was encrypted, by editing it
  const plainFiles = $derived(
    message.encryption.state === 'ok' &&
      message.attachments.some((attachment) => !(attachment instanceof EncryptedFile))
  );

  const dropdownItems: DropdownItems[] = $derived(
    localOnly
      ? [
          {
            label: () => t('chat.message.copyText'),
            icon: Copy,
            variant: 'default',
            onclick: () => {
              navigator.clipboard.writeText(message.content ?? '');
            },
          },
        ]
      : [
          {
            label: () => t('chat.message.reply'),
            icon: Reply,
            variant: 'default',
            onclick: onReply,
            hideFromShift: true,
          },
          {
            label: () => t('chat.message.addReaction'),
            icon: SmilePlus,
            variant: 'default',
            hideFromShift: true,
            // after the menu has closed, or closing it would close the picker too
            onclick: () => void setTimeout(() => (pickerOpen = true)),
          },
          ...(isSelf(message.author)
            ? [
                {
                  label: () => t('chat.message.editMessage'),
                  icon: Pencil,
                  variant: 'default' as const,
                  hideFromShift: true,
                  onclick: () => {
                    chat.editingMessage = true;
                    chat.editingMessageId = message.id;
                    dropdownOpen = false;
                  },
                },
              ]
            : []),
          {
            label: () => t('chat.message.copyText'),
            icon: Copy,
            variant: 'default',
            onclick: () => {
              navigator.clipboard.writeText(message.content ?? '');
            },
          },
          ...(chat.canPinInCurrentChannel
            ? [
                {
                  label: () => t(message.pinned ? 'chat.message.unpin' : 'chat.message.pin'),
                  icon: message.pinned ? PinOff : Pin,
                  variant: 'default' as const,
                  hideFromShift: true,
                  onclick: () =>
                    chat
                      .setPinned(channelId, message.id, !message.pinned)
                      .catch((error) => toast.error(error.message)),
                },
              ]
            : []),
          // TODO: separator here
          {
            label: () => t('chat.message.copyLink'),
            icon: Link,
            variant: 'default',
            onclick: () => {
              const url = chat.messagePath(message.id);
              navigator.clipboard.writeText(`${window.location.origin}${url}`);
            },
          },
          // TODO: separator here
          ...(isSelf(message.author)
            ? [
                {
                  label: () =>
                    deleteState === 'confirm'
                      ? t('chat.message.sure')
                      : deleteState === 'deleting'
                        ? t('chat.message.deleting')
                        : t('common.delete'),
                  icon: Trash2,
                  variant: 'destructive' as const,
                  onclick: deleteMessage,
                  disabled: () => deleting,
                  closeOnSelect: false,
                },
              ]
            : []),
          // TODO: separator here
          {
            label: () => t('chat.message.copyId'),
            icon: IdCardLanyard,
            variant: 'default',
            onclick: () => navigator.clipboard.writeText(message.id),
          },
        ]
  );

  $effect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Shift') shiftPressed = true;
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift') shiftPressed = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  });

  const authorName = $derived(message.author.displayName || message.author.username);
  const selfMentioned = $derived.by(() => {
    const handle = useSession().user?.handle.toLowerCase();
    if (!handle || isSelf(message.author)) return false;

    const contentHandles =
      message.content.match(
        /(?<![a-zA-Z0-9._])@[a-zA-Z0-9._]+:[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?/g
      ) ?? [];

    const replyingMe = isSelf(repliedMessage?.author);

    return (
      replyingMe ||
      (chat.route.kind === 'guild' && mentionsEveryone(message.content)) ||
      contentHandles.some((pingedHandle) => pingedHandle.toLowerCase() === handle)
    );
  });
  const viewableAttachments = $derived(
    message.attachments.filter(
      (attachment) =>
        attachment.contentType.startsWith('image/') ||
        attachment.contentType.startsWith('video/') ||
        attachment.contentType.startsWith('audio/') ||
        attachment.contentType === 'application/pdf'
    )
  );
  const videoAttachments = $derived(
    message.attachments.filter((attachment) => attachment.contentType.startsWith('video/'))
  );
  const audioAttachments = $derived(
    message.attachments.filter((attachment) => attachment.contentType.startsWith('audio/'))
  );
  const gridAttachments = $derived(
    message.attachments.filter((attachment) => attachment.contentType.startsWith('image/'))
  );
  const fileAttachments = $derived(
    message.attachments.filter(
      (attachment) => !/^(image|video|audio)\//.test(attachment.contentType)
    )
  );
  const singleImage = $derived(gridAttachments.length === 1);
  let viewerOpen = $state(false);
  let viewerIndex = $state(0);

  function viewAttachment(id: string) {
    viewerIndex = viewableAttachments.findIndex((attachment) => attachment.id === id);
    viewerOpen = true;
  }

  async function deleteMessage() {
    if (deleting) return;

    if (!shiftPressed && !deleteFirstClick) {
      deleteState = 'confirm';
      deleteFirstClick = true;
      await new Promise((resolve) =>
        setTimeout(() => {
          deleteState = 'idle';
          deleteFirstClick = false;
          // what the fuck is javascript
          resolve(void 0);
        }, 3000)
      );
      return;
    }

    deleting = true;
    deleteState = 'deleting';
    try {
      await onDelete(message.id);
      dropdownOpen = false;
    } finally {
      deleting = false;
    }
  }

  function react(emoji: string, add: boolean) {
    chat.react(channelId, message.id, emoji, add).catch(() => {});
  }

  function reactors(reaction: Reaction) {
    const names = reaction.users.map((user) => user.displayName || user.username);
    const others = reaction.count - names.length;
    return others > 0
      ? t('chat.message.reactorsMore', { names: names.join(', '), count: others })
      : names.join(', ');
  }

  async function saveEdit() {
    if (savingEdit) return;

    const next = editContent.trim();
    if (next === message.content) {
      chat.editingMessage = false;
      return;
    }

    savingEdit = true;
    try {
      await onEdit(message.id, next || null);
      chat.editingMessage = false;
    } finally {
      savingEdit = false;
    }
  }

  function handleEditKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      saveEdit();
    }
  }

  // i should probably put this elsewhere lmao im losong my sanity
  interface DropdownItems {
    label: () => string;
    icon: Component<LucideProps, {}, ''>;
    onclick: () => void | Promise<void>;
    variant?: 'default' | 'destructive';
    disabled?: () => boolean;
    closeOnSelect?: boolean;
    hideFromShift?: boolean;
  }
</script>

<ContextMenu.Root bind:open={contextMenuOpen}>
  <ContextMenu.Trigger>
    {#snippet child({ props })}
      <div
        {...props}
        id={message.id}
        data-message-id={message.id}
        class="relative -mx-3 flex gap-3 px-3 py-0.5 first:mt-0 motion-reduce:animate-none sm:-mx-4 sm:px-4 {selfMentioned
          ? 'bg-amber-400/10 hover:bg-amber-400/15'
          : 'hover:bg-muted/30'}"
        class:animate-message-flash={chat.activeMessage === message.id}
        onanimationend={() => {
          if (chat.activeMessage === message.id) {
            goto(chat.existingChannelPath(), { replace: true, reset: false });
          }
        }}
        class:mt-0.5={grouped}
        class:mt-4={!grouped}
        onmouseenter={() => (hovered = true)}
        onmouseleave={() => (hovered = false)}
        role="group"
      >
        {#if selfMentioned}
          <span class="absolute inset-y-0 left-0 w-0.5 bg-amber-400" aria-hidden="true"></span>
        {/if}
        {#if !grouped}
          <ProfileCard user={message.author} onCall={onProfileCall} class="self-start">
            <Avatar
              src={message.author.avatarUrl}
              name={authorName}
              class="{message.interaction ? 'mt-5' : 'mt-0.5'} size-9 text-xs"
              bgColor={message.author.avatarColor}
            />
          </ProfileCard>
        {:else}
          <div class="flex w-9 shrink-0 justify-center gap-1 pt-1">
            {#if message.pinned}
              <Pin class="size-3 text-primary/70" aria-label={t('chat.message.pinned')} />
            {/if}
            {#if hovered || isSuspicious(message.encryption)}<EncryptionBadge
                encryption={message.encryption}
              />{/if}
          </div>
        {/if}

        <div class="min-w-0 flex-1">
          {#if message.interaction}
            <p
              class="mb-0.5 flex min-w-0 items-center gap-1 text-[11px] leading-4 text-muted-foreground"
            >
              <SquareSlash class="size-3 shrink-0 text-primary/70" aria-hidden="true" />
              <span class="truncate">
                <span class="font-medium text-foreground/75"
                  >{message.interaction.user.displayName || message.interaction.user.username}</span
                >
                {t('chat.message.used')}
                <span class="font-medium text-foreground/75">/{message.interaction.name}</span>
              </span>
            </p>
          {/if}
          {#if !grouped}
            <div class="flex items-baseline gap-2">
              <ProfileCard
                user={message.author}
                onCall={onProfileCall}
                class="text-sm font-semibold text-foreground"
              >
                {authorName}
              </ProfileCard>
              {#if message.author.isBot}<BotBadge class="self-center" />{/if}
              <span class="text-[11px] text-muted-foreground">{formatTime(message.timestamp)}</span>
              {#if message.pinned}
                <Pin
                  class="size-3 self-center text-primary/70"
                  aria-label={t('chat.message.pinned')}
                />
              {/if}
              {#if !message.thinking}
                <EncryptionBadge encryption={message.encryption} class="self-center" />
              {/if}
            </div>
          {/if}

          {#if message.replyTo}
            <a
              href={chat.messagePath(message.replyTo)}
              class="mt-0.5 flex max-w-2xl min-w-0 items-start gap-1 border-l-2 border-primary/40 pl-1.5 text-[11px] leading-4 hover:border-primary hover:bg-muted/40"
            >
              <Reply class="size-3 shrink-0 text-primary/60" aria-hidden="true" />
              {#if repliedMessage}
                <span class="shrink-0 font-medium text-foreground/75">
                  {repliedMessage.author.displayName || repliedMessage.author.username}
                </span>
                <span class="text-muted-foreground/40">·</span>
                <span class="min-w-0 truncate text-muted-foreground">
                  {#if repliedMessage.content}
                    <Markdown
                      content={repliedMessage.content}
                      inline
                      secret={repliedMessage.encryption.state !== 'none'}
                    />
                  {:else}
                    {t('chat.attachments.count', { count: repliedMessage.attachments.length })}
                  {/if}
                </span>
              {:else}
                <span class="italic text-muted-foreground/70"
                  >{t('chat.message.originalUnavailable')}</span
                >
              {/if}
            </a>
          {/if}

          {#if chat.editingMessage && chat.editingMessageId === message.id}
            <div class="mt-1 flex max-w-2xl flex-col gap-1.5">
              <Textarea
                bind:value={editContent}
                bind:ref={editMsgTextarea}
                maxlength={maxMessageLength}
                rows={3}
                class="resize-none"
                aria-label={t('chat.message.editLabel')}
                onkeydown={handleEditKeyDown}
              ></Textarea>
              <div class="flex gap-1.5">
                <Button size="xs" onclick={saveEdit} disabled={savingEdit}>
                  {savingEdit ? t('chat.message.saving') : t('common.save')}
                </Button>
                <Button variant="ghost" size="xs" onclick={() => (chat.editingMessage = false)}
                  >{t('common.cancel')}</Button
                >
              </div>
            </div>
          {:else if message.content?.trim() || (message.edited && !message.embeds.length && message.encryption.state !== 'failed')}
            <div class="text-sm leading-relaxed text-foreground/90">
              <Markdown
                content={message.content?.trim() ? message.content : ''}
                links
                secret={message.encryption.state !== 'none'}
              >
                {#snippet trailing()}
                  {#if message.edited}
                    <Tooltip.Root>
                      <Tooltip.Trigger>
                        <span class="ml-1 text-[11px] text-muted-foreground/60"
                          >{t('chat.message.edited')}</span
                        >
                      </Tooltip.Trigger>
                      <Tooltip.Content>
                        <p>
                          {message.editedTime
                            ? t('date.at', {
                                date: formatDate(new Date(message.editedTime)).toLowerCase(),
                                time: formatTime(new Date(message.editedTime)),
                              })
                            : ''}
                        </p>
                      </Tooltip.Content>
                    </Tooltip.Root>
                  {/if}
                {/snippet}
              </Markdown>
            </div>
          {/if}

          {#if message.encryption.state === 'failed'}
            <p class="text-sm text-muted-foreground italic">
              {t('encryption.failedReason', { reason: message.encryption.reason })}
            </p>
          {/if}

          {#if message.thinking}
            <p class="flex items-center gap-1.5 text-sm text-muted-foreground" aria-live="polite">
              <LoaderCircle class="size-3.5 animate-spin" />
              {t('chat.message.thinking', { name: authorName })}
            </p>
          {/if}

          {#each message.embeds as embed, index (index)}
            {#if isDirectImage(embed)}
              <a
                href={embed.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                class="mt-2 block w-fit max-w-full border border-border bg-muted/30 transition-[filter] hover:border-primary/50 hover:brightness-110"
              >
                <img
                  src={embed.image.url}
                  alt={t('chat.attachments.openOriginal')}
                  loading="lazy"
                  decoding="async"
                  referrerpolicy="no-referrer"
                  class="block h-auto max-h-64 w-auto max-w-full min-w-32 object-contain sm:max-w-80"
                />
              </a>
            {:else}
              <MessageEmbed {embed} />
            {/if}
          {/each}
          {#if message.components.length}
            <MessageComponents rows={message.components} {channelId} messageId={message.id} />
          {/if}

          {#if message.ephemeral && !message.thinking}
            <p class="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <EyeOff class="size-3" aria-hidden="true" />
              {t('chat.message.ephemeral')}
              <button
                type="button"
                class="text-link hover:underline"
                onclick={() => chat.removeMessage(channelId, message.id)}
                >{t('chat.message.dismiss')}</button
              >
            </p>
          {/if}

          {#if (hovered || dropdownOpen || contextMenuOpen || pickerOpen) && !localOnly}
            <div class="absolute top-0 right-0">
              <ButtonGroup.Root>
                <ReactionPicker bind:open={pickerOpen} onPick={(emoji) => react(emoji, true)}>
                  {#snippet trigger({ props })}
                    <Button
                      {...props}
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('chat.message.addReactionLabel')}
                      ><SmilePlus class="size-3" /></Button
                    >
                  {/snippet}
                </ReactionPicker>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('chat.message.reply')}
                  onclick={onReply}><Reply class="size-3" /></Button
                >
                {#if isSelf(message.author)}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('common.edit')}
                    onclick={() => {
                      chat.editingMessage = true;
                      chat.editingMessageId = message.id;
                      dropdownOpen = false;
                    }}><Pencil class="size-3" /></Button
                  >
                {/if}
                {#if shiftPressed && !chat.editingMessage}
                  {#each dropdownItems.filter((i) => !i.hideFromShift) as item (item.label)}
                    <Button
                      onclick={item.onclick}
                      variant={item.variant === 'default' ? 'ghost' : 'destructive'}
                      disabled={item.disabled?.()}
                      size="icon-xs"
                    >
                      <item.icon class="size-3" />
                    </Button>
                  {/each}
                {:else}
                  <DropdownMenu.Root bind:open={dropdownOpen}>
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <Button
                          {...props}
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t('chat.message.actions')}
                        >
                          <Ellipsis class="size-3" />
                        </Button>
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content>
                      <DropdownMenu.Group>
                        {#each dropdownItems as item (item.label)}
                          <DropdownMenu.Item
                            onclick={item.onclick}
                            disabled={item.disabled?.()}
                            variant={item.variant}
                            closeOnSelect={item.closeOnSelect ?? true}
                          >
                            <item.icon class="size-3" />
                            {item.label()}
                          </DropdownMenu.Item>
                        {/each}
                      </DropdownMenu.Group>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                {/if}
              </ButtonGroup.Root>
            </div>
          {/if}

          {#if message.attachments.length > 0}
            {#each videoAttachments as attachment (attachment.id)}
              <div class="mt-2 max-w-md">
                <VideoPlayer {attachment} />
              </div>
            {/each}
            {#each audioAttachments as attachment (attachment.id)}
              <div class="mt-2 max-w-md">
                <AudioPlayer {attachment} {hovered} />
              </div>
            {/each}
            {#if gridAttachments.length > 0}
              <div
                class={cn(
                  'mt-2 grid',
                  singleImage ? 'w-fit max-w-full' : 'max-w-80 grid-cols-2 gap-1 sm:grid-cols-3'
                )}
              >
                {#each gridAttachments as attachment (attachment.id)}
                  <Button
                    variant="ghost"
                    class={cn(
                      'group relative h-auto min-w-0 overflow-hidden rounded-none border border-border bg-muted/30 p-0 hover:border-primary/50 hover:bg-muted/30',
                      singleImage ? 'w-fit max-w-full' : 'aspect-square'
                    )}
                    aria-label={t('chat.attachments.viewFile', { name: attachment.filename })}
                    onclick={() => viewAttachment(attachment.id)}
                  >
                    <img
                      src={attachment.previewUrl}
                      alt={attachment.filename}
                      loading="lazy"
                      decoding="async"
                      class={cn(
                        'block transition-[filter] group-hover:brightness-110',
                        singleImage
                          ? 'h-auto max-h-64 w-auto min-w-32 max-w-full object-contain sm:max-w-80'
                          : 'size-full object-cover'
                      )}
                    />
                  </Button>
                {/each}
              </div>
            {/if}
            {#if fileAttachments.length > 0}
              <div class="mt-2 flex max-w-80 flex-col gap-1">
                {#each fileAttachments as attachment (attachment.id)}
                  <FileAttachment {attachment} onview={() => viewAttachment(attachment.id)} />
                {/each}
              </div>
            {/if}
            {#if plainFiles}
              <p class="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <LockOpen class="size-3 shrink-0" aria-hidden="true" />
                {t('encryption.plainFiles')}
              </p>
            {/if}
          {/if}

          {#if message.reactions.length && !localOnly}
            <div class="mt-1 flex flex-wrap items-center gap-1">
              {#each message.reactions as reaction (reaction.emoji)}
                <Tooltip.Root>
                  <Tooltip.Trigger>
                    {#snippet child({ props })}
                      <Button
                        {...props}
                        variant="outline"
                        size="xs"
                        aria-pressed={reaction.me}
                        aria-label={`${reaction.emoji} ${reaction.count}`}
                        class={cn(
                          'h-6 gap-1 px-1.5 text-xs',
                          reaction.me &&
                            'border-primary bg-primary/25 hover:bg-primary/35 dark:border-primary dark:bg-primary/25 dark:hover:bg-primary/35'
                        )}
                        onclick={() => react(reaction.emoji, !reaction.me)}
                      >
                        <span class="text-sm leading-none"
                          ><EmojiText content={reaction.emoji} /></span
                        >
                        <span class="tabular-nums">{reaction.count}</span>
                      </Button>
                    {/snippet}
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    <p>{reactors(reaction)}</p>
                  </Tooltip.Content>
                </Tooltip.Root>
              {/each}
              <ReactionPicker bind:open={chipPickerOpen} onPick={(emoji) => react(emoji, true)}>
                {#snippet trigger({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('chat.message.addReactionLabel')}
                    class="text-muted-foreground"><SmilePlus class="size-3.5" /></Button
                  >
                {/snippet}
              </ReactionPicker>
            </div>
          {/if}
        </div>
      </div>
    {/snippet}
  </ContextMenu.Trigger>
  <ContextMenu.Content>
    <ContextMenu.Group>
      {#each dropdownItems as item (item.label)}
        <ContextMenu.Item
          onclick={item.onclick}
          disabled={item.disabled?.()}
          variant={item.variant}
          closeOnSelect={item.closeOnSelect ?? true}
        >
          <item.icon class="size-3" />
          {item.label()}
        </ContextMenu.Item>
      {/each}
    </ContextMenu.Group>
  </ContextMenu.Content>
</ContextMenu.Root>

<AttachmentViewer
  bind:open={viewerOpen}
  bind:index={viewerIndex}
  attachments={viewableAttachments}
  author={message.author}
  timestamp={message.timestamp}
/>
