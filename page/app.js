// imperfect's page: one owner of the connection; the dashboard (Waiting on
// you, Working, Threads) and the thread entered from it, in the main panel; the
// working line, the composer and its mic; the floating panel; settings. The log is the truth: what he sends shows as "sending" until
// it comes back from the log, and what is not known is not drawn.
import { h, ago, clock, span, turnsOf, drawTurn, mine, askCard, shown, blockerCard } from './thread.js';
import { mark, harnessName } from './marks.js';
import { canRecord, startRecording, stopRecording, recording, readying } from './voice.js';

const $ = id => document.getElementById(id);
const store = {
  get: (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
};
const rid = () => Math.random().toString(36).slice(2, 10);
const wide = () => innerWidth >= 900;

// The secret arrives once in the link's fragment, then lives on this device.
if (location.hash.length > 1) { localStorage.secret = location.hash.slice(1); history.replaceState(null, '', location.pathname); }
const secret = localStorage.secret ?? '';
document.cookie = `imperfect=${secret}; SameSite=Strict; path=/`; // <img> and <video> send no header
const auth = { authorization: `Bearer ${secret}` };

const state = { threads: [], voice: null, online: false, view: null, showAway: false, stuck: true, gaps: 0, dashTop: 0 };
const folds = new Set(), keep = new Map(), nodes = new Map(), waitingCards = new Map(), answering = new Map();
const seen = store.get('seen', {});
// What he sent that the log has not yet said; kept across reloads. Its bytes not yet on the PC (a recording, a file)
// wait in this device's IndexedDB until the log confirms the message, so closing the app, a reload or a crash
// mid-upload loses nothing; the next start sends them again.
const kept = (() => {
  let db;
  const open = () => db ??= new Promise((ok, no) => { const r = indexedDB.open('imperfect-kept', 1); r.onupgradeneeded = () => r.result.createObjectStore('blobs'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const tx = async (mode, fn) => { const d = await open(); return new Promise((ok, no) => { const t = d.transaction('blobs', mode), r = fn(t.objectStore('blobs')); t.oncomplete = () => ok(r?.result); t.onerror = () => no(t.error); }); };
  return { put: (k, b) => tx('readwrite', s => s.put(b, k)), get: k => tx('readonly', s => s.get(k)), keys: () => tx('readonly', s => s.getAllKeys()), del: k => tx('readwrite', s => s.delete(k)) };
})();
const keyOf = (o, name) => `${o.ref}|${name}`;
const needsBytes = o => (o.voice && !o.voice.path && !o.heard) || o.files.some(f => !f.path);
const revive = o => ({ ...o, state: o.state === 'sending' ? 'unconfirmed' : o.state === 'hearing' ? 'waiting' : o.state });
const stored = store.get('outbox', []);
let outbox = stored.filter(o => !needsBytes(o)).map(revive), restored = false;
const save = () => {
  store.set('outbox', outbox.map(({ busy, ...o }) => ({ ...o, files: o.files.map(({ blob, url, ...f }) => f), voice: o.voice && { name: o.voice.name, path: o.voice.path } })));
  // Bytes whose message has left the outbox (confirmed, cancelled, discarded) are let go.
  if (restored) kept.keys().then(ks => { const live = new Set(outbox.map(o => o.ref)); for (const k of ks) if (!live.has(String(k).split('|')[0])) kept.del(k); }).catch(() => {});
};
const keepBytes = item => {
  if (item.voice?.blob) kept.put(keyOf(item, item.voice.name), item.voice.blob).catch(() => {});
  for (const f of item.files) if (f.blob) kept.put(keyOf(item, f.name), f.blob).catch(() => {});
};
// What was still on its way when the app last closed: its bytes back from IndexedDB, then sent again.
(async () => {
  await null; // after the rest of this file has run
  for (const o of stored.filter(needsBytes)) {
    try {
      if (o.voice && !o.voice.path && !o.heard && !(o.voice.blob = await kept.get(keyOf(o, o.voice.name)))) continue;
      for (const f of o.files) if (!f.path) { f.blob = await kept.get(keyOf(o, f.name)); if (!f.blob) throw new Error('gone'); f.url = URL.createObjectURL(f.blob); }
      outbox.push(revive(o));
    } catch {}
  }
  restored = true; save(); drawPending(); flush();
})();

// ---- the connection: one owner, probed before it is replaced ----
let ws = null, heard = 0, retry = 0, retryTimer = null, offlineTimer = null;
function connect() {
  clearTimeout(retryTimer);
  const sock = ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`);
  sock.onopen = () => sock.send(JSON.stringify({ op: 'hello', secret, shell: globalThis.imperfectShell?.kind === 'electron' ? 'desk' : globalThis.imperfectShell?.viewEval ? 'phone' : false })); // a shell that can carry the agent's browser, and which kind
  sock.onmessage = m => { if (ws === sock) { heard = Date.now(); receive(JSON.parse(m.data)); } };
  sock.onclose = ev => {
    if (ws !== sock) return;
    ws = null;
    setOnline(false, ev.code === 4001);
    if (ev.code !== 4001) retryTimer = setTimeout(connect, Math.min(4000, 400 * 2 ** retry++));
  };
}
const send = msg => { if (!state.online) return false; try { ws.send(JSON.stringify(msg)); return true; } catch { return false; } };
function probe() {
  if (!ws || ws.readyState > 1) return connect();
  if (!state.online) return;
  const asked = Date.now();
  send({ op: 'threads' });
  setTimeout(() => { if (heard < asked && ws) { const old = ws; ws = null; old.close(); setOnline(false); connect(); } }, 2500);
}
addEventListener('online', probe);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { probe(); markSeen(); } });
setInterval(() => { if (!document.hidden) probe(); }, 25_000);

function setOnline(on, unpaired) {
  state.online = on;
  clearTimeout(offlineTimer);
  const say = text => { $('offline').textContent = text; $('offline').hidden = false; };
  if (on) $('offline').hidden = true;
  else if (unpaired) say('This device is not paired. Open the pairing link from settings on a paired device.');
  else offlineTimer = setTimeout(() => say('Offline. It reconnects by itself; what you send waits here.'), 2000);
  if (state.view) state.view.subscribed = false;
  drawWorking();
  drawPending();
}

function receive(msg) {
  if (msg.op === 'hello') {
    // A different version on reconnect: reload once nothing he is writing or saying would be lost.
    if (state.version && msg.version !== state.version) state.stale = true;
    state.version ??= msg.version;
    retry = 0; state.voice = msg.voice; state.harnesses = msg.harnesses; setOnline(true); send({ op: 'threads' }); resume(); flush();
    if (!state.welcomed) { state.welcomed = true; welcome(); } }
  else if (msg.op === 'threads') gotThreads(msg.threads);
  else if (msg.op === 'created') { creating.get(msg.ref)?.(msg.thread); creating.delete(msg.ref); }
  else if (msg.op === 'read') gotRead(msg);
  else if (msg.op === 'event') gotEvent(msg.thread, msg.event);
  else if (msg.op === 'closed' && state.view?.id === msg.thread) state.view.subscribed = false;
  else if (msg.op === 'browse') browse(msg);
  else if (msg.op === 'error') flash(msg.message);
}

// ---- the dashboard: Waiting on you, Working, Threads ----
function gotThreads(threads) {
  state.threads = threads;
  markSeen();
  drawDash(); drawWorking(); drawBar(); drawUsage();
  if (state.view?.ready) render({});
}
const thread = id => state.threads.find(t => t.id === id);
function markSeen() {
  const t = state.view && thread(state.view.id);
  if (t?.last && !document.hidden && seen[t.id] !== t.last.seq) { seen[t.id] = t.last.seq; store.set('seen', seen); drawDash(); }
}
const doingLine = (d, el) => {
  // The turn has ended but work runs on: name it, the first running agent or job.
  const running = [...(d?.agents ?? []), ...(d?.jobs ?? [])];
  const what = d?.text ?? (running.length ? `${running[0].title || 'background work'}${running.length > 1 ? ` +${running.length - 1} more` : ''}` : 'working');
  el.append(h('span', 'pulse'), h('span', 'what', what));
  if (d?.since) { const t = h('span', 'since'); t.dataset.since = d.since; t.textContent = span(Date.now() - d.since); el.append(t); }
  const n = [d?.agents.length && `${d.agents.length} agent${d.agents.length > 1 ? 's' : ''}`, d?.jobs.length && `${d.jobs.length} job${d.jobs.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
  if (n) el.append(h('span', 'tally', n));
  if (d?.at) { const q = h('span', 'quiet', quiet(d.at)); q.dataset.at = d.at; el.append(q); }
  return el;
};
// One way a row looks: the harness's mark, the title on one line, one quiet line under it, what it needs at its end.
function row(t, line, end) {
  const el = h('div', 'row'), main = h('span', 'row-main'), top = h('span', 'row-top');
  el.tabIndex = 0; el.setAttribute('role', 'link');
  top.append(h('span', 'row-title', t.title || 'New thread'));
  if (!t.busy) top.append(h('span', 'row-time', ago(t.last?.t ?? t.created)));
  main.append(top, line);
  el.append(mark(t.harness), main, end ?? '');
  el.onclick = () => openThread(t.id);
  el.onkeydown = e => { if (e.key === 'Enter') openThread(t.id); };
  return el;
}
// An idle row swiped left to right, past a third of its width, is put away; short of that it springs back.
function swipeAway(el, t) {
  let x0 = null, y0 = 0, dx = 0, sideways = false;
  el.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; sideways = false; el.style.transition = 'none'; }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (x0 == null) return;
    const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
    if (!sideways && Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { x0 = null; return; } // a scroll, not a swipe
    if (mx > 10) sideways = true;
    if (!sideways) return;
    e.preventDefault();
    dx = Math.max(0, mx); el.style.transform = `translateX(${dx}px)`; el.style.opacity = String(1 - Math.min(0.6, dx / el.offsetWidth));
  }, { passive: false });
  el.addEventListener('touchend', () => {
    if (x0 == null) return; x0 = null;
    el.style.transition = 'transform 0.18s ease-out, opacity 0.18s ease-out';
    if (sideways && dx > el.offsetWidth / 3) {
      el.style.transform = 'translateX(100%)'; el.style.opacity = '0';
      setTimeout(() => send({ op: 'set', thread: t.id, archived: true }) || flash('Offline: put it away once it is back.'), 180);
    } else { el.style.transform = ''; el.style.opacity = ''; }
  });
  // A swipe is not a tap.
  el.addEventListener('click', e => { if (sideways) { e.stopImmediatePropagation(); e.preventDefault(); sideways = false; } }, true);
}
function drawDash() {
  const busy = state.threads.filter(t => t.busy && state.online);
  const rest = state.threads.filter(t => !busy.includes(t)).sort((a, b) => (b.last?.t ?? b.created) - (a.last?.t ?? a.created));
  $('busy').hidden = !busy.length;
  $('busy-rows').replaceChildren(...busy.map(t => {
    const stop = h('button', 'icon stop');
    stop.setAttribute('aria-label', 'Stop');
    stop.onclick = e => { e.stopPropagation(); send({ op: 'interrupt', thread: t.id }) || flash('Offline: stop once it is back.'); };
    return row(t, doingLine(t.doing, h('span', 'row-line')), stop);
  }));
  const quietRow = t => {
    const line = h('span', 'row-line');
    if (t.blocked || t.interrupted) line.append(h('span', 'needs', t.blocked?.kind === 'signin' ? 'signed out' : t.blocked ? 'usage limit' : 'interrupted'));
    else line.append(h('span', 'what', t.last?.text.replace(/\s+/g, ' ') ?? ''));
    const needs = t.asked.filter(q => !q.offer).length + (t.blocked || (t.interrupted && !t.busy) ? 1 : 0);
    const el = row(t, line, needs ? h('span', 'asked', String(needs)) : t.last && t.last.seq > (seen[t.id] ?? 0) ? h('span', 'dot') : null);
    if (!t.archived && !t.busy) swipeAway(el, t);
    return el;
  };
  // Only active sessions are on the dashboard (his word): one that needs him, has a reply he has not seen, or was
  // used in the last day. The rest, put away or just old, wait behind one quiet line.
  const active = t => !t.archived && (t.asked.length || t.blocked || t.interrupted
    || (t.last && t.last.seq > (seen[t.id] ?? 0)) || Date.now() - (t.last?.t ?? t.created) < 864e5);
  const shelf = rest.filter(active), away = rest.filter(t => !active(t));
  $('threads').replaceChildren(...shelf.map(quietRow));
  $('away').replaceChildren(...(state.showAway ? away.map(quietRow) : []));
  $('show-away').hidden = !away.length;
  $('show-away').textContent = state.showAway ? 'Hide earlier' : `Earlier · ${away.length}`;
  drawWaiting();
  $('invite').hidden = Boolean(busy.length || shelf.length);
}
$('show-away').onclick = () => { state.showAway = !state.showAway; drawDash(); };

function drawWaiting() {
  // His open questions, and threads stopped until he acts (blocked, interrupted).
  const asked = state.threads.filter(t => !t.archived).flatMap(t => [
    ...(t.blocked || (t.interrupted && !t.busy) ? [{ id: `stop:${t.id}:${t.blocked?.seq ?? 'cut'}`, stop: t.blocked?.kind ?? 'interrupted', seq: t.blocked?.seq }] : []),
    ...t.asked].map(q => ({ ...q, thread: t.id, title: t.title, harness: t.harness })));
  // What an agent offered to improve waits apart, under Offered; it does not count as waiting on him.
  const offers = asked.filter(q => q.offer), waiting = asked.filter(q => !q.offer);
  $('waiting').hidden = !waiting.length;
  $('offered').hidden = !offers.length;
  // The count of what waits on him rides on a thread's back button, the way to the dashboard.
  for (const b of ['waiting-count', 'badge']) $(b).textContent = waiting.length;
  $('badge').hidden = !waiting.length;
  for (const id of waitingCards.keys()) if (!asked.some(q => q.id === id)) waitingCards.delete(id);
  const cardOf = q => {
    if (!waitingCards.has(q.id)) {
      const card = q.stop ? blockerCard(q.stop, q.harness, () => carry(q.thread)) : askCard(q, respond), from = h('button', 'from');
      card.update ??= () => {};
      from.append(mark(q.harness), h('span', null, q.title || 'New thread'));
      from.onclick = () => openThread(q.thread, q.seq);
      // Discarded without an answer (his word, 6 Dec).
      const discard = h('button', 'icon close discard');
      discard.setAttribute('aria-label', 'Discard');
      discard.onclick = () => { if (send({ op: 'dismiss', thread: q.thread, id: q.stop ? 'stop' : q.id })) card.remove(); };
      card.prepend(from, discard);
      waitingCards.set(q.id, card);
    }
    const card = waitingCards.get(q.id);
    if (!answering.has(q.id)) card.update({ open: true });
    return card;
  };
  $('waiting-cards').replaceChildren(...waiting.map(cardOf));
  $('offered-cards').replaceChildren(...offers.map(cardOf));
}

// An answer from a card, in the thread or on the dashboard; null with 'voice' records one.
function respond(threadId, id, answer, card, how) {
  if (how === 'voice') return listen(async file => {
    card.update({ sending: true });
    try { respond(threadId, id, await hear(file), card); } catch (e) { card.update({ open: true, error: e.message }); }
  }, card.querySelector('.mic-icon'));
  if (!send({ op: 'respond', thread: threadId, id, answer })) return card.update({ open: true, error: 'Offline: answer again once it is back.' });
  answering.set(id, card);
  card.update({ sending: true });
  setTimeout(() => { if (answering.get(id) === card && thread(threadId)?.asked.some(q => q.id === id)) { answering.delete(id); card.update({ open: true, error: 'Not confirmed: answer again.' }); } }, 15_000);
}

// Carry on: the prompt "continue", sent as anything he sends is.
function carry(threadId) {
  queue({ ref: rid(), thread: threadId, harness: null, text: 'continue', from: 'carry', files: [], state: 'waiting', at: Date.now() });
}

// ---- entering and leaving a thread: a history entry each, so back returns to the dashboard ----
const home = () => $('app').classList.contains('home');
function enter(entry, pop) {
  if (home()) state.dashTop = $('dash').scrollTop;
  if (!pop) history.state?.fresh ? history.replaceState(entry, '') : history.pushState(entry, '');
  saveDraft();
  $('app').classList.remove('home');
  nodes.clear(); keep.clear(); folds.clear();
  $('turns').replaceChildren(); $('cut').replaceChildren();
}
function openThread(id, seq, pop) {
  if (state.view?.id === id && !home()) return seq && reveal(seq);
  enter({ thread: id }, pop);
  state.view = { id, events: [], first: 1, last: 0, done: false, ready: false, subscribed: false, reveal: seq };
  send({ op: 'read', thread: id });
  loadDraft(); drawBar(); drawWorking(); drawPending(); markSeen();
}
// A new thread: its composer, ready; it is made when the first words are sent (in the folder New thread always used).
function openFresh(harness) {
  store.set('harness', harness);
  enter({ fresh: true });
  state.view = { fresh: harness };
  $('older').hidden = true;
  loadDraft(); drawBar(); drawWorking(); drawPending();
  // Only where there is no on-screen keyboard: on the phone only his tap opens it.
  if (matchMedia('(pointer: fine)').matches) $('text').focus();
}
function goHome(pop) {
  if (!pop && (history.state?.thread || history.state?.fresh)) return history.back();
  saveDraft();
  state.view = null;
  $('app').classList.add('home');
  $('dash').scrollTop = state.dashTop;
  drawBar(); drawWorking(); drawDash();
}
addEventListener('popstate', e => {
  const s = e.state ?? {};
  if (web.mini?.pop) { web.mini.pop = false; return; }
  if (!s.panel && !wide() && !$('panel').hidden) closePanel(true);
  if (s.thread) openThread(s.thread, null, true); else if (!s.fresh || !state.view?.fresh) goHome(true);
});
$('back').onclick = () => goHome();
// The plus: straight into a new thread, or first a small menu when more than one harness is here.
$('new').onclick = () => {
  const last = store.get('harness', 'claude'), list = [...(state.harnesses?.length ? state.harnesses : ['claude', 'codex'])].sort((a, b) => (b === last) - (a === last));
  if (list.length === 1) return openFresh(list[0]);
  $('menu').replaceChildren(...list.map(id => { const b = h('button'); b.append(mark(id), h('span', null, harnessName(id))); b.onclick = () => { closeMenu(); openFresh(id); }; return b; }));
  const at = $('new').getBoundingClientRect(), box = $('menu').offsetParent?.getBoundingClientRect() ?? { top: 0, left: 0 };
  $('menu').className = ''; $('menu').style.top = `${at.bottom - box.top + 8}px`; $('menu').style.left = 'auto'; $('menu').style.right = `${box.right - at.right}px`;   // it opens under the plus, at the top right
  $('menu').hidden = false; scrim();
};
const closeMenu = () => { $('menu').hidden = true; scrim(); };
const subscribe = () => { const v = state.view; if (v?.ready && send({ op: 'sub', thread: v.id, after: v.last })) v.subscribed = true; };
function resume() {
  const v = state.view;
  if (v?.ready) subscribe(); else if (v?.id) send({ op: 'read', thread: v.id });
}

function gotRead(msg) {
  for (const e of msg.events) if (e.type === 'prompt' && e.ref) confirm(e.ref);
  const v = state.view;
  if (!v || v.id !== msg.thread) return;
  if (!v.ready) {
    Object.assign(v, { events: msg.events, first: msg.from, last: msg.to, done: msg.from <= 1, ready: true });
    subscribe();
    render({ bottom: true });
    if (v.reveal) reveal(v.reveal);
  } else if (msg.to === v.first - 1 && v.loading) {
    Object.assign(v, { events: msg.events.concat(v.events), first: msg.from, done: msg.from <= 1, loading: false });
    render({ held: true });
  }
}
function gotEvent(id, e) {
  if (e.type === 'prompt' && e.ref) confirm(e.ref);
  const v = state.view;
  if (!v || v.id !== id || !v.ready || e.seq <= v.last) return;
  if (e.seq !== v.last + 1) state.gaps++;
  v.events.push(e);
  v.last = e.seq;
  render({});
}

$('log').addEventListener('scroll', () => {
  const log = $('log'), v = state.view;
  state.stuck = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  if (v?.ready && !v.done && !v.loading && log.scrollTop < 800) {
    v.loading = true;
    send({ op: 'read', thread: v.id, from: Math.max(1, v.first - 200), to: v.first - 1 }) || (v.loading = false);
  }
}, { passive: true });
const settle = () => { if (state.stuck) $('log').scrollTop = $('log').scrollHeight; };
function reveal(seq) {
  const el = [...keep.entries()].find(([k]) => k === `${state.view.id}:${seq}`)?.[1];
  el?.scrollIntoView({ block: 'center' });
}

// Turns are drawn again only when their events change; the rest stay as they
// are, so nothing above moves and a playing film plays on.
function render({ bottom, held }) {
  const log = $('log'), v = state.view, t = thread(v.id);
  const stuck = bottom || state.stuck, fromEnd = log.scrollHeight - log.scrollTop, top = log.scrollTop;
  const answered = new Map(v.events.filter(e => e.type === 'answered').map(e => [e.id, e.cancelled ? null : e.answer]));
  const waiting = new Set((t?.asked ?? []).map(q => q.id));
  // A blocker, or the cut a restart left, is a card in place with Carry on.
  const blocked = t?.blocked ?? (t?.interrupted && !t.busy ? { kind: 'interrupted', seq: v.events.findLast(e => e.type === 'turn.ended' && e.reason === 'interrupted')?.seq } : null);
  const ctx = { thread: v.id, harness: t?.harness, blocked, carry: () => carry(v.id), folds, keep, answered, waiting, respond, openPage: openItem, settle,
    lightbox: (src, name) => openItem({ kind: 'image', src, title: name }) };
  const sig = [...waiting].join() + [...answering.keys()].join() + JSON.stringify(blocked);
  let prev = null;
  const live = new Set();
  for (const turn of turnsOf(v.events)) {
    let node = nodes.get(turn.key);
    const mine = `${turn.events.length}|${sig}`;
    if (!node || node.sig !== mine) {
      const fresh = drawTurn(turn, ctx);
      fresh.sig = mine;
      if (node) node.replaceWith(fresh);
      nodes.set(turn.key, node = fresh);
    }
    if ((prev ? prev.nextSibling : $('turns').firstChild) !== node) prev ? prev.after(node) : $('turns').prepend(node);
    prev = node;
    live.add(turn.key);
  }
  for (const [key, node] of nodes) if (!live.has(key)) { node.remove(); nodes.delete(key); }
  for (const [id, card] of answering) if (answered.has(id) || !waiting.has(id)) answering.delete(id), card.update({ answer: answered.get(id) ?? undefined, open: waiting.has(id) });
  // Cut off and not yet started again: its log does not say so yet, so the card goes at the end.
  $('cut').replaceChildren(...(blocked && blocked.seq == null ? [blockerCard('interrupted', t.harness, ctx.carry)] : []));
  $('older').hidden = v.done;
  log.scrollTop = stuck ? log.scrollHeight : held ? log.scrollHeight - fromEnd : top;
  state.stuck = stuck;
}

// ---- the bar and the working line ----
function drawBar() {
  const v = state.view, t = v?.id && thread(v.id);
  $('title').textContent = v?.fresh ? 'New thread' : t?.title || 'New thread';
  // The model in use: the one picked for this thread, else what the harness said at its start.
  $('model').textContent = t?.model ?? t?.using ?? '';
  $('model').hidden = !(t?.model ?? t?.using);
  $('bar-mark').replaceChildren(...(v?.fresh || t ? [mark(v.fresh ?? t.harness)] : []));
  $('text').placeholder = `Message ${harnessName(v?.fresh ?? t?.harness ?? 'claude')}`;
}
// One quiet line at the end of the chat while anything runs: the agent, its sub-agents or its background jobs.
// Only that it is going, never the harness's own task title (that one goes stale).
function drawWorking() {
  const t = state.view?.id && thread(state.view.id), d = t?.doing;
  $('working').hidden = !(t?.busy && state.online);
  if ($('working').hidden) return;
  const n = (d?.agents.length ?? 0) + (d?.jobs.length ?? 0);
  const words = n ? `${n} ${n > 1 ? 'agents' : 'agent'} running` : 'Working';
  const line = h('span', 'line'); line.append(h('span', 'pulse'), h('span', 'what', words));
  $('working-what').replaceChildren(line);
  settle();
}
$('working-what').onclick = () => {
  const t = thread(state.view?.id), d = t?.doing;
  if (!d) return;
  const list = (name, items) => items.length ? [h('h3', null, name), ...items.map(a => { const r = h('p', 'running'); r.append(h('span', null, a.title || 'untitled'), h('span', 'since', span(Date.now() - a.since))); r.lastChild.dataset.since = a.since; return r; })] : [];
  sheet('Working', [doingLine(d, h('p', 'line')), ...list('Agents', d.agents), ...list('Background jobs', d.jobs),
    ...(d.agents.length || d.jobs.length ? [] : [h('p', 'hint', 'No agents or background jobs are running.')])]);
};
$('stop').onclick = () => { if (state.view?.id) send({ op: 'interrupt', thread: state.view.id }) || flash('Offline: stop once it is back.'); };
let touched = 0; for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => { touched = Date.now(); }, true);
setInterval(() => {
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = span(Date.now() - el.dataset.since);
  for (const el of document.querySelectorAll('[data-at]')) el.textContent = quiet(el.dataset.at);
  // Never while something of his is still on its way: a reload drops bytes not yet uploaded (a recording just sent).
  // With the browser or an app open, only once he has left the window alone a minute (a sign-in half done there would
  // be lost), and the browser comes back where it was (his word, 4 Dec: windows take a new version by themselves).
  if (state.stale && !$('text').value && !attachments.length && !recording() && !readying() && !outbox.length && ($('panel').hidden || Date.now() - touched > 60_000)) {
    if (!$('panel').hidden && $('browser').classList.contains('in') && web.url) store.set('reopen', web.url);
    location.reload();
  }
}, 1000);
// The truth about silence: nothing logged for two minutes or more.
const quiet = at => Date.now() - at >= 120_000 ? `quiet for ${Math.floor((Date.now() - at) / 60_000)} min` : '';

// ---- sending: the outbox, sent once, shown as sending until the log says it ----
const creating = new Map();
const create = (harness, ref, pick) => new Promise((ok, fail) => {
  creating.set(ref, ok);
  if (!send({ op: 'new', harness, ref, ...pick })) { creating.delete(ref); fail(new Error('offline')); }
  setTimeout(() => { if (creating.delete(ref)) fail(new Error('offline')); }, 10_000);
});
async function put(threadId, blob, name) {
  const r = await fetch(`/upload?thread=${threadId}&name=${encodeURIComponent(name)}`, { method: 'PUT', body: blob, headers: auth });
  if (!r.ok) throw new Error(`The upload of ${name} failed.`);
  return (await r.json()).path;
}
async function hear(file) {
  const r = await fetch('/transcribe', { method: 'POST', body: file, headers: auth });
  if (r.status === 501) throw new Error('Voice is not installed on this computer.');
  const words = r.ok ? (await r.json()).text?.trim() : null;
  if (!words) throw new Error('No words were heard in the recording.');
  return words;
}
function queue(item) {
  outbox.push(item);
  keepBytes(item);
  save();
  state.stuck = true;
  drawPending();
  deliver(item);
}
const flush = () => { for (const item of outbox) if (item.state === 'waiting') deliver(item); };
async function deliver(item) {
  if (item.busy || !state.online) return;
  item.busy = true;
  try {
    if (!item.thread) {
      item.thread = await create(item.harness, item.ref, item.pick);
      if (state.view?.fresh && state.view.ref === item.ref) openThread(item.thread);
    }
    for (const f of item.files) f.path ??= await put(item.thread, f.blob, f.name);
    if (item.voice && !item.heard) {
      item.state = 'hearing';
      drawPending();
      item.voice.path ??= await put(item.thread, item.voice.blob, item.voice.name);
      item.text = [item.text, await hear(item.voice.blob)].filter(Boolean).join('\n\n');
      item.heard = true;
    }
    if (state.view?.id === item.thread && !state.view.subscribed) subscribe();
    const sent = send({ op: 'prompt', thread: item.thread, blocks: [{ type: 'text', text: item.text }], files: item.files.map(f => f.path),
      from: item.from ?? 'page', ref: item.ref, ...(item.voice ? { voice: item.voice.path } : {}) });
    if (!sent) throw new Error('offline');
    item.state = 'sending';
    // Its own event normally says it arrived; if not, the log is asked.
    setTimeout(() => outbox.includes(item) && send({ op: 'read', thread: item.thread }), 3000);
    setTimeout(() => { if (outbox.includes(item) && item.state === 'sending') { item.state = 'unconfirmed'; save(); drawPending(); } }, 20_000);
  } catch (e) {
    const offline = !state.online || e.message === 'offline' || e instanceof TypeError;
    Object.assign(item, offline ? { state: 'waiting' } : { state: 'failed', error: e.message });
  } finally { item.busy = false; save(); drawPending(); }
}
function confirm(ref) {
  const item = outbox.find(o => o.ref === ref);
  if (!item) return;
  outbox = outbox.filter(o => o !== item);
  save();
  drawPending();
}
function drawPending() {
  const v = state.view;
  const mineHere = outbox.filter(o => v && (o.thread ? o.thread === v.id : v.fresh && o.ref === v.ref));
  $('pending').replaceChildren(...mineHere.map(o => {
    const note = h('div', 'note'), act = (label, fn) => { const b = h('button', 'act', label); b.onclick = fn; note.append(b); };
    const status = { waiting: state.online ? 'Sending…' : 'Waiting for the connection', hearing: 'Hearing the recording…', sending: 'Sending…',
      unconfirmed: 'Not confirmed by the thread', failed: o.error }[o.state];
    note.append(h('span', null, status));
    if (['waiting', 'unconfirmed', 'failed'].includes(o.state)) {
      if (o.state !== 'waiting') act(o.state === 'failed' ? 'Retry' : 'Send again', () => { o.state = 'waiting'; save(); drawPending(); deliver(o); });
      act(o.state === 'failed' && o.voice ? 'Discard' : 'Cancel', () => { outbox = outbox.filter(x => x !== o); save(); drawPending(); });
    }
    const files = o.files.map(f => ({ name: f.name, image: f.image, src: f.url ?? (f.path ? `/file?thread=${o.thread}&upload=${encodeURIComponent(f.path.split('/').pop())}` : '') }));
    const el = mine(o.text || (o.voice ? 'Voice message' : ''), files, { lightbox: () => {} }, note);
    el.classList.add('pending', o.state);
    return el;
  }));
  if (state.stuck) $('log').scrollTop = $('log').scrollHeight;
}

// ---- the composer: words, attachments, the mic ----
let attachments = [];
const draftKey = () => `draft:${state.view?.id ?? 'fresh'}`;
const saveDraft = () => { if (state.view) localStorage.setItem(draftKey(), $('text').value); };
const loadDraft = () => { $('text').value = localStorage.getItem(draftKey()) ?? ''; fit(); };
function fit() {
  const t = $('text');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, innerHeight * 0.4)}px`;
  $('send').hidden = !t.value.trim() && !attachments.length;
  $('mic').hidden = !canRecord || !$('send').hidden; // typing: the send button takes the voice button's place (his word, 5 Dec)
}
$('text').addEventListener('input', () => { fit(); saveDraft(); });
// The input bar floats over the thread: the thread keeps the island's height free at its end, and stays at its end
// when the island grows (a longer message, the working line, attachments).
new ResizeObserver(() => { document.documentElement.style.setProperty('--foot-h', `${$('foot').offsetHeight}px`); settle(); }).observe($('foot'));
// Enter sends, on every device (his word, 5 Dec); Shift+Enter is a new line on a keyboard. A phone keyboard's Enter may
// arrive only as an input event, so that is caught too.
let newLine = false;
$('text').addEventListener('keydown', e => {
  newLine = e.key === 'Enter' && e.shiftKey;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
});
$('text').addEventListener('beforeinput', e => {
  if (['insertLineBreak', 'insertParagraph'].includes(e.inputType) && !newLine) { e.preventDefault(); submit(); }
  newLine = false;
});
$('text').addEventListener('paste', e => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); attach(files); } });
$('attach').onclick = () => $('files').click();
$('files').onchange = () => { attach([...$('files').files]); $('files').value = ''; };
function attach(files) {
  for (const f of files) attachments.push({ name: f.name || 'pasted.png', blob: f, image: f.type.startsWith('image/'), url: f.type.startsWith('image/') ? URL.createObjectURL(f) : null });
  drawTray();
}
function drawTray() {
  $('tray').hidden = !attachments.length;
  $('tray').replaceChildren(...attachments.map(a => {
    const el = h('span', 'tray-item');
    el.append(a.image ? Object.assign(h('img'), { src: a.url, alt: a.name }) : h('span', 'chip', a.name));
    const x = h('button', 'icon close');
    x.setAttribute('aria-label', `Remove ${a.name}`);
    x.onclick = () => { attachments = attachments.filter(b => b !== a); drawTray(); };
    el.append(x);
    return el;
  }));
  fit();
}
function take(view) {
  const item = { ref: rid(), thread: view.fresh ? null : view.id, harness: view.fresh ?? null, pick: view.fresh ? view.pick : undefined, text: '', files: [], state: 'waiting', at: Date.now() };
  if (state.view === view) {
    item.text = $('text').value.trim();
    item.files = attachments;
    attachments = [];
    $('text').value = '';
    saveDraft(); drawTray();
  }
  if (view.fresh) view.ref = item.ref;
  return item;
}
function submit() {
  if (!state.view || (!$('text').value.trim() && !attachments.length)) return;
  queue(take(state.view));
}
$('composer').onsubmit = e => { e.preventDefault(); submit(); };

// The mic: where the words go is bound now, before the permission prompt. While the
// microphone is readied the pressed button turns; pressed again, it lets go.
function listen(deliver, button) {
  if (readying()) return stopRecording(true);
  startRecording(deliver, button).catch(e => flash(e.message));
}
$('mic').onclick = () => {
  const view = state.view;
  if (!view) return;
  listen(file => { const item = take(view); item.voice = { name: file.name, blob: file }; queue(item); }, $('mic'));
};
fit();
$('rec-cancel').onclick = () => stopRecording(true);
$('rec-send').onclick = () => stopRecording(false);

let flashTimer = null;
function flash(text) {
  $('flash').textContent = text;
  $('flash').hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { $('flash').hidden = true; }, 6000);
}

// ---- the floating panel: the window's, not a thread's; anything fills it ----
async function shownAt(threadId, e) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${threadId}/${e.seq}`)));
  const mac = [...sig].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  return `/shown/${threadId}/${e.seq}.${mac}/${encodeURIComponent(e.path.split('/').pop())}`;
}
// A page in a frame: its scripts run; only a site of another origin keeps its own origin (no reach into this page).
function frame(src) {
  const f = h('iframe');
  f.sandbox = `allow-scripts allow-forms allow-popups allow-modals allow-downloads${new URL(src, location.href).origin !== location.origin ? ' allow-same-origin' : ''}`;
  f.src = src;
  return f;
}
function fill(body, { name = '', tab, down, browser = false }) {
  $('app').classList.remove('app-full');
  $('settings').classList.toggle('on', body?.classList.contains('settings') ?? false);
  $('panel-nav').hidden = $('web-go').hidden = !browser;
  $('panel-name').hidden = browser;
  $('panel-name').textContent = name;
  $('panel-tab').hidden = !tab;
  $('panel-tab').href = tab ?? '';
  $('panel-down').hidden = !down;
  $('panel-down').href = down ?? '';
  $('panel-down').download = name;
  $('browser').classList.toggle('in', browser);
  $('panel-body').replaceChildren(...(body ? [body] : []));
  // On the phone it covers the dashboard or thread: back closes it.
  if ($('panel').hidden && !wide()) history.pushState({ ...history.state, panel: true }, '');
  $('panel').hidden = false;
  $('panel-full').hidden = !(wide() && shell?.kind !== 'android');
  $('panel-mini').hidden = !(shell && body?.matches('webview, .native'));
  unmini();
  $('app').classList.add('with-panel');
  place();
}
async function openItem(e) {
  const threadId = state.view?.id, name = e.title || (e.path ?? e.url ?? '').split('/').pop();
  const file = e.src ?? `/file?thread=${threadId}&seq=${e.seq}`;
  // A real address takes the shell's web view; what an agent made keeps its sandboxed frame in every shell.
  if (e.kind === 'page' && e.url && shell) return openBrowser(e.url);
  if (e.kind === 'page') { const src = e.url ?? await shownAt(threadId, e); return fill(frame(src), { name, tab: src, down: !e.url && file }); }
  let body;
  if (e.kind === 'file') body = shown(e, { thread: threadId, settle, openPage: () => {}, lightbox: () => {} });
  else {
    body = h({ image: 'img', video: 'video', audio: 'audio' }[e.kind]);
    body.src = file;
    if (e.kind !== 'image') { body.controls = true; body.playsInline = true; }
  }
  fill(body, { name, tab: file, down: file });
}
function closePanel(popped) {
  if (!popped && history.state?.panel) return history.back();
  unmini();
  $('panel').hidden = true;
  $('settings').classList.remove('on');
  $('app').classList.remove('app-full');
  $('panel-body').replaceChildren();
  $('browser').classList.remove('in');
  $('app').classList.remove('with-panel');
  place();
}
$('panel-close').onclick = () => closePanel();
// On the desk the panel floats beside the chat; this fills the window with it and back (his word, 4 Dec).
$('panel-full').onclick = () => { $('app').classList.toggle('app-full'); place(); };
$('panel').addEventListener('animationend', place); // placed again once its entrance has settled
// Minimized (his word, 8 Dec): the panel's web view shrinks to a small window over the screen, like a phone's
// picture-in-picture; the page in it keeps running and the agent's browser still works it. While it is small the
// thread and the dashboard are his as if no panel were open; a tap on it brings it back as it was. The web view keeps
// the size it had and is only drawn smaller (9 Dec): laid out small, a shop said "Please rotate your device".
function minimize() {
  const app = $('app'), { width: w, height: h } = $('panel-body').getBoundingClientRect();
  const k = Math.min(Math.min(innerWidth * 0.42, 360) / w, innerHeight * 0.4 / h);
  web.mini = { full: app.classList.contains('app-full'), w, h };
  for (const [name, v] of [['w', `${w}px`], ['h', `${h}px`], ['k', k]]) $('panel').style.setProperty(`--mini-${name}`, v);
  app.classList.remove('with-panel', 'app-full');
  app.classList.add('mini');
  $('panel-grip').hidden = false;
  if (history.state?.panel) { web.mini.pop = true; history.back(); } // back now leaves the thread, not the small window
  place();
}
function unmini() {
  if (!web.mini) return;
  const { full } = web.mini;
  web.mini = null;
  $('app').classList.remove('mini');
  $('app').classList.toggle('app-full', full);
  $('panel').style.left = $('panel').style.top = $('panel').style.right = $('panel').style.bottom = '';
  $('panel-grip').hidden = true;
}
function restore() {
  if (!web.mini) return;
  unmini();
  $('app').classList.add('with-panel');
  if (!wide()) history.pushState({ ...history.state, panel: true }, '');
  place();
}
const moveMini = (x, y) => { const p = $('panel'); p.style.right = p.style.bottom = 'auto'; p.style.left = `${Math.max(0, Math.min(innerWidth - p.offsetWidth, x))}px`; p.style.top = `${Math.max(0, Math.min(innerHeight - p.offsetHeight, y))}px`; place(); };
$('panel-mini').onclick = minimize;
// The desk: the grip over the small window drags it; a press that does not move brings it back.
$('panel-grip').onpointerdown = e => {
  const g = $('panel-grip'), r = $('panel').getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
  let moved = false;
  g.setPointerCapture(e.pointerId);
  g.onpointermove = m => { if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 4) moved = true; if (moved) moveMini(m.clientX - dx, m.clientY - dy); };
  g.onpointerup = () => { g.onpointermove = g.onpointerup = null; if (!moved) restore(); };
};
// The phone: its shell drags its own view and says where it was left, or that it was tapped.
globalThis.imperfectViewMini = at => at ? moveMini(at.x, at.y) : restore();

