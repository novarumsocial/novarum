<script lang="ts">
  import { describeMove, type MoveResult } from 'anchor/e2ee-client';
  import { chat } from '#lib/chat-state.svelte.ts';
  import { e2ee } from '#lib/e2ee.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import { friends } from '#lib/friends.svelte.ts';
  import { getErrorMessage } from '#lib/session.svelte.ts';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import SettingsGroup from './settings-group.svelte';
  import SettingsRow from './settings-row.svelte';

  let open = $state(false);
  let handle = $state('');
  let recoveryKey = $state('');
  let homeservers = $state('');
  let moving = $state(false);
  let error = $state('');
  let results = $state<MoveResult[]>([]);

  async function run(move: (homeservers: string[]) => Promise<MoveResult[]>) {
    moving = true;
    error = '';
    results = [];
    try {
      results = await move(homeservers.split(/[\s,]+/));
      open = false;
      handle = recoveryKey = homeservers = '';
      void chat.recoverRealtimeState();
      void friends.load();
    } catch (cause) {
      error = getErrorMessage(cause, t('encryption.move.failed'));
    } finally {
      moving = false;
    }
  }
</script>

{#snippet homeserversField(id: string, label: string)}
  <div class="grid gap-1.5">
    <Label for={id} class="text-xs">{label}</Label>
    <Input
      {id}
      bind:value={homeservers}
      placeholder={t('encryption.move.homeserversPlaceholder')}
      autocomplete="off"
      autocapitalize="none"
      spellcheck="false"
      class="h-9"
    />
  </div>
{/snippet}

<SettingsGroup title={t('encryption.move.title')} description={t('encryption.move.description')}>
  {#each e2ee.movedFrom as from (from)}
    <SettingsRow
      title={t('encryption.move.from', { from })}
      description={t('encryption.move.missing')}
      stacked
    >
      {#if !open}
        <form
          class="flex items-end gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            void run((homeservers) => e2ee.client.sendPort(from, homeservers));
          }}
        >
          <div class="min-w-0 flex-1">
            {@render homeserversField(`more-${from}`, t('encryption.move.homeservers'))}
          </div>
          <Button type="submit" size="sm" class="h-9" disabled={moving || !homeservers.trim()}>
            {moving ? t('encryption.move.asking') : t('encryption.move.ask')}
          </Button>
        </form>
      {/if}
    </SettingsRow>
  {/each}

  <SettingsRow
    title={t('encryption.move.here')}
    description={open ? t('encryption.move.hereOpenInfo') : t('encryption.move.hereInfo')}
    stacked={open}
  >
    {#if open}
      <form
        class="grid gap-3"
        onsubmit={(event) => {
          event.preventDefault();
          void run((homeservers) => e2ee.client.port(handle, recoveryKey, homeservers));
        }}
      >
        <div class="grid gap-1.5">
          <Label for="move-handle" class="text-xs">{t('encryption.move.handle')}</Label>
          <Input
            id="move-handle"
            bind:value={handle}
            placeholder={t('encryption.move.handlePlaceholder')}
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            class="h-9"
          />
        </div>
        <div class="grid gap-1.5">
          <Label for="move-key" class="text-xs">{t('encryption.move.recoveryKey')}</Label>
          <Input
            id="move-key"
            bind:value={recoveryKey}
            placeholder="XXXX-XXXX-XXXX-…"
            autocomplete="off"
            spellcheck="false"
            class="h-9 font-mono"
          />
        </div>
        {@render homeserversField('move-homeservers', t('encryption.move.friendHomeservers'))}
        <p class="text-xs text-muted-foreground">
          {t('encryption.move.keyInfo')}
        </p>
        <div class="flex gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={moving || !handle.trim() || !recoveryKey.trim() || e2ee.status === 'loading'}
          >
            {moving ? t('encryption.move.moving') : t('encryption.move.move')}
          </Button>
          <Button variant="outline" size="sm" disabled={moving} onclick={() => (open = false)}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    {:else}
      <Button variant="outline" size="sm" onclick={() => (open = true)}
        >{t('encryption.move.move')}</Button
      >
    {/if}
  </SettingsRow>
</SettingsGroup>
{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
{#if results.length}
  <ul class="grid gap-1 text-xs" role="status">
    {#each results as result (result.homeserver)}
      <li class="text-muted-foreground">
        <span class="font-medium text-foreground">{result.homeserver}</span>
        {describeMove(result, t)}
      </li>
    {/each}
  </ul>
{/if}
