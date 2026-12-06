/*
 * Album Art Getter - Android app (Capacitor) and desktop app (Tauri) back end.
 *
 * The website uses the PHP files in api/. The Android app has no server, so this
 * file does the same work on the phone using Capacitor's native HTTP, which isn't
 * subject to browser CORS rules. The build workflow injects this script into the
 * app's index.html only; the website never loads it.
 *
 * app.js checks for window.AAG_NATIVE and uses it instead of api/*.php.
 */
(() => {
  'use strict';
  const Cap = window.Capacitor;
  // Desktop app (Tauri): desktop/shim.js sets AAG_DESKTOP, with the same
  // http.request() as Capacitor's, done in Rust. Saving is done in Rust too.
  const DESK = window.AAG_DESKTOP || null;
  if (!DESK && (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform())) return;
  const plugin = (name) => (Cap.Plugins && Cap.Plugins[name]) || (Cap.registerPlugin && Cap.registerPlugin(name));
  const Http = DESK ? DESK.http : plugin('CapacitorHttp');
  const FS = DESK ? null : plugin('Filesystem');

  const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  const LIMIT = 12;

  /* ---------------- HTTP helpers ---------------- */

  function preview(s, len = 400) {
    return String(s).replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, len);
  }

  async function http(log, url, opts = {}) {
    const t0 = Date.now();
    const method = opts.method || 'GET';
    let res;
    try {
      res = await Http.request({
        url, method,
        headers: opts.headers || {},
        data: opts.data,
        responseType: opts.responseType || 'text',
        connectTimeout: 12000,
        readTimeout: 12000,
      });
    } catch (e) {
      log(`${method} ${url} -> FAILED (${e.message || e})`);
      throw new Error('Request failed: ' + (e.message || e));
    }
    const body = res.data;
    const size = typeof body === 'string' ? body.length : JSON.stringify(body || '').length;
    log(`${method} ${url} -> HTTP ${res.status}, ~${size} bytes, ${Date.now() - t0}ms`);
    if (res.status >= 400) {
      log('  body: ' + preview(typeof body === 'string' ? body : JSON.stringify(body)));
      throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    }
    return body;
  }

  async function getJson(log, url, opts) {
    const body = await http(log, url, opts);
    if (body && typeof body === 'object') return body;
    try { return JSON.parse(body); }
    catch { throw new Error('Bad JSON from ' + new URL(url).host); }
  }

  const qs = (o) => new URLSearchParams(o).toString();
  const join = (...p) => p.filter((x) => x).join(' ').trim();
  const item = (title, artist, album, thumb, full, size = null, link = null) =>
    ({ title, artist, album, thumb, full, size, link });

  /* ---------------- Apple Music ---------------- */
  async function apple(log, mode, q, artist) {
    const p = { media: 'music', limit: LIMIT, country: 'US' };
    if (mode === 'song') { p.entity = 'song'; p.term = join(q, artist); }
    else if (mode === 'artist') { p.entity = 'album'; p.attribute = 'artistTerm'; p.term = artist; p.limit = 25; }
    else { p.entity = 'album'; p.term = join(q, artist); }
    const j = await getJson(log, 'https://itunes.apple.com/search?' + qs(p));
    return (j.results || []).filter((r) => r.artworkUrl100).map((r) => {
      const base = r.artworkUrl100;
      return item(
        mode === 'song' ? r.trackName || '' : r.collectionName || '',
        r.artistName || '', r.collectionName || '',
        base.replace(/\/\d+x\d+bb\.(jpg|png)$/, '/600x600bb.jpg'),
        base.replace(/\/\d+x\d+bb\.(jpg|png)$/, '/3000x3000bb.jpg'),
        null, r.collectionViewUrl || r.trackViewUrl || null);
    });
  }

  /* ---------------- Deezer ---------------- */
  async function deezer(log, mode, q, artist) {
    if (mode === 'song') {
      const query = artist ? `track:"${q}" artist:"${artist}"` : q;
      const j = await getJson(log, 'https://api.deezer.com/search/track?' + qs({ q: query, limit: LIMIT }));
      return (j.data || []).filter((r) => r.album && r.album.cover_xl).map((r) =>
        item(r.title || '', (r.artist || {}).name || '', r.album.title || '',
          r.album.cover_big || r.album.cover_xl, r.album.cover_xl, 1000, r.link || null));
    }
    let j, artistName = null;
    if (mode === 'artist') {
      const a = await getJson(log, 'https://api.deezer.com/search/artist?' + qs({ q: artist, limit: 1 }));
      const first = (a.data || [])[0];
      if (!first) return [];
      artistName = first.name || artist;
      j = await getJson(log, `https://api.deezer.com/artist/${parseInt(first.id, 10)}/albums?limit=25`);
    } else {
      const query = artist ? `album:"${q}" artist:"${artist}"` : q;
      j = await getJson(log, 'https://api.deezer.com/search/album?' + qs({ q: query, limit: LIMIT }));
    }
    return (j.data || []).filter((r) => r.cover_xl).map((r) =>
      item(r.title || '', artistName || (r.artist || {}).name || '', r.title || '',
        r.cover_big || r.cover_xl, r.cover_xl, 1000, r.link || null));
  }

  /* ---------------- YouTube Music ---------------- */
  let visitorId = null;
  async function ytmVisitorId(log) {
    if (visitorId !== null) { log('ytmusic: using cached visitor id'); return visitorId; }
    try {
      const html = await http(log, 'https://music.youtube.com/', {
        headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
      });
      const m = /"VISITOR_DATA":"([^"]+)"/.exec(html);
      visitorId = m ? m[1] : '';
      log(m ? 'ytmusic: got new visitor id' : 'ytmusic: no VISITOR_DATA on home page');
    } catch (e) {
      visitorId = '';
      log('ytmusic: visitor id fetch failed: ' + e.message);
    }
    return visitorId;
  }

  function findKey(node, key, out) {
    if (Array.isArray(node)) node.forEach((v) => findKey(v, key, out));
    else if (node && typeof node === 'object') {
      for (const k in node) {
        if (k === key && node[k] && typeof node[k] === 'object') out.push(node[k]);
        else findKey(node[k], key, out);
      }
    }
    return out;
  }
  const runsText = (runs) => (runs || []).map((r) => r.text || '').join('').trim();
  const dig = (o, ...path) => path.reduce((a, k) => (a == null ? undefined : a[k]), o);

  async function ytmRows(log, query, params) {
    const d = new Date();
    const ver = `1.${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}.01.00`;
    const payload = {
      context: { client: { clientName: 'WEB_REMIX', clientVersion: ver, hl: 'en', gl: 'US' }, user: {} },
      query,
    };
    if (params) payload.params = params;
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': BROWSER_UA,
      Origin: 'https://music.youtube.com',
      Referer: 'https://music.youtube.com/',
      'X-YouTube-Client-Name': '67',
      'X-YouTube-Client-Version': ver,
    };
    const vid = await ytmVisitorId(log);
    if (vid) headers['X-Goog-Visitor-Id'] = vid;
    const j = await getJson(log, 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
      { method: 'POST', headers, data: payload });
    const rows = findKey(j, 'musicResponsiveListItemRenderer', []);
    if (!rows.length) {
      const msgs = findKey(j, 'messageRenderer', []);
      msgs.forEach((m) => log('ytmusic: page message: ' + runsText(dig(m, 'text', 'runs'))));
      if (!msgs.length) log('ytmusic: response starts: ' + JSON.stringify(j).slice(0, 300));
    }
    return rows;
  }

  async function ytmusic(log, mode, q, artist) {
    const params = mode === 'song' ? 'EgWKAQIIAWoMEA4QChADEAQQCRAF' : 'EgWKAQIYAWoMEA4QChADEAQQCRAF';
    const query = mode === 'artist' ? artist : join(q, artist);
    let rows = await ytmRows(log, query, params);
    log('ytmusic: filtered search rows: ' + rows.length);
    let filtered = true;
    if (!rows.length) {
      rows = await ytmRows(log, query, null);
      filtered = false;
      log('ytmusic: fallback plain search rows: ' + rows.length);
    }
    const out = [], seen = new Set();
    const max = mode === 'artist' ? 25 : LIMIT;
    for (const r of rows) {
      if (!filtered) {
        const page = dig(r, 'navigationEndpoint', 'browseEndpoint', 'browseEndpointContextSupportedConfigs',
          'browseEndpointContextMusicConfig', 'pageType') || '';
        const isAlbum = page === 'MUSIC_PAGE_TYPE_ALBUM';
        const isSong = JSON.stringify(r.overlay || r).includes('MUSIC_VIDEO_TYPE_ATV');
        if (mode === 'song' ? !(isSong || isAlbum) : !isAlbum) continue;
      }
      const thumbs = dig(r, 'thumbnail', 'musicThumbnailRenderer', 'thumbnail', 'thumbnails') || [];
      if (!thumbs.length) continue;
      const url = thumbs[thumbs.length - 1].url || '';
      if (!url.includes('googleusercontent.com')) continue;
      const base = url.replace(/=[^=/]*$/, '');
      if (seen.has(base)) continue;
      seen.add(base);
      const cols = r.flexColumns || [];
      const title = runsText(dig(cols[0], 'musicResponsiveListItemFlexColumnRenderer', 'text', 'runs'));
      const parts = runsText(dig(cols[1], 'musicResponsiveListItemFlexColumnRenderer', 'text', 'runs'))
        .split('•').map((s) => s.trim());
      const art = mode === 'song' ? parts[0] || '' : parts[1] || parts[0] || '';
      const alb = mode === 'song' ? parts[1] || '' : title;
      const browse = dig(r, 'navigationEndpoint', 'browseEndpoint', 'browseId');
      const vId = dig(r, 'playlistItemData', 'videoId');
      const link = browse ? `https://music.youtube.com/browse/${browse}` : vId ? `https://music.youtube.com/watch?v=${vId}` : null;
      out.push(item(title, art, alb, `${base}=w544-h544-l90-rj`, `${base}=w1200-h1200-l90-rj`, null, link));
      if (out.length >= max) break;
    }
    return out;
  }

  /* ---------------- Amazon (beta) ---------------- */
  // Often blocked from servers; a phone's own connection may get through.
  async function amazon(log, mode, q, artist) {
    const query = mode === 'artist' ? `${artist} album` : join(q, artist);
    const html = await http(log, 'https://www.amazon.com/s?' + qs({ k: query, i: 'popular' }), {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html' },
    });
    const t = /<title>([\s\S]*?)<\/title>/i.exec(html);
    log('amazon: page title: ' + (t ? preview(t[1], 120) : '(none)'));
    if (/captcha/i.test(html) && !/s-image/.test(html)) throw new Error('Amazon blocked the request (captcha)');
    const out = [], seen = new Set();
    const dec = (x) => { const e = document.createElement('textarea'); e.innerHTML = x; return e.value; };
    // Each result is its own block; the artist is in a "by <name>" line, which
    // isn't always there, so fall back to the artist that was searched for.
    const starts = [...html.matchAll(/<div\b[^>]*data-component-type="s-search-result"[^>]*>/g)].map((m) => m.index);
    const blocks = starts.map((st, k) => html.slice(st, starts[k + 1] ?? html.length));
    let found = 0;
    for (const block of blocks) {
      const tag = /<img[^>]+class="s-image"[^>]*>/i.exec(block);
      if (!tag) continue;
      const src = /src="([^"]+)"/.exec(tag[0]);
      if (!src) continue;
      const alt = /alt="([^"]*)"/.exec(tag[0]);
      const orig = dec(src[1]).replace(/\._[^/]*_(\.(jpg|png))$/i, '$1');
      if (seen.has(orig)) continue;
      seen.add(orig);
      const by = /<span[^>]*>\s*by\s*<\/span>\s*(?:<[^>]+>\s*)*([^<]{1,120})</i.exec(block);
      const byName = by ? dec(by[1]).trim() : '';
      if (byName) found++;
      const asin = /data-asin="([A-Z0-9]{10})"/.exec(block);
      out.push(item(alt ? dec(alt[1]) : '', byName || artist, '',
        orig.replace(/(\.(jpg|png))$/i, '._SL600_$1'), orig, null,
        asin ? `https://www.amazon.com/dp/${asin[1]}` : null));
      if (out.length >= LIMIT) break;
    }
    log(`amazon: ${blocks.length} result blocks, artist found on ${found} of ${out.length}`);
    if (!out.length) throw new Error('No results (Amazon may have changed its page)');
    return out;
  }

  const SOURCES = { apple, deezer, ytmusic, amazon };

  /* ---------------- image size from file header ---------------- */
  function b64ToBytes(b64, max) {
    const bin = atob(b64);
    const n = Math.min(bin.length, max);
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function imageSize(b) {
    const n = b.length;
    if (n < 24) return null;
    const u16be = (p) => (b[p] << 8) | b[p + 1];
    const u32be = (p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
    const ascii = (p, l) => String.fromCharCode(...b.subarray(p, p + l));
    if (b[0] === 0x89 && ascii(1, 3) === 'PNG') return [u32be(16), u32be(20)];
    if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
      const c = ascii(12, 4);
      if (c === 'VP8X' && n >= 30) return [1 + (b[24] | b[25] << 8 | b[26] << 16), 1 + (b[27] | b[28] << 8 | b[29] << 16)];
      if (c === 'VP8 ' && n >= 30) return [(b[26] | b[27] << 8) & 0x3fff, (b[28] | b[29] << 8) & 0x3fff];
      if (c === 'VP8L' && n >= 25) {
        const v = (b[21] | b[22] << 8 | b[23] << 16 | b[24] << 24) >>> 0;
        return [(v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1];
      }
      return null;
    }
    if (b[0] !== 0xff || b[1] !== 0xd8) return null;
    let p = 2;
    while (p + 9 < n) {
      if (b[p] !== 0xff) { p++; continue; }
      const m = b[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
      const len = u16be(p + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [u16be(p + 7), u16be(p + 5)];
      p += 2 + len;
    }
    return null;
  }

  async function probeOne(url) {
    const res = await Http.request({
      url, method: 'GET', responseType: 'arraybuffer',
      headers: { Range: 'bytes=0-131071' }, connectTimeout: 10000, readTimeout: 10000,
      maxBytes: 131072, // desktop only; Capacitor ignores it
    });
    if (res.status !== 200 && res.status !== 206) throw new Error('HTTP ' + res.status);
    return imageSize(b64ToBytes(res.data, 131072));
  }

  // Same rule as api/download.php: keep letters, symbols and emoji; "/" and "\" become "-",
  // ":" becomes " - "; drop characters that aren't allowed in filenames; no leading dots.
  function safeName(name) {
    let s = String(name || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s*:\s*/g, ' - ')
      .replace(/[\/\\]/g, '-')
      .replace(/["*<>?|]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s.]+|[\s.]+$/g, '');
    s = Array.from(s).slice(0, 120).join('').trim();
    return /[\p{L}\p{N}]/u.test(s) ? s : 'cover';   // nothing but symbols -> "cover"
  }

  /* ---------------- check for updates (apps only) ---------------- */
  // Looks for a release on GitHub with a higher version tag than this app
  // and, if there is one, links to the repo's main page.
  const REPO = 'dannyhand/album-art-getter';
  const ver = (t) => {
    const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(t || '').trim());
    return m ? [+m[1], +m[2], +(m[3] || 0)] : null;
  };
  const newer = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };

  async function checkUpdates(out) {
    const label = document.getElementById('appVersion');
    const mine = ver(label && label.textContent);
    out.textContent = 'Checking…';
    try {
      if (!mine) throw new Error('unknown app version');
      const list = await getJson(() => {}, `https://api.github.com/repos/${REPO}/releases?per_page=30`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AlbumArtGetter' },
      });
      let best = null;
      for (const r of Array.isArray(list) ? list : []) {
        const v = !r.draft && !r.prerelease && ver(r.tag_name);
        if (v && (!best || newer(v, best.v))) best = { v, tag: r.tag_name };
      }
      if (best && newer(best.v, mine)) {
        out.textContent = `Update available: ${best.tag} · `;
        const a = document.createElement('a');
        a.href = `https://github.com/${REPO}`;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'Get it on GitHub';
        out.appendChild(a);
      } else {
        out.textContent = `Up to date (v${mine.join('.')})`;
      }
    } catch (e) {
      out.textContent = "Couldn't check for updates: " + (e.message || e);
    }
  }

  // "Check for updates" link in the footer
  function addUpdateLink() {
    const foot = document.querySelector('footer');
    if (!foot || document.getElementById('updCheck')) return;
    const dot = document.createElement('span');
    dot.textContent = '·';
    const a = document.createElement('a');
    a.id = 'updCheck';
    a.href = '#';
    a.textContent = 'Check for updates';
    const out = document.createElement('div');
    out.id = 'updResult';
    out.style.cssText = 'flex-basis:100%;text-align:center';
    a.addEventListener('click', (e) => { e.preventDefault(); checkUpdates(out); });
    foot.style.flexWrap = 'wrap';
    foot.append(dot, a, out);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addUpdateLink);
  else addUpdateLink();

  /* ---------------- public API used by app.js ---------------- */
  window.AAG_NATIVE = {
    async search(source, mode, q, artist) {
      const lines = [];
      const log = (l) => lines.push(l);
      if (mode === 'artist') { artist = q || artist; q = ''; }
      log(`search (app): source=${source} mode=${mode} q="${q}" artist="${artist}"`);
      try {
        const fn = SOURCES[source];
        if (!fn) throw new Error('Unknown source');
        const results = await fn(log, mode, q, artist);
        log('results: ' + results.length);
        return { source, results, log: lines };
      } catch (e) {
        log('ERROR: ' + e.message);
        return { source, results: [], error: e.message, log: lines };
      }
    },

    async sizes(urls) {
      const t0 = Date.now();
      const sizes = {}, log = [];
      const list = [...new Set(urls)];
      let i = 0, ok = 0;
      const worker = async () => {
        while (i < list.length) {
          const url = list[i++];
          try {
            const d = await probeOne(url);
            sizes[url] = d;
            if (d) ok++; else log.push('no size: ' + url);
          } catch (e) {
            sizes[url] = null;
            log.push(`no size (${e.message}): ${url}`);
          }
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      log.unshift(`size probe (app): ${ok}/${list.length} measured in ${Date.now() - t0}ms`);
      return { sizes, log };
    },

    // Saves to Documents/Album Art on the phone. Returns the saved path.
    async save(url, name) {
      if (DESK) return DESK.save(url, safeName(name)); // desktop: Pictures/Album Art
      const res = await Http.request({ url, method: 'GET', responseType: 'arraybuffer', readTimeout: 30000 });
      if (res.status >= 400) throw new Error('HTTP ' + res.status);
      const head = b64ToBytes(res.data.slice(0, 64), 16);
      const ext = head[0] === 0x89 ? 'png' : (head[8] === 0x57 && head[9] === 0x45) ? 'webp' : 'jpg';
      const safe = safeName(name);
      try {
        const perm = await FS.checkPermissions();
        if (perm.publicStorage !== 'granted') await FS.requestPermissions();
      } catch { /* not needed on newer Android */ }
      // Don't overwrite: "Name.jpg", then "Name (1).jpg", "Name (2).jpg", ...
      let path = `Album Art/${safe}.${ext}`;
      for (let n = 1; n < 1000; n++) {
        try { await FS.stat({ path, directory: 'DOCUMENTS' }); }
        catch { break; } // stat fails when the file doesn't exist yet
        path = `Album Art/${safe} (${n}).${ext}`;
      }
      await FS.writeFile({ path, data: res.data, directory: 'DOCUMENTS', recursive: true });
      return 'Documents/' + path;
    },
  };
})();
