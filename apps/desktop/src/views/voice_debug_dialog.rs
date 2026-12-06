// Port of apps/frontend/src/lib/components/voice-debug-dialog.svelte: live connection statistics
// for everyone in the call, polled once a second while open. The SDK doesn't expose the server's
// region and version, so those two fields of the web's summary are left out.
use std::{collections::HashMap, time::Instant};

use gpui_kit::component::dialog::{DialogDescription, DialogHeader, DialogTitle};
use livekit::prelude::{ConnectionQuality, TrackSource};

use crate::prelude::*;

use crate::{
    state::{voice::Voice, voice_room::DebugSnapshot},
    util::voice_debug::{
        ConnectionStats, Counters, Direction, StreamStats, connection_stats, format_bitrate,
        stream_stats,
    },
};

struct TrackRow {
    source: TrackSource,
    muted: bool,
    subscribed: bool,
    streams: Vec<StreamStats>,
}

struct ParticipantRow {
    identity: String,
    name: String,
    local: bool,
    quality: ConnectionQuality,
    tracks: Vec<TrackRow>,
}

pub struct VoiceDebugDialog {
    in_call: bool,
    counters: Counters,
    sending: Option<ConnectionStats>,
    receiving: Option<ConnectionStats>,
    participants: Vec<ParticipantRow>,
    /// the last minute of each stream's bitrate, for its sparkline
    history: HashMap<String, Vec<f64>>,
    _poll: Task<()>,
}

pub fn open(window: &mut Window, cx: &mut App) {
    let view = cx.new(VoiceDebugDialog::new);
    ui::open_dialog(window, cx, move |dialog, window, _| {
        dialog
            .w(px(768.0))
            .max_h(window.viewport_size().height * 0.85)
            .p_6()
            .child(view.clone())
    });
}

fn source_label(source: TrackSource) -> &'static str {
    match source {
        TrackSource::Microphone => "Microphone",
        TrackSource::ScreenshareAudio => "Stream audio",
        TrackSource::Camera => "Camera",
        TrackSource::Screenshare => "Stream",
        _ => "Unknown",
    }
}

fn quality_label(quality: ConnectionQuality) -> (&'static str, u32) {
    match quality {
        ConnectionQuality::Excellent => ("Excellent", 0x34d399),
        ConnectionQuality::Good => ("Good", 0xa3e635),
        ConnectionQuality::Poor => ("Poor", 0xfbbf24),
        ConnectionQuality::Lost => ("Lost", 0xfb7185),
    }
}

fn ms(value: Option<f64>) -> Option<String> {
    value.map(|value| format!("{} ms", value.round()))
}

fn percent(value: Option<f64>) -> Option<String> {
    value.map(|value| format!("{value:.1}%"))
}

fn fields(stream: &StreamStats) -> Vec<(&'static str, Option<String>)> {
    let send = stream.direction == Some(Direction::Send);
    vec![
        ("Codec", stream.codec.clone()),
        (
            if send { "Encoder" } else { "Decoder" },
            stream.coder.clone(),
        ),
        (
            "Bitrate",
            stream.bitrate.map(|bps| format_bitrate(Some(bps))),
        ),
        (
            "Target",
            stream
                .target_bitrate
                .filter(|_| send)
                .map(|bps| format_bitrate(Some(bps))),
        ),
        ("Resolution", stream.resolution.clone()),
        ("FPS", stream.frame_rate.map(|fps| fps.round().to_string())),
        (
            "Limited by",
            stream
                .quality_limitation
                .filter(|reason| send && *reason != "none")
                .map(str::to_string),
        ),
        (
            "Packets/s",
            stream.packet_rate.map(|rate| rate.round().to_string()),
        ),
        (
            "Packets lost",
            stream.packets_lost.map(|lost| {
                format!(
                    "{lost} ({})",
                    percent(stream.packet_loss.or(Some(0.0))).unwrap()
                )
            }),
        ),
        ("Jitter", ms(stream.jitter_ms)),
        ("Round trip", ms(stream.round_trip_ms)),
        ("Jitter buffer", ms(stream.jitter_buffer_ms)),
        ("Concealed", percent(stream.concealed)),
        (
            "Level",
            stream
                .audio_level
                .map(|level| format!("{}%", (level * 100.0).round())),
        ),
        (
            "Dropped frames",
            stream.frames_dropped.map(|n| n.to_string()),
        ),
        ("Freezes", stream.freezes.map(|n| n.to_string())),
        (
            "NACK / PLI",
            stream
                .nacks
                .map(|nacks| format!("{nacks} / {}", stream.plis.unwrap_or(0))),
        ),
    ]
}

