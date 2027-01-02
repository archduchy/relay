// "How to start it": the operator is a Claude session on this PC that carries the messages (docs/operator-brief.md). The
// hub starts no session by itself, so this only says how.
import { el, commandBox } from './util.js';
import { sheet } from './marks-menu.js';

export function operatorHow() {
  sheet({
    title: 'Start the operator session',
    body: [
      el('p', { text: 'The operator is a Claude session on this PC that carries your messages to the others. Until it runs, nothing can be sent.' }),
      el('ol', { class: 'how-l' },
        el('li', { text: 'On the PC, open the Claude app and start a new session in the hub\'s own folder.' }),
        el('li', { text: 'Send it this line:' })),
      commandBox('Read docs/operator-brief.md and be the operator.'),
      el('p', { class: 'note', text: 'A few seconds after it has started, "Messages go out" stands at the top of the Board.' }),
    ],
  });
}
