<script lang="ts">
  import { t } from '#lib/i18n.svelte.ts';
  import type { Snippet } from 'svelte';
  import type { Voice } from '#lib/voice.svelte.ts';
  import * as ContextMenu from '#lib/components/ui/context-menu/index.js';
  import { Slider } from '#lib/components/ui/slider/index.js';

  let {
    voice,
    identity,
    name,
    class: className,
    children,
  }: {
    voice?: Voice | null;
    identity: string;
    name: string;
    class?: string;
    children: Snippet;
  } = $props();
</script>

{#if voice && voice.connected}
  <ContextMenu.Root>
    <ContextMenu.Trigger class={className}>
      {@render children()}
    </ContextMenu.Trigger>
    <ContextMenu.Content class="overflow-y-hidden">
      {#if identity === voice?.localIdentity}
        <ContextMenu.CheckboxItem
          closeOnSelect={false}
          checked={voice.selfMuted}
          onCheckedChange={(muted) => voice?.setMuted(muted)}
          >{t('voice.participant.mute')}</ContextMenu.CheckboxItem
        >
      {:else}
        <ContextMenu.CheckboxItem
          closeOnSelect={false}
          checked={voice?.participantMuted(identity) ?? false}
          onCheckedChange={(muted) => voice?.setParticipantMuted(identity, muted)}
          >{t('voice.participant.localMute')}</ContextMenu.CheckboxItem
        >
        <ContextMenu.Item closeOnSelect={false} class="w-48 flex-col items-start gap-2">
          <p class="flex w-full justify-between">
            <span>{t('voice.participant.volume')}</span>
            <span>{Math.round((voice?.participantVolume(identity) ?? 1) * 100)}%</span>
          </p>
          <Slider
            type="single"
            aria-label={t('voice.participant.volumeFor', { name })}
            min={0}
            max={300}
            step={1}
            value={(voice?.participantVolume(identity) ?? 1) * 100}
            onValueChange={(volume) => voice?.setParticipantVolume(identity, volume / 100)}
            onThumbDblClick={() => voice?.setParticipantVolume(identity, 1)}
          />
        </ContextMenu.Item>
        {#if voice.watchedStreams.has(identity)}
          <ContextMenu.Separator />
          <ContextMenu.Item onSelect={() => voice?.stopWatchingStream(identity)}>
            {t('voice.participant.stopWatching')}
          </ContextMenu.Item>
        {/if}
      {/if}
    </ContextMenu.Content>
  </ContextMenu.Root>
{:else}
  {@render children()}
{/if}
