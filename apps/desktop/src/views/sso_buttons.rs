// Port of apps/frontend/src/lib/components/sso-buttons.svelte.
use crate::prelude::*;

use crate::{
    api::{self, SsoProvider},
    state::sso,
};

pub struct SsoButtons {
    home_server: String,
    providers: Vec<SsoProvider>,
    redirect: Option<String>,
    pending: Option<String>,
    error: String,
}

impl SsoButtons {
    pub fn new(redirect: Option<String>) -> Self {
        Self {
            home_server: String::new(),
            providers: vec![],
            redirect,
            pending: None,
            error: String::new(),
        }
    }

    pub fn set_server(
        &mut self,
        home_server: String,
        providers: Vec<SsoProvider>,
        cx: &mut Context<Self>,
    ) {
        if self.home_server != home_server || self.providers != providers {
            self.home_server = home_server;
            self.providers = providers;
            cx.notify();
        }
    }

    fn sign_on(&mut self, provider: String, cx: &mut Context<Self>) {
        self.pending = Some(provider.clone());
        self.error.clear();
        cx.notify();
        let home_server = self.home_server.clone();
        let redirect = self.redirect.clone();
        cx.spawn(async move |this, cx| {
            let error = match api::set_home_server(&home_server).await {
                Err(error) => Some(error),
                Ok(()) => {
                    cx.update(|cx| sso::start_sign_on(provider, false, redirect, cx))
                        .await
                }
            };
            let _ = this.update(cx, |this, cx| {
                this.pending = None;
                this.error = error.unwrap_or_default();
                cx.notify();
            });
        })
        .detach();
    }
}

impl Render for SsoButtons {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.providers.is_empty() {
            return div();
        }
        // the auth pages are always dark
        let t = Tokens::dark();
        let separator = || div().flex_1().h(px(1.0)).bg(t.border);
        let buttons = self.providers.clone().into_iter().map(|provider| {
            let pending = self.pending.as_ref() == Some(&provider.id);
            let logo = provider
                .icon_dark
                .as_ref()
                .or(provider.icon.as_ref())
                .and_then(|url| ui::image::remote_img(url, cx));
            let leading = if pending {
                ui::spinner(SharedString::from(format!("sso-{}", provider.id))).into_any_element()
            } else if let Some(logo) = logo {
                div().size_4().child(logo).into_any_element()
            } else {
                icon("key-round").size_4().into_any_element()
            };
            Button::new(SharedString::from(format!("sso-{}", provider.id)))
                .outline()
                .large()
                .w_full()
                .disabled(self.pending.is_some())
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(leading)
                        .child(format!("Continue with {}", provider.name)),
                )
                .on_click(cx.listener(move |this, _, _, cx| this.sign_on(provider.id.clone(), cx)))
        });

        div()
            .child(
                div()
                    .my_5()
                    .flex()
                    .items_center()
                    .gap_3()
                    .child(separator())
                    .child(div().text_xs().text_color(t.muted_foreground).child("or"))
                    .child(separator()),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .children(buttons)
                    .when(!self.error.is_empty(), |list| {
                        list.child(ui::error_text(self.error.clone(), cx))
                    }),
            )
    }
}
