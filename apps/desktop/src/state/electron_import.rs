// No web counterpart: carries the sign-in of the old Electron app over by reading the session
// cookies out of its Chromium profile.
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, OpenFlags};

pub struct ElectronCookie {
    pub host: String,
    pub path: String,
    pub name: String,
    pub value: String,
    pub secure: bool,
    pub http_only: bool,
    /// seconds from now, `None` for a session cookie
    pub max_age: Option<i64>,
}

impl ElectronCookie {
    /// The `Set-Cookie` line and url the cookie jar would have seen when the server sent it.
    pub fn set_cookie(&self) -> (String, String) {
        let mut line = format!("{}={}; Path={}", self.name, self.value, self.path);
        if self.host.starts_with('.') {
            line += &format!("; Domain={}", self.host.trim_start_matches('.'));
        }
        if self.secure {
            line += "; Secure";
        }
        if self.http_only {
            line += "; HttpOnly";
        }
        if let Some(max_age) = self.max_age {
            line += &format!("; Max-Age={max_age}");
        }
        let scheme = if self.secure { "https" } else { "http" };
        let url = format!(
            "{scheme}://{}{}",
            self.host.trim_start_matches('.'),
            self.path
        );
        (line, url)
    }
}

/// Packaged builds use the product name, `electron .` the package name; Chromium keeps the
/// cookies in `Network/` since 96 and next to the profile before that.
fn databases() -> Vec<PathBuf> {
    let Some(config) = dirs::config_dir() else {
        return Vec::new();
    };
    ["desktop", "Novarum"]
        .into_iter()
        .flat_map(|app| {
            [
                config.join(app).join("Network/Cookies"),
                config.join(app).join("Cookies"),
            ]
        })
        .filter(|path| path.is_file())
        .collect()
}

pub fn available() -> bool {
    !databases().is_empty()
}

/// Chromium counts microseconds from 1601.
fn unix_seconds(expires_utc: i64) -> i64 {
    expires_utc / 1_000_000 - 11_644_473_600
}

fn read(path: &Path, now: i64) -> Result<Vec<ElectronCookie>, String> {
    // the old app may be running and holding the database open
    let copy = std::env::temp_dir().join(format!("novarum-import-{}.db", std::process::id()));
    fs::copy(path, &copy).map_err(|error| format!("Could not read the old app's data: {error}"))?;
    let cookies = query(&copy, now);
    let _ = fs::remove_file(&copy);
    cookies
}

fn query(path: &Path, now: i64) -> Result<Vec<ElectronCookie>, String> {
    let failed = |error: rusqlite::Error| format!("Could not read the old app's cookies: {error}");
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(failed)?;
    let mut statement = db
        .prepare(
            "SELECT host_key, path, name, value, length(encrypted_value), is_secure, is_httponly, \
             has_expires, expires_utc FROM cookies WHERE name = 'session_token' \
             ORDER BY last_access_utc",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            let expires = match row.get::<_, i64>(7)? {
                0 => None,
                _ => Some(unix_seconds(row.get(8)?)),
            };
            Ok((
                ElectronCookie {
                    host: row.get(0)?,
                    path: row.get(1)?,
                    name: row.get(2)?,
                    value: row.get(3)?,
                    secure: row.get(5)?,
                    http_only: row.get(6)?,
                    max_age: expires.map(|expires| expires - now),
                },
                row.get::<_, i64>(4)? > 0,
            ))
        })
        .map_err(failed)?;
    let mut cookies = Vec::new();
    let mut encrypted = 0;
    for (cookie, is_encrypted) in rows.flatten() {
        if cookie.max_age.is_some_and(|max_age| max_age <= 0) {
            continue;
        }
        if cookie.value.is_empty() && is_encrypted {
            encrypted += 1;
        } else {
            cookies.push(cookie);
        }
    }
    if cookies.is_empty() && encrypted > 0 {
        return Err("The old app's cookies are encrypted, so they can't be imported.".into());
    }
    Ok(cookies)
}

/// Anchor's unexpired session cookies from the old app's profile(s), least recently used first.
pub fn cookies() -> Result<Vec<ElectronCookie>, String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs() as i64);
    let mut cookies = Vec::new();
    let mut last_error = None;
    for database in databases() {
        match read(&database, now) {
            Ok(found) => cookies.extend(found),
            Err(error) => last_error = Some(error),
        }
    }
    match (cookies.is_empty(), last_error) {
        (true, Some(error)) => Err(error),
        (true, None) => Err("Could not find the old app's data on this computer.".into()),
        _ => Ok(cookies),
    }
}

/// `api.novarum.me` might be served by the home server `novarum.me`: the host, then its parents.
pub fn home_server_candidates(host: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(host), |host| {
        host.split_once('.').map(|(_, parent)| parent)
    })
    .enumerate()
    .take_while(|(index, host)| *index == 0 || host.contains('.'))
    .map(|(_, host)| host)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidates_stop_before_the_bare_tld() {
        let found: Vec<_> = home_server_candidates("api.eu.novarum.me").collect();
        assert_eq!(found, ["api.eu.novarum.me", "eu.novarum.me", "novarum.me"]);
        assert_eq!(home_server_candidates("localhost").count(), 1);
    }

    #[test]
    fn reads_plain_cookies_and_skips_expired_ones() {
        let path = std::env::temp_dir().join("novarum-import-test.db");
        let _ = fs::remove_file(&path);
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE cookies (host_key TEXT, path TEXT, name TEXT, value TEXT, \
             encrypted_value BLOB, is_secure INTEGER, is_httponly INTEGER, has_expires INTEGER, \
             expires_utc INTEGER, last_access_utc INTEGER);
             INSERT INTO cookies VALUES ('novarum.me', '/', 'session_token', 'abc', x'', 1, 1, 1, 13463171445569931, 2);
             INSERT INTO cookies VALUES ('a.me', '/', 'session_token', 'old', x'', 1, 1, 1, 1, 1);
             INSERT INTO cookies VALUES ('b.me', '/', 'session_token', '', x'763130', 1, 1, 0, 0, 1);
             INSERT INTO cookies VALUES ('c.me', '/', 'tracker', 'x', x'', 1, 0, 0, 0, 1);",
        )
        .unwrap();
        drop(db);
        let now = unix_seconds(13463171445569931) - 60;
        let cookies = query(&path, now).unwrap();
        let _ = fs::remove_file(&path);
        assert_eq!(cookies.len(), 1);
        assert_eq!(cookies[0].max_age, Some(60));
        let (line, url) = cookies[0].set_cookie();
        assert_eq!(
            line,
            "session_token=abc; Path=/; Secure; HttpOnly; Max-Age=60"
        );
        assert_eq!(url, "https://novarum.me/");
    }
}
