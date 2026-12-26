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

  let mode = 'album';
  let results = [];      // all results from all sources
  let searchId = 0;      // ignore responses from older searches
  let logLines = [];     // debug log for the current search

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
    search(q, artist, srcs);
  });

  // Runs a search on every source in srcs at once. Each source's results are shown as
  // soon as they arrive, then measured; the Log button appears when all are finished.
  async function search(q, artist, srcs) {
    const id = ++searchId;
    logLines = [];
    log(`Album Art Getter log | ${new Date().toISOString()} | ${navigator.userAgent}`);
    log(`mode=${mode} q="${q}" artist="${artist}" sources=${srcs.join(',')} minSize=${minSizeEl.value} squareOnly=${squareEl.checked}`);
    results = [];
    measureQueue.length = 0;
    goBtn.disabled = true;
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
        const r = await fetch(url);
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
      if (data.error && !(data.results || []).length) {
        el.classList.add('err');
        el.innerHTML = `<b>${SOURCES[s]}</b>: ${esc(data.error)}`;
        return;
      }
      el.innerHTML = `<b>${SOURCES[s]}</b>: ${data.results.length}`;
      // true for a string that is an https:// address
      const https = (u) => typeof u === 'string' && /^https:\/\//i.test(u);
      const items = data.results
        .filter((r) => https(r.full))   // only real image links
        .map((r, i) => ({
          ...r,
          thumb: https(r.thumb) ? r.thumb : r.full,
          link: https(r.link) ? r.link : null,
          artist: r.artist || (mode === 'artist' ? q : artist),   // no artist from the source: use the one searched for
          source: s, idx: i, w: null, h: null, failed: false,
        }));
      results.push(...items);
      render();
      if (items.length) await probeSizes(items, id);
    }));
    if (id === searchId) {
      goBtn.disabled = false;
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
  async function probeSizes(items, id) {
    let sizes = {};
    try {
      const urls = items.map((it) => it.full);
      const data = NATIVE ? await NATIVE.sizes(urls) : await (await fetch('api/size.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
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
      if (d) { it.w = d[0]; it.h = d[1]; it.how = 'server'; }
      else { measureQueue.push(it); fallback++; }
    });
    if (fallback) log(`  [${SOURCES[items[0].source]}] measuring ${fallback} in the browser instead`);
    render();
    pumpMeasure();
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
      img.onload = () => { item.w = img.naturalWidth; item.h = img.naturalHeight; item.how = 'browser'; done(); };
      img.onerror = () => {
        // full-size URL failed: fall back to the thumbnail
        if (item.full !== item.thumb && !item.triedThumb) {
          item.triedThumb = true; item.full = item.thumb; img.src = item.full; return;
        }
        item.failed = true;
        log(`image failed to load: [${SOURCES[item.source]}] ${item.full}`);
        done();
      };
      // Frees this image's slot, updates its card and starts the next one
      const done = () => { active--; if (myId === searchId) { updateCard(item); pumpMeasure(); } };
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

  // Redraws the results grid from the current results, filters and sort order.
  function render() {
    const list = visible();
    if (!list.length) {
      if (searchId === 0) setEmpty('Search for an album, song, or artist.');
      else if (goBtn.disabled) setEmpty('Searching…');
      else setEmpty(results.length ? 'Nothing matches the filters. Try a lower Min size or turn off Square only.' : 'No results.');
      return;
    }
    grid.innerHTML = '';
    list.forEach((item) => grid.appendChild(card(item)));
    const hidden = results.filter(filteredOut).length;
    if (hidden && !goBtn.disabled) {
      const n = document.createElement('div');
      n.className = 'empty';
      n.style.padding = '8px';
      n.textContent = `${hidden} image${hidden > 1 ? 's' : ''} hidden by filters`;
      grid.appendChild(n);
    }
  }

  // Builds the card for one result: thumbnail, source label, size badge, title and artist.
  // Clicking it opens the viewer.
  function card(item) {
    const c = document.createElement('div');
    c.className = 'card';
    item.el = c;
    c.innerHTML = `
      <div class="thumb">
        <img loading="lazy" referrerpolicy="no-referrer" alt="">
        <span class="src ${item.source}">${SOURCES[item.source]}</span>
        <span class="dim"></span>
      </div>
      <div class="meta">
        <div class="t"></div>
        <div class="a"></div>
      </div>`;
    const img = c.querySelector('img');
    img.onerror = () => { if (img.src !== item.full) img.src = item.full; };
    img.src = item.thumb;
    c.querySelector('.t').textContent = item.title || item.album || '(untitled)';
    c.querySelector('.a').textContent = [item.artist, mode === 'song' ? item.album : ''].filter(Boolean).join(' — ');
    c.addEventListener('click', () => openViewer(item));
    setDim(item);
    return c;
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
  // Opens the full-size viewer for a result and points its buttons at that image.
  function openViewer(item) {
    vImg.src = item.full;
    $('#vTitle').textContent = item.title || item.album || '(untitled)';
    const bits = [SOURCES[item.source]];
    if (item.artist) bits.push(item.artist);
    if (item.album && item.album !== item.title) bits.push(item.album);
    if (item.w) bits.push(`${item.w}×${item.h}px`);
    $('#vMeta').textContent = bits.join(' · ');
    const name = [item.artist, item.album || item.title].filter(Boolean).join(' - ') || 'cover';
    const dl = $('#vDownload');
    dl.textContent = 'Download';
    if (NATIVE) { dl.removeAttribute('href'); dl.dataset.url = item.full; dl.dataset.name = name; }
    else dl.href = 'api/download.php?' + new URLSearchParams({ url: item.full, name });
    $('#vOpen').href = item.full;
    const link = $('#vLink');
    link.hidden = !item.link;
    if (item.link) link.href = item.link;
    viewer.hidden = false;
    history.pushState({ viewer: true }, '');
  }
  // App only: save the image to the phone instead of following a link
  $('#vDownload').addEventListener('click', async (e) => {
    if (!NATIVE) return;
    e.preventDefault();
    const dl = e.currentTarget;
    if (dl.dataset.busy) return;
    dl.dataset.busy = '1';
    dl.textContent = 'Saving…';
    try {
      const where = await NATIVE.save(dl.dataset.url, dl.dataset.name);
      dl.textContent = 'Saved';
      log('saved: ' + where);
      $('#vMeta').textContent += ' · Saved to ' + where;
    } catch (err) {
      dl.textContent = 'Save failed';
      log('save failed: ' + err.message);
    }
    delete dl.dataset.busy;
  });

  // Hides the viewer and stops loading its image.
  function closeViewer() { viewer.hidden = true; vImg.removeAttribute('src'); }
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
