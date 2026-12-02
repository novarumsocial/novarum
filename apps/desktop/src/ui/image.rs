// Remote images (avatars, attachments, embeds, emoji) fetched with the session cookie, kept in
// memory for the life of the app and on disk across launches. GIF/WebP animate through gpui's
// `img`. The disk cache never revalidates: it relies on an image URL never changing content,
// which is why avatar and guild icon URLs carry `?v=` and change on every upload.
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, LazyLock},
    time::SystemTime,
};

use sha2::{Digest, Sha256};

use crate::prelude::*;

use crate::{api, storage};

const MAX_DISK_BYTES: u64 = 300 * 1024 * 1024;

static DISK_DIR: LazyLock<PathBuf> = LazyLock::new(|| {
    let dir = dirs::cache_dir()
        .map(|dir| dir.join("novarum"))
        .unwrap_or_else(storage::data_dir)
        .join("images");
    let _ = fs::create_dir_all(&dir);
    // previews from private channels and DMs land here, so other local users mustn't read them
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    dir
});

/// Signed attachment URLs get a new `exp`/`sig` on every fetch, but point at the same file.
fn cache_key(url: &str) -> String {
    let Ok(mut parsed) = url::Url::parse(url) else {
        return url.to_string();
    };
    let kept: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(key, _)| !matches!(&**key, "exp" | "sig" | "cdn_exp" | "cdn_sig"))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    parsed.set_query(None);
    if !kept.is_empty() {
        parsed.query_pairs_mut().extend_pairs(kept);
    }
    parsed.into()
}

fn disk_path(key: &str) -> PathBuf {
    DISK_DIR.join(format!("{:x}", Sha256::digest(key)))
}

fn read_disk(key: &str) -> Option<Vec<u8>> {
    let path = disk_path(key);
    let bytes = fs::read(&path).ok()?;
    // the mtime is the last use, so pruning drops the images not seen in longest
    if let Ok(file) = fs::File::options().write(true).open(&path) {
        let _ = file.set_modified(SystemTime::now());
    }
    Some(bytes)
}

/// Forgets every image, in memory and on disk, so nothing from the account outlives its session.
pub fn clear(cx: &mut App) {
    cx.set_global(ImageCache::default());
    cx.background_executor()
        .spawn(async {
            if let Ok(entries) = fs::read_dir(&*DISK_DIR) {
                entries.flatten().for_each(|entry| {
                    let _ = fs::remove_file(entry.path());
                });
            }
        })
        .detach();
}

/// Deletes the least recently used images until the cache fits in `MAX_DISK_BYTES`.
pub fn prune_disk(cx: &App) {
    cx.background_executor()
        .spawn(async {
            let Ok(entries) = fs::read_dir(&*DISK_DIR) else {
                return;
            };
            let mut files: Vec<_> = entries
                .flatten()
                .filter_map(|entry| {
                    let meta = entry.metadata().ok()?;
                    Some((meta.modified().ok()?, meta.len(), entry.path()))
                })
                .collect();
            files.sort_by(|a, b| b.0.cmp(&a.0));
            let mut total = 0;
            for (_, len, path) in files {
                total += len;
                if total > MAX_DISK_BYTES {
                    let _ = fs::remove_file(path);
                }
            }
        })
        .detach();
}

enum Entry {
    Loading,
    Ready(Arc<Image>),
    Failed,
}

#[derive(Default)]
struct ImageCache(HashMap<String, Entry>);
impl Global for ImageCache {}

fn format_for(bytes: &[u8]) -> Option<ImageFormat> {
    Some(match bytes {
        [0x89, b'P', b'N', b'G', ..] => ImageFormat::Png,
        [0xFF, 0xD8, ..] => ImageFormat::Jpeg,
        [b'G', b'I', b'F', ..] => ImageFormat::Gif,
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => ImageFormat::Webp,
        [b'B', b'M', ..] => ImageFormat::Bmp,
        _ if bytes.starts_with(b"<svg") || bytes.starts_with(b"<?xml") => ImageFormat::Svg,
        _ => return None,
    })
}

/// The image at `url` if it has loaded; starts loading it otherwise. `Err(())` once it failed,
/// so callers can show their fallback (like the web `onerror`).
pub fn remote(url: &str, cx: &mut App) -> Result<Option<Arc<Image>>, ()> {
    let key = cache_key(url);
    let cache = cx.default_global::<ImageCache>();
    match cache.0.get(&key) {
        Some(Entry::Ready(image)) => return Ok(Some(image.clone())),
        Some(Entry::Failed) => return Err(()),
        Some(Entry::Loading) => return Ok(None),
        None => {}
    }
    cache.0.insert(key.clone(), Entry::Loading);
    let url = url.to_string();
    cx.spawn(async move |cx| {
        let background = cx.background_executor().clone();
        let disk_key = key.clone();
        let bytes = match background.spawn(async move { read_disk(&disk_key) }).await {
            Some(bytes) => Ok(bytes),
            // a captive portal's 200 HTML page must not be kept forever as this image
            None => api::fetch_bytes(url).await.inspect(|bytes| {
                if format_for(bytes).is_none() {
                    return;
                }
                let (path, bytes) = (disk_path(&key), bytes.clone());
                background
                    .spawn(async move { storage::write_atomic(path, &bytes) })
                    .detach();
            }),
        };
        let entry = match bytes {
            Ok(bytes) => Entry::Ready(Arc::new(Image::from_bytes(
                format_for(&bytes).unwrap_or(ImageFormat::Png),
                bytes,
            ))),
            Err(_) => Entry::Failed,
        };
        cx.update(|cx| {
            cx.default_global::<ImageCache>().0.insert(key, entry);
            cx.refresh_windows();
        });
    })
    .detach();
    Ok(None)
}

/// An `<img>` that fills its box, or nothing while it loads.
pub fn remote_img(url: &str, cx: &mut App) -> Option<Img> {
    remote(url, cx)
        .ok()
        .flatten()
        .map(|image| img(image).size_full())
}

#[cfg(test)]
mod tests {
    use super::{cache_key, format_for};

    #[test]
    fn only_recognised_images_are_cacheable() {
        assert!(format_for(b"<!doctype html><title>Sign in to Wi-Fi</title>").is_none());
        assert!(format_for(b"\x89PNG\r\n").is_some());
    }

    #[test]
    fn cache_key_drops_signatures_but_keeps_versions() {
        assert_eq!(
            cache_key("https://a.test/attachment/1/preview?exp=10&sig=ab&cdn_exp=1&cdn_sig=cd"),
            "https://a.test/attachment/1/preview"
        );
        assert_eq!(
            cache_key("https://a.test/user/avatar/u?v=5&exp=10&animated=1"),
            "https://a.test/user/avatar/u?v=5&animated=1"
        );
    }
}
