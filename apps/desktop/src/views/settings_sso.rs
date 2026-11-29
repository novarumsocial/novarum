// Port of apps/frontend/src/lib/components/settings-sso.svelte: the sign-on providers linked to
// this account, and dropping the password once one is.
use gpui_kit::component::input::{Input, InputState};
use serde::Deserialize;
use serde_json::json;

use crate::prelude::*;
use crate::{
    api,
    state::{router::Router, sso},
    views::{settings_group::settings_group, settings_row::settings_row},
};

#[derive(Debug, Clone, Deserialize)]
struct Identity {
    provider: String,
    name: String,
    email: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identities {
    has_password: bool,
    identities: Vec<Identity>,
}

pub struct SettingsSso {
    linked: Option<Identities>,
    busy: Option<String>,
    error: String,
    password: Entity<InputState>,
    _password_changed: Subscription,
}

impl SettingsSso {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let password = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Current password")
                .masked(true)
        });
        let _password_changed = cx.observe(&password, |_, _, cx| cx.notify());
        let mut this = Self {
            linked: None,
            busy: None,
            error: String::new(),
            password,
            _password_changed,
        };
        this.load(cx);
        this
    }

    /// Accounts made through single sign-on have no password, so no two-step verification of
    /// their own.
    pub fn passwordless(&self) -> bool {
        self.linked
            .as_ref()
            .is_some_and(|linked| !linked.has_password)
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            let result = api::get::<Identities>("/auth/sso/identities").await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(linked) => this.linked = Some(linked),
                    Err(error) => this.error = api::error_message(&error.body, "Could not load."),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn link(&mut self, provider: String, cx: &mut Context<Self>) {
        self.busy = Some(provider.clone());
        self.error.clear();
        cx.notify();
        let redirect = Router::global(cx).read(cx).path.clone();
        let start = sso::start_sign_on(provider, true, Some(redirect), cx);
        cx.spawn(async move |this, cx| {
            let error = start.await;
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                this.error = error.unwrap_or_default();
                cx.notify();
            });
        })
        .detach();
    }

    fn unlink(&mut self, provider: String, cx: &mut Context<Self>) {
        self.busy = Some(provider.clone());
        self.error.clear();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result =
                api::delete::<api::Ignored>(format!("/auth/sso/identities/{provider}")).await;
            let _ = this.update(cx, |this, cx| {
                if let Err(error) = result {
                    this.error = api::error_message(&error.body, "Could not unlink.");
                }
                this.busy = None;
                this.load(cx);
            });
        })
        .detach();
    }

    // the email stays on file, so a password reset can always bring a password back
    fn remove_password(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let password = self.password.read(cx).value().to_string();
        self.busy = Some("password".into());
        self.error.clear();
        cx.notify();
        cx.spawn_in(window, async move |this, cx| {
            let result =
                api::delete_with::<api::Ignored>("/auth/password", json!({ "password": password }))
                    .await;
            let _ = this.update_in(cx, |this, window, cx| {
                match result {
                    Err(error) => {
                        this.error =
                            api::error_message(&error.body, "Could not remove your password.")
                    }
                    Ok(_) => this
                        .password
                        .update(cx, |input, cx| input.set_value("", window, cx)),
                }
                this.busy = None;
                this.load(cx);
            });
        })
        .detach();
    }
}

impl Render for SettingsSso {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(linked) = self.linked.clone() else {
            return div();
        };
        let anchor = api::anchor();
        // configured providers first, then ones linked before the server dropped them
        let rows: Vec<(String, String)> = anchor
            .auth
            .providers
            .iter()
            .map(|provider| (provider.id.clone(), provider.name.clone()))
            .chain(
                linked
                    .identities
                    .iter()
                    .filter(|identity| {
                        !anchor
                            .auth
                            .providers
                            .iter()
                            .any(|provider| provider.id == identity.provider)
                    })
                    .map(|identity| (identity.provider.clone(), identity.name.clone())),
            )
            .collect();
        if rows.is_empty() {
            return div();
        }
        let t = theme::tokens(cx);
        let busy = self.busy.is_some();

        let mut items: Vec<AnyElement> = rows
            .into_iter()
            .map(|(id, name)| {
                let identity = linked.identities.iter().find(|i| i.provider == id);
                let description = identity.map(|identity| {
                    SharedString::from(match &identity.email {
                        Some(email) => format!("Linked as {email}"),
                        None => "Linked".into(),
                    })
                });
                let button_id = SharedString::from(format!("sso-{id}"));
                let control = if identity.is_some() {
                    Button::new(button_id)
                        .outline()
                        .small()
                        .disabled(busy)
                        .label("Unlink")
                        .on_click(cx.listener(move |this, _, _, cx| this.unlink(id.clone(), cx)))
                } else {
                    Button::new(button_id)
                        .primary()
                        .small()
                        .disabled(busy)
                        .label("Link")
                        .on_click(cx.listener(move |this, _, _, cx| this.link(id.clone(), cx)))
                };
                settings_row(name, description, false, control, cx)
            })
            .collect();

        if linked.has_password && !linked.identities.is_empty() {
            let empty = self.password.read(cx).value().is_empty();
            items.push(settings_row(
                "Remove password",
                Some(
                    "Sign in only with a linked provider. Two-step verification is turned off, and a password reset can bring a password back."
                        .into(),
                ),
                true,
                div()
                    .flex()
                    .gap_2()
                    .child(div().flex_1().child(Input::new(&self.password).text_xs().h_9()))
                    .child(
                        Button::new("remove-password")
                            .danger()
                            .small()
                            .disabled(busy || empty)
                            .label("Remove")
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.remove_password(window, cx)
                            })),
                    ),
                cx,
            ));
        }
        if !self.error.is_empty() {
            items.push(
                div()
                    .px_4()
                    .py_3()
                    .text_xs()
                    .text_color(t.destructive)
                    .child(self.error.clone())
                    .into_any_element(),
            );
        }

        settings_group(
            Some("Single sign-on"),
            Some(&format!(
                "Accounts you can sign in to {} with.",
                anchor.home_server
            )),
            items,
            cx,
        )
    }
}
