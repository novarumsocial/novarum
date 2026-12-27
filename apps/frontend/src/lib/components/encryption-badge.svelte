<script lang="ts">
  import { Lock, LockOpen, ShieldAlert, ShieldCheck } from '@lucide/svelte';
  import type { Encryption } from 'anchor/e2ee-client';
  import * as Tooltip from '#lib/components/ui/tooltip/index.js';
  import { cn } from '#lib/utils.ts';

  let { encryption, class: className }: { encryption: Encryption; class?: string } = $props();

  const badge = $derived.by(() => {
    if (encryption.state === 'none') {
      if (!encryption.missing) return null;
      return { icon: LockOpen, label: 'Not encrypted: the server can read this' };
    }
    if (encryption.state === 'failed') {
      return { icon: ShieldAlert, label: encryption.reason, warn: true };
    }
    if (encryption.trust === 'changed') {
      return {
        icon: ShieldAlert,
        label: 'Encrypted, but their identity changed. Open their profile to check it.',
        warn: true,
      };
    }
    if (encryption.wrongTime) {
      return {
        icon: ShieldAlert,
        label:
          'Encrypted, but the server says it was sent at another time. This is the time its author signed.',
        warn: true,
      };
    }
    const proof = encryption.deniable ? 'Encrypted, deniable' : 'Encrypted and signed';
    return encryption.trust === 'verified'
      ? { icon: ShieldCheck, label: `${proof} by a verified identity` }
      : { icon: Lock, label: proof };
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
