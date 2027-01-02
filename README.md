<p align="center">
  <img src="desktop/src-tauri/icons/128x128@2x.png" width="128" height="128" alt="Album Art Getter App Icon">
</p>

<h1 align="center">Album Art Getter</h1>

Search for an album, song, or artist and get large cover art from several services at once, 
which you can then save.

Try it out at [dannyhand.us/albumart](https://dannyhand.us/albumart)

Available as an **Android app** and a **desktop app** for Windows, macOS and Linux.

Or available as a website to be served from a server (Tested with apache2)

<p>
  <img src="screenshots/search-album.jpg" width="30%" alt="Album search results for In Between Dreams by Jack Johnson">
  <img src="screenshots/viewer.jpg" width="30%" alt="Full-size cover viewer with Download, Open image and View on service buttons">
  <img src="screenshots/search-song.jpg" width="30%" alt="Song search results for I'm Made of Wax by A Day to Remember">
</p>

## Sources

| Source | How | Max size | Key needed |
|---|---|---|---|
| Apple Music | iTunes Search API | often 1400–3000px, some 4000px | no |
| YouTube Music | the site's internal search endpoint (unofficial) | requested at 1200px | no |
| Spotify (disabled) | Web API, Client Credentials | 640px | yes, plus Premium |
| Deezer | public API | 1900px | no |
| Amazon (beta) | scrapes the search page | varies | no, often blocked |

Each card shows the image's **real** size, read from the start of the file. Use
**Min size** (600 / 1000 / 1400) to hide anything smaller.

Modes:
- **Album**: album title plus optional artist.
- **Song**: song title plus optional artist. Returns the album cover for that song.
- **Artist**: lists that artist's albums.

## Download for Android and Desktop
Download the latest installer/portable for your OS from [Releases](https://github.com/dannyhand/album-art-getter/releases)

Optional for Android: [Add Album Art Getter to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22us.dannyhand.albumartgetter%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fdannyhand%2Falbum-art-getter%22%2C%22author%22%3A%22dannyhand%22%2C%22name%22%3A%22Album%20Art%20Getter%22%7D)

## Install on your server (Apache + PHP)
1. Download the latest -server zip from [Releases](https://github.com/dannyhand/album-art-getter/releases), 
2. Copy the unzipped files to a directory on your server. 
   - On my apache2 Lightsail instance, the directory is */var/www/html/albumart/* so yours may be similar.
3. Next, in your Linux terminal:
```bash
sudo apt install php libapache2-mod-php php-curl php-mbstring
sudo systemctl restart apache2
```

### Spotify (optional)
- Requires Spotify Premium to use the Web API
1. Create an app at https://developer.spotify.com/dashboard (pick *Web API*).
2. `cp api/config.sample.php api/config.php` and paste in the Client ID and Secret.
3. Make sure Apache allows `.htaccess` in this folder (`AllowOverride All`) so `config.php` can't be
   downloaded. The keys are only used server-side either way.

## Android app

The app is built from the same files with [Capacitor](https://capacitorjs.com/). It doesn't use
`api/` or any server: `app/native.js` does the searching, size checks and saving on the phone with
Capacitor's native HTTP plugin, which isn't blocked by browser CORS rules. Saved covers go to
**Documents/Album Art** on the phone; saving the same cover again adds (1), (2), and so on instead of overwriting.

## Desktop app (Windows, macOS, Linux)

Built with [Tauri](https://tauri.app/) in `desktop/`: a Rust program that shows the same
`index.html` / `app.js` / `style.css` in a window. Like the Android app it needs no server:
`app/native.js` does the searching, and the Rust side (`desktop/src-tauri/src/main.rs`) makes the
web requests (no browser CORS limits) and saves files. `desktop/shim.js` connects the two.

- The whole interface is built into the app, so it opens with or without internet. Any source that
  can't be reached shows its own error line, e.g. *Can't connect to itunes.apple.com*.
- Saved covers go to **Pictures/Album Art** by default, never overwriting. To use another folder,
  click **Change** next to *Saving covers to* at the bottom of the window (**Use default** switches
  back). The choice is remembered. **Show folder** in the cover viewer opens the folder.
- Web links open in your normal browser.

Each release has installers and a portable zip (no install, just unzip and run) for each OS:

| OS | Installer | Portable |
|---|---|---|
| Windows 10/11 | `-windows-x64-setup.exe` or `-windows-x64-setup.msi` | `-windows-x64-portable.zip` |
| macOS (Intel and Apple Silicon) | `-macos-universal.dmg` | `-macos-universal-portable.zip` |
| Linux | `.deb`, `.rpm` or `.AppImage` | `-linux-x86_64-portable.zip` (needs WebKitGTK 4.1) |

The Mac app isn't notarized: the first time, right-click it and choose **Open**. If macOS says it's
damaged, run `xattr -cr "/Applications/Album Art Getter.app"`.

### Building it yourself
Install [Rust](https://rustup.rs/) and Node.js (plus, on Linux, the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)), then:

```bash
cd desktop
npx @tauri-apps/cli@^2 dev     # run it
npx @tauri-apps/cli@^2 build   # installers in src-tauri/target/release/bundle/
```

`desktop/prepare.mjs` runs first and copies the web files into `desktop/dist`.

## Check for updates

The Android and desktop apps have **Check for updates** at the bottom of the page. It looks for a
GitHub release with a higher version tag than the app's and, if there is one, links to this repo.

## Releases

Pushing a version tag builds everything and attaches it to a GitHub Release:

1. Set `versionName` in `version.json` (and raise `versionCode` for Google Play).
2. `git tag v1.0.2 && git push origin v1.0.2` (the tag must match `versionName`).

The release gets the signed Android app (`-android.apk`, and `-android-bundle.aab` for Google Play), the desktop installers and portable zips, plus
`album-art-getter-vX.Y.Z-server.zip`, which holds the website in an `albumart/` folder:

```bash
cd /var/www/html && sudo unzip -o album-art-getter-vX.Y.Z-server.zip
```

Your `api/config.php` is never in the zip, so an existing one is kept. Both builds can also be
made without a tag from **Actions → Build Android, desktop and server → Run workflow** (the files are then under the run's Artifacts).
If a desktop build fails, the release still gets the Android app and server zip.

- Raise `versionCode` in `version.json` for every build that goes to Google Play.
- The icons and cards are made from the SVGs in `icons/`, see `TOOLS.md`.
- The workflow needs these repository secrets: `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`,
  `KEY_PASSWORD` (the upload keystore, key alias `android`).

## Files
- `index.html`, `style.css`, `app.js`: front end (no build step)
- `api/search.php?source=&mode=&q=&artist=`: one source per request, returns JSON
- `api/download.php?url=&name=`: saves an image with a proper filename
- `api/size.php` (POST): measures images by reading only their headers, so the phone does not download full-size covers
- `api/hosts.php`: the list of image hosts the server will fetch from
- `app/native.js`: on-device version of the `api/` files, plus Check for updates; loaded only in the Android and desktop apps
- `icons/`, `cards/`, `manifest.webmanifest`: icons, link preview and Home Screen details
- `desktop/`: the desktop app (Tauri / Rust)
- `.github/workflows/build-apk.yml`: builds the Android app, desktop apps and server zip

## Notes
- YouTube Music has no public API. If it changes its internal format, that source may come back
  empty until the parser is updated. Its image server can also scale small originals up, so
  "1200×1200" there doesn't always mean a true 1200px original.
- Amazon usually serves a captcha to server IPs. It's off by default.
- Spotify: since early 2026, Development Mode apps only work if the app owner has an active Premium subscription, and search results are capped at 10. A 403 usually means one of those.
- Tap **Log** (after a search) to see every request the server made, with status codes and error bodies. Copy it to share.

## License
MIT. See `LICENSE`.
