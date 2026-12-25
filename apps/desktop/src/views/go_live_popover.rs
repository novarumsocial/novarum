// Port of apps/frontend/src/lib/components/go-live-popover.svelte: wraps a share button. While not
// sharing it opens a quality picker with a Go live button, while sharing it stops the share.
use gpui_kit::component::popover::Popover;

use crate::prelude::*;

use crate::{
    state::voice::Voice, ui::trigger::Trigger, views::screen_share_quality::ScreenShareQuality,
};

pub fn go_live_popover(
    id: &'static str,
    trigger: Trigger,
    quality: Entity<ScreenShareQuality>,
    anchor: Anchor,
    on_open_change: impl Fn(&bool, &mut Window, &mut App) + 'static,
    cx: &App,
) -> AnyElement {
    if Voice::global(cx).read(cx).self_screen_share {
        return trigger
            .on_click(|_, _, cx| {
                Voice::global(cx).update(cx, |voice, cx| voice.set_screen_share(false, cx))
            })
            .into_any_element();
    }
    Popover::new(id)
        .anchor(anchor)
        .w(px(256.0))
        .gap_3()
        .on_open_change(on_open_change)
        .trigger(trigger)
        .content(move |_, _, cx| {
            div()
                .flex()
                .flex_col()
                .w_full()
                .gap_3()
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::MEDIUM)
                        .child("Share your screen"),
                )
                .child(quality.clone())
                .child(
                    Button::new("go-live")
                        .primary()
                        .w_full()
                        .icon(icon("monitor-up"))
                        .label("Go live")
                        .on_click(cx.listener(|state, _, window, cx| {
                            state.dismiss(window, cx);
                            Voice::global(cx)
                                .update(cx, |voice, cx| voice.set_screen_share(true, cx));
                        })),
                )
        })
        .into_any_element()
}
