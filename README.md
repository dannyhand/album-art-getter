# Album Art Getter

Search for an album, song, or artist and get large cover art from several services at once, 
which you can then save.

Try it out at [dannyhand.us/albumart](https://dannyhand.us/albumart)

Needs to be run in a browser, served from a server. (Tested with apache2)

## Sources

| Source | How | Max size | Key needed |
|---|---|---|---|
| Apple Music | iTunes Search API | often 1400–3000px | no |
| YouTube Music | the site's internal search endpoint (unofficial) | requested at 1200px | no |
| Spotify (disabled) | Web API, Client Credentials | 640px | yes, plus Premium |
| Deezer | public API | 1000px | no |
| Amazon (beta) | scrapes the search page | varies | no, often blocked |

The browser loads each full-size image and shows its **real** size on the card. Use
**Min size** (600 / 1000 / 1400) to hide anything smaller.

Modes:
- **Album**: album title plus optional artist.
- **Song**: song title plus optional artist. Returns the album cover for that song.
- **Artist**: lists that artist's albums.

## Install (Apache + PHP)

1. Download the latest zip from [Releases](https://github.com/dannyhand/album-art-getter/releases), 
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

## Files
- `index.html`, `style.css`, `app.js`: front end (no build step)
- `api/search.php?source=&mode=&q=&artist=`: one source per request, returns JSON
- `api/download.php?url=&name=`: saves an image with a proper filename
- `api/size.php` (POST): measures images by reading only their headers, so the phone does not download full-size covers
- `api/hosts.php`: the list of image hosts the server will fetch from

## Notes
- YouTube Music has no public API. If it changes its internal format, that source may come back
  empty until the parser is updated. Its image server can also scale small originals up, so
  "1200×1200" there doesn't always mean a true 1200px original.
- Amazon usually serves a captcha to server IPs. It's off by default.
- Spotify: since early 2026, Development Mode apps only work if the app owner has an active Premium subscription, and search results are capped at 10. A 403 usually means one of those.
- Tap **Log** (after a search) to see every request the server made, with status codes and error bodies. Copy it to share.

## License
MIT. See `LICENSE`.
