<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { Textarea } from '#lib/components/ui/textarea/index.js';
  import { moderation } from '#lib/moderation.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let reason = $state('');

  const pending = $derived(moderation.pending);
  const who = $derived(
    pending && pending.kind !== 'leave' ? pending.member.displayName || pending.member.username : ''
  );
  const copy = $derived.by(() => {
    if (!pending) return { title: '', description: '', action: '' };
    if (pending.kind === 'leave') {
      return {
        title: t('moderation.leave.title', { name: pending.server.name }),
        description: t('moderation.leave.description'),
        action: t('guild.sidebar.leaveServer'),
      };
    }
    if (pending.kind === 'kick') {
      return {
        title: t('moderation.kick.title', { name: who }),
        description: t('moderation.kick.description', { name: who, server: pending.server.name }),
        action: t('guild.settings.kick'),
      };
    }
    return {
      title: t('moderation.ban.title', { name: who }),
      description: t('moderation.ban.description', { name: who, server: pending.server.name }),
      action: t('guild.settings.ban'),
    };
  });

  function onOpenChange(open: boolean) {
    if (open) return;
    moderation.pending = null;
    reason = '';
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    await moderation.confirm(reason.trim());
    if (!moderation.pending) reason = '';
  }
</script>

<Dialog.Root open={!!pending} {onOpenChange}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>{copy.title}</Dialog.Title>
      <Dialog.Description>{copy.description}</Dialog.Description>
    </Dialog.Header>

    <form class="space-y-4" onsubmit={submit}>
      {#if pending?.kind === 'ban'}
        <div class="grid gap-1.5">
          <Label for="ban-reason"
            >{t('moderation.reason')}
            <span class="text-muted-foreground">{t('moderation.optional')}</span></Label
          >
          <Textarea
            id="ban-reason"
            bind:value={reason}
            maxlength={512}
            placeholder={t('moderation.reasonPlaceholder')}
            class="min-h-20 resize-none"
          />
        </div>
      {/if}

      {#if moderation.error}
        <p class="text-xs text-destructive" role="alert">{moderation.error}</p>
      {/if}

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={() => onOpenChange(false)}
          >{t('common.cancel')}</Button
        >
        <Button type="submit" variant="destructive" disabled={moderation.busy}>
          {copy.action}
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
