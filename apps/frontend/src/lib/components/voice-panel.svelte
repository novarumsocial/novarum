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
  import { cn } from '#lib/utils.ts';
  import * as Popover from '#lib/components/ui/popover/index.js';
  import * as Select from '#lib/components/ui/select/index.js';
  import * as Tooltip from '#lib/components/ui/tooltip/index.js';
  import Switch from './ui/switch/switch.svelte';
  import Label from './ui/label/label.svelte';
  import { noiseModelLabels, settings, type NoiseSuppressionModel } from '#lib/settings.svelte.ts';
  import { chat } from '#lib/chat-state.svelte.ts';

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
      : (tiers.find((t) => (latency ?? 0) < t.max) ?? tiers[0])
  );

  $effect(() => {
    const room = voice.connected ? voice.room : null;
    latency = null;
    if (!room) return;
    // Media-path RTT from the active ICE pair; the signal client's rtt runs over the
    // WebSocket and includes proxy/TLS/event-loop delay.
    const update = async () => {
      const pc = room.engine.pcManager;
      const stats = await (pc?.subscriber ?? pc?.publisher)?.getStats();
      stats?.forEach((s) => {
        if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null)
          latency = Math.round(s.currentRoundTripTime * 1000);
      });
    };
    update();
    const timer = setInterval(update, 2000);
    return () => clearInterval(timer);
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
  <div class="m-2 shrink-0 rounded-2xl bg-sidebar-accent p-2.5 {className}">
    <div class="flex items-center gap-2">
      <Tooltip.Root>
        <Tooltip.Trigger
          class="flex size-8 items-center justify-center rounded-lg text-xs font-bold transition-colors {tier.color}"
          aria-label="Voice debug"
          onclick={() => (debugOpen = true)}
        >
          <tier.icon class="size-4" />
        </Tooltip.Trigger>
        <Tooltip.Content side="top">
          {latency === null ? 'Voice debug' : `${latency} ms`}
        </Tooltip.Content>
      </Tooltip.Root>
      <div class="min-w-0 flex-1">
        <p
          class="truncate text-[13px] font-semibold {voice.connecting
            ? 'text-warning'
            : 'text-success'}"
        >
          {voice.connecting ? 'Connecting…' : 'Connected'}
        </p>
        <button
          type="button"
          class="m-0 block truncate border-0 bg-transparent p-0 text-left text-[11px] text-muted-foreground appearance-none hover:underline cursor-pointer"
          onclick={() => chat.selectChannel(voice.channelId!)}
        >
          {voiceChannelName ?? 'Voice channel'}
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
          aria-label="Voice processing settings"
          aria-pressed={voice.noiseCancellationEnabled}
          title="Voice processing settings"
        >
          <AudioWaveform class="size-4" />
        </Popover.Trigger>
        <Popover.Content side="top" align="end" class="w-80 gap-0 overflow-hidden p-0">
          <div class="flex items-start justify-between gap-4 px-3.5 py-3">
            <div>
              <Label for="noise-cancellation-switch" class="text-xs font-medium">
                Noise suppression
              </Label>
              <p class="mt-0.5 max-w-52 text-[11px] leading-relaxed text-muted-foreground">
                Removes steady background noise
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
              <Label for="noise-model-select" class="text-xs font-medium">Model</Label>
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
                <p class="text-xs font-medium text-popover-foreground">Microphone output</p>
                <p class="mt-0.5 text-[11px] text-muted-foreground">
                  Make sure it sounds how you like!
                </p>
              </div>
              {#if voice.audioLoopbackTesting}
                <span class="flex items-center gap-1.5 text-[10px] font-medium text-destructive">
                  Listening
                </span>
              {/if}
            </div>
            <div class="mt-2"><MicTest {voice} /></div>
          </div>
        </Popover.Content>
      </Popover.Root>

      <button
        class="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
        onclick={onLeaveVoice}
        aria-label="Leave call"
      >
        <PhoneOff class="size-4" />
      </button>
    </div>

    <div class="mt-2 grid grid-cols-2 gap-1.5">
      {@render mediaToggle(
        voice.selfCamera,
        voice.selfCamera ? 'Turn off camera' : 'Turn on camera',
        'Camera',
        { onclick: () => voice.setCamera(!voice.selfCamera) },
        true
      )}
      {#if canScreenShare}
        <GoLivePopover {voice} align="end">
          {#snippet children(props)}
            {@render mediaToggle(
              voice.selfScreenShare,
              voice.selfScreenShare ? 'Stop sharing your screen' : 'Share your screen',
              'Screen',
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
