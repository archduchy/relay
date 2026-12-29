// Tiny router: exact segments plus `:param` segments. Params must match a pattern.

export class Router {
  constructor() {
    this.routes = [];
  }

  /**
   * opts: { auth: 'none'|'device'|'any', role: 'control'|null, csrf: bool, params: {name: RegExp} }
   * 'none'  : no device needed (auth/state, auth/login)
   * 'any'   : a device is needed, pending allowed (logout)
   * 'device': an approved device is needed
   */
  add(method, pattern, opts, handler) {
    this.routes.push({ method, parts: pattern.split('/').filter(Boolean), opts, handler });
  }

  /** Returns { route, params } | { methodNotAllowed: true } | null */
  match(method, pathname) {
    const segs = pathname.split('/').filter(Boolean);
    let pathMatched = false;
    for (const r of this.routes) {
      if (r.parts.length !== segs.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < segs.length; i++) {
        const p = r.parts[i];
        if (p.startsWith(':')) {
          const name = p.slice(1);
          const re = r.opts.params?.[name];
          if (!re || !re.test(segs[i])) { ok = false; break; }
          params[name] = segs[i];
        } else if (p !== segs[i]) { ok = false; break; }
      }
      if (!ok) continue;
      pathMatched = true;
      if (r.method === method) return { route: r, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}
