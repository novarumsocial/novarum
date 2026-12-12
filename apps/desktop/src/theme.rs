// Port of apps/frontend/src/routes/layout.css: the shadcn tokens, light and dark.
use std::sync::LazyLock;

use gpui_kit::{
    component::{Theme, ThemeMode},
    *,
};
use regex::Regex;

use crate::storage;

/// The web app's localStorage key for its custom CSS.
pub const CUSTOM_CSS_KEY: &str = "quickcss";

/// `oklch(l c h / a)` to gpui's Hsla, through linear sRGB.
pub fn oklch(l: f32, c: f32, h: f32, a: f32) -> Hsla {
    let (hr, c) = (h.to_radians(), c);
    let (oa, ob) = (c * hr.cos(), c * hr.sin());
    let l_ = l + 0.396_337_78 * oa + 0.215_803_76 * ob;
    let m_ = l - 0.105_561_346 * oa - 0.063_854_17 * ob;
    let s_ = l - 0.089_484_18 * oa - 1.291_485_5 * ob;
    let (l3, m3, s3) = (l_.powi(3), m_.powi(3), s_.powi(3));
    let lin = [
        4.076_741_7 * l3 - 3.307_711_6 * m3 + 0.230_969_94 * s3,
        -1.268_438 * l3 + 2.609_757_4 * m3 - 0.341_319_38 * s3,
        -0.004_196_086_3 * l3 - 0.703_418_6 * m3 + 1.707_614_7 * s3,
    ];
    let [r, g, b] = lin.map(|v| {
        let v = v.clamp(0.0, 1.0);
        if v <= 0.003_130_8 {
            12.92 * v
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        }
    });
    Rgba { r, g, b, a }.into()
}

/// The tokens of layout.css that gpui-component's theme has no slot for.
#[derive(Clone, Copy)]
pub struct Tokens {
    pub background: Hsla,
    pub foreground: Hsla,
    pub card: Hsla,
    pub primary: Hsla,
    pub primary_foreground: Hsla,
    pub secondary: Hsla,
    pub muted: Hsla,
    pub muted_foreground: Hsla,
    pub accent: Hsla,
    pub accent_foreground: Hsla,
    pub destructive: Hsla,
    pub destructive_foreground: Hsla,
    pub border: Hsla,
    pub input: Hsla,
    pub ring: Hsla,
    pub sidebar: Hsla,
    pub sidebar_foreground: Hsla,
    pub sidebar_primary: Hsla,
    pub sidebar_primary_foreground: Hsla,
    pub sidebar_accent: Hsla,
    pub sidebar_border: Hsla,
    pub link: Hsla,
    pub popover: Hsla,
    /// `--radius`: 0 unless "rounded borders" is on.
    pub radius: Pixels,
}

impl Global for Tokens {}

impl Tokens {
    pub fn light() -> Self {
        Self {
            background: oklch(0.985, 0.005, 326.0, 1.0),
            foreground: oklch(0.145, 0.008, 326.0, 1.0),
            card: oklch(0.97, 0.008, 322.12, 1.0),
            popover: oklch(0.97, 0.008, 322.12, 1.0),
            primary: oklch(0.45, 0.085, 224.283, 1.0),
            primary_foreground: oklch(0.984, 0.019, 200.873, 1.0),
            secondary: oklch(0.94, 0.006, 286.033, 1.0),
            muted: oklch(0.94, 0.01, 320.12, 1.0),
            muted_foreground: oklch(0.45, 0.02, 323.02, 1.0),
            accent: oklch(0.94, 0.01, 320.12, 1.0),
            accent_foreground: oklch(0.205, 0.0, 0.0, 1.0),
            destructive: oklch(0.577, 0.191, 22.216, 1.0),
            destructive_foreground: oklch(0.984, 0.019, 200.873, 1.0),
            border: oklch(0.0, 0.0, 0.0, 0.1),
            input: oklch(0.0, 0.0, 0.0, 0.15),
            ring: oklch(0.542, 0.034, 322.5, 1.0),
            sidebar: oklch(0.97, 0.008, 322.12, 1.0),
            sidebar_foreground: oklch(0.145, 0.008, 326.0, 1.0),
            sidebar_primary: oklch(0.45, 0.143, 215.221, 1.0),
            sidebar_primary_foreground: oklch(0.984, 0.019, 200.873, 1.0),
            sidebar_accent: oklch(0.94, 0.01, 320.12, 1.0),
            sidebar_border: oklch(0.0, 0.0, 0.0, 0.1),
            link: oklch(0.45, 0.143, 215.221, 1.0),
            radius: px(0.0),
        }
    }

