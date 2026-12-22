import { z } from 'zod';

// the parts of WebRTC's stats the voice debug panel reads; browsers leave out what they don't track
const num = z.number().optional();
const rtpSchema = z.object({
  id: z.string(),
  type: z.enum(['inbound-rtp', 'outbound-rtp']),
  kind: z.enum(['audio', 'video']),
  timestamp: z.number(),
  codecId: z.string().optional(),
  mediaSourceId: z.string().optional(),
  rid: z.string().optional(),
  bytesSent: num,
  bytesReceived: num,
  packetsSent: num,
  packetsReceived: num,
  packetsLost: num,
  jitter: num,
  audioLevel: num,
  totalSamplesReceived: num,
  concealedSamples: num,
  jitterBufferDelay: num,
  jitterBufferEmittedCount: num,
  frameWidth: num,
  frameHeight: num,
  framesPerSecond: num,
  framesDropped: num,
  freezeCount: num,
  targetBitrate: num,
  qualityLimitationReason: z.string().optional(),
  encoderImplementation: z.string().optional(),
  decoderImplementation: z.string().optional(),
  powerEfficientEncoder: z.boolean().optional(),
  powerEfficientDecoder: z.boolean().optional(),
  nackCount: num,
  pliCount: num,
});
const codecSchema = z.object({ type: z.literal('codec'), mimeType: z.string(), clockRate: num });
const remoteInboundSchema = z.object({
  type: z.literal('remote-inbound-rtp'),
  localId: z.string(),
  packetsLost: num,
  jitter: num,
  roundTripTime: num,
});
const mediaSourceSchema = z.object({ type: z.literal('media-source'), audioLevel: num });
const candidatePairSchema = z.object({
  type: z.literal('candidate-pair'),
  nominated: z.boolean().optional(),
  state: z.string().optional(),
  localCandidateId: z.string(),
  remoteCandidateId: z.string(),
  currentRoundTripTime: num,
  availableOutgoingBitrate: num,
  availableIncomingBitrate: num,
});
const candidateSchema = z.object({
  candidateType: z.string().optional(),
  protocol: z.string().optional(),
  relayProtocol: z.string().optional(),
  address: z.string().nullish(),
  port: num,
});

export type StreamStats = {
  id: string;
  direction: 'send' | 'receive';
  kind: 'audio' | 'video';
  /** the simulcast layer a sent video stream is */
  layer?: string;
  codec?: string;
  /** bits per second since the previous sample */
  bitrate?: number;
  packetRate?: number;
  packetsLost?: number;
  /** percent of the packets that never arrived */
  packetLoss?: number;
  jitterMs?: number;
  roundTripMs?: number;
  audioLevel?: number;
  /** percent of received audio the decoder had to make up for missing packets */
  concealed?: number;
  jitterBufferMs?: number;
  resolution?: string;
  frameRate?: number;
  framesDropped?: number;
  freezes?: number;
  targetBitrate?: number;
  qualityLimitation?: string;
  /** the video encoder or decoder in use, with "(hardware)" when the browser says it's power efficient */
  coder?: string;
  nacks?: number;
  plis?: number;
};

/** byte and packet counters from the previous sample of each stream, to turn totals into rates */
export type Counters = Map<string, { bytes: number; packets: number; timestamp: number }>;

const ms = (seconds?: number) => (seconds === undefined ? undefined : seconds * 1000);

function codecLabel(codec: z.infer<typeof codecSchema>) {
  const name = codec.mimeType.split('/')[1] ?? codec.mimeType;
  // opus always signals 2 channels, so only the clock rate says anything here
  return codec.mimeType.startsWith('audio/') && codec.clockRate
    ? `${name} ${codec.clockRate / 1000}kHz`
    : name;
}

const coderLabel = (name?: string, hardware?: boolean) =>
  name && (hardware ? `${name} (hardware)` : name);

