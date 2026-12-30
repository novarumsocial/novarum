<script lang="ts">
  import {
    AudioWaveform,
    MonitorUp,
    Video,
    VideoOff,
    PhoneOff,
    Signal,
    SignalHigh,
    SignalLow,
    SignalMedium,
    SignalZero,
  } from '@lucide/svelte';
  import MicTest from './mic-test.svelte';
  import VoiceDebugDialog from './voice-debug-dialog.svelte';
  import GoLivePopover from './go-live-popover.svelte';
  import type { Voice } from '#lib/voice.svelte.ts';
  import { connectionStats, type Pings } from '#lib/voice-debug.ts';
  import { cn } from '#lib/utils.ts';
  import * as Popover from '#lib/components/ui/popover/index.js';
  import * as Select from '#lib/components/ui/select/index.js';
  import * as Tooltip from '#lib/components/ui/tooltip/index.js';
  import Switch from './ui/switch/switch.svelte';
  import Label from './ui/label/label.svelte';
  import { noiseModelLabels, settings, type NoiseSuppressionModel } from '#lib/settings.svelte.ts';
  import { chat } from '#lib/chat-state.svelte.ts';
  import { t } from '#lib/i18n.svelte.ts';

  let {
    voice,
    voiceChannelName,
    onLeaveVoice,
    class: className = '',
  }: {
    voice: Voice;
    voiceChannelName: string | null;
    onLeaveVoice: () => void;
    class?: string;
  } = $props();
  const canScreenShare = !!navigator.mediaDevices?.getDisplayMedia;
  let latency = $state<number | null>(null);
  let debugOpen = $state(false);

  const tiers = [
    { max: 60, icon: Signal, color: 'bg-success/10 text-success' },
    { max: 120, icon: SignalHigh, color: 'bg-lime-500/10 text-lime-400' },
    { max: 200, icon: SignalMedium, color: 'bg-warning/10 text-warning' },
    { max: Infinity, icon: SignalLow, color: 'bg-destructive/10 text-destructive' },
  ];
  const tier = $derived(
    voice.connecting
      ? { icon: SignalZero, color: 'bg-warning/10 text-warning' }
      : (tiers.find((item) => (latency ?? 0) < item.max) ?? tiers[0])
  );

  $effect(() => {
    const room = voice.connected ? voice.room : null;
    latency = null;
    if (!room) return;
    // Media-path RTT from the active ICE pair; the signal client's rtt runs over the
    // WebSocket and includes proxy/TLS/event-loop delay.
    const pings = [{ samples: [] }, { samples: [] }] satisfies Pings[];
    let stopped = false;
    const update = async () => {
      const pc = room.engine.pcManager;
      const [publisher, subscriber] = await Promise.all([
        pc?.publisher.getStats(),
        pc?.subscriber?.getStats(),
      ]);
      if (stopped) return;
      const roundTrip =
        (publisher && connectionStats(publisher, pings[0]!)?.roundTripMs) ??
        (subscriber && connectionStats(subscriber, pings[1]!)?.roundTripMs);
      if (roundTrip !== undefined) latency = Math.round(roundTrip);
    };
    void update();
    const timer = setInterval(update, 2000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  });
</script>

{#snippet mediaToggle(
  on: boolean,
  label: string,
  text: string,
  props: Record<string, unknown>,
  camera: boolean
)}
  <button
    {...props}
    type="button"
    class={cn(
      'flex h-8 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
      on
        ? 'bg-primary text-primary-foreground hover:bg-primary/85'
        : 'bg-foreground/8 text-sidebar-foreground/80 hover:bg-foreground/12 hover:text-sidebar-foreground'
    )}
    disabled={!voice.connected}
    aria-label={label}
    aria-pressed={on}
    title={label}
  >
    {#if camera}
      {#if on}<Video class="size-4" />{:else}<VideoOff class="size-4" />{/if}
    {:else}
      <MonitorUp class="size-4" />
    {/if}
    {text}
  </button>
{/snippet}

{#if voice.connected || voice.connecting}
  <div class="shrink-0 rounded-[8px] border border-border bg-sidebar p-2.5 shadow-sm {className}">
    <div class="flex items-center gap-2">
      <Tooltip.Root>
        <Tooltip.Trigger
          class="flex size-8 items-center justify-center rounded-lg text-xs font-bold transition-colors {tier.color}"
          aria-label={t('userArea.voiceDebug')}
          onclick={() => (debugOpen = true)}
        >
          <tier.icon class="size-4" />
        </Tooltip.Trigger>
        <Tooltip.Content side="top">
          {latency === null ? t('userArea.voiceDebug') : t('userArea.latency', { ms: latency })}
        </Tooltip.Content>
      </Tooltip.Root>
      <div class="min-w-0 flex-1">
        <p
          class="truncate text-[13px] font-semibold {voice.connecting
            ? 'text-warning'
            : 'text-success'}"
        >
          {t(voice.connecting ? 'userArea.voiceConnecting' : 'userArea.voiceConnected')}
        </p>
        <button
          type="button"
          class="m-0 block truncate border-0 bg-transparent p-0 text-left text-[11px] text-muted-foreground appearance-none hover:underline cursor-pointer"
          onclick={() => chat.selectChannel(voice.channelId!)}
        >
          {voiceChannelName ?? t('userArea.voiceChannel')}
        </button>
      </div>
      <Popover.Root
        onOpenChange={(open) => {
          if (!open) void voice.setAudioLoopbackTesting(false);
        }}
      >
        <Popover.Trigger
          class={cn(
            'flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-foreground/8',
            voice.noiseCancellationEnabled
              ? 'text-link hover:text-link/80'
              : 'text-muted-foreground hover:text-sidebar-foreground'
          )}
          aria-label={t('userArea.voiceProcessing')}
          aria-pressed={voice.noiseCancellationEnabled}
          title={t('userArea.voiceProcessing')}
        >
          <AudioWaveform class="size-4" />
        </Popover.Trigger>
        <Popover.Content side="top" align="end" class="w-80 gap-0 overflow-hidden p-0">
          <div class="flex items-start justify-between gap-4 px-3.5 py-3">
            <div>
              <Label for="noise-cancellation-switch" class="text-xs font-medium"
                >{t('userArea.noiseSuppression')}</Label
              >
              <p class="mt-0.5 max-w-52 text-[11px] leading-relaxed text-muted-foreground">
                {t('userArea.noiseSuppressionHint')}
              </p>
            </div>
            <Switch
              id="noise-cancellation-switch"
              class="mt-0.5"
              checked={voice.noiseCancellationEnabled}
              disabled={voice.audioLoopbackTesting}
              onCheckedChange={(e) => voice.setNoiseCancellation(e)}
            />
          </div>

          {#if voice.noiseCancellationEnabled}
            <div class="flex items-center justify-between gap-4 px-3.5 pb-3">
              <Label for="noise-model-select" class="text-xs font-medium"
                >{t('userArea.model')}</Label
              >
              <Select.Root
                type="single"
                value={settings.value.noiseSuppressionModel}
                onValueChange={(model) =>
                  voice.setNoiseSuppressionModel(model as NoiseSuppressionModel)}
              >
                <Select.Trigger
                  id="noise-model-select"
                  size="sm"
                  class="w-36"
                  disabled={voice.audioLoopbackTesting}
                >
                  {noiseModelLabels[settings.value.noiseSuppressionModel]}
                </Select.Trigger>
                <Select.Content>
                  {#each Object.entries(noiseModelLabels) as [value, label]}
                    <Select.Item {value}>{label}</Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>
          {/if}

          <div class="border-t border-border bg-muted/20 px-3.5 py-3">
            <div class="flex items-center justify-between gap-3">
              <div>
                <p class="text-xs font-medium text-popover-foreground">
                  {t('userArea.microphoneOutput')}
                </p>
                <p class="mt-0.5 text-[11px] text-muted-foreground">
                  {t('userArea.microphoneOutputHint')}
                </p>
              </div>
              {#if voice.audioLoopbackTesting}
                <span class="flex items-center gap-1.5 text-[10px] font-medium text-destructive"
                  >{t('userArea.listening')}</span
                >
              {/if}
            </div>
            <div class="mt-2"><MicTest {voice} /></div>
          </div>
        </Popover.Content>
      </Popover.Root>

      <button
        class="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
        onclick={onLeaveVoice}
        aria-label={t('voice.controls.leaveCall')}
      >
        <PhoneOff class="size-4" />
      </button>
    </div>

    <div class="mt-2 grid grid-cols-2 gap-1.5">
      {@render mediaToggle(
        voice.selfCamera,
        t(voice.selfCamera ? 'userArea.turnOffCamera' : 'userArea.turnOnCamera'),
        t('userArea.camera'),
        { onclick: () => voice.setCamera(!voice.selfCamera) },
        true
      )}
      {#if canScreenShare}
        <GoLivePopover {voice} align="end">
          {#snippet children(props)}
            {@render mediaToggle(
              voice.selfScreenShare,
              t(
                voice.selfScreenShare
                  ? 'userArea.stopSharingYourScreen'
                  : 'userArea.shareYourScreen'
              ),
              t('userArea.screen'),
              props,
              false
            )}
          {/snippet}
        </GoLivePopover>
      {/if}
    </div>
  </div>
{/if}

<VoiceDebugDialog bind:open={debugOpen} {voice} />
