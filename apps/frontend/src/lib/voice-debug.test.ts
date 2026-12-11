import { describe, expect, test } from 'bun:test';
import { connectionStats, streamStats, type Counters } from './voice-debug';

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
    )
  );
  expect(stats).toEqual({
    roundTripMs: 21,
    outgoingBitrate: 3_000_000,
    incomingBitrate: undefined,
    route: 'udp relay (turn over tls)',
    remoteAddress: '203.0.113.7:3478',
  });
});
