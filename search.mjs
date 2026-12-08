// Long-term memory is the record: every prompt and message in every thread's
// log that holds all the words, and in record/ (what was said before these
// threads, imported). The person's words first, then agents', newest first,
// each with its time, where it is (threads/<id> or record/<id>) and the reply
// that followed. A prompt an agent wrote (from: 'agent') counts as an agent's.
//   node search.mjs <words…>
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { recordDir, root, threadsDir } from './home.mjs';

const escape = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Each word matches at the start of a word: "pear" finds "pears", not "appeared".
const given = process.argv.slice(2);
const words = given.map(w => new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}`, 'iu'));
// A log without every word anywhere in it (as JSON writes it) is not parsed.
const anywhere = given.map(w => new RegExp(escape(JSON.stringify(w).slice(1, -1)), 'iu'));
if (!words.length) { console.error('usage: node search.mjs <words…>'); process.exit(2); }
const LIMIT = 20;
const textOf = e => e.type === 'prompt' ? e.blocks.map(b => b.text ?? '').join('\n') : e.text ?? '';
// Secrets never leave the record: what is printed is masked by v1 recall's rule
// (its key shapes, credentials in a URL, a bearer token, a password said in so
// many words) and a long run after "key", "token", "secret" or "password".
const SHAPES = [/sk_(live|test)_[A-Za-z0-9]{16,}/, /rk_(live|test)_[A-Za-z0-9]{16,}/, /whsec_[A-Za-z0-9]{16,}/, /\bam_[a-z]{2}_[a-f0-9]{32,}/,
  /\bic_[A-Za-z0-9]{16,}/, /\btskey-[a-z]+-/, /\bsk-[A-Za-z0-9_-]{16,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/, /\bAKIA[0-9A-Z]{16}\b/, /\b[prs]k_(live|test)_[A-Za-z0-9]{8,}/, /\bcf[a-z]{1,3}_[A-Za-z0-9]{30,}/,
].map(p => new RegExp(`(?:${p.source})[\\w-]*`, 'g'));
const mask = text => SHAPES.reduce((out, shape) => out.replace(shape, '[redacted]'), String(text)
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]')
  .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"]+:[^\s/@'"]+@/gi, '$1[redacted]@')
  .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [redacted]')
  .replace(/\b((?:sudo|password)(?: password)?(?: is|:)\s+)(?!\[redacted\]|(?:required|needed|not|no|available|enabled|disabled|blocked|missing|set|the|a|an|only|still|now|fine|ok|okay|working|asked|prompting|wrong|correct|right|changed|in|on)\b)[^\s,.;)]+/gi, '$1[redacted]')
  .replace(/(\S{4,})(\s+is\s+(?:the|my|his)\s+(?:sudo\s+)?(?:password|passcode|pin)\b)/gi, (all, word, rest) => (/[\d\W_]|[a-z][A-Z]/.test(word) && word !== '[redacted]' ? `[redacted]${rest}` : all))
  .replace(/\b((?:key|token|secret|password)s?["']?\s*(?:is|[:=])?\s*["']?)[A-Za-z0-9+/_.=-]{20,}/gi, '$1[redacted]'));
const short = (text, n = 600) => { text = mask(text); return text.length > n ? text.slice(0, n) + '…' : text; };
const his = e => e.type === 'prompt' && e.from !== 'limit' && e.from !== 'agent';
const agents = e => (e.type === 'message' && e.role === 'assistant') || (e.type === 'prompt' && e.from === 'agent');

const hits = [];
for (const dir of [threadsDir, recordDir]) {
  let names = [];
  try { names = readdirSync(dir); } catch { continue; }
  for (const name of names) {
    let text, events;
    try { text = readFileSync(join(dir, name, 'log.jsonl'), 'utf8'); } catch { continue; }
    if (!anywhere.every(w => w.test(text))) continue;
    try { events = text.split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { continue; }
    const where = relative(root, join(dir, name));
    events.forEach((e, i) => {
      const said = his(e), replied = agents(e);
      if (!said && !replied) return;
      const text = textOf(e);
      if (!words.every(w => w.test(text))) return;
      // A prompt's reply is the last message of its turn; a message's is the person's next prompt.
      let reply = null;
      for (const next of events.slice(i + 1)) {
        if (said && next.type === 'message' && next.role === 'assistant') reply = next;
        if (said && next.type === 'turn.ended' && reply) break;
        if (said && his(next) && reply) break;
        if (replied && his(next)) { reply = next; break; }
      }
      hits.push({ person: said, t: e.t, where, text, reply: reply && textOf(reply) });
    });
  }
}
hits.sort((a, b) => (b.person - a.person) || (b.t - a.t));
for (const h of hits.slice(0, LIMIT)) {
  console.log(`${new Date(h.t).toLocaleString('sv').slice(0, 16)}  ${h.where}  ${h.person ? 'person' : 'agent'}:`);
  console.log(`  ${short(h.text).replaceAll('\n', '\n  ')}`);
  if (h.reply) console.log(`  → ${short(h.reply, 300).replaceAll('\n', '\n    ')}`);
}
if (hits.length > LIMIT) console.log(`(${hits.length - LIMIT} more; add words to narrow)`);
