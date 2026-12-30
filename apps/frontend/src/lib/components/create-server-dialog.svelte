<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { Switch } from '#lib/components/ui/switch/index.js';
  import { Hash, LoaderCircle, Plus, Users } from '@lucide/svelte';
  import type { Server } from '#lib/types/chat.ts';
  import { settings } from '#lib/settings.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let {
    open = $bindable(false),
    onCreate,
  }: {
    open: boolean;
    onCreate?: (server: Server) => void;
  } = $props();

  let name = $state('');
  let description = $state('');
  let encrypted = $state(false);
  let loading = $state(false);
  let error = $state('');

  function initials(name: string): string {
    return name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('');
  }

  async function handleSubmit(e: Event) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || trimmed.length < 2 || trimmed.length > 32) {
      error = t('guild.create.nameLength');
      return;
    }
    loading = true;
    error = '';

    const server: Server = {
      id: `srv-${Date.now()}`,
      name: trimmed,
      initials: initials(trimmed),
      down: false,
      canManageChannels: true,
      encrypted,
    };

    onCreate?.(server);
    open = false;
    loading = false;
    name = '';
    description = '';
    encrypted = false;
  }

  function handleOpenChange() {
    if (!open) {
      name = '';
      description = '';
      encrypted = false;
      error = '';
    }
  }
</script>

<Dialog.Root bind:open onOpenChange={handleOpenChange}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header class="select-none">
      <Dialog.Title>{t('guild.create.title')}</Dialog.Title>
      <Dialog.Description>{t('guild.create.description')}</Dialog.Description>
    </Dialog.Header>

    <form method="POST" class="space-y-4" onsubmit={handleSubmit}>
      <div class="flex flex-col items-center gap-3">
        <div
          class="flex size-16 items-center justify-center text-lg font-bold text-white bg-primary select-none"
          class:rounded-full={settings.value.circleIcons}
        >
          {initials(name) || 'N'}
        </div>

        <div class="grid w-full gap-1.5">
          <label for="server-name" class="text-xs font-medium text-foreground">
            {t('guild.create.name')}
          </label>
          <div class="relative">
            <Users
              class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              id="server-name"
              bind:value={name}
              placeholder={t('guild.create.placeholder')}
              class="pl-8"
              maxlength={32}
              autocomplete="off"
              spellcheck="false"
            />
          </div>
        </div>
      </div>

      <div class="grid gap-1.5 border-t border-border pt-3">
        <div class="flex items-center justify-between gap-3">
          <Label for="server-encrypted">{t('encryption.guild.title')}</Label>
          <Switch
            id="server-encrypted"
            bind:checked={encrypted}
            aria-describedby="server-encrypted-help"
          />
        </div>
        <p id="server-encrypted-help" class="text-xs text-muted-foreground">
          {t(encrypted ? 'encryption.guild.on' : 'encryption.guild.off')}
          {t('encryption.guild.permanent')}
        </p>
      </div>

      {#if error}
        <p class="text-sm text-destructive">{error}</p>
      {/if}

      <Dialog.Footer class="border-t border-border pt-3">
        <Button type="button" variant="ghost" class="mr-auto" onclick={() => (open = false)}
          >{t('common.cancel')}</Button
        >
        <Button type="submit" disabled={loading || !name.trim()}>
          {#if loading}
            <LoaderCircle class="size-4 animate-spin" />
            <span>{t('guild.create.creating')}</span>
          {:else}
            <Plus class="size-4" />
            <span>{t('guild.create.title')}</span>
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
