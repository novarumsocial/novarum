// Port of apps/frontend/src/routes/sso/+page.svelte: where a sign-on comes back to.
use crate::prelude::*;
use gpui_kit::component::input::{Input, InputEvent, InputState};

use crate::{
    api,
    state::{
        router::{self, Router},
        session::{LoginResult, Session, SignOnResult},
        sso::{self, PendingSignOn},
    },
    views::{auth::auth_backdrop, login::validate_username},
};

struct Signup {
    provider: String,
    email: String,
}

pub struct SsoPage {
    code: Option<String>,
    pending: Option<PendingSignOn>,
    next: String,
    error: String,
    signup: Option<Signup>,
    username: Entity<InputState>,
    display_name: Entity<InputState>,
    loading: bool,
    _subscriptions: Vec<Subscription>,
}

impl SsoPage {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let router = Router::global(cx).read(cx);
        let code = router.param("code");
        let error = router.param("error").unwrap_or_default();
        let pending = sso::pending_sign_on();
        let next = router::safe_redirect(pending.as_ref().and_then(|p| p.redirect.as_deref()));

        let username = cx.new(|cx| InputState::new(window, cx).placeholder("username"));
        let display_name = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Shown instead of your handle")
                .validate(|value, _| value.chars().count() <= 64)
        });
        let _subscriptions =
            [&username, &display_name]
                .map(|input| {
                    cx.subscribe_in(input, window, |this, _, event: &InputEvent, window, cx| {
                        match event {
                            InputEvent::PressEnter { .. } => this.create_account(window, cx),
                            _ => cx.notify(),
                        }
                    })
                })
                .into();

        let mut this = Self {
            code,
            pending,
            next,
            error,
            signup: None,
            username,
            display_name,
            loading: false,
            _subscriptions,
        };
        this.finish(window, cx);
        this
    }

    fn finish(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.error.is_empty() {
            return sso::clear_sign_on();
        }
        let (Some(code), Some(pending)) = (self.code.clone(), self.pending.clone()) else {
            self.error =
                "This sign-in was started somewhere else. Start again from this app.".into();
            return;
        };
        let finish = Session::finish_sign_on(code, pending.verifier, cx);
        cx.spawn_in(window, async move |this, cx| {
            let result = finish.await;
            let _ = this.update_in(cx, |this, window, cx| {
                match result {
                    SignOnResult::Error(error) => {
                        this.error = error;
                        sso::clear_sign_on();
                    }
                    SignOnResult::Signup {
                        provider,
                        username,
                        display_name,
                        email,
                    } => {
                        this.signup = Some(Signup { provider, email });
                        this.username.update(cx, |input, cx| {
                            input.set_value(username.unwrap_or_default(), window, cx)
                        });
                        this.display_name.update(cx, |input, cx| {
                            input.set_value(display_name.unwrap_or_default(), window, cx)
                        });
                    }
                    SignOnResult::Login => {
                        sso::clear_sign_on();
                        crate::app::restart_session(cx);
                        router::goto(&this.next, cx);
                    }
                    SignOnResult::Linked => {
                        sso::clear_sign_on();
                        router::goto(&this.next, cx);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn username(&self, cx: &App) -> String {
        self.username.read(cx).value().to_string()
    }

    fn create_account(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        let username = self.username(cx);
        let (Some(code), Some(pending)) = (self.code.clone(), self.pending.clone()) else {
            return;
        };
        if self.loading || self.signup.is_none() || validate_username(&username).is_some() {
            return;
        }
        self.loading = true;
        self.error.clear();
        cx.notify();
        let display_name = self.display_name.read(cx).value().trim().to_string();
        let signup = Session::sign_on_signup(
            code,
            pending.verifier,
            username,
            Some(display_name).filter(|name| !name.is_empty()),
            cx,
        );
        cx.spawn(async move |this, cx| {
            let result = signup.await;
            let _ = this.update(cx, |this, cx| {
                this.loading = false;
                match result {
                    LoginResult::Err(error) => this.error = error,
                    _ => {
                        sso::clear_sign_on();
                        crate::app::restart_session(cx);
                        router::goto(&this.next, cx);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn render_signup(&self, signup: &Signup, cx: &mut Context<Self>) -> AnyElement {
        let t = Tokens::dark();
        let username = self.username(cx);
        let invalid = !username.is_empty() && validate_username(&username).is_some();
        let content = div()
            .flex()
            .flex_col()
            .gap_5()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(ui::label("Handle"))
                    .child(
                        Input::new(&self.username)
                            .text_xs()
                            .prefix(div().text_color(t.muted_foreground).child("@"))
                            .suffix(
                                div()
                                    .max_w(px(160.0))
                                    .truncate()
                                    .text_color(t.muted_foreground)
                                    .child(format!(":{}", api::anchor().home_server)),
                            ),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(if invalid {
                                t.destructive
                            } else {
                                t.muted_foreground
                            })
                            .child(
                                "2 to 32 letters, numbers, dots or underscores. You can't change it later.",
                            ),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .items_baseline()
                            .justify_between()
                            .child(ui::label("Display name"))
                            .child(div().text_xs().text_color(t.muted_foreground).child("Optional")),
                    )
                    .child(Input::new(&self.display_name).text_xs()),
            )
            .child(
                Button::new("create-account")
                    .primary()
                    .large()
                    .w_full()
                    .disabled(self.loading || validate_username(&username).is_some())
                    .when(self.loading, |b| b.loading(true).label("Creating account…"))
                    .when(!self.loading, |b| b.label("Create account"))
                    .on_click(cx.listener(|this, _, window, cx| this.create_account(window, cx))),
            )
            .when(!self.error.is_empty(), |form| {
                form.child(ui::error_text(self.error.clone(), cx))
            });
        let email = if signup.email.is_empty() {
            String::new()
        } else {
            format!(" as {}", signup.email)
        };
        auth_backdrop(
            "Choose your handle",
            &format!(
                "Signed in with {}{email}. This is how people will find and mention you.",
                signup.provider
            ),
            content,
            div(),
            cx,
        )
    }
}

impl Render for SsoPage {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(signup) = &self.signup {
            return self.render_signup(signup, cx);
        }
        if !self.error.is_empty() {
            return auth_backdrop(
                "Could not sign you in",
                &self.error.clone(),
                div().flex().justify_center().child(
                    Button::new("back-to-login")
                        .outline()
                        .label("Back to sign in")
                        .on_click(|_, _, cx| router::goto("/login", cx)),
                ),
                div(),
                cx,
            );
        }
        let t = Tokens::dark();
        auth_backdrop(
            "Signing you in…",
            "",
            div()
                .flex()
                .items_center()
                .justify_center()
                .gap_2()
                .py_4()
                .text_sm()
                .text_color(t.muted_foreground)
                .child(ui::spinner("signing-in"))
                .child("Finishing up with your sign-on provider."),
            div(),
            cx,
        )
    }
}
