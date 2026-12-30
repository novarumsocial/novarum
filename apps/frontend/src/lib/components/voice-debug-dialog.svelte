<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Track } from 'livekit-client';
  import {
    AudioLines,
    Check,
    MicOff,
    Mic,
    MonitorUp,
    Signal,
    SignalLow,
    SignalMedium,
    SignalZero,
    Video,
    Volume2,
  } from '@lucide/svelte';
  import { cn } from '#lib/utils.ts';
  import { t } from '#lib/i18n.svelte.ts';
  import type { Voice } from '#lib/voice.svelte.ts';
  import {
    combineLayers,
    connectionStats,
    formatBitrate,
    sortLayers,
    streamStats,
    type ConnectionStats,
    type Counters,
    type Pings,
    type StreamStats,
  } from '#lib/voice-debug.ts';

  let { voice, open = $bindable(false) }: { voice: Voice; open?: boolean } = $props();

  type TrackRow = {
    source: Track.Source;
    muted: boolean;
    subscribed: boolean;
    /** the track as a whole, with its simulcast layers added up */
    total?: StreamStats;
    streams: StreamStats[];
  };
  type ParticipantRow = {
    identity: string;
    name: string;
    local: boolean;
    quality: string;
    tracks: TrackRow[];
  };

  const sourceOrder = [
    Track.Source.Microphone,
    Track.Source.ScreenShareAudio,
    Track.Source.Camera,
    Track.Source.ScreenShare,
  ];
  const sourceKeys: Partial<Record<Track.Source, string>> = {
    [Track.Source.Microphone]: 'microphone',
    [Track.Source.ScreenShareAudio]: 'streamAudio',
    [Track.Source.Camera]: 'camera',
    [Track.Source.ScreenShare]: 'stream',
  };
  const sourceLabel = (source: Track.Source) =>
    sourceKeys[source] ? t(`settings.voiceDebug.source.${sourceKeys[source]}`) : source;
  const sourceIcons: Partial<Record<Track.Source, typeof Mic>> = {
    [Track.Source.Microphone]: Mic,
    [Track.Source.ScreenShareAudio]: Volume2,
    [Track.Source.Camera]: Video,
    [Track.Source.ScreenShare]: MonitorUp,
  };
  const qualities: Record<string, { icon: typeof Mic; color: string }> = {
    excellent: { icon: Signal, color: 'bg-success/15 text-success' },
    good: { icon: SignalMedium, color: 'bg-success/15 text-success' },
    poor: { icon: SignalLow, color: 'bg-warning/15 text-warning' },
    lost: { icon: SignalZero, color: 'bg-destructive/15 text-destructive' },
  };

  let sending = $state<ConnectionStats>();
  let receiving = $state<ConnectionStats>();
  let participants = $state<ParticipantRow[]>([]);
  // simulcast layers whose own stats are open
  let shownLayers = $state<Record<string, boolean>>({});
  // the last minute of each track's and layer's bitrate, for its sparkline
  let history = $state<Record<string, number[]>>({});

  $effect(() => {
    const room = open ? voice.room : null;
    if (!room) return;
    const counters: Counters = new Map();
    const publisherPings: Pings = { samples: [] };
    const subscriberPings: Pings = { samples: [] };
    let stopped = false;

    const poll = async () => {
      const transports = room.engine.pcManager;
      const [publisher, subscriber] = await Promise.all([
        transports?.publisher.getStats(),
        transports?.subscriber?.getStats(),
      ]);
      const rows = await Promise.all(
        [room.localParticipant, ...room.remoteParticipants.values()].map(async (participant) => ({
          identity: participant.identity,
          name: participant.name || participant.identity,
          local: participant.isLocal,
          quality: participant.connectionQuality,
          tracks: await Promise.all(
            [...participant.trackPublications.values()]
              .sort((a, b) => sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source))
              .map(async (publication) => {
                const report = await publication.track?.getRTCStatsReport();
                const streams = report ? sortLayers(streamStats(report, counters)) : [];
                return {
                  source: publication.source,
                  muted: publication.isMuted,
                  subscribed: !!publication.track,
                  total: combineLayers(streams),
                  streams,
                };
              })
          ),
        }))
      );
      if (stopped) return;

      sending = publisher && connectionStats(publisher, publisherPings);
      receiving = subscriber && connectionStats(subscriber, subscriberPings);
      participants = rows;
      const next: Record<string, number[]> = {};
      const record = (key: string, bitrate = 0) =>
        (next[key] = [...(history[key] ?? []), bitrate].slice(-60));
      for (const participant of rows)
        for (const track of participant.tracks) {
          if (track.total) record(`${participant.identity}:${track.source}`, track.total.bitrate);
          if (track.streams.length > 1)
            for (const stream of track.streams)
              record(`${participant.identity}:${stream.id}`, stream.bitrate);
        }
      history = next;
    };

    void poll();
    const timer = setInterval(poll, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
      history = {};
    };
  });

  const ms = (value?: number) => (value === undefined ? undefined : `${Math.round(value)} ms`);
  const percent = (value?: number) => (value === undefined ? undefined : `${value.toFixed(1)}%`);
  const count = (value?: number) => (value === undefined ? undefined : String(value));

  // without video there's nothing to probe the upload with, and the browser's estimate just climbs
  // to its 1 Gbps limit
  const sendingVideo = $derived(
    participants.some(
      (participant) =>
        participant.local &&
        participant.tracks.some(
          ({ muted, total }) => !muted && total?.kind === 'video' && !!total.bitrate
        )
    )
  );

  const connectionFields = $derived<[string, string | undefined][]>([
    [t('settings.voiceDebug.field.roundTrip'), ms(sending?.roundTripMs ?? receiving?.roundTripMs)],
    [
      t('settings.voiceDebug.field.uploadEstimate'),
      sendingVideo ? formatBitrate(sending?.outgoingBitrate) : undefined,
    ],
    [t('settings.voiceDebug.field.route'), sending?.route ?? receiving?.route],
    [
      t('settings.voiceDebug.field.mediaServer'),
      sending?.remoteAddress ?? receiving?.remoteAddress,
    ],
    [t('settings.voiceDebug.field.region'), voice.room?.serverInfo?.region],
    [t('settings.voiceDebug.field.serverVersion'), voice.room?.serverInfo?.version],
  ]);

  function fields(stream: StreamStats): [string, string | undefined][] {
    const video = stream.kind === 'video';
    const send = stream.direction === 'send';
    return [
      [t('settings.voiceDebug.field.codec'), stream.codec],
      [
        send ? t('settings.voiceDebug.field.encoder') : t('settings.voiceDebug.field.decoder'),
        video ? stream.coder : undefined,
      ],
      [
        t('settings.voiceDebug.field.target'),
        send && video ? formatBitrate(stream.targetBitrate) : undefined,
      ],
      [t('settings.voiceDebug.field.resolution'), stream.resolution],
      ['FPS', stream.frameRate === undefined ? undefined : String(Math.round(stream.frameRate))],
      [
        t('settings.voiceDebug.field.limitedBy'),
        send && stream.qualityLimitation !== 'none' ? stream.qualityLimitation : undefined,
      ],
      [
        t('settings.voiceDebug.field.packetsPerSecond'),
        stream.packetRate === undefined ? undefined : String(Math.round(stream.packetRate)),
      ],
      [
        t('settings.voiceDebug.field.packetsLost'),
        stream.packetsLost === undefined
          ? undefined
          : `${stream.packetsLost} (${percent(stream.packetLoss ?? 0)})`,
      ],
      [t('settings.voiceDebug.field.jitter'), ms(stream.jitterMs)],
      [t('settings.voiceDebug.field.roundTrip'), ms(stream.roundTripMs)],
      [t('settings.voiceDebug.field.jitterBuffer'), ms(stream.jitterBufferMs)],
      [t('settings.voiceDebug.field.concealed'), percent(stream.concealed)],
      [
        t('settings.voiceDebug.field.level'),
        stream.audioLevel === undefined ? undefined : `${Math.round(stream.audioLevel * 100)}%`,
      ],
      [t('settings.voiceDebug.field.droppedFrames'), count(stream.framesDropped)],
      [t('settings.voiceDebug.field.freezes'), count(stream.freezes)],
      [
        'NACK / PLI',
        stream.nacks === undefined ? undefined : `${stream.nacks} / ${stream.plis ?? 0}`,
      ],
    ];
  }

  // the newest value sits at the right edge
  const sparklineX = (index: number, length: number) => 100 - ((length - 1 - index) / 59) * 100;

  function sparkline(values: number[]) {
    const max = Math.max(...values, 1);
    return values
      .map((value, index) => `${sparklineX(index, values.length)},${19 - (value / max) * 17}`)
      .join(' ');
  }
