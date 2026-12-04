// Port of apps/frontend/src/lib/components/screen-share-quality.svelte.
use gpui_kit::component::{
    IndexPath,
    select::{Select, SelectEvent, SelectState},
};

use crate::prelude::*;

use crate::state::{
    settings::{SCREEN_SHARE_FRAME_RATES, ScreenShareResolution, SettingsStore},
    voice::Voice,
};

type Picker = Entity<SelectState<Vec<&'static str>>>;

const FRAME_RATE_LABELS: [&str; 3] = ["15 FPS", "30 FPS", "60 FPS"];

fn resolution_labels() -> Vec<&'static str> {
    ScreenShareResolution::ALL
        .map(|resolution| resolution.label())
        .to_vec()
}

fn frame_rate_label(frame_rate: u32) -> &'static str {
    SCREEN_SHARE_FRAME_RATES
        .iter()
        .position(|rate| *rate == frame_rate)
        .map_or(FRAME_RATE_LABELS[1], |index| FRAME_RATE_LABELS[index])
}

pub struct ScreenShareQuality {
    resolution: Picker,
    frame_rate: Picker,
    _subscriptions: Vec<Subscription>,
}

impl ScreenShareQuality {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let settings = SettingsStore::get(cx);
        let picker = |items: Vec<&'static str>,
                      selected: &str,
                      window: &mut Window,
                      cx: &mut Context<Self>| {
            let index = items.iter().position(|item| *item == selected);
            cx.new(|cx| {
                SelectState::new(
                    items,
                    index.map(|row| IndexPath::default().row(row)),
                    window,
                    cx,
                )
            })
        };
        let resolution = picker(
            resolution_labels(),
            settings.screen_share_resolution.label(),
            window,
            cx,
        );
        let frame_rate = picker(
            FRAME_RATE_LABELS.to_vec(),
            frame_rate_label(settings.screen_share_frame_rate),
            window,
            cx,
        );

        let subscriptions = vec![
            cx.subscribe(
                &resolution,
                |_, _, event: &SelectEvent<Vec<&'static str>>, cx| {
                    let SelectEvent::Confirm(Some(label)) = event else {
                        return;
                    };
                    let Some(resolution) = ScreenShareResolution::ALL
                        .into_iter()
                        .find(|resolution| resolution.label() == *label)
                    else {
                        return;
                    };
                    let frame_rate = SettingsStore::get(cx).screen_share_frame_rate;
                    Voice::global(cx).update(cx, |voice, cx| {
                        voice.set_screen_share_quality(resolution, frame_rate, cx)
                    });
                },
            ),
            cx.subscribe(
                &frame_rate,
                |_, _, event: &SelectEvent<Vec<&'static str>>, cx| {
                    let SelectEvent::Confirm(Some(label)) = event else {
                        return;
                    };
                    let Some(index) = FRAME_RATE_LABELS.iter().position(|item| item == label)
                    else {
                        return;
                    };
                    let resolution = SettingsStore::get(cx).screen_share_resolution;
                    Voice::global(cx).update(cx, |voice, cx| {
                        voice.set_screen_share_quality(
                            resolution,
                            SCREEN_SHARE_FRAME_RATES[index],
                            cx,
                        )
                    });
                },
            ),
            // the same picker shows in settings and in the call, so each follows the others
            cx.observe_in(&SettingsStore::global(cx), window, |this, _, window, cx| {
                let settings = SettingsStore::get(cx);
                this.resolution.update(cx, |select, cx| {
                    select.set_selected_value(&settings.screen_share_resolution.label(), window, cx)
                });
                this.frame_rate.update(cx, |select, cx| {
                    select.set_selected_value(
                        &frame_rate_label(settings.screen_share_frame_rate),
                        window,
                        cx,
                    )
                });
            }),
        ];
        Self {
            resolution,
            frame_rate,
            _subscriptions: subscriptions,
        }
    }
}

impl Render for ScreenShareQuality {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme::tokens(cx);
        let field = |label: &'static str, picker: &Picker| {
            div()
                .flex()
                .flex_col()
                .gap(px(6.0))
                .child(div().text_xs().text_color(t.foreground).child(label))
                .child(Select::new(picker).text_xs().w_full())
        };
        div()
            .grid()
            .grid_cols(2)
            .gap_3()
            .w_full()
            .child(field("Resolution", &self.resolution))
            .child(field("Frame rate", &self.frame_rate))
    }
}
