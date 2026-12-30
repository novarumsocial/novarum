<script lang="ts">
  import { chat } from '#lib/chat-state.svelte.ts';
  import { e2ee } from '#lib/e2ee.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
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
    error = e2ee.client.unlock(entered) ? '' : t('encryption.settings.wrongKey');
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
      error = getErrorMessage(cause, t('encryption.settings.resetFailed'));
    }
  }
</script>

<SettingsGroup
  title={t('encryption.settings.title')}
  description={t('encryption.settings.description')}
>
  {#if e2ee.status === 'locked'}
    <SettingsRow
      title={t('encryption.settings.recoveryKey')}
      description={t('encryption.settings.locked')}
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
        <Button type="submit" size="sm" class="h-9" disabled={!entered.trim()}
          >{t('encryption.settings.unlock')}</Button
        >
      </form>
    </SettingsRow>
  {:else if e2ee.recoveryKey}
    <SettingsRow
      title={t('encryption.settings.recoveryKey')}
      description={t('encryption.settings.recoveryKeyInfo')}
      stacked={shown}
    >
      {#if shown}
        <p class="border border-border bg-background p-3 font-mono text-sm select-all">
          {e2ee.recoveryKey}
        </p>
        <div class="mt-2 flex gap-2">
          <Button variant="outline" size="sm" onclick={copy}
            >{copied ? t('common.copied') : t('common.copy')}</Button
          >
          <Button
            size="sm"
            onclick={() => {
              e2ee.client.confirmRecoveryKeySaved();
              shown = false;
            }}>{t('encryption.settings.saved')}</Button
          >
        </div>
      {:else}
        <Button variant="outline" size="sm" onclick={() => (shown = true)}
          >{t('encryption.settings.show')}</Button
        >
      {/if}
    </SettingsRow>
  {/if}

  <SettingsRow
    title={t('encryption.settings.deniable')}
    description={t('encryption.settings.deniableInfo')}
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
    title={t('encryption.settings.newIdentity')}
    description={t('encryption.settings.newIdentityInfo')}
  >
    <Button
      variant={confirmReset ? 'destructive' : 'outline'}
      size="sm"
      disabled={e2ee.status === 'loading'}
      onclick={reset}
      >{confirmReset
        ? t('encryption.settings.resetConfirm')
        : t('encryption.settings.reset')}</Button
    >
  </SettingsRow>
</SettingsGroup>
{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
<SettingsMove />
