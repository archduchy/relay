// Static files from a fixed URL -> file map built at start. No path joins from the URL.
import fs from 'node:fs';
import path from 'node:path';
import { warnUnlessMissing } from '../warn.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export const PAGES = ['login.html', 'index.html', 'usage.html', 'devices.html', 'audit.html'];

// The logo files in public/img, copied from logo/svg and desktop/control-hub-m2.ico. logo/ itself is never served.
export const IMAGES = ['control-hub-lockup.svg', 'control-hub-lockup-on-dark.svg', 'control-hub-mark-bare.svg',
  'control-hub-mark-bare-light.svg', 'control-hub-icon-small.svg', 'favicon.ico'];

/** Map of URL path -> { file, type, page, public } */
export function buildStaticMap(publicDir) {
  const map = new Map();
  const add = (url, rel, isPublic) => {
    const file = path.join(publicDir, ...rel.split('/'));
    map.set(url, { file, type: TYPES[path.extname(rel)], page: rel.endsWith('.html'), public: isPublic });
  };
  for (const p of PAGES) add('/' + p, p, p === 'login.html');
  add('/', 'index.html', false);
  add('/css/app.css', 'css/app.css', true);
  add('/css/prompts.css', 'css/prompts.css', true);
  // public like the styles: the sign-in page shows the logo
  for (const name of IMAGES) add('/img/' + name, 'img/' + name, true);
  add('/favicon.ico', 'img/favicon.ico', true); // browsers ask for this path on their own
  let jsFiles = [];
  try {
    jsFiles = fs.readdirSync(path.join(publicDir, 'js'), { withFileTypes: true })
      .filter((e) => e.isFile() && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.js$/.test(e.name))
      .map((e) => e.name);
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  // Scripts and styles are not secret; they are served signed-out so the sign-in page works.
  for (const name of jsFiles) add('/js/' + name, 'js/' + name, true);
  return map;
}

export async function readStatic(entry) {
  try {
    const st = await fs.promises.stat(entry.file);
    if (!st.isFile() || st.size > 5 * 1024 * 1024) return null;
    return await fs.promises.readFile(entry.file);
  } catch (err) {
    warnUnlessMissing('a page file was not read', err);
    return null;
  }
}
