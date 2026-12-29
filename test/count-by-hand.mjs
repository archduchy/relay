// Counts the tokens of chosen session histories into a database in a temp folder, as the hub would, to compare with a
// count made another way. The histories are only read, where they are; data/ and a running hub are not touched.
//   node test/count-by-hand.mjs <history.jsonl> [more.jsonl ...]     a session's agents are counted with it
//   --keep   leaves the temp folder (its tokens.db) and prints where it is
// Accounts are not looked up here (they come from the Claude apps' records, not from the histories).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TokenStore } from '../src/tokens-store.js';

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--')).map((a) => path.resolve(a));
if (!files.length) { console.error('usage: node test/count-by-hand.mjs <history.jsonl> [more.jsonl ...] [--keep]'); process.exit(2); }

const agentsOf = (file) => {
  const dir = path.join(file.slice(0, -6), 'subagents');
  return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => path.join(e.parentPath, e.name)) : [];
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-count-'));
const store = new TokenStore(path.join(dir, 'tokens.db'));
try {
  for (const main of files) {
    const projects = path.dirname(path.dirname(main)); // <projects>/<folder>/<session>.jsonl
    for (const f of [main, ...agentsOf(main)]) await store.countFile(f, path.relative(projects, f).replace(/\\/g, '/'));
  }
  store.commit();
  const kinds = 'sum(input) AS input, sum(output) AS output, sum(cache_write) AS cache_write, sum(cache_read) AS cache_read, sum(replies) AS replies';
  console.table(store.db.prepare(`SELECT sid AS session, model, ${kinds} FROM totals GROUP BY 1,2 ORDER BY 1,2`).all().map((r) => ({ ...r })));
  console.table(store.db.prepare(`SELECT day, ${kinds} FROM totals GROUP BY 1 ORDER BY 1`).all().map((r) => ({ ...r })));
  console.table(store.db.prepare(`SELECT 'all' AS total, ${kinds} FROM totals`).all().map((r) => ({ ...r })));
  console.log(`${Math.round(store.bytesRead / 1e5) / 10} MB read`);
} finally {
  store.close();
  if (args.includes('--keep')) console.log(dir); else fs.rmSync(dir, { recursive: true, force: true });
}
