// Album Art Getter - desktop app (Windows, macOS, Linux).
//
// The window shows the same index.html / app.js / style.css as the website.
// The website uses the PHP files in api/; the desktop app has no server, so it
// uses app/native.js (shared with the Android app) for searching and size
// checks, and this Rust code does the network requests and saving:
//
//   http_request - like Capacitor's native HTTP: fetches any URL without
//                  browser CORS rules, so the search APIs can be called directly
//   save_image   - downloads a cover into the save folder (Pictures/Album Art
//                  unless another one was chosen; see choose_save_dir)
//   open_url     - opens links in the normal web browser
//
// desktop/shim.js connects app/native.js to these commands.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Same fields as Capacitor's HttpOptions, so app/native.js works unchanged.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HttpReq {
    url: String,
    method: Option<String>,
    #[serde(default)]
    headers: HashMap<String, String>,
    data: Option<Value>,
    /// "text" (default) or "arraybuffer" (returned as base64, like Capacitor)
    response_type: Option<String>,
    connect_timeout: Option<u64>,
    read_timeout: Option<u64>,
    /// Desktop only: stop reading after this many bytes (for size probes)
    max_bytes: Option<usize>,
}

/// Same fields as Capacitor's HttpResponse. `data` is text, or base64 for "arraybuffer".
#[derive(Serialize)]
struct HttpRes {
    status: u16,
    data: String,
    headers: HashMap<String, String>,
    url: String,
}

/// Readable network errors for the per-source status line, e.g. when offline:
/// "Can't connect to itunes.apple.com (no internet, or the site is down)".
fn net_error(e: reqwest::Error) -> String {
    let host = e
        .url()
        .and_then(|u| u.host_str())
        .unwrap_or("the server")
        .to_string();
    if e.is_timeout() {
        format!("{host} took too long to answer (slow or no internet?)")
    } else if e.is_connect() {
        format!("Can't connect to {host} (no internet, or the site is down)")
    } else {
        let mut msg = e.to_string();
        let mut src = std::error::Error::source(&e);
        while let Some(inner) = src {
            msg.push_str(": ");
            msg.push_str(&inner.to_string());
            src = inner.source();
        }
        msg
    }
}

/// Parses a URL and only allows http and https, so nothing local (file:) can be opened.
fn check_url(url: &str) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(url).map_err(|e| format!("Bad URL: {e}"))?;
    match u.scheme() {
        "http" | "https" => Ok(u),
        s => Err(format!("Unsupported URL scheme: {s}")),
    }
}

/// Makes a web request for app/native.js, without the browser's CORS limits. A status like
/// 404 is a normal result; only a request that couldn't be made is an error.
#[tauri::command]
async fn http_request(client: State<'_, reqwest::Client>, req: HttpReq) -> Result<HttpRes, String> {
    let url = check_url(&req.url)?;
    let method = req.method.as_deref().unwrap_or("GET").to_uppercase();
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;

    let mut headers = HeaderMap::new();
    for (k, v) in &req.headers {
        let name = HeaderName::from_bytes(k.as_bytes()).map_err(|e| format!("Bad header {k}: {e}"))?;
        let val = HeaderValue::from_str(v).map_err(|e| format!("Bad header {k}: {e}"))?;
        headers.insert(name, val);
    }

    let timeout = req.connect_timeout.unwrap_or(12_000) + req.read_timeout.unwrap_or(12_000);
    let mut rb = client
        .request(method, url)
        .headers(headers)
        .timeout(Duration::from_millis(timeout));
    match req.data {
        None | Some(Value::Null) => {}
        Some(Value::String(s)) => rb = rb.body(s),
        Some(other) => rb = rb.body(serde_json::to_vec(&other).map_err(|e| e.to_string())?),
    }

    let mut res = rb.send().await.map_err(net_error)?;
    let status = res.status().as_u16();
    let final_url = res.url().to_string();
    let res_headers = res
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();

    // Read the body, stopping early if max_bytes is set (servers that ignore
    // Range would otherwise send a whole 3000px cover just to measure it).
    let max = req.max_bytes.unwrap_or(usize::MAX);
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(net_error)? {
        body.extend_from_slice(&chunk);
        if body.len() >= max {
            body.truncate(max);
            break;
        }
    }

    let data = if req.response_type.as_deref() == Some("arraybuffer") {
        B64.encode(&body)
    } else {
        String::from_utf8_lossy(&body).into_owned()
    };
    Ok(HttpRes { status, data, headers: res_headers, url: final_url })
}

/// Extra safety on top of safeName() in app/native.js: no path separators,
/// characters Windows doesn't allow, or reserved Windows names.
fn clean_name(name: &str) -> String {
    let s: String = name
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if "/\\:*?\"<>|".contains(c) { '-' } else { c })
        .take(120)
        .collect();
    let s = s.trim().trim_matches('.').trim().to_string();
    if s.is_empty() {
        return "cover".into();
    }
    let stem = s.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved { format!("{s} cover") } else { s }
}

/// Default save folder: Pictures/Album Art (or Downloads / home if there's no Pictures).
fn default_save_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let p = app.path();
    let base = p
        .picture_dir()
        .or_else(|_| p.download_dir())
        .or_else(|_| p.home_dir())
        .map_err(|e| format!("No folder to save to: {e}"))?;
    Ok(base.join("Album Art"))
}

/// The save folder picked with "Change" is kept in settings.json in the
/// app's config folder, so it's remembered between launches.
fn settings_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

