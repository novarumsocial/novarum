// Port of apps/frontend/src/lib/voice-debug.ts: the parts of WebRTC's stats the voice debug panel
// reads. libwebrtc fills untracked numbers with 0 rather than leaving them out, so each field is
// only read for the kind of stream it applies to.
use std::{collections::HashMap, time::Instant};

use livekit::webrtc::stats::{
    IceCandidatePairState, IceCandidateType, IceServerTransportProtocol, QualityLimitationReason,
    RtcStats,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Send,
    Receive,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct StreamStats {
    pub id: String,
    pub direction: Option<Direction>,
    pub video: bool,
    /// the simulcast layer a sent video stream is
    pub layer: Option<String>,
    pub codec: Option<String>,
    /// bits per second since the previous sample
    pub bitrate: Option<f64>,
    pub packet_rate: Option<f64>,
    pub packets_lost: Option<i64>,
    /// percent of the packets that never arrived
    pub packet_loss: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub round_trip_ms: Option<f64>,
    pub audio_level: Option<f64>,
    /// percent of received audio the decoder had to make up for missing packets
    pub concealed: Option<f64>,
    pub jitter_buffer_ms: Option<f64>,
    pub resolution: Option<String>,
    pub frame_rate: Option<f64>,
    pub frames_dropped: Option<u32>,
    pub freezes: Option<u32>,
    pub target_bitrate: Option<f64>,
    pub quality_limitation: Option<&'static str>,
    /// the video encoder or decoder in use, with "(hardware)" when webrtc says it's power efficient
    pub coder: Option<String>,
    pub nacks: Option<u32>,
    pub plis: Option<u32>,
}

/// byte and packet counters from the previous sample of each stream, to turn totals into rates
pub type Counters = HashMap<String, (u64, u64, Instant)>;

fn codec_label(mime_type: &str, clock_rate: u32) -> String {
    let name = mime_type.split('/').nth(1).unwrap_or(mime_type);
    // opus always signals 2 channels, so only the clock rate says anything here
    if mime_type.starts_with("audio/") && clock_rate > 0 {
        format!("{name} {}kHz", clock_rate / 1000)
    } else {
        name.to_string()
    }
}

fn coder_label(name: &str, hardware: bool) -> Option<String> {
    let name = Some(name).filter(|name| !name.is_empty())?;
    Some(if hardware {
        format!("{name} (hardware)")
    } else {
        name.to_string()
    })
}

fn positive(value: f64) -> Option<f64> {
    (value > 0.0).then_some(value)
}

pub fn stream_stats(stats: &[RtcStats], counters: &mut Counters, now: Instant) -> Vec<StreamStats> {
    let codec = |id: &str| {
        stats.iter().find_map(|stat| match stat {
            RtcStats::Codec(codec) if codec.rtc.id == id => {
                Some(codec_label(&codec.codec.mime_type, codec.codec.clock_rate))
            }
            _ => None,
        })
    };
    let mut rate = |id: &str, bytes: u64, packets: u64| {
        let previous = counters.insert(id.to_string(), (bytes, packets, now));
        let (previous_bytes, previous_packets, at) = previous?;
        let seconds = now.duration_since(at).as_secs_f64();
        (seconds > 0.0).then(|| {
            (
                bytes.saturating_sub(previous_bytes) as f64 * 8.0 / seconds,
                packets.saturating_sub(previous_packets) as f64 / seconds,
            )
        })
    };

    stats
        .iter()
        .filter_map(|stat| match stat {
            RtcStats::OutboundRtp(s) => {
                let video = s.stream.kind == "video";
                let remote = stats.iter().find_map(|stat| match stat {
                    RtcStats::RemoteInboundRtp(r) if r.remote_inbound.local_id == s.rtc.id => {
                        Some(r)
                    }
                    _ => None,
                });
                let source = stats.iter().find_map(|stat| match stat {
                    RtcStats::MediaSource(m) if m.rtc.id == s.outbound.media_source_id => Some(m),
                    _ => None,
                });
                let packets = s.sent.packets_sent;
                let lost = remote.map(|r| r.received.packets_lost);
                let rates = rate(&s.rtc.id, s.sent.bytes_sent, packets);
                Some(StreamStats {
                    id: s.rtc.id.clone(),
                    direction: Some(Direction::Send),
                    video,
                    layer: Some(s.outbound.rid.clone()).filter(|rid| !rid.is_empty()),
                    codec: codec(&s.stream.codec_id),
                    bitrate: rates.map(|r| r.0),
                    packet_rate: rates.map(|r| r.1),
                    packets_lost: lost,
                    // a sender's packets include the lost ones
                    packet_loss: lost
                        .filter(|_| packets > 0)
                        .map(|lost| 100.0 * lost as f64 / packets as f64),
                    jitter_ms: remote.map(|r| r.received.jitter * 1000.0),
                    round_trip_ms: remote.map(|r| r.remote_inbound.round_trip_time * 1000.0),
                    audio_level: source.filter(|_| !video).map(|m| m.audio.audio_level),
                    resolution: (video && s.outbound.frame_height > 0)
                        .then(|| format!("{}×{}", s.outbound.frame_width, s.outbound.frame_height)),
                    frame_rate: video.then_some(s.outbound.frames_per_second),
                    target_bitrate: video.then(|| positive(s.outbound.target_bitrate)).flatten(),
                    quality_limitation: video.then_some(
                        match s.outbound.quality_limitation_reason {
                            QualityLimitationReason::None => "none",
                            QualityLimitationReason::Cpu => "cpu",
                            QualityLimitationReason::Bandwidth => "bandwidth",
                            QualityLimitationReason::Other => "other",
                        },
                    ),
                    coder: video
                        .then(|| {
                            coder_label(
                                &s.outbound.encoder_implementation,
                                s.outbound.power_efficient_encoder,
                            )
                        })
                        .flatten(),
                    nacks: video.then_some(s.outbound.nack_count),
                    plis: video.then_some(s.outbound.pli_count),
                    ..StreamStats::default()
                })
            }
            RtcStats::InboundRtp(s) => {
                let video = s.stream.kind == "video";
                let packets = s.received.packets_received;
                let lost = s.received.packets_lost;
                let rates = rate(&s.rtc.id, s.inbound.bytes_received, packets);
                // a receiver never counted the lost ones
                let expected = packets as i64 + lost;
                Some(StreamStats {
                    id: s.rtc.id.clone(),
                    direction: Some(Direction::Receive),
                    video,
                    codec: codec(&s.stream.codec_id),
                    bitrate: rates.map(|r| r.0),
                    packet_rate: rates.map(|r| r.1),
                    packets_lost: Some(lost),
                    packet_loss: (expected > 0).then(|| 100.0 * lost as f64 / expected as f64),
                    jitter_ms: Some(s.received.jitter * 1000.0),
                    audio_level: (!video).then_some(s.inbound.audio_level),
                    concealed: (!video && s.inbound.total_samples_received > 0).then(|| {
                        100.0 * s.inbound.concealed_samples as f64
                            / s.inbound.total_samples_received as f64
                    }),
                    jitter_buffer_ms: (s.inbound.jitter_buffer_emitted_count > 0).then(|| {
                        1000.0 * s.inbound.jitter_buffer_delay
                            / s.inbound.jitter_buffer_emitted_count as f64
                    }),
                    resolution: (video && s.inbound.frame_height > 0)
                        .then(|| format!("{}×{}", s.inbound.frame_width, s.inbound.frame_height)),
                    frame_rate: video.then_some(s.inbound.frames_per_second),
                    frames_dropped: video.then_some(s.inbound.frames_dropped),
                    freezes: video.then_some(s.inbound.freeze_count),
                    coder: video
                        .then(|| {
                            coder_label(
                                &s.inbound.decoder_implementation,
                                s.inbound.power_efficient_decoder,
                            )
                        })
                        .flatten(),
                    nacks: video.then_some(s.inbound.nack_count),
                    plis: video.then_some(s.inbound.pli_count),
                    ..StreamStats::default()
                })
            }
            _ => None,
        })
        .collect()
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ConnectionStats {
    pub round_trip_ms: Option<f64>,
    pub outgoing_bitrate: Option<f64>,
    pub incoming_bitrate: Option<f64>,
    /// how media reaches the server, such as "udp host" or "tcp relay (turn over tls)"
    pub route: Option<String>,
    pub remote_address: Option<String>,
}

pub fn connection_stats(stats: &[RtcStats]) -> Option<ConnectionStats> {
    let pair = stats.iter().find_map(|stat| match stat {
        RtcStats::CandidatePair(pair)
            if pair.candidate_pair.nominated
                && pair.candidate_pair.state == Some(IceCandidatePairState::Succeeded) =>
        {
            Some(&pair.candidate_pair)
        }
        _ => None,
    })?;
    let local = stats.iter().find_map(|stat| match stat {
        RtcStats::LocalCandidate(c) if c.rtc.id == pair.local_candidate_id => {
            Some(&c.local_candidate)
        }
        _ => None,
    });
    let remote = stats.iter().find_map(|stat| match stat {
        RtcStats::RemoteCandidate(c) if c.rtc.id == pair.remote_candidate_id => {
            Some(&c.remote_candidate)
        }
        _ => None,
    });
    let route = local.map(|local| {
        let kind = match local.candidate_type {
            Some(IceCandidateType::Host) => "host",
            Some(IceCandidateType::Srflx) => "srflx",
            Some(IceCandidateType::Prflx) => "prflx",
            Some(IceCandidateType::Relay) => "relay",
            None => "",
        };
        let relay = match local.relay_protocol {
            Some(IceServerTransportProtocol::Udp) => " (turn over udp)",
            Some(IceServerTransportProtocol::Tcp) => " (turn over tcp)",
            Some(IceServerTransportProtocol::Tls) => " (turn over tls)",
            None => "",
        };
        format!("{} {kind}{relay}", local.protocol)
    });
    Some(ConnectionStats {
        round_trip_ms: Some(pair.current_round_trip_time * 1000.0),
        outgoing_bitrate: positive(pair.available_outgoing_bitrate),
        incoming_bitrate: positive(pair.available_incoming_bitrate),
        route,
        remote_address: remote
            .filter(|remote| !remote.address.is_empty())
            .map(|remote| format!("{}:{}", remote.address, remote.port)),
    })
}

pub fn format_bitrate(bps: Option<f64>) -> String {
    match bps {
        None => "–".into(),
        Some(bps) if bps >= 1_000_000.0 => format!("{:.2} Mbps", bps / 1_000_000.0),
        Some(bps) => format!("{} kbps", (bps / 1000.0).round()),
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use serde_json::json;

    use super::*;

    fn report(stats: serde_json::Value) -> Vec<RtcStats> {
        serde_json::from_value(stats).unwrap()
    }

    fn codec() -> serde_json::Value {
        json!({ "type": "codec", "id": "c1", "mimeType": "audio/opus", "clockRate": 48000, "channels": 2 })
    }

    #[test]
    fn turns_a_senders_totals_into_rates_and_reads_loss_from_the_servers_report() {
        let mut counters = Counters::new();
        let sent = |bytes: u64, packets: u64| {
            report(json!([
                codec(),
                { "type": "media-source", "id": "m1", "kind": "audio", "audioLevel": 0.25 },
                { "type": "outbound-rtp", "id": "o1", "kind": "audio", "bytesSent": bytes,
                  "packetsSent": packets, "codecId": "c1", "mediaSourceId": "m1" },
                { "type": "remote-inbound-rtp", "id": "r1", "kind": "audio", "localId": "o1",
                  "packetsLost": 5, "jitter": 0.003, "roundTripTime": 0.04 },
            ]))
        };
        let start = Instant::now();
        assert_eq!(
            stream_stats(&sent(10_000, 50), &mut counters, start)[0].bitrate,
            None
        );
        let audio = stream_stats(
            &sent(20_000, 100),
            &mut counters,
            start + Duration::from_millis(500),
        )
        .remove(0);
        assert_eq!(audio.direction, Some(Direction::Send));
        assert_eq!(audio.codec.as_deref(), Some("opus 48kHz"));
        assert_eq!(audio.bitrate, Some(160_000.0));
        assert_eq!(audio.packet_rate, Some(100.0));
        assert_eq!(audio.packet_loss, Some(5.0));
        assert_eq!(audio.jitter_ms, Some(3.0));
        assert_eq!(audio.round_trip_ms, Some(40.0));
        assert_eq!(audio.audio_level, Some(0.25));
    }

    #[test]
    fn counts_a_receivers_lost_packets_as_part_of_what_was_sent() {
        let audio = stream_stats(
            &report(json!([
                codec(),
                { "type": "inbound-rtp", "id": "i1", "kind": "audio", "codecId": "c1",
                  "packetsReceived": 90, "packetsLost": 10, "totalSamplesReceived": 48000,
                  "concealedSamples": 960, "jitterBufferDelay": 0.5, "jitterBufferEmittedCount": 10 },
            ])),
            &mut Counters::new(),
            Instant::now(),
        )
        .remove(0);
        assert_eq!(audio.direction, Some(Direction::Receive));
        assert_eq!(audio.packet_loss, Some(10.0));
        assert_eq!(audio.concealed, Some(2.0));
        assert_eq!(audio.jitter_buffer_ms, Some(50.0));
    }

    #[test]
    fn describes_the_pair_media_actually_flows_over() {
        let stats = connection_stats(&report(json!([
            { "type": "candidate-pair", "id": "p0", "nominated": false, "state": "succeeded",
              "localCandidateId": "l0", "remoteCandidateId": "x", "currentRoundTripTime": 0.5 },
            { "type": "candidate-pair", "id": "p1", "nominated": true, "state": "succeeded",
              "localCandidateId": "l1", "remoteCandidateId": "r1", "currentRoundTripTime": 0.021,
              "availableOutgoingBitrate": 3000000.0 },
            { "type": "local-candidate", "id": "l0", "candidateType": "host", "protocol": "udp" },
            { "type": "local-candidate", "id": "l1", "candidateType": "relay", "protocol": "udp",
              "relayProtocol": "tls" },
            { "type": "remote-candidate", "id": "r1", "address": "203.0.113.7", "port": 3478 },
        ])));
        assert_eq!(
            stats,
            Some(ConnectionStats {
                round_trip_ms: Some(21.0),
                outgoing_bitrate: Some(3_000_000.0),
                incoming_bitrate: None,
                route: Some("udp relay (turn over tls)".into()),
                remote_address: Some("203.0.113.7:3478".into()),
            })
        );
    }

    #[test]
    fn names_the_video_encoder_and_whether_it_runs_in_hardware() {
        let coder = |stat: serde_json::Value| {
            stream_stats(&report(json!([stat])), &mut Counters::new(), Instant::now())
                .remove(0)
                .coder
        };
        assert_eq!(
            coder(json!({ "type": "outbound-rtp", "id": "o1", "kind": "video",
                          "encoderImplementation": "VAAPI", "powerEfficientEncoder": true })),
            Some("VAAPI (hardware)".into())
        );
        assert_eq!(
            coder(json!({ "type": "inbound-rtp", "id": "i1", "kind": "video",
                          "decoderImplementation": "libvpx" })),
            Some("libvpx".into())
        );
    }

    #[test]
    fn formats_bitrates() {
        assert_eq!(format_bitrate(None), "–");
        assert_eq!(format_bitrate(Some(160_000.0)), "160 kbps");
        assert_eq!(format_bitrate(Some(2_500_000.0)), "2.50 Mbps");
    }
}
