(() => {
  'use strict';

  const SOURCES = {
    apple:   'Apple Music',
    ytmusic: 'YouTube Music',
    spotify: 'Spotify',
    deezer:  'Deezer',
    amazon:  'Amazon',
  };
  const ORDER = Object.keys(SOURCES);
  // In the Android and desktop apps, app/native.js provides this and no server is used.
  const NATIVE = window.AAG_NATIVE || null;
  // Short for document.querySelector: the first element matching a CSS selector.
  const $ = (s) => document.querySelector(s);

  const form = $('#searchForm'), qEl = $('#q'), artistEl = $('#artist');
  const grid = $('#grid'), statusEl = $('#status'), goBtn = $('#go');
  const minSizeEl = $('#minSize'), sortEl = $('#sort'), squareEl = $('#squareOnly');
  // "Square only": allow up to 5% difference between width and height
  // (some real covers are a few pixels off, e.g. 1450x1415).
  const isSquare = (r) => Math.abs(r.w - r.h) <= 0.05 * Math.max(r.w, r.h);
  // true when a measured image should be hidden by the size/shape filters
  const filteredOut = (r) => r.w !== null &&
    (Math.min(r.w, r.h) < +minSizeEl.value || (squareEl.checked && !isSquare(r)));

  let mode = 'album';    // the selected tab
  let shown = {};        // the search on screen: { key, mode, q, artist }
  let searching = false; // true until every source has answered and been measured
  let abort = null;      // cancels the running search's requests (website only)
  let results = [];      // all results from all sources
  let searchId = 0;      // ignore responses from older searches
  let logLines = [];     // debug log for the current search
  const sizeCache = new Map(); // image address -> [w, h], so repeat searches aren't measured again

  // Adds a timestamped line to the debug log shown by the Log button.
  function log(msg) {
    const t = new Date().toTimeString().slice(0, 8);
    logLines.push(`[${t}] ${msg}`);
  }

  /* ---------- saved settings ---------- */
  // Settings remembered between visits (localStorage, keys start with "aaf_").
  const store = {
    // Reads setting k, or returns the default d if it's missing or storage is blocked.
    get(k, d) { try { const v = localStorage.getItem('aaf_' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    // Saves setting k; does nothing if storage is blocked.
    set(k, v) { try { localStorage.setItem('aaf_' + k, JSON.stringify(v)); } catch {} },
  };
  const savedSources = store.get('sources', null);
  document.querySelectorAll('#sources input').forEach((cb) => {
    if (savedSources) cb.checked = savedSources.includes(cb.value);
    cb.addEventListener('change', () => store.set('sources', enabledSources()));
  });
  minSizeEl.value = store.get('minSize', '600');
  squareEl.checked = store.get('squareOnly', false);
  sortEl.value = store.get('sort', 'source');
  setMode(store.get('mode', 'album'));

  /* ---------- mode tabs ---------- */
  document.querySelectorAll('.tab').forEach((t) =>
    t.addEventListener('click', () => { setMode(t.dataset.mode); qEl.focus(); }));

  // Switches between "album", "song" and "artist" search: highlights the tab, updates
  // the main box's placeholder, and hides the artist box in artist mode.
  function setMode(m) {
    mode = m;
    store.set('mode', m);
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === m));
    qEl.placeholder = m === 'album' ? 'Album title' : m === 'song' ? 'Song title' : 'Artist name';
    artistEl.hidden = m === 'artist';
  }

  // The sources that are switched on, e.g. ['apple', 'deezer'].
  function enabledSources() {
    return [...document.querySelectorAll('#sources input:checked')].map((c) => c.value);
  }

  minSizeEl.addEventListener('change', () => { store.set('minSize', minSizeEl.value); render(); });
  squareEl.addEventListener('change', () => { store.set('squareOnly', squareEl.checked); render(); });
  sortEl.addEventListener('change', () => { store.set('sort', sortEl.value); render(); });

  /* ---------- search ---------- */
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = qEl.value.trim(), artist = mode === 'artist' ? '' : artistEl.value.trim();
    if (!q && !artist) { qEl.focus(); return; }
    const srcs = enabledSources();
    if (!srcs.length) { setEmpty('Pick at least one source.'); return; }
    qEl.blur(); artistEl.blur();
    // A new search replaces one that's still running; a double tap doesn't restart it.
    const key = JSON.stringify([mode, q, artist, srcs]);
    if (searching && key === shown.key) return;
    search({ key, mode, q, artist }, srcs);
  });

  // Runs a search ({ key, mode, q, artist }) on every source in srcs at once, replacing any
  // search still running. Each source's results are shown as soon as they arrive, then
  // measured; the Log button appears when all are finished.
  async function search(req, srcs) {
    const id = ++searchId;
    const { mode, q, artist } = req;   // the tab may change while this runs
    shown = req;
    searching = true;
    if (abort) abort.abort();
    abort = new AbortController();
    const { signal } = abort;
    logLines = [];
    log(`Album Art Getter log | ${new Date().toISOString()} | ${navigator.userAgent}`);
    log(`mode=${mode} q="${q}" artist="${artist}" sources=${srcs.join(',')} minSize=${minSizeEl.value} squareOnly=${squareEl.checked}`);
    results = [];
    measureQueue.length = 0;
    goBtn.classList.add('busy');
    statusEl.innerHTML = '';
    const status = {};
    srcs.forEach((s) => {
      const el = document.createElement('span');
      el.className = 'st loading';
      el.innerHTML = `<b>${SOURCES[s]}</b>`;
      statusEl.appendChild(el);
      status[s] = el;
    });
    render();

    await Promise.all(srcs.map(async (s) => {
      const url = 'api/search.php?' + new URLSearchParams({ source: s, mode, q, artist });
      let data;
      let raw = '';
      if (NATIVE) data = await NATIVE.search(s, mode, q, artist);
      else try {
        const r = await fetch(url, { signal });
        raw = await r.text();
        try { data = JSON.parse(raw); }
        catch { data = { results: [], error: `Server returned non-JSON (HTTP ${r.status})` }; }
      } catch (err) {
        data = { results: [], error: 'Network error: ' + err.message };
      }
      if (id !== searchId) return;
      log(`--- ${SOURCES[s]} ---`);
      (data.log || []).forEach((l) => log('  ' + l));
      if (!data.log && raw) log('  raw response: ' + raw.replace(/\s+/g, ' ').slice(0, 600));
      if (data.error) log('  error: ' + data.error);
      const el = status[s];
      el.classList.remove('loading');
      const found = data.results || [];
      if (data.error && !found.length) {
        el.classList.add('err');
        el.innerHTML = `<b>${SOURCES[s]}</b>: ${esc(data.error)}`;
        return;
      }
      // true for a string that is an https:// address
      const https = (u) => typeof u === 'string' && /^https:\/\//i.test(u);
      const seen = new Set();
      const items = found
        // only real image links, and the same cover once (songs from one album share it)
        .filter((r) => https(r.full) && !seen.has(r.full) && seen.add(r.full))
        .map((r, i) => ({
          ...r,
          thumb: https(r.thumb) ? r.thumb : r.full,
          link: https(r.link) ? r.link : null,
          max: https(r.max) ? r.max : null,
          artist: r.artist || (mode === 'artist' ? q : artist),   // no artist from the source: use the one searched for
          source: s, idx: i, w: null, h: null, failed: false,
        }));
      el.innerHTML = `<b>${SOURCES[s]}</b>: ${items.length}`;
      results.push(...items);
      if (items.length) await probeSizes(items, id, signal);
    }));
    if (id === searchId) {
      searching = false;
      goBtn.classList.remove('busy');
      render();   // replace "Searching…" with the final message if nothing was found
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'logbtn';
      b.textContent = 'Log';
      b.addEventListener('click', openLog);
      statusEl.appendChild(b);
    }
  }

  /* ---------- ask the server for sizes (reads only the image headers) ---------- */
  // Fills in the real width and height of items (all from one source) without downloading
  // the full images. id is the search they belong to; answers for an older search are
  // ignored. Anything that couldn't be measured is queued for pumpMeasure().
  async function probeSizes(items, id, signal) {
    let sizes = {};
    items.forEach((it) => { const d = sizeCache.get(it.full); if (d) setSize(it, d, 'server'); });
    items = items.filter((it) => !it.w);
    render();
    if (!items.length) return;
    try {
      const urls = items.map((it) => it.full);
      const data = NATIVE ? await NATIVE.sizes(urls) : await (await fetch('api/size.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
        signal,
      })).json();
      sizes = data.sizes || {};
      if (id === searchId) (data.log || []).forEach((l) => log(`  [${SOURCES[items[0].source]}] ${l}`));
    } catch (err) {
      if (id === searchId) log(`  [${SOURCES[items[0].source]}] size probe failed: ${err.message}`);
    }
    if (id !== searchId) return;
    let fallback = 0;
    items.forEach((it) => {
      const d = sizes[it.full];
      if (d) setSize(it, d, 'server');
      else { measureQueue.push(it); fallback++; }
    });
    if (fallback) log(`  [${SOURCES[items[0].source]}] measuring ${fallback} in the browser instead`);
    render();
    pumpMeasure();
  }

  // Records an image's real size, and how it was measured ('server' or 'browser'). Apple's
  // covers are measured at up to 3000px; one that reaches that may be larger, so from then
  // on item.full is the version with the higher limit.
  function setSize(item, [w, h], how) {
    item.w = w; item.h = h; item.how = how;
    sizeCache.set(item.full, [w, h]);
    if (item.max && Math.max(w, h) >= 3000) item.full = item.max;
  }

  /* ---------- fallback: measure in the browser (a few at a time) ---------- */
  const measureQueue = [];
  let active = 0;
  // Measures queued images by loading them, at most 4 at once. Each one that finishes
  // starts the next.
  function pumpMeasure() {
    while (active < 4 && measureQueue.length) {
      const item = measureQueue.shift();
      const myId = searchId;
      active++;
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = () => { setSize(item, [img.naturalWidth, img.naturalHeight], 'browser'); done(); };
      img.onerror = () => {
        // full-size URL failed: fall back to the thumbnail
        if (item.full !== item.thumb && !item.triedThumb) {
          item.triedThumb = true; item.full = item.thumb; img.src = item.full; return;
        }
        item.failed = true;
        if (myId === searchId) log(`image failed to load: [${SOURCES[item.source]}] ${item.full}`);
        done();
      };
      // Frees this image's slot, updates its card and starts the next one
      const done = () => { active--; if (myId === searchId) updateCard(item); pumpMeasure(); };
      img.src = item.full;
    }
  }

  /* ---------- rendering ---------- */
  // The results that pass the filters, in the chosen sort order.
  function visible() {
    let list = results.filter((r) => !r.failed && !filteredOut(r));
    if (sortEl.value === 'size') {
      list.sort((a, b) => (b.w || b.size || 0) - (a.w || a.size || 0));
    } else {
      list.sort((a, b) => ORDER.indexOf(a.source) - ORDER.indexOf(b.source) || a.idx - b.idx);
    }
    return list;
  }

  // Shows a message in place of the results.
  function setEmpty(msg) { grid.innerHTML = `<div class="empty">${esc(msg)}</div>`; }

  const note = document.createElement('div');   // "3 images hidden by filters"
  note.className = 'empty note';

  // Redraws the results grid from the current results, filters and sort order. Each card is
  // built once and then reused, so thumbnails don't reload and the page doesn't jump.
  function render() {
    const list = visible();
    if (!list.length) {
      if (searchId === 0) setEmpty('Search for an album, song, or artist.');
      else if (searching) setEmpty('Searching…');
      else setEmpty(results.length ? 'Nothing matches the filters. Try a lower Min size or turn off Square only.' : 'No results.');
      return;
    }
    const nodes = list.map((item) => { if (!item.el) card(item); setDim(item); return item.el; });
    const hidden = results.filter(filteredOut).length;
    if (hidden && !searching) {
      note.textContent = `${hidden} image${hidden > 1 ? 's' : ''} hidden by filters`;
      nodes.push(note);
    }
    // Take out what no longer belongs, then put the rest in order, moving only what has to move
    const keep = new Set(nodes);
    [...grid.children].forEach((el) => { if (!keep.has(el)) el.remove(); });
    let at = grid.firstChild;
    nodes.forEach((el) => {
      if (el === at) at = at.nextSibling;
      else grid.insertBefore(el, at);
    });
  }

  // Builds the card for one result (kept in item.el): thumbnail, source label, size badge,
  // title and artist. Clicking it, or pressing Enter on it, opens the viewer.
  function card(item) {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'card';
    item.el = c;
    c.innerHTML = `
      <span class="thumb">
        <img loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">
        <span class="src ${item.source}">${SOURCES[item.source]}</span>
        <span class="dim"></span>
      </span>
      <span class="meta">
        <span class="t"></span>
        <span class="a"></span>
      </span>`;
    const img = c.querySelector('img');
    img.onerror = () => { if (img.src !== item.full) img.src = item.full; };
    img.src = item.thumb;
    c.querySelector('.t').textContent = item.title || item.album || '(untitled)';
    c.querySelector('.a').textContent = [item.artist, shown.mode === 'song' ? item.album : ''].filter(Boolean).join(' — ');
    c.addEventListener('click', () => openViewer(item));
  }

  // Updates a card's size badge: green for 600px and up, yellow for smaller, and
  // "…" (or the size the source claims) until it has been measured.
  function setDim(item) {
    if (!item.el) return;
    const d = item.el.querySelector('.dim');
    if (item.w) {
      d.textContent = `${item.w}×${item.h}`;
      d.className = 'dim ' + (Math.min(item.w, item.h) >= 600 ? 'good' : 'small');
    } else {
      d.textContent = item.size ? `≤${item.size}` : '…';
      d.className = 'dim';
    }
  }

  let rerenderTimer = null;
  // Called when one image has been measured: redraws the grid only if the card now has to
  // be hidden or moved, otherwise just updates its size badge.
  function updateCard(item) {
    const tooSmall = item.failed || filteredOut(item);
    if (tooSmall || sortEl.value === 'size') {
      clearTimeout(rerenderTimer);
      rerenderTimer = setTimeout(render, 150);
    } else {
      setDim(item);
    }
  }

  /* ---------- viewer ---------- */
  const viewer = $('#viewer'), vImg = $('#vImg');
  let big = null;      // the full-size image being loaded for the viewer
  let opened = null;   // the result shown in the viewer

  // Shows the thumbnail in the viewer at the final size, then swaps in the full-size image
  // once it has loaded (big covers are 1-4 MB, which takes a while on mobile data).
  function showCover(item) {
    vImg.style.width = item.w ? `min(100%, ${item.w}px, ${70 * item.w / item.h}vh)` : '';
    vImg.style.aspectRatio = item.w ? `${item.w} / ${item.h}` : '';
    vImg.src = item.w ? item.thumb : item.full;
    if (!item.w || item.thumb === item.full) return;
    const img = big = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (img.naturalWidth > item.w) {   // larger than it was measured at, see setSize()
        item.w = img.naturalWidth; item.h = img.naturalHeight;
        setDim(item);
      }
      if (big !== img) return;
      vImg.src = item.full;
      showMeta(item);
    };
    img.src = item.full;
  }

  // The line under the title: source, artist, album, size, and where it was saved.
  function showMeta(item) {
    const bits = [SOURCES[item.source]];
    if (item.artist) bits.push(item.artist);
    if (item.album && item.album !== item.title) bits.push(item.album);
    if (item.w) bits.push(`${item.w}×${item.h}px`);
    if (item.savedTo) bits.push('Saved to ' + item.savedTo);
    $('#vMeta').textContent = bits.join(' · ');
  }

  // Opens the full-size viewer for a result and points its buttons at that image.
  function openViewer(item) {
    showCover(item);
    $('#vTitle').textContent = item.title || item.album || '(untitled)';
    item.savedTo = '';
    showMeta(item);
    const name = [item.artist, item.album || item.title].filter(Boolean).join(' - ') || 'cover';
    const dl = $('#vDownload');
    dl.textContent = item.saving ? 'Saving…' : 'Download';
    if (NATIVE) { dl.removeAttribute('href'); dl.dataset.url = item.full; dl.dataset.name = name; }
    else dl.href = 'api/download.php?' + new URLSearchParams({ url: item.full, name });
    $('#vOpen').href = item.full;
    const link = $('#vLink');
    link.hidden = !item.link;
    if (item.link) link.href = item.link;
    viewer.hidden = false;
    $('#vClose').focus();
    history.pushState({ viewer: true }, '');
    opened = item;
  }
  // App only: save the image to the phone instead of following a link
  $('#vDownload').addEventListener('click', async (e) => {
    if (!NATIVE) return;
    e.preventDefault();
    const dl = e.currentTarget;
    const item = opened;   // another cover may be opened before this one is saved
    if (item.saving) return;
    item.saving = true;
    dl.textContent = 'Saving…';
    try {
      const where = await NATIVE.save(dl.dataset.url, dl.dataset.name);
      log('saved: ' + where);
      if (opened === item) { dl.textContent = 'Saved'; item.savedTo = where; showMeta(item); }
    } catch (err) {
      log('save failed: ' + err.message);
      if (opened === item) dl.textContent = 'Save failed';
    }
    item.saving = false;
  });

  // Hides the viewer and stops loading its image.
  function closeViewer() {
    viewer.hidden = true;
    vImg.removeAttribute('src');
    if (big) { big.onload = null; big.src = ''; big = null; }
    if (opened && opened.el) opened.el.focus({ preventScroll: true });
    opened = null;
  }
  $('#vClose').addEventListener('click', () => history.back());
  viewer.addEventListener('click', (e) => { if (e.target === viewer) history.back(); });
  // Back (or Escape) closes whichever panel is open; on Android this keeps Back from exiting the app.
  window.addEventListener('popstate', () => {
    if (!logBox.hidden) logBox.hidden = true;
    else if (!viewer.hidden) closeViewer();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (!viewer.hidden || !logBox.hidden)) history.back();
  });

  /* ---------- log viewer ---------- */
  const logBox = $('#logBox'), logText = $('#logText');
  // Opens the debug log: this search's log lines plus the size of every image found.
  function openLog() {
    const measured = results.filter((r) => r.w);
    const lines = logLines.slice();
    lines.push('--- image sizes (* = measured in browser) ---');
    ORDER.forEach((s) => {
      const all = results.filter((r) => r.source === s);
      if (!all.length) return;
      const m = all.filter((r) => r.w).map((r) => `${r.w}x${r.h}${r.how === 'browser' ? '*' : ''}`);
      const f = all.filter((r) => r.failed).length;
      const pending = all.length - m.length - f;
      lines.push(`  ${SOURCES[s]}: ${m.join(' ') || '-'}${f ? ` (${f} failed)` : ''}${pending ? ` (${pending} not measured yet)` : ''}`);
    });
    logText.value = lines.join('\n');
    logBox.hidden = false;
    history.pushState({ log: true }, '');
  }
  $('#logClose').addEventListener('click', () => history.back());
  $('#logCopy').addEventListener('click', async () => {
    const btn = $('#logCopy');
    try { await navigator.clipboard.writeText(logText.value); }
    catch { logText.select(); document.execCommand('copy'); }
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  });

  // Escapes text so it can be put into HTML safely.
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  render();
})();
