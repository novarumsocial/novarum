<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js';
  import { Track } from 'livekit-client';
  import { cn } from '#lib/utils.ts';
  import type { Voice } from '#lib/voice.svelte.ts';
  import {
    connectionStats,
    formatBitrate,
    streamStats,
    type ConnectionStats,
    type Counters,
    type StreamStats,
  } from '#lib/voice-debug.ts';

  let { voice, open = $bindable(false) }: { voice: Voice; open?: boolean } = $props();

  type TrackRow = {
    source: Track.Source;
    muted: boolean;
    subscribed: boolean;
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
  const sourceLabels: Partial<Record<Track.Source, string>> = {
    [Track.Source.Microphone]: 'Microphone',
    [Track.Source.ScreenShareAudio]: 'Stream audio',
    [Track.Source.Camera]: 'Camera',
    [Track.Source.ScreenShare]: 'Stream',
  };
  const qualityColors: Record<string, string> = {
    excellent: 'text-success',
    good: 'text-lime-400',
    poor: 'text-warning',
    lost: 'text-destructive',
  };

  let sending = $state<ConnectionStats>();
  let receiving = $state<ConnectionStats>();
  let participants = $state<ParticipantRow[]>([]);
  // the last minute of each stream's bitrate, for its sparkline
  let history = $state<Record<string, number[]>>({});

  $effect(() => {
    const room = open ? voice.room : null;
    if (!room) return;
    const counters: Counters = new Map();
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
                return {
                  source: publication.source,
                  muted: publication.isMuted,
                  subscribed: !!publication.track,
                  streams: report ? streamStats(report, counters) : [],
                };
              })
          ),
        }))
      );
      if (stopped) return;

      sending = publisher && connectionStats(publisher);
      receiving = subscriber && connectionStats(subscriber);
      participants = rows;
      const next: Record<string, number[]> = {};
      for (const participant of rows)
        for (const track of participant.tracks)
          for (const stream of track.streams) {
            const key = `${participant.identity}:${stream.id}`;
            next[key] = [...(history[key] ?? []), stream.bitrate ?? 0].slice(-60);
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

  const connectionFields = $derived<[string, string | undefined][]>([
    ['Round trip', ms(sending?.roundTripMs ?? receiving?.roundTripMs)],
    ['Route', sending?.route ?? receiving?.route],
    ['Media server', sending?.remoteAddress ?? receiving?.remoteAddress],
    ['Upload estimate', sending && formatBitrate(sending.outgoingBitrate)],
    ['Region', voice.room?.serverInfo?.region],
    ['Server version', voice.room?.serverInfo?.version],
  ]);

  function fields(stream: StreamStats): [string, string | undefined][] {
    const video = stream.kind === 'video';
    const send = stream.direction === 'send';
    return [
      ['Codec', stream.codec],
      [send ? 'Encoder' : 'Decoder', video ? stream.coder : undefined],
      ['Bitrate', stream.bitrate === undefined ? undefined : formatBitrate(stream.bitrate)],
      ['Target', send && video ? formatBitrate(stream.targetBitrate) : undefined],
      ['Resolution', stream.resolution],
      ['FPS', stream.frameRate === undefined ? undefined : String(Math.round(stream.frameRate))],
      [
        'Limited by',
        send && stream.qualityLimitation !== 'none' ? stream.qualityLimitation : undefined,
      ],
      [
        'Packets/s',
        stream.packetRate === undefined ? undefined : String(Math.round(stream.packetRate)),
      ],
      [
        'Packets lost',
        stream.packetsLost === undefined
          ? undefined
          : `${stream.packetsLost} (${percent(stream.packetLoss ?? 0)})`,
      ],
      ['Jitter', ms(stream.jitterMs)],
      ['Round trip', ms(stream.roundTripMs)],
      ['Jitter buffer', ms(stream.jitterBufferMs)],
      ['Concealed', percent(stream.concealed)],
      [
        'Level',
        stream.audioLevel === undefined ? undefined : `${Math.round(stream.audioLevel * 100)}%`,
      ],
      ['Dropped frames', count(stream.framesDropped)],
      ['Freezes', count(stream.freezes)],
      [
        'NACK / PLI',
        stream.nacks === undefined ? undefined : `${stream.nacks} / ${stream.plis ?? 0}`,
      ],
    ];
  }

  function sparkline(values: number[]) {
    const max = Math.max(...values, 1);
    return values
      .map((value, index) => `${(index / 59) * 100},${20 - (value / max) * 18}`)
      .join(' ');
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
    <Dialog.Header>
      <Dialog.Title>Voice debug</Dialog.Title>
      <Dialog.Description>Live connection statistics for everyone in the call.</Dialog.Description>
    </Dialog.Header>

    {#if !voice.room}
      <p class="text-sm text-muted-foreground">You're not in a call.</p>
    {:else}
      <section
        class="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-xl border border-border bg-muted/20 p-3 text-xs sm:grid-cols-3"
      >
        {#each connectionFields as [label, value]}
          <div class="flex justify-between gap-3">
            <span class="text-muted-foreground">{label}</span>
            <span class="truncate font-mono">{value || '–'}</span>
          </div>
        {/each}
      </section>

      {#each participants as participant (participant.identity)}
        <section class="flex flex-col gap-2 rounded-xl border border-border p-3">
          <header class="flex items-baseline justify-between gap-3">
            <p class="truncate text-sm font-medium">
              {participant.name}
              {#if participant.local}<span class="text-muted-foreground">(you)</span>{/if}
            </p>
            <span
              class={cn(
                'inline-block text-xs first-letter:uppercase',
                qualityColors[participant.quality] ?? 'text-muted-foreground'
              )}
            >
              {participant.quality} connection
            </span>
          </header>

          {#each participant.tracks as track (track.source)}
            {#if !track.subscribed}
              <p class="text-xs text-muted-foreground">
                {sourceLabels[track.source] ?? track.source}: not watching
              </p>
            {:else}
              {#each track.streams as stream (stream.id)}
                {@const points = history[`${participant.identity}:${stream.id}`] ?? []}
                <div class="rounded-lg bg-muted/20 p-2.5">
                  <div class="mb-1.5 flex items-center justify-between gap-3">
                    <p class="text-xs font-medium">
                      {sourceLabels[track.source] ?? track.source}
                      <span class="font-normal text-muted-foreground">
                        · {stream.direction === 'send' ? 'sending' : 'receiving'}{stream.layer
                          ? ` · layer ${stream.layer}`
                          : ''}{track.muted ? ' · muted' : ''}
                      </span>
                    </p>
                    {#if points.length > 1}
                      <svg
                        viewBox="0 0 100 20"
                        preserveAspectRatio="none"
                        class="h-5 w-28 text-link"
                        aria-label="Bitrate over the last minute"
                      >
                        <polyline
                          points={sparkline(points)}
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.5"
                          vector-effect="non-scaling-stroke"
                        />
                      </svg>
                    {/if}
                  </div>
                  <dl class="grid grid-cols-2 gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
                    {#each fields(stream).filter(([, value]) => value !== undefined) as [label, value]}
                      <div class="flex justify-between gap-3">
                        <dt class="text-muted-foreground">{label}</dt>
                        <dd class="truncate font-mono">{value}</dd>
                      </div>
                    {/each}
                  </dl>
                </div>
              {:else}
                <p class="text-xs text-muted-foreground">
                  {sourceLabels[track.source] ?? track.source}: no stats yet
                </p>
              {/each}
            {/if}
          {:else}
            <p class="text-xs text-muted-foreground">Not sending anything.</p>
          {/each}
        </section>
      {/each}
    {/if}
  </Dialog.Content>
</Dialog.Root>
