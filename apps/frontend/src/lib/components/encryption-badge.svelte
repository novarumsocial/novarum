<script lang="ts">
  import { Lock, LockOpen, ShieldAlert, ShieldCheck } from '@lucide/svelte';
  import type { Encryption } from 'anchor/e2ee-client';
  import * as Tooltip from '#lib/components/ui/tooltip/index.js';
  import { cn } from '#lib/utils.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let { encryption, class: className }: { encryption: Encryption; class?: string } = $props();

  const badge = $derived.by(() => {
    if (encryption.state === 'none') {
      if (!encryption.missing) return null;
      return { icon: LockOpen, label: t('encryption.badge.missing') };
    }
    if (encryption.state === 'failed') {
      return { icon: ShieldAlert, label: encryption.reason, warn: true };
    }
    if (encryption.trust === 'changed') {
      return {
        icon: ShieldAlert,
        label: t('encryption.badge.changed'),
        warn: true,
      };
    }
    if (encryption.wrongTime) {
      return {
        icon: ShieldAlert,
        label: t('encryption.badge.wrongTime'),
        warn: true,
      };
    }
    const proof = encryption.deniable ? 'deniable' : 'signed';
    return encryption.trust === 'verified'
      ? { icon: ShieldCheck, label: t(`encryption.badge.${proof}Verified`) }
      : { icon: Lock, label: t(`encryption.badge.${proof}`) };
  });
</script>

{#if badge}
  <Tooltip.Root>
    <Tooltip.Trigger
      aria-label={badge.label}
      class={cn('text-muted-foreground/50', badge.warn && 'text-amber-500', className)}
    >
      <badge.icon class="size-3" />
    </Tooltip.Trigger>
    <Tooltip.Content>{badge.label}</Tooltip.Content>
  </Tooltip.Root>
{/if}
