// Copies MotoNav's bugs and wishes into the vault, the way Burohub's are:
//   <vault>/Tasks/MotoNavFeedback/MotoNav feedback.md   the whole list, rewritten each run
//   <vault>/Tasks/MotoNavFeedback/items/<item>.md       one note per item, written once (notes added there stay)
// Status is set on the admin screen (https://motonav.app/app/admin); the list shows it as it is.
//
//   node --env-file=../.env.feedback scripts/feedback-to-vault.mjs
// Needs MOTONAV_FEEDBACK_TOKEN; MOTONAV_URL and VAULT_TASKS have defaults.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const URL_ = (process.env.MOTONAV_URL || 'https://motonav.app').replace(/\/$/, '');
const DIR = process.env.VAULT_TASKS || 'D:/Jarvis_vault/Tasks/MotoNavFeedback';
const token = process.env.MOTONAV_FEEDBACK_TOKEN;
if (!token) (console.error('MOTONAV_FEEDBACK_TOKEN is not set'), process.exit(1));

const res = await fetch(`${URL_}/api/admin/feedback?all=1`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
if (!res.ok) (console.error(`MotoNav answered ${res.status}`), process.exit(1));
const items = (await res.json()).items ?? [];

// Never the rider's e-mail in the vault (it outlives a removed account there): a short code
// instead, the same for every note of one rider. The admin screen shows who it is.
const who = (i) => (i.from ? `rider ${createHash('sha256').update(String(i.from).toLowerCase()).digest('hex').slice(0, 6)}` : 'a rider');
const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const day = (d) => String(d || '').slice(0, 10);
const noteOf = (i) => `${i.kind}-${day(i.at)}-${i.id.slice(0, 8)}`;
const titleOf = (i) => (one(i.text).slice(0, 90) || '(no text)').replace(/[\[\]|]/g, ' ');
mkdirSync(join(DIR, 'items'), { recursive: true });

let fresh = 0;
for (const i of items) {
  const file = join(DIR, 'items', `${noteOf(i)}.md`);
  if (existsSync(file)) {
    // notes written before the code existed carry the address: replaced once
    const old = readFileSync(file, 'utf8');
    if (i.from && old.includes(i.from)) writeFileSync(file, old.split(i.from).join(who(i)));
    continue;
  }
  fresh++;
  writeFileSync(file, `---\ncreated: ${day(i.at)}\ntags: [task, motonav, feedback, ${i.kind}]\n---\n\n# ${titleOf(i)}\n\n${i.kind === 'bug' ? 'Bug' : 'Wish'} from ${who(i)}, ${day(i.at)}${i.page ? `, while ${i.page}` : ''}.\n\n> ${String(i.text).trim().replace(/\n/g, '\n> ')}\n\n${i.browser ? `Browser: ${i.browser}\n\n` : ''}## Notes\n\n`);
}
const open = (kind) => items.filter((i) => i.kind === kind && (i.status === 'new' || i.status === 'doing'));
const line = (i) => `- [ ] [[${noteOf(i)}|${titleOf(i)}]] — ${who(i)}, ${day(i.at)}${i.status === 'doing' ? ' (doing)' : ''}`;
const closed = items.filter((i) => i.status === 'done' || i.status === 'closed');
const now = new Date();
const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
writeFileSync(
  join(DIR, 'MotoNav feedback.md'),
  `---\nupdated: ${stamp}\ntags: [task, motonav, feedback]\n---\n\n# MotoNav bugs and wishes\n\nWritten by \`scripts/feedback-to-vault.mjs\` from the Feedback button in the app. Status is set at ${URL_}/app/admin. This page is rewritten each run: write notes in the item pages, not here.\n\n## Bugs (${open('bug').length} open)\n\n${open('bug').map(line).join('\n') || 'None.'}\n\n## Wishes (${open('feature').length} open)\n\n${open('feature').map(line).join('\n') || 'None.'}\n\n## Finished (${closed.length})\n\n${closed.map((i) => `- [x] [[${noteOf(i)}|${titleOf(i)}]] — ${i.status}`).join('\n') || 'None.'}\n`,
);
console.log(`${items.length} items, ${fresh} new notes, list written to ${DIR}`);