</script>

{#snippet sourceIcon(track: TrackRow)}
  {@const Icon =
    track.muted && track.source === Track.Source.Microphone
      ? MicOff
      : (sourceIcons[track.source] ?? AudioLines)}
  <span
    class="flex size-10 shrink-0 items-center justify-center rounded-full {track.subscribed
      ? 'bg-primary/20 text-foreground dark:bg-primary/45'
      : 'bg-foreground/8 text-muted-foreground'}"
  >
    <Icon class="size-5" />
  </span>
{/snippet}

{#snippet emptyTrack(track: TrackRow, text: string)}
  <div class="flex items-center gap-4 rounded-sm bg-muted px-4 py-3">
    {@render sourceIcon(track)}
    <p class="text-sm text-muted-foreground">{text}</p>
  </div>
{/snippet}

{#snippet bitrate(points: number[], stream: StreamStats)}
  {#if points.length > 1}
    {@const line = sparkline(points)}
    <svg
      viewBox="0 0 100 20"
      preserveAspectRatio="none"
      class="h-8 w-16 shrink-0 text-link sm:w-32"
      role="img"
      aria-label={t('settings.voiceDebug.bitrateLabel')}
    >
      <polygon
        points={`${sparklineX(0, points.length)},20 ${line} 100,20`}
        fill="currentColor"
        opacity="0.15"
      />
      <polyline
        points={line}
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
      />
    </svg>
  {/if}
  <p
    class="min-w-20 shrink-0 text-right text-base font-medium tabular-nums"
    title={t('settings.voiceDebug.field.bitrate')}
  >
    {formatBitrate(stream.bitrate)}
  </p>
{/snippet}

{#snippet statsGrid(stream: StreamStats)}
  <dl class="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
    {#each fields(stream).filter(([, value]) => value !== undefined) as [label, value] (label)}
      <div class="min-w-0">
        <dt class="truncate text-xs text-muted-foreground">{label}</dt>
        <dd class="truncate text-sm font-medium tabular-nums" title={value}>{value}</dd>
      </div>
    {/each}
  </dl>
{/snippet}

<Dialog.Root bind:open>
  <Dialog.Content
    class="flex max-h-[85dvh] flex-col gap-0 overflow-hidden rounded-3xl p-0 sm:max-w-3xl"
  >
    <Dialog.Header class="shrink-0 px-6 pt-6 pr-14 pb-4">
      <Dialog.Title class="text-2xl font-medium">{t('settings.voiceDebug.title')}</Dialog.Title>
      <Dialog.Description>{t('settings.voiceDebug.description')}</Dialog.Description>
    </Dialog.Header>

    <div class="flex min-h-0 flex-col gap-6 overflow-y-auto px-6 pb-6">
      {#if !voice.room}
        <p class="text-sm text-muted-foreground">{t('settings.voiceDebug.notInCall')}</p>
      {:else}
        <!-- items in a group sit 2px apart with small corners; the group rounds its outer ones -->
        <dl class="grid shrink-0 grid-cols-2 gap-0.5 overflow-hidden rounded-2xl sm:grid-cols-3">
          {#each connectionFields as [label, value], index (label)}
            <div class="flex min-w-0 flex-col justify-between gap-1 rounded-sm bg-muted px-4 py-3">
              <dt class="text-xs font-medium text-muted-foreground">{label}</dt>
              <dd
                class={cn(
                  'truncate tabular-nums',
                  index < 2 ? 'text-2xl font-medium' : 'text-sm font-medium'
                )}
                title={value}
              >
                {value || '–'}
              </dd>
            </div>
          {/each}
        </dl>

        {#each participants as participant (participant.identity)}
          {@const quality = qualities[participant.quality]}
          {@const QualityIcon = quality?.icon ?? SignalZero}
          <section class="flex shrink-0 flex-col gap-3">
            <header class="flex items-center justify-between gap-3">
              <h3 class="truncate text-base font-medium">
                {participant.name}
                {#if participant.local}<span class="text-muted-foreground"
                    >{t('settings.voiceDebug.you')}</span
                  >{/if}
              </h3>
              <span
                class={cn(
                  'flex h-8 shrink-0 items-center gap-2 rounded-lg pr-3 pl-2 text-sm font-medium',
                  quality?.color ?? 'bg-muted text-muted-foreground'
                )}
              >
                <QualityIcon class="size-4" />
                <span class="inline-block first-letter:uppercase">
                  {t('settings.voiceDebug.connection', {
                    quality: t(`settings.voiceDebug.quality.${participant.quality}`),
                  })}
                </span>
              </span>
            </header>

            <div class="flex flex-col gap-0.5 overflow-hidden rounded-2xl">
              {#each participant.tracks as track (track.source)}
                {#if !track.subscribed}
                  {@render emptyTrack(
                    track,
                    t('settings.voiceDebug.notWatching', { source: sourceLabel(track.source) })
                  )}
                {:else if !track.total}
                  {@render emptyTrack(
                    track,
                    t('settings.voiceDebug.noStats', { source: sourceLabel(track.source) })
                  )}
                {:else}
                  {@const key = `${participant.identity}:${track.source}`}
                  {@const layered = track.streams.length > 1}
                  <div class="flex flex-col gap-4 rounded-sm bg-muted p-4">
                    <div class="flex items-center gap-4">
                      {@render sourceIcon(track)}
                      <div class="min-w-0 flex-1">
                        <p class="truncate text-base font-medium">{sourceLabel(track.source)}</p>
                        <p class="truncate text-sm text-muted-foreground first-letter:uppercase">
                          {[
                            t(
                              `settings.voiceDebug.${track.total.direction === 'send' ? 'sending' : 'receiving'}`
                            ),
                            layered &&
                              t('settings.voiceDebug.layerCount', { count: track.streams.length }),
                            track.muted && t('settings.voiceDebug.muted'),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      {@render bitrate(history[key] ?? [], track.total)}
                    </div>
                    <div class="flex flex-col gap-4 sm:pl-14">
                      {@render statsGrid(track.total)}
                      {#if layered}
                        <div
                          class="flex flex-wrap gap-2"
                          role="group"
                          aria-label={t('settings.voiceDebug.layers')}
                        >
                          {#each track.streams as stream (stream.id)}
                            {@const layerKey = `${key}:${stream.layer}`}
                            {@const shown = !!shownLayers[layerKey]}
                            <button
                              type="button"
                              class={cn(
                                'flex h-8 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors',
                                shown
                                  ? 'border-transparent bg-primary/20 pl-2 text-foreground hover:bg-primary/30 dark:bg-primary/45 dark:hover:bg-primary/55'
                                  : 'border-input text-muted-foreground hover:bg-foreground/8 hover:text-foreground'
                              )}
                              aria-pressed={shown}
                              onclick={() => (shownLayers[layerKey] = !shown)}
                            >
                              {#if shown}<Check class="size-4" />{/if}
                              <span class="inline-block first-letter:uppercase">
                                {[
                                  t('settings.voiceDebug.layer', { layer: stream.layer ?? '?' }),
                                  stream.resolution,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </button>
                          {/each}
                        </div>
                        {#each track.streams.filter((stream) => shownLayers[`${key}:${stream.layer}`]) as stream (stream.id)}
                          <div class="flex flex-col gap-3 border-t border-border pt-4">
                            <div class="flex items-center gap-4">
                              <p
                                class="min-w-0 flex-1 truncate text-sm font-medium first-letter:uppercase"
                              >
                                {t('settings.voiceDebug.layer', { layer: stream.layer ?? '?' })}
                              </p>
                              {@render bitrate(
                                history[`${participant.identity}:${stream.id}`] ?? [],
                                stream
                              )}
                            </div>
                            {@render statsGrid(stream)}
                          </div>
                        {/each}
                      {/if}
                    </div>
                  </div>
                {/if}
              {:else}
                <p class="rounded-sm bg-muted p-4 text-sm text-muted-foreground">
                  {t('settings.voiceDebug.notSending')}
                </p>
              {/each}
            </div>
          </section>
        {/each}
      {/if}
    </div>
  </Dialog.Content>
</Dialog.Root>
