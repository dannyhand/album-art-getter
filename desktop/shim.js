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
  // Runs a command from src-tauri/src/main.rs, turning its error text into an Error.
  const call = (cmd, args) => T.core.invoke(cmd, args).catch((e) => {
    throw new Error(typeof e === 'string' ? e : (e && e.message) || String(e));
  });

  window.AAG_DESKTOP = {
    // Makes a web request; same options and result as Capacitor's native HTTP
    http: { request: (opts) => call('http_request', { req: opts }) },
    // Saves a cover to the save folder and returns its path
    save: (url, name) => call('save_image', { url, name }),
  };

  // Links to websites open in the browser (target=_blank does nothing in a
  // desktop window, and plain links would replace the app with the site).
  // The app's own links (href="#" for Change, Check for updates, the folder
  // path...) are left to their click handlers. On Windows the app page itself
  // is http://tauri.localhost/, so "#" links also start with http and must be
  // told apart by their origin.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || !/^https?:/i.test(a.href)) return;
    if ((a.getAttribute('href') || '').startsWith('#')) return;
    try { if (new URL(a.href).origin === location.origin) return; } catch (_) { return; }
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
  // Adds the button that opens the save folder, next to Download
  const add = () => {
    const btns = document.querySelector('#viewer .vbtns');
    if (!btns || document.getElementById('vFolder')) return;
    const b = document.createElement('a');
    b.id = 'vFolder';
    b.className = 'btn';
    b.textContent = 'Show folder';
    b.title = 'Open the folder covers are saved to';
    b.addEventListener('click', (e) => { e.preventDefault(); call('open_save_folder').catch(() => {}); });
    btns.appendChild(b);
  };

  // Save folder setting at the bottom of the window:
  //   Saving covers to: C:\Users\me\Pictures\Album Art · Change · Use default
  // Adds the save folder row to the footer
  const addSaveFolder = () => {
    const foot = document.querySelector('footer');
    if (!foot || document.getElementById('saveDir')) return;
    const row = document.createElement('div');
    row.id = 'saveDir';
    row.style.cssText = 'flex-basis:100%;text-align:center;overflow-wrap:anywhere';
    const label = document.createTextNode('Saving covers to: ');
    const path = document.createElement('a');
    path.href = '#';
    path.title = 'Open this folder';
    // A link in this row; title is its tooltip
    const link = (text, title) => {
      const a = document.createElement('a');
      a.href = '#';
      a.textContent = text;
      a.title = title;
      return a;
    };
    const change = link('Change', 'Choose another folder');
    const reset = link('Use default', 'Go back to Pictures/Album Art');
    // The dot between links
    const sep = () => document.createTextNode(' · ');
    // Shows the current folder, and Use default only when another one is chosen
    const show = (info) => {
      path.textContent = info.path;
      reset.hidden = info.is_default;
      resetSep.hidden = info.is_default;
    };
    const resetSep = document.createElement('span');
    resetSep.textContent = ' · ';
    // Shows an error where the folder path goes
    const err = (e) => { path.textContent = 'Error: ' + e.message; };
    path.addEventListener('click', (e) => { e.preventDefault(); call('open_save_folder').catch(err); });
    change.addEventListener('click', (e) => { e.preventDefault(); call('choose_save_dir').then(show, err); });
    reset.addEventListener('click', (e) => { e.preventDefault(); call('reset_save_dir').then(show, err); });
    row.append(label, path, sep(), change, resetSep, reset);
    foot.style.flexWrap = 'wrap';
    foot.appendChild(row);
    call('get_save_dir').then(show, err);
  };

  // setTimeout: after app/native.js adds Check for updates, so this row is last
  // Adds both once the page has loaded.
  const ready = () => { add(); setTimeout(addSaveFolder, 0); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
})();
