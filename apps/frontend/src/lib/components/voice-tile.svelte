<script lang="ts">
  import { t } from '#lib/i18n.svelte.ts';
  import { MicOff, HeadphoneOff, MonitorUp } from '@lucide/svelte';
  import { cn } from '#lib/utils.ts';
  import { settings } from '#lib/settings.svelte.ts';
  import type { Voice, VoiceVideoTrack } from '#lib/voice.svelte.ts';
  import { fallbackAvatarBg, initialsFor, type VoiceTile } from '#lib/voice-layout.ts';
  import Avatar from './avatar.svelte';
  import ParticipantContextMenu from './participant-context-menu.svelte';
  import type { ZoomPan } from '#lib/zoom-pan.svelte.ts';

  let {
    tile,
    voice,
    width,
    height,
    compact = false,
    fitWithin,
    onSelect,
    ariaLabel,
    zoom,
  }: {
    tile: VoiceTile;
    voice: Voice;
    width?: number;
    height?: number;
    compact?: boolean;
    // Size the tile to its video's own aspect ratio inside this box, instead of stretching.
    fitWithin?: { width: number; height: number };
    // Passed for a clickable tile: grid/filmstrip tiles spotlight on click, the
    // spotlighted tile itself exits back to the grid. Left undefined where a tile
    // isn't clickable.
    onSelect?: () => void;
    ariaLabel?: string;
    // lets the viewer zoom and pan the video (the spotlighted stream)
    zoom?: ZoomPan;
  } = $props();

  const isSelf = $derived(tile.identity === voice.localIdentity);
  const isScreen = $derived(tile.kind === 'screen');
  const track = $derived(isScreen ? tile.state.screenTrack : tile.state.cameraTrack);
  const ringColor = $derived(tile.member?.speakingRingColor ?? '#00d492');
  const zoomable = $derived(!!zoom && !!track);

  // while zoomed, or right after a drag, a click pans instead of leaving the spotlight
  function select() {
    if (zoomable && (zoom!.zoomed || zoom!.moved)) return;
    onSelect?.();
  }

  let videoAspect = $state(16 / 9);
  const box = $derived.by(() => {
    if (!fitWithin) return { width, height };
    const aspect = track ? videoAspect : 16 / 9;
    const fitted = Math.min(fitWithin.width, fitWithin.height * aspect);
    return { width: Math.floor(fitted), height: Math.floor(fitted / aspect) };
  });

  function readAspect(event: Event & { currentTarget: HTMLVideoElement }) {
    const { videoWidth, videoHeight } = event.currentTarget;
    if (videoWidth && videoHeight) videoAspect = videoWidth / videoHeight;
  }

  function attachVideo(node: HTMLVideoElement, current: VoiceVideoTrack) {
    current.attach(node);

    return {
      update(next: VoiceVideoTrack) {
        if (next === current) return;
        current.detach(node);
        current = next;
        current.attach(node);
      },
      destroy() {
        current.detach(node);
      },
    };
  }
</script>

<!-- `contents` removes the trigger box so the tile below is laid out by the stage directly -->
<ParticipantContextMenu {voice} identity={tile.identity} name={tile.name} class="contents">
  <svelte:element
    this={onSelect ? 'button' : 'div'}
    type={onSelect ? 'button' : undefined}
    role={onSelect ? 'button' : undefined}
    class={cn(
      'group/tile relative block overflow-hidden rounded-none border border-border bg-muted p-0 text-left',
      isScreen && 'bg-black',
      onSelect &&
        'cursor-pointer transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2',
      box.width === undefined && 'size-full',
      zoomable && 'touch-none select-none',
      zoomable && zoom!.zoomed && 'cursor-grab active:cursor-grabbing hover:brightness-100'
    )}
    style:width={box.width === undefined ? undefined : `${box.width}px`}
    style:height={box.height === undefined ? undefined : `${box.height}px`}
    onclick={select}
    ondblclick={() => zoomable && zoom!.reset()}
    {@attach zoomable && zoom!.attach}
    aria-label={onSelect
      ? (ariaLabel ?? t('voice.tile.spotlight', { name: tile.name }))
      : undefined}
  >
    {#if track}
      <!-- object-contain, not cover: never crop someone's camera to fit the tile shape -->
      <video
        class="size-full origin-top-left object-contain"
        style:transform={zoomable ? zoom!.transform : undefined}
        draggable="false"
        autoplay
        playsinline
        muted={isSelf}
        use:attachVideo={track}
        onloadedmetadata={readAspect}
        onresize={readAspect}
      ></video>
    {:else if isScreen && !isSelf}
      <div class="flex size-full flex-col items-center justify-center gap-2 text-white">
        <MonitorUp class={compact ? 'size-5' : 'size-8'} />
        {#if !compact}
          <span class="bg-white/10 px-3 py-1.5 text-sm font-medium group-hover/tile:bg-white/20">
            {t('voice.tile.watchStream')}
          </span>
        {/if}
      </div>
    {:else}
      <div
        class={cn(
          'flex size-full items-center justify-center',
          !tile.member?.avatarColor && fallbackAvatarBg(tile.identity)
        )}
        style:background-color={tile.member?.avatarColor}
      >
        <Avatar
          src={tile.member?.avatarUrl}
          name={tile.name}
          fallback={initialsFor(tile.name)}
          bgColor={tile.member?.avatarColor}
          class={cn(
            'rounded-full border-2 border-white/30 bg-black/20 text-white shadow-2xl ring-4 ring-black/10',
            compact ? 'size-10 text-sm' : 'size-16 text-xl sm:size-24 sm:text-2xl'
          )}
        />
      </div>
    {/if}

    <!-- speaking ring, drawn inside so it never changes the tile's box -->
    {#if tile.state.speaking && !isScreen}
      <div
        class="pointer-events-none absolute inset-0 rounded-none"
        style:box-shadow="inset 0 0 0 2px {ringColor}"
      ></div>
    {/if}

    <div
      class={cn(
        'absolute bottom-0 left-0 flex max-w-full items-center gap-1.5 bg-black/65 px-2 py-1 font-medium text-white backdrop-blur',
        compact ? 'text-[11px]' : 'text-xs sm:text-sm'
      )}
    >
      {#if isScreen}
        <MonitorUp class="size-3.5 shrink-0" />
      {/if}
      <span class="truncate">{tile.name}</span>
      {#if isSelf}
        <span class="shrink-0 text-white/70">{t('voice.tile.you')}</span>
      {/if}
    </div>

    {#if !isScreen && (tile.state.selfMuted || tile.state.selfDeafened)}
      <div
        class={cn(
          'absolute bottom-1.5 right-1.5 flex items-center justify-center bg-rose-600 text-white',
          compact ? 'size-5' : 'size-7'
        )}
        class:rounded-full={settings.value.circleIcons}
      >
        {#if tile.state.selfDeafened}
          <HeadphoneOff class={compact ? 'size-3' : 'size-4'} />
        {:else}
          <MicOff class={compact ? 'size-3' : 'size-4'} />
        {/if}
      </div>
    {/if}
  </svelte:element>
</ParticipantContextMenu>
