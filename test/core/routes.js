// Every route of the page API and the smallest role that may use it, written down a second time on purpose: a new route
// fails the tests until someone has decided about it here too.
// 'none': no sign-in needed; 'any': a pending device too; 'control_or_self': control, or the device itself.
export const ROUTES = {
  'GET /api/auth/state': 'none',
  'POST /api/auth/login': 'none',
  'POST /api/auth/logout': 'any',
  'GET /api/devices': 'view',
  'POST /api/devices/revoke-others': 'control',
  'POST /api/devices/:id': 'control',
  'POST /api/devices/:id/revoke': 'control_or_self',
  'POST /api/devices/:id/approve': 'control',
  'POST /api/lock': 'control',
  'POST /api/screen/active': 'view',
  'POST /api/screen/lock': 'view',
  'POST /api/screen/unlock': 'view',
  'GET /api/sessions': 'view',
  'GET /api/prompts': 'view',
  'GET /api/prompts/history': 'view',
  'POST /api/prompts/:id/decision': 'answer', // 'control' when prompts.answerDevices in the config is false
  'POST /api/away': 'control',
  'GET /api/away/check': 'control',
  'GET /api/stuck': 'view',
  'POST /api/stuck': 'control',
  'GET /api/histories': 'view',
  'GET /api/backups': 'control',
  'GET /api/backups/:id/plan': 'control',
  'GET /api/backups/:id/diff': 'control',
  'POST /api/backups': 'control',
  'POST /api/backups/:id/revert': 'control',
  'GET /api/sessions/:id/messages': 'view',
  'GET /api/sessions/:id/message': 'view',
  'GET /api/ended': 'view',
  'POST /api/search': 'view',
  'GET /api/processes': 'view',
  'GET /api/sessions/:id/story': 'view',
  'GET /api/family/:id/messages': 'view',
  'GET /api/sessions/:id/doc': 'view',
  'GET /api/sessions/:id/detail': 'view',
  'GET /api/sessions/:id/edits': 'view',
  'POST /api/sessions/:id/marks': 'answer',
  'POST /api/sessions/new': 'control',
  'POST /api/sessions/:id/reply': 'answer',
  'POST /api/replies': 'answer',
  'GET /api/outbox': 'view',
  'POST /api/outbox/:id/cancel': 'answer',
  'GET /api/operator/chat': 'view',
  'POST /api/operator/ask': 'control',
  'GET /api/usage': 'view',
  'GET /api/usage/history': 'view',
  'GET /api/tokens/burn': 'view',
  'GET /api/tokens': 'view',
  'POST /api/usage/refresh': 'control',
  'GET /api/audit': 'control',
  'GET /api/project': 'view',
  'GET /api/day': 'view',
  'GET /api/waste': 'view',
  'GET /api/questions': 'view',
  'POST /api/questions/:id/answer': 'answer',
  'GET /api/questions/:id/pictures/:n': 'view',
  'GET /api/orders': 'view',
};

/** What a device with a locked screen may still use. */
export const WHILE_LOCKED = ['GET /api/auth/state', 'POST /api/auth/logout', 'POST /api/screen/unlock'];

/** An address of this route: `deviceId` where a device is meant, otherwise something of the right shape. */
export function sample(route, deviceId) {
  const candidates = ['11111111-1111-4111-8111-111111111111', '20261222-101010', '20261222-101010-abcd', 'A'.repeat(16), 'a'.repeat(32), 'A'.repeat(22), 'A'.repeat(43), 'a1b2c3', '1'];
  return '/' + route.parts.map((p) => {
    if (!p.startsWith(':')) return p;
    if (route.parts[1] === 'devices') return deviceId;
    const hit = candidates.find((c) => route.opts.params[p.slice(1)].test(c));
    if (!hit) throw new Error('no sample for ' + route.parts.join('/'));
    return hit;
  }).join('/');
}
