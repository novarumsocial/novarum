<script lang="ts">
  import { ShieldAlert, ShieldCheck, Truck } from '@lucide/svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Separator } from '#lib/components/ui/separator/index.js';
  import { e2ee } from '#lib/e2ee.svelte.ts';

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
        Encryption
      </span>
      <Separator class="flex-1" />
    </div>
    {#if identity.trust === 'verified'}
      <p class="flex items-center gap-1.5 text-xs text-foreground/80">
        <ShieldCheck class="size-3.5 shrink-0 text-emerald-500" />
        You verified this identity.
      </p>
    {:else if identity.trust === 'changed'}
      <p class="flex items-start gap-1.5 text-xs text-foreground/80">
        <ShieldAlert class="mt-0.5 size-3.5 shrink-0 text-amber-500" />
        {name}'s identity changed. They may have reset it, or someone may be pretending to be them.
      </p>
    {/if}
    {#if identity.movedFrom}
      <p class="flex items-start gap-1.5 text-xs text-foreground/80">
        <Truck class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span class="min-w-0 wrap-anywhere">
          Moved here from {identity.movedFrom}, signed with the key you knew them by.
        </span>
      </p>
    {/if}
    {#if expanded}
      <p class="grid grid-cols-4 gap-1 border border-border p-2 text-center font-mono text-xs">
        {#each identity.safetyNumber.split(' ') as group, index (index)}<span>{group}</span>{/each}
      </p>
      <p class="text-xs text-muted-foreground">
        Compare this with what {name} sees on your profile, in person or on a call. If it matches, nobody
        is in between.
      </p>
      <div class="flex flex-wrap gap-2">
        <Button size="xs" onclick={() => accept(true)}>It matches</Button>
        {#if identity.trust !== 'unverified'}
          <Button variant="outline" size="xs" onclick={() => accept(false)}>
            {identity.trust === 'changed' ? 'Accept without checking' : 'Remove verification'}
          </Button>
        {/if}
      </div>
    {:else}
      <Button variant="outline" size="xs" onclick={() => (expanded = true)}>
        {identity.trust === 'verified' ? 'Show safety number' : 'Verify identity'}
      </Button>
    {/if}
  </div>
{/if}