    pub fn dark() -> Self {
        Self {
            background: oklch(0.145, 0.008, 326.0, 1.0),
            foreground: oklch(0.985, 0.0, 0.0, 1.0),
            card: oklch(0.212, 0.019, 322.12, 1.0),
            popover: oklch(0.212, 0.019, 322.12, 1.0),
            primary: oklch(0.45, 0.085, 224.283, 1.0),
            primary_foreground: oklch(0.984, 0.019, 200.873, 1.0),
            secondary: oklch(0.274, 0.006, 286.033, 1.0),
            muted: oklch(0.263, 0.024, 320.12, 1.0),
            muted_foreground: oklch(0.711, 0.019, 323.02, 1.0),
            accent: oklch(0.263, 0.024, 320.12, 1.0),
            accent_foreground: oklch(0.985, 0.0, 0.0, 1.0),
            destructive: oklch(0.704, 0.191, 22.216, 1.0),
            destructive_foreground: oklch(0.145, 0.008, 326.0, 1.0),
            border: oklch(1.0, 0.0, 0.0, 0.1),
            input: oklch(1.0, 0.0, 0.0, 0.15),
            ring: oklch(0.542, 0.034, 322.5, 1.0),
            sidebar: oklch(0.212, 0.019, 322.12, 1.0),
            sidebar_foreground: oklch(0.985, 0.0, 0.0, 1.0),
            sidebar_primary: oklch(0.715, 0.143, 215.221, 1.0),
            sidebar_primary_foreground: oklch(0.302, 0.056, 229.695, 1.0),
            sidebar_accent: oklch(0.263, 0.024, 320.12, 1.0),
            sidebar_border: oklch(1.0, 0.0, 0.0, 0.1),
            link: oklch(0.72, 0.1, 215.221, 1.0),
            radius: px(0.0),
        }
    }
}

pub fn tokens(cx: &App) -> Tokens {
    *cx.global::<Tokens>()
}

/// Applies dark mode and rounded borders, like +layout.svelte's effect on `<html>`.
pub fn apply(dark: bool, rounded: bool, cx: &mut App) {
    let mut t = if dark {
        Tokens::dark()
    } else {
        Tokens::light()
    };
    t.radius = if rounded { px(8.0) } else { px(0.0) };
    if let Some(css) = storage::get::<String>(CUSTOM_CSS_KEY) {
        custom_css(&css, dark, &mut t);
    }
    cx.set_global(t);

    Theme::change(
        if dark {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        },
        None,
        cx,
    );
    Theme::update(cx, |theme| {
        theme.font_family = "IBM Plex Sans".into();
        theme.font_size = px(16.0);
        theme.radius = t.radius;
        theme.radius_lg = t.radius;
        theme.shadow = false;
        // dialog-content's `duration-100`
        theme.motion.duration_normal = std::time::Duration::from_millis(100);
        let c = &mut theme.colors;
        c.background = t.background;
        c.foreground = t.foreground;
        c.border = t.border;
        // dialog-overlay's `bg-background/60`; gpui can't do its `backdrop-blur-xs`
        c.overlay = t.background.opacity(0.6);
        c.input = t.input;
        c.ring = t.ring;
        c.primary = t.primary;
        c.primary_foreground = t.primary_foreground;
        c.primary_hover = t.primary.opacity(0.9);
        c.primary_active = t.primary.opacity(0.8);
        c.button_primary = t.primary;
        c.button_primary_foreground = t.primary_foreground;
        c.button_primary_hover = t.primary.opacity(0.9);
        c.button_primary_active = t.primary.opacity(0.8);
        c.secondary = t.secondary;
        c.secondary_hover = t.secondary.opacity(0.8);
        c.secondary_active = t.secondary.opacity(0.7);
        c.muted = t.muted;
        c.muted_foreground = t.muted_foreground;
        c.accent = t.accent;
        c.accent_foreground = t.accent_foreground;
        c.danger = t.destructive;
        c.danger_foreground = t.destructive_foreground;
        c.danger_hover = t.destructive.opacity(0.9);
        c.danger_active = t.destructive.opacity(0.8);
        c.popover = t.popover;
        c.popover_foreground = t.foreground;
        c.sidebar = t.sidebar;
        c.sidebar_foreground = t.sidebar_foreground;
        c.sidebar_primary = t.sidebar_primary;
        c.sidebar_primary_foreground = t.sidebar_primary_foreground;
        c.sidebar_accent = t.sidebar_accent;
        c.sidebar_accent_foreground = t.sidebar_foreground;
        c.sidebar_border = t.sidebar_border;
        c.link = t.link;
        c.title_bar = t.background;
        c.title_bar_border = t.border;
        c.list = t.background;
        c.list_hover = t.accent;
        c.list_active = t.accent;
        c.caret = t.foreground;
        c.selection = t.primary.opacity(0.35);
    });
    cx.refresh_windows();
}

