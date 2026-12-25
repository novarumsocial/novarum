// The `novarum://` links a browser hands back to the app, standing in for the web app's /sso
// redirect (apps/electron's sign-on window caught it instead). macOS delivers them as open-url
// events (Info.plist claims the scheme); Linux and Windows launch Novarum again with the link as
// an argument, which the single-instance knock forwards to the running app.
use std::sync::{Mutex, OnceLock};

use gpui_kit::*;

use super::{Action, Actions};
use crate::state::router;

pub const SCHEME: &str = "novarum";

static ACTIONS: OnceLock<Actions> = OnceLock::new();
// links that arrive before the app is ready to route them
static QUEUED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The link this launch was started with, if any.
pub fn from_args() -> Option<String> {
    std::env::args().find(|arg| arg.starts_with(&format!("{SCHEME}://")))
}

pub fn open(url: String) {
    match ACTIONS.get() {
        Some(actions) => {
            let _ = actions.unbounded_send(Action::Open(url));
        }
        None => QUEUED.lock().unwrap().push(url),
    }
}

pub(super) fn listen(actions: Actions) {
    let _ = ACTIONS.set(actions.clone());
    for url in QUEUED.lock().unwrap().drain(..) {
        let _ = actions.unbounded_send(Action::Open(url));
    }
}

/// `novarum://sso?code=…` opens /sso with the same query, like the provider's redirect on the web.
pub fn route(url: &str) -> Option<String> {
    let url = url::Url::parse(url).ok()?;
    (url.scheme() == SCHEME && url.host_str() == Some("sso"))
        .then(|| format!("/sso?{}", url.query().unwrap_or_default()))
}

pub(super) fn handle(url: &str, cx: &mut App) {
    if let Some(path) = route(url) {
        router::goto(path, cx);
        super::show_main_window(cx);
    }
}

/// Makes this executable the handler of `novarum://`, so a sign-on can come back to it. Packaged
/// macOS apps claim the scheme in their Info.plist instead.
pub fn register_scheme() {
    std::thread::spawn(|| {
        if let Err(error) = register() {
            eprintln!("Could not register the {SCHEME}:// links: {error}");
        }
    });
}

#[cfg(target_os = "linux")]
fn register() -> std::io::Result<()> {
    let exec = std::env::var("APPIMAGE")
        .map(std::path::PathBuf::from)
        .or_else(|_| std::env::current_exe())?;
    let name = "novarum-url-handler.desktop";
    let dir = dirs::data_dir()
        .ok_or_else(|| std::io::Error::other("no data dir"))?
        .join("applications");
    std::fs::create_dir_all(&dir)?;
    std::fs::write(
        dir.join(name),
        format!(
            "[Desktop Entry]\nType=Application\nName=Novarum\nExec=\"{}\" %u\nIcon=novarum\nNoDisplay=true\nMimeType=x-scheme-handler/{SCHEME};\n",
            exec.display()
        ),
    )?;
    std::process::Command::new("xdg-mime")
        .args(["default", name, &format!("x-scheme-handler/{SCHEME}")])
        .status()?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn register() -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let exe = std::env::current_exe()?;
    let key = format!(r"HKCU\Software\Classes\{SCHEME}");
    let command_key = format!(r"{key}\shell\open\command");
    let command = format!("\"{}\" \"%1\"", exe.display());
    for args in [
        vec![key.as_str(), "/ve", "/d", "URL:Novarum"],
        vec![key.as_str(), "/v", "URL Protocol", "/d", ""],
        vec![command_key.as_str(), "/ve", "/d", command.as_str()],
    ] {
        std::process::Command::new("reg")
            .arg("add")
            .args(args)
            .arg("/f")
            .creation_flags(CREATE_NO_WINDOW)
            .status()?;
    }
    Ok(())
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn register() -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::route;

    #[test]
    fn routes_sign_on_links() {
        assert_eq!(
            route("novarum://sso?code=abc&x=1").as_deref(),
            Some("/sso?code=abc&x=1")
        );
        assert_eq!(
            route("novarum://sso?error=denied").as_deref(),
            Some("/sso?error=denied")
        );
        assert_eq!(route("novarum://elsewhere?code=abc"), None);
        assert_eq!(route("https://sso?code=abc"), None);
    }
}