impl VoiceDebugDialog {
    fn new(cx: &mut Context<Self>) -> Self {
        let poll = cx.spawn(async move |this, cx| {
            loop {
                let snapshot = cx
                    .update(|cx| Voice::global(cx).read(cx).debug_stats())
                    .await;
                if this
                    .update(cx, |this, cx| this.apply(snapshot, cx))
                    .is_err()
                {
                    return;
                }
                cx.background_executor()
                    .timer(std::time::Duration::from_secs(1))
                    .await;
            }
        });
        Self {
            in_call: Voice::global(cx).read(cx).channel_id.is_some(),
            counters: Counters::new(),
            sending: None,
            receiving: None,
            participants: Vec::new(),
            history: HashMap::new(),
            _poll: poll,
        }
    }

    fn apply(&mut self, snapshot: Option<DebugSnapshot>, cx: &mut Context<Self>) {
        let voice = Voice::global(cx).read(cx);
        self.in_call = snapshot.is_some();
        let Some(snapshot) = snapshot else {
            self.history.clear();
            cx.notify();
            return;
        };
        let now = Instant::now();
        self.sending = connection_stats(&snapshot.publisher);
        self.receiving = connection_stats(&snapshot.subscriber);
        self.participants = snapshot
            .participants
            .into_iter()
            .map(|participant| ParticipantRow {
                name: Some(participant.name)
                    .filter(|name| !name.is_empty())
                    .or_else(|| {
                        voice
                            .participant_handle(&participant.identity)
                            .map(|handle| handle.username.clone())
                    })
                    .unwrap_or(participant.identity.clone()),
                identity: participant.identity,
                local: participant.local,
                quality: participant.quality,
                tracks: participant
                    .tracks
                    .into_iter()
                    .map(|track| TrackRow {
                        source: track.source,
                        muted: track.muted,
                        subscribed: track.subscribed,
                        streams: stream_stats(&track.stats, &mut self.counters, now),
                    })
                    .collect(),
            })
            .collect();
        let mut history = HashMap::new();
        for participant in &self.participants {
            for stream in participant.tracks.iter().flat_map(|track| &track.streams) {
                let key = format!("{}:{}", participant.identity, stream.id);
                let mut points = self.history.remove(&key).unwrap_or_default();
                points.push(stream.bitrate.unwrap_or(0.0));
                let excess = points.len().saturating_sub(60);
                points.drain(..excess);
                history.insert(key, points);
            }
        }
        self.history = history;
        cx.notify();
    }

    fn sparkline(points: Vec<f64>, color: Hsla) -> impl IntoElement {
        canvas(
            |_, _, _| {},
            move |bounds, _, window, _| {
                let max = points.iter().copied().fold(1.0, f64::max);
                let mut path = PathBuilder::stroke(px(1.5));
                for (index, value) in points.iter().enumerate() {
                    let at = point(
                        bounds.origin.x + bounds.size.width * (index as f32 / 59.0),
                        bounds.origin.y + bounds.size.height * (1.0 - (value / max) as f32 * 0.9),
                    );
                    if index == 0 {
                        path.move_to(at);
                    } else {
                        path.line_to(at);
                    }
                }
                if let Ok(path) = path.build() {
                    window.paint_path(path, color);
                }
            },
        )
        .w(px(112.0))
        .h(px(20.0))
    }
}

/// One `label  value` pair of the stat grids.
fn stat(label: &'static str, value: String, t: &Tokens) -> Div {
    div()
        .flex()
        .min_w_0()
        .justify_between()
        .gap_3()
        .child(div().text_color(t.muted_foreground).child(label))
        .child(div().truncate().font_family("monospace").child(value))
}

impl Render for VoiceDebugDialog {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme::tokens(cx);
        let header = DialogHeader::new()
            .child(DialogTitle::new().child("Voice debug"))
            .child(
                DialogDescription::new()
                    .child("Live connection statistics for everyone in the call."),
            );
        let body = div()
            .id("voice-debug-body")
            .flex()
            .flex_col()
            .gap_4()
            .min_h_0()
            .flex_1()
            .overflow_y_scroll();
        if !self.in_call {
            return div().flex().flex_col().gap_4().child(header).child(
                div()
                    .text_sm()
                    .text_color(t.muted_foreground)
                    .child("You're not in a call."),
            );
        }

