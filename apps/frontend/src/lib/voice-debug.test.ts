import { describe, expect, test } from 'bun:test';
import {
  combineLayers,
  connectionStats,
  streamStats,
  type Counters,
  type Pings,
} from './voice-debug';

const report = (...stats: ({ id: string } & Record<string, unknown>)[]) =>
  new Map(stats.map((stat) => [stat.id, stat])) as unknown as RTCStatsReport;

const codec = { id: 'c1', type: 'codec', mimeType: 'audio/opus', clockRate: 48000, channels: 2 };

describe('streamStats', () => {
  test('turns a sender’s totals into rates and reads loss from the server’s report', () => {
    const counters: Counters = new Map();
    const sent = (timestamp: number, bytesSent: number, packetsSent: number) =>
      report(
        codec,
        { id: 'm1', type: 'media-source', audioLevel: 0.25 },
        {
          id: 'o1',
          type: 'outbound-rtp',
          kind: 'audio',
          timestamp,
          bytesSent,
          packetsSent,
          codecId: 'c1',
          mediaSourceId: 'm1',
        },
        {
          id: 'r1',
          type: 'remote-inbound-rtp',
          localId: 'o1',
          packetsLost: 5,
          jitter: 0.003,
          roundTripTime: 0.04,
        }
      );

    expect(streamStats(sent(1000, 10_000, 50), counters)[0]?.bitrate).toBeUndefined();
    const [audio] = streamStats(sent(1500, 20_000, 100), counters);
    expect(audio).toMatchObject({
      direction: 'send',
      codec: 'opus 48kHz',
      bitrate: 160_000,
      packetRate: 100,
      packetLoss: 5,
      jitterMs: 3,
      roundTripMs: 40,
      audioLevel: 0.25,
    });
  });

  test('counts a receiver’s lost packets as part of what was sent', () => {
    const [audio] = streamStats(
      report(codec, {
        id: 'i1',
        type: 'inbound-rtp',
        kind: 'audio',
        timestamp: 1000,
        codecId: 'c1',
        packetsReceived: 90,
        packetsLost: 10,
        totalSamplesReceived: 48_000,
        concealedSamples: 960,
        jitterBufferDelay: 0.5,
        jitterBufferEmittedCount: 10,
      }),
      new Map()
    );
    expect(audio).toMatchObject({
      direction: 'receive',
      packetLoss: 10,
      concealed: 2,
      jitterBufferMs: 50,
    });
  });

  test('names the video encoder and whether it runs in hardware', () => {
    const video = (stat: Record<string, unknown>) =>
      streamStats(report({ id: 'v1', kind: 'video', timestamp: 1000, ...stat }), new Map())[0]
        ?.coder;
    expect(
      video({ type: 'outbound-rtp', encoderImplementation: 'NvEnc', powerEfficientEncoder: true })
    ).toBe('NvEnc (hardware)');
    expect(
      video({
        type: 'outbound-rtp',
        encoderImplementation: 'OpenH264',
        powerEfficientEncoder: false,
      })
    ).toBe('OpenH264');
    expect(video({ type: 'inbound-rtp', decoderImplementation: 'FFmpeg' })).toBe('FFmpeg');
  });
});

test('connectionStats describes the pair media actually flows over', () => {
  const stats = connectionStats(
    report(
      {
        id: 'p0',
        type: 'candidate-pair',
        nominated: false,
        state: 'succeeded',
        localCandidateId: 'l0',
        remoteCandidateId: 'x',
        currentRoundTripTime: 0.5,
      },
      {
        id: 'p1',
        type: 'candidate-pair',
        nominated: true,
        state: 'succeeded',
        localCandidateId: 'l1',
        remoteCandidateId: 'r1',
        currentRoundTripTime: 0.021,
        availableOutgoingBitrate: 3_000_000,
      },
      { id: 'l0', candidateType: 'host', protocol: 'udp' },
      { id: 'l1', candidateType: 'relay', protocol: 'udp', relayProtocol: 'tls' },
      { id: 'r1', address: '203.0.113.7', port: 3478 }
    ),
    { samples: [] }
  );
  expect(stats).toEqual({
    roundTripMs: 21,
    outgoingBitrate: 3_000_000,
    incomingBitrate: undefined,
    route: 'udp relay (turn over tls)',
    remoteAddress: '203.0.113.7:3478',
  });
});

test('connectionStats prefers the selected pair over an older nominated one', () => {
  const pair = (id: string, currentRoundTripTime: number) => ({
    id,
    type: 'candidate-pair',
    nominated: true,
    state: 'succeeded',
    localCandidateId: 'l',
    remoteCandidateId: 'r',
    currentRoundTripTime,
  });
  const transport = { id: 't', type: 'transport', selectedCandidatePairId: 'direct' };
  for (const pairs of [
    [pair('relay', 0.047), pair('direct', 0.012)],
    [pair('direct', 0.012), pair('relay', 0.047)],
  ])
    expect(connectionStats(report(transport, ...pairs), { samples: [] })?.roundTripMs).toBe(12);
});

test('connectionStats averages the last pings, and starts over on a new route', () => {
  const pings: Pings = { samples: [] };
  let total = 1;
  let responses = 10;
  const ping = (seconds: number, id = 'p') => {
    total += seconds;
    responses += 1;
    return connectionStats(
      report({
        id,
        type: 'candidate-pair',
        nominated: true,
        state: 'succeeded',
        localCandidateId: 'l',
        remoteCandidateId: 'r',
        currentRoundTripTime: seconds,
        totalRoundTripTime: total,
        responsesReceived: responses,
      }),
      pings
    )?.roundTripMs;
  };
  expect(ping(0.01)).toBe(10);
  for (let i = 0; i < 4; i++) ping(0.01);
  // one slow answer moves the average, but isn't the ping
  expect(ping(0.06)).toBeCloseTo(20);
  for (let i = 0; i < 4; i++) ping(0.01);
  expect(ping(0.01)).toBeCloseTo(10);
  expect(ping(0.03, 'other')).toBe(30);
});

test('combineLayers adds up simulcast layers and describes the sharpest one being sent', () => {
  const layer = { direction: 'send', kind: 'video', codec: 'H264' } as const;
  expect(
    combineLayers([
      {
        ...layer,
        id: 'q',
        layer: 'q',
        bitrate: 200,
        packets: 100,
        packetsLost: 10,
        resolution: '640×360',
      },
      {
        ...layer,
        id: 'h',
        layer: 'h',
        bitrate: 800,
        packets: 300,
        packetsLost: 10,
        resolution: '1280×720',
      },
      { ...layer, id: 'f', layer: 'f', bitrate: 0, qualityLimitation: 'cpu' },
    ])
  ).toMatchObject({
    layer: undefined,
    bitrate: 1000,
    packetsLost: 20,
    packetLoss: 5,
    resolution: '1280×720',
    qualityLimitation: 'cpu',
  });
  expect(combineLayers([])).toBeUndefined();
});
