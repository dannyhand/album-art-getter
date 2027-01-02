// Copies the web app into desktop/dist for the desktop build and loads the
// desktop back end (shim.js, then app/native.js) before app.js.
// Tauri runs this automatically before `tauri dev` and `tauri build`.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(here, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
for (const f of ['index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'icons', 'app']) {
  cpSync(join(root, f), join(dist, f), { recursive: true });
}
cpSync(join(here, 'shim.js'), join(dist, 'desktop.js'));

const version = JSON.parse(readFileSync(join(root, 'version.json'), 'utf8')).versionName;
const page = join(dist, 'index.html');
let html = readFileSync(page, 'utf8');

const tag = /<script src="app\.js[^"]*"><\/script>/;
if (!tag.test(html)) throw new Error('app.js script tag not found in index.html');
html = html.replace(tag, (m) => `<script src="desktop.js"></script>\n<script src="app/native.js"></script>\n${m}`);

const label = /(id="appVersion">)[^<]*/;
if (!label.test(html)) throw new Error('appVersion label not found in index.html');
html = html.replace(label, `$1v${version}`);

writeFileSync(page, html);
console.log(`desktop/dist ready (v${version})`);