        let (sending, receiving) = (self.sending.clone(), self.receiving.clone());
        let either = |pick: fn(&ConnectionStats) -> Option<String>| {
            sending
                .as_ref()
                .and_then(pick)
                .or_else(|| receiving.as_ref().and_then(pick))
        };
        let connection = [
            ("Round trip", either(|stats| ms(stats.round_trip_ms))),
            ("Route", either(|stats| stats.route.clone())),
            ("Media server", either(|stats| stats.remote_address.clone())),
            (
                "Upload estimate",
                sending
                    .as_ref()
                    .map(|stats| format_bitrate(stats.outgoing_bitrate)),
            ),
        ];
        let summary = div()
            .grid()
            .grid_cols(3)
            .gap_x_6()
            .gap_y(px(6.0))
            .border_1()
            .border_color(t.border)
            .bg(t.muted.opacity(0.2))
            .p_3()
            .text_xs()
            .children(
                connection.map(|(label, value)| stat(label, value.unwrap_or("–".into()), &t)),
            );

        let participants = self.participants.iter().map(|participant| {
            let (quality, color) = quality_label(participant.quality);
            let tracks = participant.tracks.iter().flat_map(|track| {
                let label = source_label(track.source);
                let note = |text: String| {
                    div()
                        .text_xs()
                        .text_color(t.muted_foreground)
                        .child(text)
                        .into_any_element()
                };
                if !track.subscribed {
                    return vec![note(format!("{label}: not watching"))];
                }
                if track.streams.is_empty() {
                    return vec![note(format!("{label}: no stats yet"))];
                }
                track
                    .streams
                    .iter()
                    .map(|stream| {
                        let points = self
                            .history
                            .get(&format!("{}:{}", participant.identity, stream.id))
                            .cloned()
                            .unwrap_or_default();
                        let detail = format!(
                            " · {}{}{}",
                            if stream.direction == Some(Direction::Send) {
                                "sending"
                            } else {
                                "receiving"
                            },
                            stream
                                .layer
                                .as_ref()
                                .map(|layer| format!(" · layer {layer}"))
                                .unwrap_or_default(),
                            if track.muted { " · muted" } else { "" },
                        );
                        div()
                            .bg(t.muted.opacity(0.2))
                            .p(px(10.0))
                            .child(
                                div()
                                    .mb(px(6.0))
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .gap_3()
                                    .child(
                                        div()
                                            .flex()
                                            .text_xs()
                                            .font_weight(FontWeight::MEDIUM)
                                            .child(label)
                                            .child(
                                                div()
                                                    .font_weight(FontWeight::NORMAL)
                                                    .text_color(t.muted_foreground)
                                                    .child(detail),
                                            ),
                                    )
                                    .when(points.len() > 1, |row| {
                                        row.child(Self::sparkline(points, t.primary))
                                    }),
                            )
                            .child(
                                div()
                                    .grid()
                                    .grid_cols(3)
                                    .gap_x_6()
                                    .gap_y_1()
                                    .text_xs()
                                    .children(fields(stream).into_iter().filter_map(
                                        |(label, value)| value.map(|value| stat(label, value, &t)),
                                    )),
                            )
                            .into_any_element()
                    })
                    .collect()
            });
            let tracks: Vec<AnyElement> = tracks.collect();
            div()
                .flex()
                .flex_col()
                .gap_2()
                .border_1()
                .border_color(t.border)
                .p_3()
                .child(
                    div()
                        .flex()
                        .items_baseline()
                        .justify_between()
                        .gap_3()
                        .child(
                            div()
                                .flex()
                                .gap_1()
                                .truncate()
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .child(participant.name.clone())
                                .when(participant.local, |name| {
                                    name.child(div().text_color(t.muted_foreground).child("(you)"))
                                }),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(rgb(color))
                                .child(format!("{quality} connection")),
                        ),
                )
                .map(|section| {
                    if tracks.is_empty() {
                        section.child(
                            div()
                                .text_xs()
                                .text_color(t.muted_foreground)
                                .child("Not sending anything."),
                        )
                    } else {
                        section.children(tracks)
                    }
                })
        });
        let participants: Vec<Div> = participants.collect();

        div()
            .flex()
            .flex_col()
            .gap_4()
            .size_full()
            .min_h_0()
            .child(header)
            .child(body.child(summary).children(participants))
    }
}