// The browser: an address line, back, forward, reload. Its page comes from webView() alone: a frame here,
// Electron's <webview> in the desk shell, a placeholder the phone shell lays its own web view over.
const shell = globalThis.imperfectShell, web = { el: null, list: [], at: -1 };
function webView(src) {
  if (shell?.kind === 'electron') {
    const v = document.createElement('webview');
    v.setAttribute('partition', 'persist:imperfect');
    v.setAttribute('allowpopups', '');
    const said = () => v.ready && globalThis.imperfectView({ url: v.getURL(), title: v.getTitle(), canBack: v.canGoBack(), canForward: v.canGoForward(), loading: v.isLoading() });
    for (const e of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) v.addEventListener(e, said);
    v.src = src || 'about:blank';
    // Its methods throw until the guest's first dom-ready: an address typed before it waits for it.
    const load = u => v.loadURL(u).catch(() => {});
    v.addEventListener('dom-ready', () => { v.ready = true; if (v.pending) load(v.pending); }, { once: true });
    v.nav = { back: () => v.goBack(), forward: () => v.goForward(), reload: () => v.reload(), load: u => v.ready ? load(u) : (v.pending = u) };
    return v;
  }
  if (shell?.kind === 'android') {
    const p = h('div', 'native');
    p.url = src; p.load = Boolean(src);   // load: the view is to load p.url at its next placing; a move alone never reloads
    new ResizeObserver(() => place()).observe(p);
    p.nav = { back: () => shell.viewDo('back'), forward: () => shell.viewDo('forward'), reload: () => shell.viewDo('reload'), load: u => { p.url = u; p.load = true; place(); } };
    return p;
  }
  return src ? frame(src) : h('div');
}
// Android: where the native view goes, or null while the panel is closed or the page draws over it.
let placed = null;
function place() {
  if (shell?.kind !== 'android') return;
  // there: the panel shows the browser. open: and nothing of the page is drawn over it (a sheet or a menu only hides it).
  const p = web.el, there = Boolean(p?.isConnected && !$('panel').hidden), open = there && $('sheet').hidden && $('menu').hidden;
  const r = open ? $('panel-body').getBoundingClientRect() : null, rect = r && { x: r.left, y: r.top, w: r.width, h: r.height };
  // The address goes with a placing only when a load is wanted. Sent with every move, it took him back to the page
  // he started from the moment the keyboard opened and the rectangle changed (3 Dec).
  const url = open && p.load ? p.url : undefined;
  const radius = document.documentElement.dataset.corners === 'square' || $('app').classList.contains('app-full') ? 0 : 14, said = JSON.stringify({ url, rect, there, radius, mini: Boolean(web.mini) });
  if (said === placed) return;
  placed = said;
  if (!there) { shell.viewDo('close'); if (p?.url) p.load = true; }   // closed for real: it comes back where it was
  if (url) p.load = false;
  // Minimized, the view keeps its full size (full) and is drawn at the small rectangle's scale.
  shell.view(JSON.stringify({ ...(url ? { url } : {}), rect, radius, mini: Boolean(web.mini), ...(web.mini && { full: { w: web.mini.w, h: web.mini.h } }) }));
}
// What the shell's web view says: the address line and the three icons follow it.
globalThis.imperfectView = ({ url, title, canBack, canForward, loading }) => {
  Object.assign(web, { url, title, loading: Boolean(loading) });
  // (The browser fills the window on the phone; on the desk it floats beside the chat, his word 4 Dec.)
  // Only the browser's own page is remembered as the browser's last; an app's address stays the app's (4 Dec).
  if (url && url !== 'about:blank' && !web.el?.key) store.set('browser', url);
  if (url && url !== 'about:blank') { if (web.el && 'load' in web.el) web.el.url = url; $('panel-tab').href = url; $('panel-tab').hidden = Boolean(shell); if (document.activeElement !== $('web-url')) $('web-url').value = url; }
  $('web-back').disabled = !canBack; $('web-fwd').disabled = !canForward;
  $('web-reload').classList.toggle('loading', Boolean(loading));
};
function address(words) {
  const w = words.trim();
  if (/^[a-z][\w+.-]*:\/\//i.test(w)) return w;
  if (/^(localhost|127\.|10\.|192\.168\.|\[?::1)/.test(w)) return `http://${w}`;
  if (/^[^\s/]+\.[^\s/]{2,}(\/\S*)?$/.test(w)) return `https://${w}`;
  return `https://www.google.com/search?q=${encodeURIComponent(w)}`;
}
// A frame keeps its own list of addresses (a frame of another site cannot be asked for its history).
function go(src, step) {
  if (web.el?.nav) return step == null ? web.el.nav.load(src) : web.el.nav[['back', 'reload', 'forward'][step + 1]]();
  if (step == null) { web.list.splice(web.at + 1, Infinity, src); web.at = web.list.length - 1; }
  store.set('browser', src);
  $('web-url').value = src;
  $('panel-tab').hidden = Boolean(shell);
  $('panel-tab').href = src;
  const view = webView(src);
  web.el?.replaceWith(view);
  web.el = view;
}
function openBrowser(src) {
  if (!src && !$('panel').hidden && $('browser').classList.contains('in')) return closePanel();
  const last = store.get('browser', null);
  if (web.at < 0 && last) { web.list = [last]; web.at = 0; }
  if (!$('browser').classList.contains('in')) { web.el = webView(shell ? last : web.list[web.at]); fill(web.el, { browser: true, tab: last }); if (shell?.kind === 'android') { $('app').classList.add('app-full'); place(); } }
  if (src) go(src);
  $('web-url').value = src ?? web.list[web.at] ?? last ?? '';
  if (!last && !src) $('web-url').focus();
}
$('browser').onclick = $('dash-browser').onclick = () => openBrowser();
$('web-go').onsubmit = e => { e.preventDefault(); if ($('web-url').value.trim()) go(address($('web-url').value)); $('web-url').blur(); };
$('web-back').onclick = () => web.el?.nav ? go(null, -1) : web.at > 0 && go(web.list[--web.at], -1);
$('web-fwd').onclick = () => web.el?.nav ? go(null, 1) : web.at < web.list.length - 1 && go(web.list[++web.at], 1);
// Pressed, it turns at once and for at least a beat, so even a quick reload shows (his word, 4 Dec); then as long as the page loads.
$('web-reload').onclick = () => {
  const b = $('web-reload');
  b.classList.add('turning'); clearTimeout(b.done); b.done = setTimeout(() => b.classList.remove('turning'), 600);
  web.el?.nav ? go(null, 0) : web.list[web.at] && go(web.list[web.at], 0);
};

// ---- the agent's browser (piece.md): an agent's request, carried out in this window's web view while he watches ----
// The server hands a request to the kind of window the agent named, else to the shell window he pressed or typed in last.
let usedAt = 0; for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => { if (shell && Date.now() - usedAt > 3000 && send({ op: 'used' })) usedAt = Date.now(); }, true);
const pause = ms => new Promise(r => setTimeout(r, ms));
// The one script put into the web view: it reads the page and presses and types. Synchronous: Android's
// evaluateJavascript cannot wait for a promise. What it numbered is remembered on the page's own window.
function hand(a) {
  const refs = window.__imperfectRefs ?? [], line = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const now = () => `Now at ${document.title ? `"${line(document.title)}" ` : ''}${location.href}.`;
  if (a.action === 'look') {
    const PRESS = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[role=searchbox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]';
    const out = [], list = [];
    const walk = n => {
      if (n.nodeType === 3) { const t = line(n.textContent); if (t) out.push(t); return; }
      if (n.nodeType !== 1 || /^(script|style|noscript|template|head|svg)$/i.test(n.tagName)) return;
      const css = getComputedStyle(n);
      if (css.display === 'none' || n.hidden || n.getAttribute('aria-hidden') === 'true') return;
      const block = !/^inline/.test(css.display);
      if (block) out.push('\n');
      if (/^H[1-6]$/.test(n.tagName)) out.push('#'.repeat(n.tagName[1])); // headings marked, as in markdown
      const r = n.getBoundingClientRect();
      if (n.matches(PRESS) && !n.disabled && css.visibility !== 'hidden' && r.width && r.height) {
        list.push(n);
        const field = /^(input|select|textarea)$/i.test(n.tagName) || n.isContentEditable;
        const kind = n.getAttribute('role') || (n.tagName === 'INPUT' ? `${n.type} field` : n.tagName === 'A' ? 'link' : n.tagName.toLowerCase());
        const name = line(n.getAttribute('aria-label') || (field ? n.labels?.[0]?.innerText || n.placeholder || n.name : n.innerText) || n.title || n.querySelector('img')?.alt || n.querySelector('[aria-label]')?.getAttribute('aria-label') || n.querySelector('svg title')?.textContent || n.value || (n.tagName === 'A' ? n.getAttribute('href') : ''));
        const value = field && n.type !== 'password' ? line(n.tagName === 'SELECT' ? n.selectedOptions[0]?.text : n.value ?? n.innerText) : '';
        out.push(`[${list.length}] ${kind} "${name.slice(0, 120)}"${value ? ` = "${value.slice(0, 200)}"` : ''}${n.checked ? ' (checked)' : ''}`);
        if (field || n.tagName !== 'DIV' || !n.querySelector(PRESS)) return; // its text is its name
      }
      for (const c of n.shadowRoot ? n.shadowRoot.childNodes : []) walk(c);
      for (const c of n.childNodes) walk(c);
      if (block) out.push('\n');
    };
    walk(document.body ?? document.documentElement);
    window.__imperfectRefs = list;
    const text = out.join(' ').replace(/ *\n[\s]*/g, '\n').trim(), cut = text.length > 15000;
    return { ok: `Address: ${location.href}\nTitle: ${line(document.title)}\n\n${cut ? text.slice(0, 15000) + '\n[The page goes on: cut here at 15,000 characters. Scroll and look again for more.]' : text}` };
  }
  if (a.action === 'scroll') {
    const dy = Number(a.dy) || innerHeight * 0.8, y = scrollY;
    scrollBy(0, dy);
    let e = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    if (scrollY === y) while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
    if (scrollY === y && e) e.scrollBy(0, dy);
    return { ok: `Scrolled. ${now()} Look again to see what is in view.` };
  }
  const keyed = (el, key) => {
    const down = new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true });
    el.dispatchEvent(down);
    if (key === 'Enter') el.dispatchEvent(new KeyboardEvent('keypress', { key, code: key, keyCode: 13, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key, code: down.code, bubbles: true, cancelable: true }));
    // A form submits on Enter unless the site took the key itself.
    if (key === 'Enter' && !down.defaultPrevented && el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
  };
  // upload: the files arrive first in pieces (put), as one call into Android's web view takes a string; then they are
  // set on the file field the ref is, or holds, or is nearest to (a site often hides it behind a button), no picker.
  if (a.action === 'put') { const p = a.fresh ? window.__imperfectPut = [] : window.__imperfectPut ?? []; p[a.i] = (p[a.i] ?? '') + a.data; return { ok: '' }; }
  if (a.action === 'upload') {
    const parts = window.__imperfectPut ?? [], at = refs[Number(a.ref) - 1], file = e => e?.matches?.('input[type=file]') ? e : null;
    delete window.__imperfectPut;
    if (a.ref != null && !at?.isConnected) return { error: `There is no ref ${a.ref} on this page now: look again.` };
    if (a.files.some((f, i) => (parts[i] ?? '').length !== f.length)) return { error: 'The page changed while the files were being sent: try again.' };
    const dt = new DataTransfer();
    a.files.forEach((f, i) => dt.items.add(new File([Uint8Array.from(atob(parts[i] ?? ''), c => c.charCodeAt(0))], f.name, { type: f.type })));
    const fill = el => { el.files = dt.files; for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true })); };
    let input = file(at) ?? file(at?.control);
    if (!input && at) { // a button: press it, and the file field the page opens (now or within 8 s) gets the files, no picker
      const take = e => { if (!e.target?.matches?.('input[type=file]')) return; e.preventDefault(); e.stopImmediatePropagation(); input = e.target; stop(); fill(input); };
      const P = HTMLInputElement.prototype, click = P.click; // a field never put in the page fires no event: catch its click() too
      const stop = () => { removeEventListener('click', take, true); document.removeEventListener('click', take, true); P.click = click; };
      P.click = function () { if (this.type !== 'file' || this.isConnected) return click.call(this); input = this; stop(); fill(this); };
      addEventListener('click', take, true); document.addEventListener('click', take, true); setTimeout(stop, 8000);
      at.click();
      return { ok: `Pressed it; ${input ? 'the page opened its file field and it got' : 'the next file field the page opens (within 8 s) gets'} ${a.files.map(f => f.name).join(', ')}. ${now()}` };
    }
    for (let n = at?.parentElement ?? document.documentElement; !input && n; n = n.parentElement) input = n.querySelector('input[type=file]');
    if (!input) return { error: 'There is no file field on this page.' };
    fill(input);
    const names = a.files.map(f => f.name).join(', ');
    return { ok: `Put ${names} into the file field${a.files.length > 1 && !input.multiple ? ' (it takes one file: the page may use only the first)' : ''}. ${now()}` };
  }
  // Trusted typing (the shell types, as a person would): the field focused with what it holds selected, so the
  // text replaces it; between characters into one-character code fields, the next field when the page has not moved on
  // by itself; then what the field holds.
  const active = () => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; return e; };
  const pick = e => { e.focus(); if (e.isContentEditable) document.execCommand('selectAll'); else try { e.select?.(); } catch {} };
  if (a.action === 'advance') {
    const e = active();
    if (!e || !(e.maxLength > 0) || String(e.value ?? '').length < e.maxLength) return { ok: '' };
    const all = [...document.querySelectorAll('input:not([type=hidden]):not([disabled])')], next = all[all.indexOf(e) + 1];
    if (next) pick(next);
    return { ok: '' };
  }
  if (a.action === 'typed') {
    const e = refs[Number(a.ref) - 1], v = e?.isContentEditable ? e.innerText : e?.value;
    return { ok: String(v ?? ''), secret: e?.type === 'password' };
  }
  if (a.action === 'key') { keyed(document.activeElement ?? document.body, String(a.key || 'Enter')); return { ok: `Pressed ${a.key || 'Enter'}. ${now()}` }; }
  const el = refs[Number(a.ref) - 1];
  if (!el?.isConnected) return { error: `There is no ref ${a.ref} on this page now: look again.` };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (a.action === 'frame') { // where it is now, in fractions of what is in view, for see
    const r = el.getBoundingClientRect(), v = visualViewport;
    return { ok: '', at: { x: (r.left - v.offsetLeft) / v.width, y: (r.top - v.offsetTop) / v.height, w: r.width / v.width, h: r.height / v.height } };
  }
  if (a.action === 'click') {
    const r = el.getBoundingClientRect(), at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const t of ['pointerdown', 'mousedown']) el.dispatchEvent(new (t[0] === 'p' ? PointerEvent : MouseEvent)(t, at));
    el.focus?.();
    for (const t of ['pointerup', 'mouseup']) el.dispatchEvent(new (t[0] === 'p' ? PointerEvent : MouseEvent)(t, at));
    el.click();
    return { ok: `Clicked [${a.ref}]. ${now()}` };
  }
  if (a.action === 'focus') {
    if (el.tagName === 'SELECT') return { ok: 'select' };
    pick(el);
    return { ok: 'field', max: el.maxLength > 0 ? el.maxLength : 0 };
  }
  if (a.action === 'type') {
    const text = String(a.text ?? '');
    el.focus();
    if (el.tagName === 'SELECT') { const o = [...el.options].find(o => o.text.trim() === text || o.value === text); if (!o) return { error: `[${a.ref}] has no option "${text}".` }; el.value = o.value; }
    else if (el.isContentEditable) { document.execCommand('selectAll'); document.execCommand('insertText', false, text); }
    // Else the value's own setter, so frameworks that track it (React) notice the change.
    else { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, text); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })); }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (a.submit) keyed(el, 'Enter');
    return { ok: `Typed into [${a.ref}]${a.submit ? ' and pressed Enter' : ''}. ${now()}` };
  }
  return { error: `No action ${a.action}.` };
}
// Into the web view: Electron's <webview> runs it itself; the Android shell answers through imperfectViewResult.
const evals = new Map(); globalThis.imperfectViewResult = (id, json) => { evals.get(id)?.(json); evals.delete(id); };
// A page that stops answering (a hung script, a dialog) is reloaded rather than waited on, so the next look works.
async function inView(a) {
  const js = `(${hand})(${JSON.stringify(a)})`, id = String(Math.random()).slice(2);
  const answer = shell.kind === 'electron'
    ? web.el.executeJavaScript(js, true) // as his own gesture: Chromium skips history entries left without one
    : new Promise(r => { evals.set(id, r); shell.viewEval(id, js); }).then(json => JSON.parse(json || 'null'));
  const r = await Promise.race([answer, pause(15000)]);
  if (r) return r;
  evals.delete(id); $('web-reload').click();
  return { error: 'The page stopped answering, so it was reloaded: look again.' };
}
// Typing the way a person does: the shell sends real input (Electron's insertText and key events; Android's key events
// or its keyboard's input connection), which pages built on frameworks believe, where a script's own events are
// ignored. A shell without it (an older phone app) gets the value set by script.
const trusted = () => shell.kind === 'electron' || Boolean(shell.viewType);
async function shellType(text) {
  if (shell.kind !== 'electron') return shell.viewType(text);
  const was = document.activeElement; web.el.focus(); await web.el.insertText(text); was?.focus?.();
}
const EKEYS = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space' };
async function shellKey(key) {
  if (shell.kind !== 'electron') return shell.viewKey(key);
  const was = document.activeElement, code = EKEYS[key] ?? key, char = key === 'Enter' ? '\r' : key.length === 1 ? key : null;
  web.el.focus();
  web.el.sendInputEvent({ type: 'keyDown', keyCode: code });
  if (char) web.el.sendInputEvent({ type: 'char', keyCode: char });
  web.el.sendInputEvent({ type: 'keyUp', keyCode: code });
  await pause(50); was?.focus?.();
}
async function typeTrusted(a) {
  const f = await inView({ action: 'focus', ref: a.ref });
  if (f.error || f.ok === 'select') return inView(a);
  const text = String(a.text ?? ''), each = f.max > 0 && f.max < text.length;
  if (!text) await shellKey('Backspace');
  for (const [i, part] of (each ? [...text] : [text]).entries()) {
    if (each && i) await inView({ action: 'advance' });
    await shellType(part); await pause(each ? 80 : 150);
  }
  const got = await inView({ action: 'typed', ref: a.ref });
  // Not taken (a field that refuses key events, an old shell): the value set by script, as before.
  if (!each && !got.secret && text && !String(got.ok ?? '')) return inView(a);
  if (a.submit) await shellKey('Enter');
  const holds = got.secret ? '' : ` It holds "${String(got.ok).slice(0, 200)}".`;
  return { ok: `Typed into [${a.ref}]${each ? ` one character at a time across its ${text.length} fields` : ''}${a.submit ? ' and pressed Enter' : ''}.${holds} ${at()}` };
}
// see: what the web view shows, as a picture (PNG, at most 1200 pixels on its longer side), or the part of it that ref
// is, scrolled into view. A minimized panel is seen at its full size.
async function see(a) {
  const f = a.ref == null ? null : await inView({ action: 'frame', ref: a.ref });
  if (f?.error) return f;
  if (f) await pause(300);
  const what = `What the browser shows${f ? ` of [${a.ref}]` : ''}. ${at()}`;
  if (shell.kind === 'electron') {
    const all = await web.el.capturePage(), { width, height } = all.getSize(), c = { x: 0, y: 0, w: 1, h: 1, ...f?.at };
    const x = Math.max(0, Math.round(c.x * width)), y = Math.max(0, Math.round(c.y * height));
    const w = Math.max(1, Math.min(width - x, Math.round(c.w * width))), h = Math.max(1, Math.min(height - y, Math.round(c.h * height))), k = Math.min(1, 1200 / Math.max(w, h));
    const part = all.crop({ x, y, width: w, height: h }).resize({ width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
    return { ok: { text: what, image: part.toDataURL().split(',')[1] } };
  }
  if (!shell.viewShot) return { error: 'This phone app cannot see the page yet: it needs its update.' };
  const id = String(Math.random()).slice(2);
  const r = JSON.parse(await new Promise(done => { evals.set(id, done); shell.viewShot(id, JSON.stringify(f?.at ?? null)); }) || 'null');
  return r?.image ? { ok: { text: what, image: r.image } } : { error: r?.error ?? 'The phone did not see the page.' };
}
// Loading has settled (or ten seconds passed).
async function settled() { await pause(500); for (const end = Date.now() + 10000; Date.now() < end && (web.loading || !web.url || web.url === 'about:blank' || shell.kind === 'electron' && !web.el?.ready); ) await pause(150); await pause(300); }
let agents = 0;
const at = () => `Now at ${web.title ? `"${web.title}" ` : ''}${web.url}.`;
async function browse({ id, op, ...a }) {
  $('panel-agent').hidden = !++agents;
  try {
    if (a.action === 'open' && !String(a.url ?? '').trim()) throw new Error('open needs a url');
    const src = a.action === 'open' ? address(String(a.url)) : undefined, moves = ['open', 'back', 'forward'].includes(a.action);
    if (src) { web.loading = true; web.url = null; store.set('browser', src); } // until the view says it loaded something: it may not have begun yet
    if ($('panel').hidden || !$('browser').classList.contains('in')) openBrowser(src); else if (src) go(src);
    if (moves && a.action !== 'open') go(null, a.action === 'back' ? -1 : 1);
    await (moves ? settled() : (async () => { for (let n = 0; n < 40 && shell.kind === 'electron' && !web.el?.ready; n++) await pause(250); })());
    if (a.action === 'upload') { // the files go in a megabyte at a time; only their names and lengths with the upload itself
      for (const [i, f] of (a.files ?? []).entries()) for (let o = 0; o < f.data.length || !o; o += 1e6) await inView({ action: 'put', i, fresh: !i && !o, data: f.data.slice(o, o + 1e6) });
      a = { action: 'upload', ref: a.ref, files: (a.files ?? []).map(f => ({ name: f.name, type: f.type, length: f.data.length })) };
    }
    const r = moves && a.action !== 'open' ? { ok: `Went ${a.action}. ${at()}` } : a.action === 'see' ? await see(a) : a.action === 'type' && trusted() ? await typeTrusted(a)
      : a.action === 'key' && trusted() ? (await shellKey(String(a.key || 'Enter')), { ok: `Pressed ${a.key || 'Enter'}. ${at()}` }) : await inView(moves ? { action: 'look' } : a);
    if (r.error) throw new Error(r.error);
    if (['click', 'type', 'key', 'upload'].includes(a.action)) { await settled(); r.ok = r.ok.replace(/Now at .*$/, `${at()} Look again before using refs.`); }
    send({ op: 'browsed', id, result: r.ok });
  } catch (e) { send({ op: 'browsed', id, error: e.message || String(e) }); }
  finally { $('panel-agent').hidden = !--agents; }
}

// ---- sheets, the menu, and the two settings: the thread's (its ⋯) and the window's (the dock) ----
function scrim() { $('scrim').hidden = $('sheet').hidden && $('menu').hidden; place(); }
$('scrim').onclick = () => { closeSheet(); closeMenu(); };
function sheet(title, content) {
  const head = h('header'), close = h('button', 'icon close'), body = h('div', 'sheet-body');
  close.setAttribute('aria-label', 'Close');
  close.onclick = closeSheet;
  head.append(h('h2', null, title), close);
  body.append(...content);
  $('sheet').replaceChildren(head, body);
  $('sheet').hidden = false;
  scrim();
}
function closeSheet() { $('sheet').hidden = true; scrim(); }
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (stopRecording(true) || !$('sheet').hidden || !$('menu').hidden) { closeSheet(); closeMenu(); }
  else if (!$('panel').hidden && !wide()) closePanel();
});

