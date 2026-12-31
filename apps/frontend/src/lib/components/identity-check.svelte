<script lang="ts">
  import { ShieldAlert, ShieldCheck, Truck } from '@lucide/svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Separator } from '#lib/components/ui/separator/index.js';
  import { e2ee } from '#lib/e2ee.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  // whether someone's encryption identity is really theirs, and the number to compare to find out
  let { username, homeserver, name }: { username: string; homeserver: string; name: string } =
    $props();

  let expanded = $state(false);
  let identity = $state<Awaited<ReturnType<typeof e2ee.client.lookup>>>(null);

  async function load() {
    identity = await e2ee.client.lookup({ username, homeserver }).catch(() => null);
  }

  $effect(() => {
    if (e2ee.status === 'ready') void load();
  });

  function accept(verified: boolean) {
    if (!identity) return;
    e2ee.client.accept(identity.handle, identity.fingerprint, verified);
    void load();
  }
</script>

{#if identity}
  <div class="mt-3 space-y-1.5">
    <div class="flex items-center gap-2">
      <span class="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
        {t('encryption.identity.title')}
      </span>
      <Separator class="flex-1" />
    </div>
    {#if identity.trust === 'verified'}
      <p class="flex items-center gap-1.5 text-xs text-foreground/80">
        <ShieldCheck class="size-3.5 shrink-0 text-emerald-500" />
        {t('encryption.identity.verified')}
      </p>
    {:else if identity.trust === 'changed'}
      <p class="flex items-start gap-1.5 text-xs text-foreground/80">
        <ShieldAlert class="mt-0.5 size-3.5 shrink-0 text-amber-500" />
        {t('encryption.identity.changed', { name })}
      </p>
    {/if}
    {#if identity.movedFrom}
      <p class="flex items-start gap-1.5 text-xs text-foreground/80">
        <Truck class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span class="min-w-0 wrap-anywhere">
          {t('encryption.identity.moved', { from: identity.movedFrom })}
        </span>
      </p>
    {/if}
    {#if expanded}
      <p class="grid grid-cols-4 gap-1 border border-border p-2 text-center font-mono text-xs">
        {#each identity.safetyNumber.split(' ') as group, index (index)}<span>{group}</span>{/each}
      </p>
      <p class="text-xs text-muted-foreground">
        {t('encryption.identity.compare', { name })}
      </p>
      <div class="flex flex-wrap gap-2">
        <Button size="xs" onclick={() => accept(true)}>{t('encryption.identity.matches')}</Button>
        {#if identity.trust !== 'unverified'}
          <Button variant="outline" size="xs" onclick={() => accept(false)}>
            {identity.trust === 'changed'
              ? t('encryption.identity.accept')
              : t('encryption.identity.unverify')}
          </Button>
        {/if}
      </div>
    {:else}
      <Button variant="outline" size="xs" onclick={() => (expanded = true)}>
        {identity.trust === 'verified'
          ? t('encryption.identity.show')
          : t('encryption.identity.verify')}
      </Button>
    {/if}
  </div>
{/if}
