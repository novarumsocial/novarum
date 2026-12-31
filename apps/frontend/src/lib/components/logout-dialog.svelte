<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { Switch } from '#lib/components/ui/switch/index.js';
  import { e2ee } from '#lib/e2ee.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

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
      <Dialog.Title>{t('settings.nav.logOutTitle')}</Dialog.Title>
      <Dialog.Description>{t('encryption.logout.description')}</Dialog.Description>
    </Dialog.Header>

    {#if e2ee.recoveryKey}
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-4">
          <Label for="forget-key">{t('encryption.logout.removeKey')}</Label>
          <Switch id="forget-key" bind:checked={forgetKey} />
        </div>
        <p class="text-xs text-muted-foreground">
          {t('encryption.logout.removeKeyInfo')}
        </p>
        {#if forgetKey && !e2ee.recoveryKeySaved}
          <p class="text-xs text-destructive" role="alert">
            {t('encryption.logout.notSaved')}
          </p>
        {/if}
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{t('common.cancel')}</Button>
      <Button variant="destructive" disabled={loading} onclick={() => onLogout(forgetKey)}>
        {t('settings.nav.logOut')}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