const EFFORTS = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'], grok: ['minimal', 'low', 'medium', 'high', 'xhigh'], antigravity: ['low', 'medium', 'high', 'xhigh', 'max'] };
const MODELS = { claude: [['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']] };
function field(label, control) { const l = h('label', 'field'); l.append(h('span', null, label), control); return l; }
function choice(values, current, onpick) {
  const s = h('select');
  for (const [value, label] of values) s.append(Object.assign(h('option', null, label), { value, selected: value === (current ?? '') }));
  s.onchange = () => onpick(s.value);
  return s;
}
$('more').onclick = () => {
  // A new thread, before its first message: the choices are kept on the view and go with the message that makes it
  // (his word, 5 Dec: pick the model before typing).
  const v = state.view, fresh = v?.fresh;
  const t = fresh ? { harness: fresh, ...(v.pick ??= {}) } : thread(v?.id);
  const set = fresh ? change => Object.assign(v.pick, change) : change => send({ op: 'set', thread: t.id, ...change }) || flash('Offline: change it once it is back.');
  if (!t) return;
  const started = v.events?.findLast?.(e => e.type === 'thread.started');
  const name = Object.assign(h('input'), { value: t.title ?? '', placeholder: 'Name this thread' });
  name.onchange = () => name.value.trim() && set({ title: name.value.trim() });
  // A list where the harness's models are known; the one in use stays on it even when it is not one of ours.
  const known = MODELS[t.harness], using = t.model ?? started?.model ?? '';
  const model = known
    ? choice([...known, ...(using && !known.some(([v]) => v === using) ? [[using, using]] : [])], using, model => model && set({ model }))
    : Object.assign(h('input'), { value: t.model ?? '', placeholder: started?.model ?? 'default' });
  if (!known) model.onchange = () => model.value.trim() && set({ model: model.value.trim() });
  const away = h('button', 'wide', t.archived ? 'Bring it back to the list' : 'Put it away');
  away.onclick = () => { set({ archived: !t.archived }); closeSheet(); };
  sheet('This thread', [field('Name', name), field('Model', model),
    field('Effort', choice([['', 'default'], ...EFFORTS[t.harness].map(v => [v, v])], t.effort, effort => set({ effort }))),
    ...(t.harness === 'claude' ? [field('Fast', choice([['on', 'on'], ['off', 'off']], t.fast === false ? 'off' : 'on', v => set({ fast: v === 'on' })))] : []),
    field('Mode', choice([['auto', 'Acts without asking'], ['ask', 'Asks before acting']], t.mode ?? 'auto', mode => set({ mode }))), ...(fresh ? [] : [away])]);
};
// One row of choices, the chosen one filled; kept on this device.
function seg(key, fallback, values, apply) {
  const row = h('div', 'seg');
  for (const [value, label] of values) {
    const b = h('button', 'option', label), show = () => b.setAttribute('aria-pressed', b.classList.toggle('chosen', value === store.get(key, fallback)));
    b.onclick = () => { store.set(key, value); apply(); for (const o of row.children) o.show(); };
    b.show = show; show(); row.append(b);
  }
  return row;
}
// Corners: rounded or square (his word, 4 Dec); index.html sets it before the first paint.
const corners = () => { document.documentElement.dataset.corners = store.get('corners', 'rounded'); place(); };
corners();
function windowSettings() {
  const link = `${location.origin}/#${secret}`, pair = h('div', 'pair'), copy = h('button', null, 'Copy');
  copy.onclick = () => navigator.clipboard?.writeText(link).then(() => { copy.textContent = 'Copied'; }, () => flash('Copy it by hand.'));
  // Shown only when asked for: a screen he shares should not carry it.
  const showLink = h('button', 'link', 'Show the link');
  showLink.onclick = () => showLink.replaceWith(h('code', null, link));
  pair.append(showLink, copy);
  const box = h('div'), body = h('div', 'sheet-body settings'), again = h('button', 'link', 'Open the sign-in screen');
  again.onclick = () => { closePanel(); welcome(true); };
  body.append(
    h('h3', null, 'Harnesses'), box, again,
    h('h3', null, 'Look'), field('Corners', seg('corners', 'rounded', [['rounded', 'Rounded'], ['square', 'Square']], corners)),
    h('h3', null, 'Pair another device'), h('p', 'hint', 'Open this link on the other device. Anyone with it can use imperfect.'), pair,
    h('h3', null, 'This computer'),
    field('Voice', h('span', 'value', state.voice == null ? 'Not known while offline' : state.voice ? 'Installed' : 'Not installed')),
    field('Version', h('span', 'value', state.version?.slice(0, 7) ?? 'Not known while offline')),
    // The phone app's own build, so a stale one is plain (4 Dec); an app from before this says nothing of itself.
    ...(shell?.kind === 'android' ? [h('h3', null, 'This phone'), field('App', h('span', 'value', shell.version ?? 'older than 2.0.4856'))] : []));
  // Settings fill the floating panel, not a sheet over everything (his word, 4 Dec); pressed again, they close.
  fill(body, { name: 'Settings' });
  box.append(h('p', 'hint', 'Asking them…'));
  harnesses(box);
}
// Harnesses (his word, 4 Dec): each one signed in or not, and its own sign-in started here: its link, and its code to
// type there or a field for the code its page shows. imperfect never sees a password or a token.
async function harnesses(box, list) {
  list ??= await fetch('/harnesses', { headers: auth }).then(r => r.ok ? r.json() : null, () => null);
  if (!box.isConnected) return;
  clearTimeout(box.again);
  if (list?.some(x => x.signin && !x.signin.error)) box.again = setTimeout(() => harnesses(box), 3000); // until it is done
  else if (box.watch) box.again = setTimeout(() => harnesses(box), 5000); // the first screen: one signed in from a terminal shows too
  box.onlist?.(list);
  const sig = JSON.stringify(list);
  if (sig === box.sig) return; // the same: a code being typed stays
  box.sig = sig;
  box.replaceChildren(...list ? list.map(x => harnessRow(box, x)) : [h('p', 'hint', 'Not known while offline.')]);
}
const pairOf = (...els) => { const p = h('div', 'pair'); p.append(...els); return p; };
function harnessRow(box, x) {
  const row = h('div', 'harness'), name = h('p', 'from'), s = x.signin, NAME = harnessName(x.id);
  const act = async (op, code) => {
    const r = await fetch('/signin', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ harness: x.id, op, code }) })
      .then(r => r.json(), () => null);
    if (!r) return flash('Offline: try again once it is back.');
    if (r.error) flash(r.error);
    harnesses(box, r.harnesses);
  };
  const button = (label, op, cls = 'wide') => { const b = h('button', cls, label); b.onclick = () => { b.disabled = true; act(op); }; return b; };
  name.append(mark(x.id), h('span', null, NAME));
  row.append(name);
  if (!x.installed) return row.append(h('p', 'hint', 'Not installed. To install it, in a terminal on this computer:'), pairOf(h('code', null, x.install))), row;
  if (x.signedIn != null) row.append(h('p', x.signedIn ? 'hint' : 'needs', x.signedIn ? `Signed in${x.plan ? ` · ${x.plan}` : ''}` : 'Not signed in'));
  if (x.note) row.append(h('p', 'hint', x.note));
  if (s && !s.error) {
    const open = h('a', 'link', shell ? 'Open in the browser' : 'Open the sign-in page'), copy = h('button', null, 'Copy link');
    Object.assign(open, { href: s.url, target: '_blank', rel: 'noopener' });
    if (shell) open.onclick = e => { e.preventDefault(); closeSheet(); openBrowser(s.url); };
    copy.onclick = () => navigator.clipboard?.writeText(s.url).then(() => { copy.textContent = 'Copied'; }, () => flash('Copy it by hand.'));
    row.append(h('p', 'hint', `Sign in to ${NAME} with your subscription on its own page (here, or on any device).`), pairOf(open, copy));
    if (s.code) row.append(h('p', 'hint', 'Then type this code there:'), pairOf(h('code', null, s.code)),
      h('p', 'hint', 'If it says this way of signing in is off, turn on device code sign-in in ChatGPT\'s security settings and press Sign in again.'));
    if (s.paste) {
      const code = Object.assign(h('input'), { placeholder: 'The code its page shows', autocomplete: 'off', spellcheck: false });
      const go = h('button', 'wide', 'Send the code');
      go.onclick = () => { if (!code.value.trim()) return code.focus(); go.disabled = true; act('code', code.value); };
      code.onkeydown = e => { if (e.key === 'Enter') go.click(); };
      row.append(h('p', 'hint', 'Then copy the code its page shows and paste it here:'), field('Code', code), go);
    }
    return row.append(button('Cancel', 'cancel', 'link')), row;
  }
  if (s?.error) row.append(h('p', 'needs', s.error));
  if (x.signedIn === false || s?.error) row.append(button(s?.error ? 'Sign in again' : 'Sign in', 'start'));
  if (x.signedIn) {
    const out = h('button', 'link', 'Sign out');
    // Twice, so a stray tap does nothing.
    out.onclick = () => { if (out.armed) { out.disabled = true; act('out'); } else { out.armed = true; out.textContent = `Sign ${NAME} out on this computer? Press again.`; } };
    row.append(out);
  }
  return row;
}
// The first screen (his word, 9 Dec): with no harness signed in (a fresh install), the window opens on signing in to
// them, the same rows as Settings, kept up to date; Continue once one is. Settings brings it back. A harness whose state
// is not known does not bring it up by itself.
async function welcome(asked) {
  const list = await fetch('/harnesses', { headers: auth }).then(r => r.ok ? r.json() : null, () => null);
  if (!asked && (!list || list.some(x => x.signedIn !== false && x.installed))) return;
  const box = h('div'), go = h('button', 'fill wide', 'Continue');
  box.watch = true;
  box.onlist = l => { go.disabled = !l?.some(x => x.signedIn); };
  go.onclick = () => { clearTimeout(box.again); $('welcome').replaceChildren(); $('welcome').hidden = true; $('app').classList.remove('welcome'); };
  const col = h('div', 'settings');
  col.append(h('h1', null, 'Sign in to your agents'),
    h('p', 'hint', 'imperfect works through the coding agents on this computer, each with your own subscription. Sign in to at least one; each does it on its own page, and imperfect never sees a password or a token.'),
    box, go, h('p', 'hint', 'Settings, Harnesses brings this back.'));
  $('welcome').replaceChildren(col);
  $('welcome').hidden = false;
  $('app').classList.add('welcome');
  harnesses(box, list);
}
$('settings').onclick = $('dash-settings').onclick = () => $('settings').classList.contains('on') ? closePanel() : windowSettings();