/// Applies the `--token: value;` declarations of the custom CSS over `t`. gpui has no CSS engine,
/// so only the theme variables carry over from the web app. Blocks whose selectors all name
/// `.dark` apply in dark mode only, after the rest, like they would on the web.
pub fn custom_css(css: &str, dark: bool, t: &mut Tokens) {
    static COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)/\*.*?\*/").unwrap());
    static BLOCK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([^{}]*)\{([^{}]*)\}").unwrap());
    static DECL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"--([\w-]+)\s*:\s*([^;{}]+)").unwrap());

    let css = COMMENT.replace_all(css, "");
    let mut blocks: Vec<(bool, &str)> = BLOCK
        .captures_iter(&css)
        .map(|c| {
            let selector = c.get(1).unwrap().as_str();
            let dark_only = selector.split(',').all(|s| s.contains(".dark"));
            (dark_only, c.get(2).unwrap().as_str())
        })
        .collect();
    if blocks.is_empty() {
        blocks.push((false, &css));
    }
    blocks.sort_by_key(|(dark_only, _)| *dark_only);

    for (_, body) in blocks
        .into_iter()
        .filter(|(dark_only, _)| dark || !dark_only)
    {
        for decl in DECL.captures_iter(body) {
            let value = decl[2].trim();
            if &decl[1] == "radius" {
                t.radius = length(value).unwrap_or(t.radius);
                continue;
            }
            let slot = match &decl[1] {
                "background" => &mut t.background,
                "foreground" => &mut t.foreground,
                "card" => &mut t.card,
                "popover" => &mut t.popover,
                "primary" => &mut t.primary,
                "primary-foreground" => &mut t.primary_foreground,
                "secondary" => &mut t.secondary,
                "muted" => &mut t.muted,
                "muted-foreground" => &mut t.muted_foreground,
                "accent" => &mut t.accent,
                "accent-foreground" => &mut t.accent_foreground,
                "destructive" => &mut t.destructive,
                "destructive-foreground" => &mut t.destructive_foreground,
                "border" => &mut t.border,
                "input" => &mut t.input,
                "ring" => &mut t.ring,
                "sidebar" => &mut t.sidebar,
                "sidebar-foreground" => &mut t.sidebar_foreground,
                "sidebar-primary" => &mut t.sidebar_primary,
                "sidebar-primary-foreground" => &mut t.sidebar_primary_foreground,
                "sidebar-accent" => &mut t.sidebar_accent,
                "sidebar-border" => &mut t.sidebar_border,
                "link" => &mut t.link,
                _ => continue,
            };
            *slot = color(value).unwrap_or(*slot);
        }
    }
}

