// Long-term memory is the record: ground truth (the person's prompts, agents'
// replies, shown artifacts, and questions/answers) across every thread in
// threads/ and imported history in record/. Secrets are masked on output.
//   node search.mjs <words…>                find across ground truth (person's words first, newest first)
//   node search.mjs --thread <id>           read one thread's ground truth without tool noise
//   node search.mjs --since <7d|24h|date>   read recent ground truth chronologically across all threads
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { recordDir, root, threadsDir } from './home.mjs';

const args = process.argv.slice(2);
const usage = () => { console.error('usage: node search.mjs <words…> | --thread <id> | --since <7d|24h|YYYY-MM-DD>'); process.exit(2); };
if (!args.length) usage();

// Secrets never leave the record: masked by key shapes, URL credentials, bearer
// tokens, passwords said in words, and long runs after key/token/secret/password.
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

const stamp = t => t ? new Date(t).toLocaleString('sv').slice(0, 16) : '';
const short = (text, n = 600) => { text = mask(text); return text.length > n ? text.slice(0, n) + '…' : text; };
const his = e => e.type === 'prompt' && !['limit', 'agent', 'welcome'].includes(e.from);
const shownLabel = e => [e.title, e.path ?? e.url].filter(Boolean).join(' — ');

// Ground-truth events as { who, person, text } (null for tool steps, thinking, housekeeping).
function entryOf(e) {
  if (e.type === 'prompt' && e.from !== 'limit' && e.from !== 'welcome') {
    const text = (e.blocks ?? []).map(b => b.text ?? (b.path ? `[${b.type}: ${b.path}]` : `[${b.type}]`)).join('\n').trim();
    return text ? { who: e.from === 'agent' ? 'agent' : e.from === 'answer' ? 'answer' : 'person', person: his(e), text } : null;
  }
  if (e.type === 'message' && e.role === 'assistant' && e.text?.trim()) return { who: 'agent', person: false, text: e.text };
  if (e.type === 'shown') { const s = shownLabel(e); return s ? { who: 'shown', person: false, text: s } : null; }
  if (e.type === 'question.asked') {
    const text = (e.questions ?? []).map(q => q.question).filter(Boolean).join('; ');
    return text ? { who: 'asked', person: false, text } : null;
  }
  if (e.type === 'answered' && e.answer != null) return { who: 'answer', person: true, text: typeof e.answer === 'string' ? e.answer : JSON.stringify(e.answer) };
  return null;
}

function readEvents(file) {
  try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return null; }
}

function printGroundTruth(events, minT = 0) {
  for (const e of events) {
    if (e.t && e.t < minT) continue;
    const item = entryOf(e);
    if (!item) continue;
    console.log(`${stamp(e.t)}  ${item.who}:`);
    console.log(`  ${mask(item.text).replaceAll('\n', '\n  ')}`);
  }
}

// Mode 1: read one thread's ground truth cleanly.
if (args[0] === '--thread') {
  const ref = args[1]?.replace(/\/$/, '');
  if (!ref) usage();
  const candidates = ref.includes('/') ? [join(root, ref, 'log.jsonl')] : [join(threadsDir, ref, 'log.jsonl'), join(recordDir, ref, 'log.jsonl')];
  const file = candidates.find(f => existsSync(f));
  const events = file && readEvents(file);
  if (!events) { console.error(`no thread ${ref}`); process.exit(1); }
  console.log(`=== ${relative(root, join(file, '..'))} ===`);
  printGroundTruth(events);
  process.exit(0);
}

// Mode 2: read recent ground truth chronologically across all threads.
if (args[0] === '--since') {
  const raw = args[1] ?? '';
  const rel = /^(\d+)([hdw])$/i.exec(raw);
  const cutoff = rel ? Date.now() - Number(rel[1]) * { h: 36e5, d: 864e5, w: 7 * 864e5 }[rel[2].toLowerCase()] : Date.parse(raw);
  if (!Number.isFinite(cutoff)) usage();
  const threads = [];
  for (const dir of [threadsDir, recordDir]) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const events = readEvents(join(dir, name, 'log.jsonl'));
      if (!events) continue;
      const recent = events.filter(e => e.t >= cutoff && entryOf(e));
      if (recent.length) threads.push({ where: relative(root, join(dir, name)), t: recent[0].t, events: recent });
    }
  }
  threads.sort((a, b) => a.t - b.t);
  for (const th of threads) {
    console.log(`=== ${th.where} ===`);
    printGroundTruth(th.events, cutoff);
  }
  process.exit(0);
}

// Mode 3: keyword search across all ground truth (person's words first, newest first).
const escape = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Each word matches at the start of a word: "pear" finds "pears", not "appeared".
const words = args.map(w => new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}`, 'iu'));
// A log without every word anywhere in it (as JSON writes it) is not parsed.
const anywhere = args.map(w => new RegExp(escape(JSON.stringify(w).slice(1, -1)), 'iu'));
const LIMIT = 20;

const hits = [];
for (const dir of [threadsDir, recordDir]) {
  let names = [];
  try { names = readdirSync(dir); } catch { continue; }
  for (const name of names) {
    let raw, events;
    try { raw = readFileSync(join(dir, name, 'log.jsonl'), 'utf8'); } catch { continue; }
    if (!anywhere.every(w => w.test(raw))) continue;
    try { events = raw.split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { continue; }
    const where = relative(root, join(dir, name));
    events.forEach((e, i) => {
      const item = entryOf(e);
      if (!item || !words.every(w => w.test(item.text))) return;
      // A prompt's reply is the last message of its turn (plus any shown artifacts); an agent message's is the next prompt.
      let reply = null;
      const shown = [];
      for (const next of events.slice(i + 1)) {
        if (item.person && next.type === 'shown') shown.push(shownLabel(next));
        if (item.person && next.type === 'message' && next.role === 'assistant') reply = next.text;
        if (item.person && next.type === 'turn.ended' && (reply || shown.length)) break;
        if (item.person && his(next) && (reply || shown.length)) break;
        if (!item.person && his(next)) { reply = entryOf(next)?.text ?? null; break; }
      }
      hits.push({ person: item.person, who: item.who, t: e.t, where, text: item.text, reply, shown });
    });
  }
}
hits.sort((a, b) => (b.person - a.person) || (b.t - a.t));
for (const h of hits.slice(0, LIMIT)) {
  console.log(`${stamp(h.t)}  ${h.where}  ${h.who}:`);
  console.log(`  ${short(h.text).replaceAll('\n', '\n  ')}`);
  for (const s of h.shown) console.log(`  [shown] ${short(s, 200)}`);
  if (h.reply) console.log(`  → ${short(h.reply, 300).replaceAll('\n', '\n    ')}`);
}
if (hits.length > LIMIT) console.log(`(${hits.length - LIMIT} more; add words to narrow)`);