// ---- usage: one ring in the dock, filled to the fullest window of any harness; its detail beside it ----
// Every window any thread of a harness has reported, each at its newest report: one thread may know a window another
// does not (a model's own week), so nothing is dropped and no list of windows is assumed. A window past its reset has
// renewed and shows empty.
function limitsOf() {
  const by = new Map();
  for (const t of state.threads) {
    if (!by.has(t.harness)) by.set(t.harness, null);
    const l = t.limits;
    if (!l?.windows) continue;
    const m = by.get(t.harness) ?? { t: 0, plan: null, windows: new Map() };
    for (const w of l.windows) if (w?.name && !(m.windows.get(w.name)?.t >= l.t)) m.windows.set(w.name, { ...w, used: Number(w.used) || 0, t: l.t });
    if (l.t >= m.t) { m.t = l.t; m.plan = l.plan ?? m.plan; }
    by.set(t.harness, m);
  }
  for (const [k, m] of by) if (m) by.set(k, { t: m.t, plan: m.plan, windows: [...m.windows.values()].map(w => w.resets && w.resets < Date.now() ? { ...w, used: 0, resets: null } : w) });
  return by;
}
function drawUsage() {
  const most = Math.max(0, ...[...limitsOf().values()].flatMap(l => l?.windows.map(w => w.used) ?? []));
  const r = 8.25, c = 2 * Math.PI * r;
  for (const b of [$('usage'), $('dash-usage')]) {
    b.classList.toggle('high', most >= 0.8);
    b.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="${r}" opacity="0.4"/>${most ? `<circle cx="12" cy="12" r="${r}" stroke-linecap="round" stroke-dasharray="${(Math.min(1, most) * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 12 12)"/>` : ''}</svg>`;
  }
}
const when = t => { const d = new Date(t); return d.toDateString() === new Date().toDateString() ? clock(t) : `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${clock(t)}`; };
function usageDetail() {
  return [...limitsOf()].map(([harness, l]) => {
    const block = h('div', 'harness'), name = h('p', 'from');
    name.append(mark(harness), h('span', null, harnessName(harness) + (l?.plan ? ` · ${l.plan}` : '')));
    block.append(name);
    if (!l) block.append(h('p', 'hint', 'No numbers yet. They arrive when it works.'));
    for (const w of l?.windows ?? []) {
      const row = h('div', `window${w.used >= 0.8 ? ' high' : ''}`), bar = h('span', 'meter'), top = h('p', 'line');
      top.append(h('span', 'what', w.name), h('span', 'since', `${Math.round(w.used * 100)}% used${w.resets ? ` · resets ${when(w.resets)}` : ''}`));
      bar.append(h('span'));
      bar.firstChild.style.width = `${Math.min(100, w.used * 100)}%`;
      row.append(top, bar);
      block.append(row);
    }
    const full = l?.windows.find(w => w.used >= 1 && w.resets);
    if (full) block.append(h('p', 'needs', `Limit reached. Continues by itself at ${when(full.resets)}.`));
    if (l && Date.now() - l.t > 600_000) block.append(h('p', 'hint', `as of ${ago(l.t)} ago`));
    return block;
  });
}
// Apps: the person's own, from apps.json in their data folder (see server.mjs). A program runs on the computer
// itself, so it is offered only in the desk app on that computer.
async function launch(app) {
  const r = await fetch('/launch', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ app }) }).then(r => r.json(), () => null);
  flash(r?.error ?? (r ? 'Opening…' : 'Offline: try again once it is back.'));
}
async function appGrid() {
  const here = shell?.kind === 'electron' && ['127.0.0.1', 'localhost'].includes(location.hostname);
  const apps = (await fetch('/apps', { headers: auth }).then(r => r.ok ? r.json() : [], () => [])).filter(a => a.url || (a.program && here));
  if (!apps.length) return h('p', 'hint', 'No apps yet. An agent can add one to apps.json in your data folder.');
  const grid = h('div', 'app-grid');
  grid.append(...apps.map(({ name, url, icon }) => {
    const b = h('button');
    b.append(Object.assign(h('img'), { src: icon ? `/apps/${encodeURIComponent(icon)}` : '/favicon.svg', alt: '' }), h('span', null, name));
    b.onclick = () => { closeMenu(); closeSheet(); url ? openApp(name, url) : launch(name); };
    return b;
  }));
  return grid;
}
// An app opens like an installed one: on the desk floating beside the chat like the browser, with no address bar,
// back or reload; its name, full screen and a close. Its own web view, apart from the browser's (with the same
// session, so a sign-in in one holds in the other). On the phone in the
// panel's one web view, full screen like the browser.
// A plain browser tab has no web view of its own to give it (Gmail and the rest refuse to be framed): a new tab.
function openApp(name, url) {
  if (!['electron', 'android'].includes(shell?.kind)) return window.open(url, '_blank', 'noopener');
  web.el = webView(url);
  web.el.key = `app:${name}`;
  fill(web.el, { name });
}
$('dash-apps').onclick = async () => sheet('Apps', [await appGrid()]);
// A dock popover: on the dashboard the dock lies along the top, so it drops below its button, centred; in a thread
// the dock stands down the left edge, so it opens beside it.
function popAt(menu, at, main) {
  if ($('app').classList.contains('home')) { menu.style.top = `${at.bottom - main.top + 8}px`; menu.style.left = `${Math.max(8, at.left - main.left + at.width / 2 - menu.offsetWidth / 2)}px`; }
  else { menu.style.left = ''; menu.style.top = `${Math.max(8, Math.min(main.height - menu.offsetHeight - 8, at.top - main.top + at.height / 2 - menu.offsetHeight / 2))}px`; }
  scrim();
}
$('apps').onclick = async () => {
  if (!$('menu').hidden) return closeMenu();
  const grid = await appGrid(), menu = $('menu'), at = $('apps').getBoundingClientRect(), main = $('main').getBoundingClientRect();
  menu.replaceChildren(grid);
  menu.className = 'pop apps-pop';
  menu.hidden = false;
  popAt(menu, at, main);
};
$('dash-usage').onclick = () => sheet('Usage', usageDetail());
$('usage').onclick = () => {
  if (!$('menu').hidden) return closeMenu();
  const menu = $('menu'), at = $('usage').getBoundingClientRect(), main = $('main').getBoundingClientRect();
  menu.replaceChildren(...usageDetail());
  menu.className = 'pop';
  menu.hidden = false;
  popAt(menu, at, main);
};

// The keyboard covers the page rather than shrinking it (the Android shell):
// the page fits itself to what is visible.
const vv = globalThis.visualViewport;
const fitViewport = () => {
  document.documentElement.style.setProperty('--app-h', `${vv.height}px`);
  document.documentElement.style.setProperty('--app-top', `${vv.offsetTop}px`);
  settle();
};
if (vv) { vv.addEventListener('resize', fitViewport); vv.addEventListener('scroll', fitViewport); fitViewport(); }

globalThis.imperfect = { state, outbox: () => outbox, queue }; // for the proofs: gaps counted, what waits
// A tapped notification (the phone's shell) enters its thread; the threads may not have arrived yet.
globalThis.imperfectOpen = id => openThread(id);
drawUsage();
// A reload in a thread stays in it; otherwise he starts at home.
if (history.state?.thread) openThread(history.state.thread, null, true); else { history.replaceState(null, ''); goHome(true); }
connect();

// After a reload for a new version: the browser he had open, where it was.
const reopen = store.get('reopen', null); if (reopen) { store.set('reopen', null); setTimeout(() => openBrowser(reopen), 0); }
