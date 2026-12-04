// The window's content: +layout.svelte plus SvelteKit's router picking the page.
use crate::prelude::*;

use crate::{
    state::{
        self,
        router::{Page, Router},
    },
    theme, views,
};

pub struct AppRoot {
    page: Option<Page>,
    view: Option<AnyView>,
    generation: usize,
    focus: FocusHandle,
    _router: Subscription,
    _fullscreen: Subscription,
}

/// Bumped by `restart_session`, the desktop's `window.location.href = '/'`.
#[derive(Default)]
struct Generation(usize);
impl Global for Generation {}

impl AppRoot {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let router = Router::global(cx);
        let _router = cx.observe_in(&router, window, |this, _, window, cx| this.sync(window, cx));
        // leaving fullscreen through the window manager also ends a fullscreen video
        let _fullscreen = cx.observe_window_bounds(window, |_, window, cx| {
            let media = crate::media::Media::global(cx);
            if media.read(cx).fullscreen().is_some() && !window.is_fullscreen() {
                media.update(cx, |media, cx| media.set_fullscreen(false, window, cx));
            }
        });
        let mut this = Self {
            page: None,
            view: None,
            generation: 0,
            focus: cx.focus_handle(),
            _router,
            _fullscreen,
        };
        this.sync(window, cx);
        this
    }

    fn sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let page = Router::global(cx).read(cx).page();
        let generation = cx.default_global::<Generation>().0;
        let same_page = match (&self.page, &page) {
            // the shell follows /guilds/... routes itself
            (Some(Page::Guilds(_)), Page::Guilds(_)) => true,
            (Some(old), new) => old == new,
            (None, _) => false,
        };
        if same_page && generation == self.generation && self.view.is_some() {
            return;
        }
        self.generation = generation;
        self.view = Some(views::page_view(&page, window, cx));
        self.page = Some(page);
        cx.notify();
    }
}

/// Signs into another account (or back in): drops every store and boots the shell again.
pub fn restart_session(cx: &mut App) {
    state::reset(cx);
    cx.default_global::<Generation>().0 += 1;
    state::router::goto("/guilds", cx);
    Router::global(cx).update(cx, |_, cx| cx.notify());
}

/// the window manager already draws a title bar on Linux, so ours would stack under it
fn server_decorated(window: &Window) -> bool {
    cfg!(target_os = "linux") && !matches!(window.window_decorations(), Decorations::Client { .. })
}

impl Render for AppRoot {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        static FIRST: std::sync::Once = std::sync::Once::new();
        FIRST.call_once(|| crate::startup::mark("first frame"));
        let t = theme::tokens(cx);
        let video = views::video_player::fullscreen_video(cx);
        if video.is_some() && !self.focus.is_focused(window) {
            window.focus(&self.focus, cx);
        }
        div()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|_, event: &KeyDownEvent, window, cx| {
                let media = crate::media::Media::global(cx);
                if event.keystroke.key == "escape" && media.read(cx).fullscreen().is_some() {
                    media.update(cx, |media, cx| media.set_fullscreen(false, window, cx));
                    cx.stop_propagation();
                }
            }))
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .bg(t.background)
            .text_color(t.foreground)
            .font_family("IBM Plex Sans")
            .when(
                !window.is_fullscreen() && !server_decorated(window),
                |root| root.child(views::titlebar::titlebar(cx)),
            )
            .child(div().flex_1().min_h_0().children(self.view.clone()))
            .children(video)
    }
}