/// `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` or `oklch(l c h / a)`.
fn color(value: &str) -> Option<Hsla> {
    if let Some(hex) = value.strip_prefix('#') {
        let hex: String = match hex.len() {
            3 | 4 => hex.chars().flat_map(|c| [c, c]).collect(),
            6 | 8 => hex.into(),
            _ => return None,
        };
        let value = u32::from_str_radix(&hex, 16).ok()?;
        return Some(
            if hex.len() == 6 {
                rgb(value)
            } else {
                rgba(value)
            }
            .into(),
        );
    }
    let args = value.strip_prefix("oklch(")?.strip_suffix(')')?;
    let numbers = args
        .split(|c: char| c.is_whitespace() || c == '/')
        .filter(|s| !s.is_empty())
        .map(|s| match s.strip_suffix('%') {
            Some(percent) => percent.parse::<f32>().map(|p| p / 100.0),
            None => s.parse(),
        })
        .collect::<Result<Vec<f32>, _>>()
        .ok()?;
    match numbers[..] {
        [l, c, h] => Some(oklch(l, c, h, 1.0)),
        [l, c, h, a] => Some(oklch(l, c, h, a)),
        _ => None,
    }
}

/// `8px`, `0.5rem` or `0`.
fn length(value: &str) -> Option<Pixels> {
    match value.strip_suffix("rem") {
        Some(rem) => rem.trim().parse::<f32>().ok().map(|rem| px(rem * 16.0)),
        None => value.trim_end_matches("px").trim().parse().ok().map(px),
    }
}

#[cfg(test)]
mod tests {
    use gpui_kit::{px, rgb, rgba};

    use super::{Tokens, color, custom_css, length, oklch};

    #[test]
    fn parses_colors() {
        assert_eq!(color("#1e1e2e"), Some(rgb(0x1e1e2e).into()));
        assert_eq!(color("#fff"), Some(rgb(0xffffff).into()));
        assert_eq!(color("#ffffff80"), Some(rgba(0xffffff80).into()));
        assert_eq!(
            color("oklch(0.5 0.1 200)"),
            Some(oklch(0.5, 0.1, 200.0, 1.0))
        );
        assert_eq!(
            color("oklch(50% 0.1 200 / 10%)"),
            Some(oklch(0.5, 0.1, 200.0, 0.1))
        );
        assert_eq!(color("#12345"), None);
        assert_eq!(color("red"), None);
        assert_eq!(color("oklch(0.5 0.1)"), None);
    }

    #[test]
    fn parses_lengths() {
        assert_eq!(length("0.5rem"), Some(px(8.0)));
        assert_eq!(length("6px"), Some(px(6.0)));
        assert_eq!(length("0"), Some(px(0.0)));
        assert_eq!(length("big"), None);
    }

    #[test]
    fn applies_variables_and_dark_blocks() {
        let css = "/* catppuccin */
            :root, .dark { --background: #1e1e2e; --radius: 0.5rem; --unknown: #000; }
            .dark { --primary: #cba6f7; --border: nonsense; }";
        let mut light = Tokens::light();
        custom_css(css, false, &mut light);
        assert_eq!(light.background, rgb(0x1e1e2e).into());
        assert_eq!(light.radius, px(8.0));
        assert_eq!(light.primary, Tokens::light().primary);

        let mut dark = Tokens::dark();
        custom_css(css, true, &mut dark);
        assert_eq!(dark.primary, rgb(0xcba6f7).into());
        assert_eq!(dark.border, Tokens::dark().border);
    }

    #[test]
    fn dark_blocks_win_whatever_the_order() {
        let mut t = Tokens::dark();
        custom_css(
            ".dark { --link: #111111 } :root { --link: #222222 }",
            true,
            &mut t,
        );
        assert_eq!(t.link, rgb(0x111111).into());
    }

    #[test]
    fn accepts_bare_declarations() {
        let mut t = Tokens::dark();
        custom_css("--card: #181825;", true, &mut t);
        assert_eq!(t.card, rgb(0x181825).into());
    }
}
