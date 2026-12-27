<script lang="ts">
  import { chat } from '#lib/chat-state.svelte.ts';
  import { e2ee } from '#lib/e2ee.svelte.ts';
  import { getErrorMessage } from '#lib/session.svelte.ts';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Switch } from '#lib/components/ui/switch/index.js';
  import SettingsGroup from './settings-group.svelte';
  import SettingsMove from './settings-move.svelte';
  import SettingsRow from './settings-row.svelte';

  let shown = $state(false);
  let copied = $state(false);
  let entered = $state('');
  let confirmReset = $state(false);
  let error = $state('');

  async function copy() {
    await navigator.clipboard.writeText(e2ee.recoveryKey ?? '');
    copied = true;
  }

  function unlock() {
    error = e2ee.client.unlock(entered) ? '' : 'That is not the recovery key of this account.';
    if (error) return;
    entered = '';
    void chat.recoverRealtimeState();
  }

  async function reset() {
    if (!confirmReset) return void (confirmReset = true);
    confirmReset = false;
    try {
      await e2ee.client.reset();
      error = '';
      void chat.recoverRealtimeState();
    } catch (cause) {
      error = getErrorMessage(cause, 'Could not make a new identity.');
    }
  }
</script>

<SettingsGroup
  title="Encryption"
  description="Direct messages, calls and the servers with a lock are encrypted, so only the people in them can read or hear them. Calls with someone on a phone use weaker, 128-bit keys."
>
  {#if e2ee.status === 'locked'}
    <SettingsRow
      title="Recovery key"
      description="Your identity is on another device. Enter its recovery key to use it here."
      id="recovery-key"
      stacked
    >
      <form
        class="flex gap-2"
        onsubmit={(event) => {
          event.preventDefault();
          unlock();
        }}
      >
        <Input
          id="recovery-key"
          bind:value={entered}
          placeholder="XXXX-XXXX-XXXX-…"
          autocomplete="off"
          spellcheck="false"
          class="h-9 font-mono"
        />
        <Button type="submit" size="sm" class="h-9" disabled={!entered.trim()}>Unlock</Button>
      </form>
    </SettingsRow>
  {:else if e2ee.recoveryKey}
    <SettingsRow
      title="Recovery key"
      description="The only way to read your messages on another device, or to move to another homeserver if this one is gone. Anyone who has it can read them and write as you."
      stacked={shown}
    >
      {#if shown}
        <p class="border border-border bg-background p-3 font-mono text-sm select-all">
          {e2ee.recoveryKey}
        </p>
        <div class="mt-2 flex gap-2">
          <Button variant="outline" size="sm" onclick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
          <Button
            size="sm"
            onclick={() => {
              e2ee.client.confirmRecoveryKeySaved();
              shown = false;
            }}>I saved it</Button
          >
        </div>
      {:else}
        <Button variant="outline" size="sm" onclick={() => (shown = true)}>Show</Button>
      {/if}
    </SettingsRow>
  {/if}

  <SettingsRow
    title="Deniable messages"
    description="People still know a message is from you, but can't prove it to anyone else. Off, each message carries your signature."
    id="deniable"
  >
    <Switch
      id="deniable"
      checked={e2ee.deniable}
      disabled={e2ee.status !== 'ready'}
      onCheckedChange={(checked) => (e2ee.client.deniable = checked)}
    />
  </SettingsRow>

  <SettingsRow
    title="New identity"
    description="Lost your recovery key? Old messages stay unreadable, and people will be told your identity changed."
  >
    <Button
      variant={confirmReset ? 'destructive' : 'outline'}
      size="sm"
      disabled={e2ee.status === 'loading'}
      onclick={reset}>{confirmReset ? 'Lose old messages?' : 'Reset'}</Button
    >
  </SettingsRow>
</SettingsGroup>
{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
<SettingsMove />
