<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { Switch } from '#lib/components/ui/switch/index.js';
  import { e2ee } from '#lib/e2ee.svelte.ts';

  let {
    open = $bindable(false),
    loading,
    onLogout,
  }: { open: boolean; loading: boolean; onLogout: (forgetKey: boolean) => void } = $props();

  let forgetKey = $state(false);
</script>

<Dialog.Root bind:open onOpenChange={() => (forgetKey = false)}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Log out?</Dialog.Title>
      <Dialog.Description>You'll need to sign in again on this device.</Dialog.Description>
    </Dialog.Header>

    {#if e2ee.recoveryKey}
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-4">
          <Label for="forget-key">Remove my encryption key from this device</Label>
          <Switch id="forget-key" bind:checked={forgetKey} />
        </div>
        <p class="text-xs text-muted-foreground">
          Do this on a shared computer: anyone who finds the key can read your messages and write as
          you. You'll need your recovery key to read them here again.
        </p>
        {#if forgetKey && !e2ee.recoveryKeySaved}
          <p class="text-xs text-destructive" role="alert">
            You haven't saved your recovery key. Without it, or another device that has it, your
            messages are lost. You can find it in Privacy & security.
          </p>
        {/if}
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
      <Button variant="destructive" disabled={loading} onclick={() => onLogout(forgetKey)}>
        Log out
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