export function streamStats(report: RTCStatsReport, counters: Counters): StreamStats[] {
  const stats = new Map<string, unknown>();
  report.forEach((stat: { id: string }) => stats.set(stat.id, stat));
  const remotes = [...stats.values()].flatMap((stat) => {
    const parsed = remoteInboundSchema.safeParse(stat);
    return parsed.success ? [parsed.data] : [];
  });

  return [...stats.values()].flatMap((stat): StreamStats[] => {
    const parsed = rtpSchema.safeParse(stat);
    if (!parsed.success) return [];
    const s = parsed.data;
    const send = s.type === 'outbound-rtp';
    const bytes = (send ? s.bytesSent : s.bytesReceived) ?? 0;
    const packets = (send ? s.packetsSent : s.packetsReceived) ?? 0;
    const previous = counters.get(s.id);
    counters.set(s.id, { bytes, packets, timestamp: s.timestamp });
    const seconds = previous ? (s.timestamp - previous.timestamp) / 1000 : 0;

    const codec = codecSchema.safeParse(stats.get(s.codecId ?? ''));
    const remote = send ? remotes.find((r) => r.localId === s.id) : undefined;
    const source = mediaSourceSchema.safeParse(stats.get(s.mediaSourceId ?? ''));
    const lost = send ? remote?.packetsLost : s.packetsLost;
    // a sender's packets include the lost ones; a receiver never counted those
    const expected = send ? packets : packets + (lost ?? 0);

    return [
      {
        id: s.id,
        direction: send ? 'send' : 'receive',
        kind: s.kind,
        layer: s.rid,
        codec: codec.success ? codecLabel(codec.data) : undefined,
        bitrate: previous && seconds > 0 ? ((bytes - previous.bytes) * 8) / seconds : undefined,
        packetRate: previous && seconds > 0 ? (packets - previous.packets) / seconds : undefined,
        packetsLost: lost,
        packetLoss: lost !== undefined && expected > 0 ? (100 * lost) / expected : undefined,
        jitterMs: ms(send ? remote?.jitter : s.jitter),
        roundTripMs: ms(remote?.roundTripTime),
        audioLevel: send ? (source.success ? source.data.audioLevel : undefined) : s.audioLevel,
        concealed:
          s.concealedSamples !== undefined && s.totalSamplesReceived
            ? (100 * s.concealedSamples) / s.totalSamplesReceived
            : undefined,
        jitterBufferMs:
          s.jitterBufferDelay !== undefined && s.jitterBufferEmittedCount
            ? (1000 * s.jitterBufferDelay) / s.jitterBufferEmittedCount
            : undefined,
        resolution: s.frameWidth && s.frameHeight ? `${s.frameWidth}×${s.frameHeight}` : undefined,
        frameRate: s.framesPerSecond,
        framesDropped: s.framesDropped,
        freezes: s.freezeCount,
        targetBitrate: s.targetBitrate,
        qualityLimitation: s.qualityLimitationReason,
        coder: coderLabel(
          send ? s.encoderImplementation : s.decoderImplementation,
          send ? s.powerEfficientEncoder : s.powerEfficientDecoder
        ),
        nacks: s.nackCount,
        plis: s.pliCount,
      },
    ];
  });
}

export type ConnectionStats = {
  roundTripMs?: number;
  outgoingBitrate?: number;
  incomingBitrate?: number;
  /** how media reaches the server, such as "udp host" or "tcp relay (turn over tls)" */
  route?: string;
  remoteAddress?: string;
};

export function connectionStats(report: RTCStatsReport): ConnectionStats | undefined {
  const stats = new Map<string, unknown>();
  report.forEach((stat: { id: string }) => stats.set(stat.id, stat));
  const pair = [...stats.values()]
    .map((stat) => candidatePairSchema.safeParse(stat))
    .find((parsed) => parsed.success && parsed.data.nominated && parsed.data.state === 'succeeded');
  if (!pair?.success) return;

  const local = candidateSchema.safeParse(stats.get(pair.data.localCandidateId));
  const remote = candidateSchema.safeParse(stats.get(pair.data.remoteCandidateId));
  const relay = local.data?.relayProtocol ? ` (turn over ${local.data.relayProtocol})` : '';
  return {
    roundTripMs: ms(pair.data.currentRoundTripTime),
    outgoingBitrate: pair.data.availableOutgoingBitrate,
    incomingBitrate: pair.data.availableIncomingBitrate,
    route: local.success ? `${local.data.protocol} ${local.data.candidateType}${relay}` : undefined,
    remoteAddress: remote.data?.address
      ? `${remote.data.address}:${remote.data.port ?? ''}`
      : undefined,
  };
}

export const formatBitrate = (bps?: number) =>
  bps === undefined
    ? '–'
    : bps >= 1_000_000
      ? `${(bps / 1_000_000).toFixed(2)} Mbps`
      : `${Math.round(bps / 1000)} kbps`;
