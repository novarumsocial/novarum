<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { Switch } from '#lib/components/ui/switch/index.js';
  import { Hash, LoaderCircle, Plus, Users } from '@lucide/svelte';
  import type { Server } from '#lib/types/chat.ts';
  import { settings } from '#lib/settings.svelte.ts';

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
      error = 'Server name must be 2–32 characters.';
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
      <Dialog.Title>Create Server</Dialog.Title>
      <Dialog.Description>Give your server a name and upload a picture.</Dialog.Description>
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
          <label for="server-name" class="text-xs font-medium text-foreground"> Server Name </label>
          <div class="relative">
            <Users
              class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              id="server-name"
              bind:value={name}
              placeholder="My Server"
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
          <Label for="server-encrypted">End-to-end encryption</Label>
          <Switch
            id="server-encrypted"
            bind:checked={encrypted}
            aria-describedby="server-encrypted-help"
          />
        </div>
        <p id="server-encrypted-help" class="text-xs text-muted-foreground">
          {#if encrypted}
            Only members can read messages, files and canvases. There are no bots or link previews,
            new members can’t read what was written before they joined, and up to 1,024 people fit.
          {:else}
            Whoever runs the homeserver can read messages, files and canvases. Bots and link
            previews work, new members can read everything, and any number of people can join.
          {/if}
          You can’t change this later.
        </p>
      </div>

      {#if error}
        <p class="text-sm text-destructive">{error}</p>
      {/if}

      <Dialog.Footer class="border-t border-border pt-3">
        <Button type="button" variant="ghost" class="mr-auto" onclick={() => (open = false)}
          >Cancel</Button
        >
        <Button type="submit" disabled={loading || !name.trim()}>
          {#if loading}
            <LoaderCircle class="size-4 animate-spin" />
            <span>Creating…</span>
          {:else}
            <Plus class="size-4" />
            <span>Create Server</span>
          {/if}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