/// The save folder picked with "Change", or None if there isn't one.
fn chosen_save_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let text = std::fs::read_to_string(settings_file(app)?).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let dir = v.get("saveDir")?.as_str()?.trim();
    (!dir.is_empty()).then(|| PathBuf::from(dir))
}

/// Remembers the save folder; None goes back to the default.
fn store_save_dir(app: &tauri::AppHandle, dir: Option<&std::path::Path>) -> Result<(), String> {
    let file = settings_file(app).ok_or("No settings folder")?;
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let v = serde_json::json!({ "saveDir": dir.map(|d| d.display().to_string()) });
    std::fs::write(&file, serde_json::to_vec_pretty(&v).unwrap()).map_err(|e| e.to_string())
}

/// The folder covers are saved to: the chosen one, or the default.
fn save_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    match chosen_save_dir(app) {
        Some(dir) => Ok(dir),
        None => default_save_dir(app),
    }
}

/// The save folder, as sent to desktop/shim.js.
#[derive(Serialize)]
struct SaveDirInfo {
    path: String,
    is_default: bool,
}

/// The current save folder and whether it's the default.
fn save_dir_info(app: &tauri::AppHandle) -> Result<SaveDirInfo, String> {
    Ok(SaveDirInfo {
        path: save_dir(app)?.display().to_string(),
        is_default: chosen_save_dir(app).is_none(),
    })
}

/// Where covers are saved now.
#[tauri::command]
fn get_save_dir(app: tauri::AppHandle) -> Result<SaveDirInfo, String> {
    save_dir_info(&app)
}

/// Opens a folder picker and saves the choice. Cancel leaves it unchanged.
#[tauri::command]
async fn choose_save_dir(app: tauri::AppHandle) -> Result<SaveDirInfo, String> {
    let mut picker = app.dialog().file().set_title("Choose where to save album art");
    if let Ok(cur) = save_dir(&app) {
        // Start in the current folder, or its parent if it doesn't exist yet
        let start = if cur.is_dir() { Some(cur) } else { cur.parent().map(|p| p.to_path_buf()) };
        if let Some(start) = start.filter(|d| d.is_dir()) {
            picker = picker.set_directory(start);
        }
    }
    if let Some(picked) = picker.blocking_pick_folder() {
        let dir = picked.into_path().map_err(|e| e.to_string())?;
        store_save_dir(&app, Some(&dir))?;
    }
    save_dir_info(&app)
}

/// Goes back to Pictures/Album Art.
#[tauri::command]
fn reset_save_dir(app: tauri::AppHandle) -> Result<SaveDirInfo, String> {
    store_save_dir(&app, None)?;
    save_dir_info(&app)
}

/// Downloads a cover and saves it as "<save folder>/<name>.<ext>"
/// (Pictures/Album Art unless another folder was chosen).
/// Never overwrites: adds (1), (2), ... like the Android app.
#[tauri::command]
async fn save_image(
    app: tauri::AppHandle,
    client: State<'_, reqwest::Client>,
    url: String,
    name: String,
) -> Result<String, String> {
    let url = check_url(&url)?;
    let res = client
        .get(url)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(net_error)?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(net_error)?;
    let ext = if bytes.starts_with(b"\x89PNG") {
        "png"
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "webp"
    } else {
        "jpg"
    };

    let dir = save_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Can't create {}: {e}", dir.display()))?;
    let name = clean_name(&name);
    let mut path = dir.join(format!("{name}.{ext}"));
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{name} ({n}).{ext}"));
        n += 1;
    }
    std::fs::write(&path, &bytes).map_err(|e| format!("Can't write {}: {e}", path.display()))?;
    Ok(path.display().to_string())
}

/// Opens http(s) links in the system browser instead of inside the app window.
#[tauri::command]
fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url = check_url(&url)?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Opens the save folder.
#[tauri::command]
fn open_save_folder(app: tauri::AppHandle) -> Result<(), String> {
    let dir = save_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.display().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Starts the app: one shared HTTP client, the plugins, and the commands above.
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // The app's version comes from version.json at build time (not from Cargo.toml)
            let version = &app.package_info().version;
            let client = reqwest::Client::builder()
                .user_agent(format!("AlbumArtGetter/{version} (desktop)"))
                .connect_timeout(Duration::from_secs(12))
                .build()?;
            app.manage(client);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            http_request,
            save_image,
            open_url,
            open_save_folder,
            get_save_dir,
            choose_save_dir,
            reset_save_dir
        ])
        .run(tauri::generate_context!())
        .expect("error while running Album Art Getter");
}

#[cfg(test)]
mod tests {
    use super::{clean_name, net_error};

    /// Being offline gives a readable message, not a raw network error.
    #[test]
    fn offline_message() {
        // Nothing listens on port 9 here, like a source that can't be reached.
        let err = tauri::async_runtime::block_on(reqwest::get("http://127.0.0.1:9/")).unwrap_err();
        assert_eq!(net_error(err), "Can't connect to 127.0.0.1 (no internet, or the site is down)");
    }

    /// Saved filenames are valid on every OS, and accents and emoji are kept.
    #[test]
    fn names() {
        assert_eq!(clean_name("AC/DC - Back in Black"), "AC-DC - Back in Black");
        assert_eq!(clean_name("  ..  "), "cover");
        assert_eq!(clean_name("con"), "con cover");
        assert_eq!(clean_name("COM1.txt"), "COM1.txt cover");
        assert_eq!(clean_name("Compilation"), "Compilation");
        assert_eq!(clean_name("Beyoncé – Renaissance 🪩"), "Beyoncé – Renaissance 🪩");
    }
}
