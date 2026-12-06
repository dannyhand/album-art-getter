/*
 * Album Art Getter - desktop app glue (Tauri). Loaded only in the desktop app,
 * before app/native.js; the website and the Android app never load it.
 *
 * Gives app/native.js the two things it needs from the desktop app:
 *   http.request(opts) - same options/result as Capacitor's native HTTP, done in Rust
 *   save(url, name)    - saves to Pictures/Album Art, returns the saved path
 * and opens web links in the normal browser instead of the app window.
 */
(() => {
  'use strict';
  const T = window.__TAURI__;
  if (!T || !T.core) return;
  const call = (cmd, args) => T.core.invoke(cmd, args).catch((e) => {
    throw new Error(typeof e === 'string' ? e : (e && e.message) || String(e));
  });

  window.AAG_DESKTOP = {
    http: { request: (opts) => call('http_request', { req: opts }) },
    save: (url, name) => call('save_image', { url, name }),
  };

  // Links to websites open in the browser (target=_blank does nothing in a
  // desktop window, and plain links would replace the app with the site).
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || !/^https?:/i.test(a.href)) return;
    e.preventDefault();
    call('open_url', { url: a.href }).catch(() => {});
  }, true);

  // Linux (WebKitGTK) draws <select> with the light system theme, ignoring the
  // page colours. Draw them ourselves so they match on every OS.
  const css = document.createElement('style');
  css.textContent = `:root { color-scheme: dark; }
    .filters select { -webkit-appearance: none; appearance: none; padding-right: 22px;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%239aa0aa'/%3E%3C/svg%3E");
      background-repeat: no-repeat; background-position: right 7px center; }
    .filters select option { background: #1b1e24; color: #e8eaed; }`;
  document.head.appendChild(css);

  // "Show folder" button in the cover viewer
  const add = () => {
    const btns = document.querySelector('#viewer .vbtns');
    if (!btns || document.getElementById('vFolder')) return;
    const b = document.createElement('a');
    b.id = 'vFolder';
    b.className = 'btn';
    b.textContent = 'Show folder';
    b.title = 'Open Pictures/Album Art';
    b.addEventListener('click', (e) => { e.preventDefault(); call('open_save_folder').catch(() => {}); });
    btns.appendChild(b);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add);
  else add();
})();
