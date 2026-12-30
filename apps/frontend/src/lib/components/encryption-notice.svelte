<script lang="ts">
  import { KeyRound, ShieldAlert, Users } from '@lucide/svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { e2ee } from '#lib/e2ee.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { settingsDialog } from '#lib/settings.svelte.ts';

  let { channelId }: { channelId: string } = $props();

  const excluded = $derived(e2ee.excluded(channelId));
  const notice = $derived.by(() => {
    if (e2ee.error)
      return { icon: ShieldAlert, text: t('encryption.notice.error', { error: e2ee.error }) };
    if (e2ee.status === 'locked') {
      return {
        icon: ShieldAlert,
        text: t('encryption.notice.locked'),
        action: t('encryption.notice.enterKey'),
      };
    }
    if (!e2ee.recoveryKeySaved) {
      return {
        icon: KeyRound,
        text: t('encryption.notice.saveKey'),
        action: t('encryption.notice.showKey'),
      };
    }
    if (excluded.length) {
      const first = excluded.slice(0, 3).join(', ');
      const more = excluded.length - 3;
      const names = more > 0 ? t('encryption.notice.more', { names: first, more }) : first;
      return {
        icon: Users,
        text: t('encryption.notice.excluded', { names }),
      };
    }
    return null;
  });

  function openSettings() {
    settingsDialog.tab = 'security';
    settingsDialog.open = true;
  }
</script>

{#if notice}
  <div
    class="flex shrink-0 items-center gap-3 border-t border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground sm:px-4"
    role="status"
  >
    <notice.icon class="size-4 shrink-0" />
    <p class="min-w-0 flex-1 break-words">{notice.text}</p>
    {#if notice.action}
      <Button variant="outline" size="xs" onclick={openSettings}>{notice.action}</Button>
    {/if}
  </div>
{/if}
