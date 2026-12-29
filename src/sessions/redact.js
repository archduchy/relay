// Masks strings shaped like keys and tokens. Pure; never throws.
const MASK = '[redacted]';

const RULES = [
  [/sk-ant-[A-Za-z0-9_-]{8,}/g, MASK],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, MASK],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${MASK}`],
  // JWTs: each dotted run is taken once, from its start (a search from every "eyJ" is quadratic on "eyJ-eyJ-...").
  [/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2,}/g, maskJwt],
  // scheme://user:password@host
  [/:\/\/[^\s/@:"'<>]{0,200}:[^\s/@"'<>]{1,200}@/g, `://${MASK}@`],
  // key=value / key: value / "key": "value"; the word may end a longer name (DB_PASSWORD, clientToken)
  [
    /(password|passwd|pwd|token|secret|(?:api|access|secret|private)[_-]?key)(["']?\s*[=:]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&"']+)/gi,
    (_m, k, sep, v) => (/^["']/.test(v) ? `${k}${sep}${v[0]}${MASK}${v[0]}` : `${k}${sep}${MASK}`),
  ],
  [/\b[0-9a-fA-F]{32,}\b/g, MASK],
];

// Same reach as /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g on one dotted run, in one pass.
function maskJwt(run) {
  if (!run.includes('eyJ')) return run;
  const parts = run.split('.');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const m = i + 2 < parts.length && parts[i + 1].length >= 5 && parts[i + 2].length >= 5
      ? /\beyJ(?=[A-Za-z0-9_-]{5})/.exec(parts[i]) : null;
    if (!m) { out.push(parts[i]); continue; }
    out.push(parts[i].slice(0, m.index) + MASK);
    i += 2;
  }
  return out.join('.');
}

// Long base64-ish runs: only when they mix digits, upper and lower case
// (so plain words, lowercase paths and UUIDs stay readable).
const LONG_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
function maskRun(run) {
  return /\d/.test(run) && /[A-Z]/.test(run) && /[a-z]/.test(run) ? MASK : run;
}

// A token cut short by truncation: known prefix + 6 or more token chars at the very end.
// Only the last run of token chars is looked at, so the cost does not grow with the text.
const TAIL_PREFIX = /\b(?:sk-ant-|sk-|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|eyJ)(?=[A-Za-z0-9_-]{6})/i;
const TRUNCATED_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}$/i;
function maskTail(s) {
  let i = s.length;
  while (i > 0 && /[A-Za-z0-9_-]/.test(s[i - 1])) i--;
  const m = TAIL_PREFIX.exec(s.slice(i));
  const b = TRUNCATED_BEARER.exec(s);
  if (!m && !b) return s;
  return s.slice(0, Math.min(m ? i + m.index : s.length, b ? b.index : s.length)) + MASK;
}

export function redact(text) {
  if (text === null || text === undefined) return '';
  let s = typeof text === 'string' ? text : String(text);
  try {
    for (const [re, rep] of RULES) s = s.replace(re, rep);
    s = s.replace(LONG_RUN, maskRun);
    s = maskTail(s);
  } catch {
    return MASK;
  }
  return s;
}
