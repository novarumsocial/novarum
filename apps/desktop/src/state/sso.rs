// Port of apps/frontend/src/lib/sso.svelte.ts. There's no webview here, so the provider opens in
// the browser and comes back through a `novarum://sso` link (see desktop/links.rs).
use std::{sync::Mutex, time::Duration};

use gpui_kit::*;
use serde::Deserialize;
use serde_json::json;

use crate::{
    api::{self, AnchorAuthInfo},
    desktop,
};

const REDIRECT_URI: &str = "novarum://sso";

#[derive(Debug, Clone)]
pub struct PendingSignOn {
    pub verifier: String,
    pub redirect: Option<String>,
}

// the verifier never leaves the app: only this app can redeem what the provider sends back
static PENDING: Mutex<Option<PendingSignOn>> = Mutex::new(None);

#[derive(Deserialize)]
struct Authorization {
    url: String,
    verifier: String,
}

/// Sends the user to the provider. Resolves to an error message, or `None` once the browser is open.
pub fn start_sign_on(
    provider: String,
    link: bool,
    redirect: Option<String>,
    cx: &mut App,
) -> Task<Option<String>> {
    desktop::links::register_scheme();
    cx.spawn(async move |cx| {
        let authorization = api::post::<Authorization>(
            "/auth/sso/authorize",
            json!({ "provider": provider, "redirectUri": REDIRECT_URI, "link": link }),
        )
        .await;
        match authorization {
            Err(error) => Some(api::error_message(
                &error.body,
                "Could not start signing in.",
            )),
            Ok(data) => {
                *PENDING.lock().unwrap() = Some(PendingSignOn {
                    verifier: data.verifier,
                    redirect,
                });
                cx.update(|cx| desktop::open_url(&data.url, cx));
                None
            }
        }
    })
}

pub fn pending_sign_on() -> Option<PendingSignOn> {
    PENDING.lock().unwrap().clone()
}

pub fn clear_sign_on() {
    *PENDING.lock().unwrap() = None;
}

/// `serverAuth`: the sign-up rules and providers of whatever home server is typed in, refetched
/// as it changes.
#[derive(Default)]
pub struct ServerAuth {
    pub info: Option<AnchorAuthInfo>,
    pub loading: bool,
    task: Option<Task<()>>,
}

impl ServerAuth {
    /// Looks `home_server` up after a pause in typing; a newer call drops the older lookup.
    pub fn watch<V: 'static>(
        view: &mut V,
        field: fn(&mut V) -> &mut ServerAuth,
        home_server: String,
        cx: &mut Context<V>,
    ) {
        let state = field(view);
        state.loading = !home_server.trim().is_empty();
        state.task = Some(cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(400))
                .await;
            let info = api::get_anchor_info(home_server)
                .await
                .ok()
                .map(|info| info.auth);
            let _ = this.update(cx, |view, cx| {
                let state = field(view);
                state.info = info;
                state.loading = false;
                cx.notify();
            });
        }));
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use crate::{api::AnchorInfo, state::session::SignOnResult};

    #[test]
    fn reads_exchange_results() {
        let parse = |value| serde_json::from_value::<SignOnResult>(value).unwrap();
        assert_eq!(
            parse(json!({ "status": "linked", "provider": "github" })),
            SignOnResult::Linked
        );
        assert_eq!(
            parse(json!({ "status": "login", "user": { "id": "u" } })),
            SignOnResult::Login
        );
        assert_eq!(
            parse(json!({
                "status": "signup",
                "provider": "GitHub",
                "username": null,
                "displayName": "Alice",
                "email": "alice@example.com",
            })),
            SignOnResult::Signup {
                provider: "GitHub".into(),
                username: None,
                display_name: Some("Alice".into()),
                email: "alice@example.com".into(),
            }
        );
    }

    #[test]
    fn older_servers_have_password_signups_only() {
        let info: AnchorInfo = serde_json::from_value(json!({
            "maxFileSize": 10,
            "homeserver": "novarum.me",
            "baseUrl": "https://anchor.novarum.me",
        }))
        .unwrap();
        assert!(info.auth.password_signup);
        assert!(!info.auth.invite_only);
        assert!(info.auth.providers.is_empty());
    }
}
