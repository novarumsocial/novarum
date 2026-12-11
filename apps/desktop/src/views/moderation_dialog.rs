// Port of apps/frontend/src/lib/components/moderation-dialog.svelte: the one confirm dialog for
// leaving, kicking and banning.
use gpui_kit::component::{
    WindowExt,
    dialog::{DialogDescription, DialogHeader, DialogTitle},
    input::{Textarea, TextareaState},
};

use crate::prelude::*;

use crate::state::moderation::{Pending, perform, performed};

pub struct ModerationDialog {
    pending: Pending,
    reason: Entity<TextareaState>,
    busy: bool,
    error: Option<String>,
}

pub fn open_moderation(pending: Pending, window: &mut Window, cx: &mut App) {
    let view = cx.new(|cx| ModerationDialog {
        pending,
        reason: cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(3, 6)
                .placeholder("Only moderators of this server can see it")
        }),
        busy: false,
        error: None,
    });
    crate::ui::open_dialog(window, cx, move |dialog, _, _| {
        dialog.w(px(448.0)).p_6().child(view.clone())
    });
}

/// The dialog's title, description and confirm button label.
fn copy(pending: &Pending) -> (String, String, &'static str) {
    match pending {
        Pending::Leave(server) => (
            format!("Leave {}?", server.name),
            "You'll need a new invite to join again.".into(),
            "Leave server",
        ),
        Pending::Kick(server, member) => (
            format!("Kick {}?", member.name()),
            format!(
                "{} will be removed from {}. They can join again with an invite.",
                member.name(),
                server.name
            ),
            "Kick",
        ),
        Pending::Ban(server, member) => (
            format!("Ban {}?", member.name()),
            format!(
                "{} will be removed from {} and can't join again until you lift the ban.",
                member.name(),
                server.name
            ),
            "Ban",
        ),
    }
}

impl ModerationDialog {
    fn confirm(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.busy = true;
        cx.notify();
        let pending = self.pending.clone();
        let reason = self.reason.read(cx).value().trim().to_string();
        cx.spawn_in(window, async move |this, cx| {
            let result = perform(&pending, reason).await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.busy = false;
                match result {
                    Ok(()) => {
                        window.close_dialog(cx);
                        performed(&pending, cx);
                    }
                    Err(error) => this.error = Some(error),
                }
                cx.notify();
            });
        })
        .detach();
    }
}

impl Render for ModerationDialog {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme::tokens(cx);
        let (title, description, action) = copy(&self.pending);
        div()
            .flex()
            .flex_col()
            .gap_4()
            .child(
                DialogHeader::new()
                    .child(DialogTitle::new().child(title))
                    .child(DialogDescription::new().child(description)),
            )
            .when(matches!(self.pending, Pending::Ban(..)), |dialog| {
                dialog.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(6.0))
                        .child(
                            div()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .child("Reason ")
                                .child(div().text_color(t.muted_foreground).child("(optional)")),
                        )
                        .child(Textarea::new(&self.reason).text_sm()),
                )
            })
            .when_some(self.error.clone(), |dialog, error| {
                dialog.child(div().text_xs().text_color(t.destructive).child(error))
            })
            .child(
                div()
                    .flex()
                    .justify_end()
                    .gap_2()
                    .child(
                        Button::new("cancel")
                            .outline()
                            .label("Cancel")
                            .on_click(|_, window, cx| window.close_dialog(cx)),
                    )
                    .child(
                        Button::new("confirm")
                            .danger()
                            .disabled(self.busy)
                            .label(action)
                            .on_click(cx.listener(|this, _, window, cx| this.confirm(window, cx))),
                    ),
            )
    }
}
