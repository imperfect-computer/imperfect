// The antigravity adapter against a stand-in for `agy acp` that speaks the Agent Client Protocol as Antigravity
// 1.5.25 announced itself (its initialize answer, recorded on 8 Dec with no account) and as ACP defines the rest.
// Every session, id and word here is invented: no real Antigravity session has been recorded yet.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { fixture } from '../tools/replay.mjs';
const { open, signedIn, signIn } = await import('../harness/antigravity.mjs');

const tick = () => new Promise(r => setImmediate(r));
const idle = async session => { while (session.busy()) await tick(); await tick(); };
const text = t => [{ type: 'text', text: t }];

// Answers each request from `answers`; on session/prompt it plays the fixture's updates and requests first.
function standIn(answers, play = []) {
  const asked = [], replies = [];
  return { asked, replies, answers, server: ({ onMessage }) => ({
    async request(method, params) {
      asked.push([method, params]);
      if (method === 'session/prompt') for (const m of play) { onMessage(m); await tick(); }
      if (answers[method] instanceof Error) throw answers[method];
      return answers[method] ?? {};
    },
    notify() {}, respond: (id, result) => replies.push([id, result]), refuse() {}, close() {},
  }) };
}
const hello = fixture('antigravity.initialize.json')[0];
const turn = fixture('antigravity.turn.jsonl');

test('antigravity: a new session gets the folder, the kernel tools and imperfect\'s prompt; a turn becomes the log\'s events', async () => {
  const agy = standIn({ initialize: hello, 'session/new': { sessionId: 'agy-session-1', models: { currentModelId: 'gemini-test' } }, 'session/prompt': { stopReason: 'end_turn' } }, turn);
  const events = [];
  const session = open({ cwd: '/tmp', mode: 'auto', emit: e => events.push(e), server: agy.server, mcp: { command: 'node', args: ['mcp.mjs', 't1'], env: { IMPERFECT_HOME: '/h' } } });
  session.prompt(text('Show me the plan.'));
  await idle(session);
  const [, [, made]] = agy.asked;
  assert.deepEqual(agy.asked.map(([m]) => m), ['initialize', 'session/new', 'session/prompt']); // no authenticate: the sign-in Antigravity holds
  assert.deepEqual(made.mcpServers, [{ name: 'imperfect', command: 'node', args: ['mcp.mjs', 't1'], env: [{ name: 'IMPERFECT_HOME', value: '/h' }] }]);
  assert.match(made._meta.antigravity.systemPrompt.append, /imperfect/);
  assert.deepEqual(events.map(e => [e.type, e.text ?? e.name ?? e.status ?? e.reason ?? e.context?.used ?? null]), [
    ['thread.started', null], ['thinking', 'Looking for the plan first.'], ['tool.started', 'show'], ['tool.ended', 'ok'],
    ['message', 'Here is the plan, on your screen.'], ['usage', 2048], ['turn.ended', 'done']]);
  assert.equal(events[0].harness, 'antigravity');
  // In mode auto imperfect answers Antigravity's permission request itself, with its allow option.
  assert.deepEqual(agy.replies, [[7, { outcome: { outcome: 'selected', optionId: 'allow-once' } }]]);
});

test('antigravity: asking first, the permission waits for the person; model and effort go with the next turn', async () => {
  const options = [{ id: 'thinking_level', name: 'Thinking level', options: [{ value: 'LEVEL_HIGH', name: 'High' }, { value: 'LEVEL_MAX', name: 'Max' }] }];
  const agy = standIn({ initialize: hello, 'session/resume': { configOptions: options }, 'session/prompt': { stopReason: 'end_turn' } }, turn);
  const events = [];
  const session = open({ resume: 'agy-session-1', cwd: '/tmp', mode: 'ask', emit: e => events.push(e), server: agy.server });
  session.set({ model: 'gemini-other', effort: 'max' });
  session.prompt(text('again'));
  while (!events.some(e => e.type === 'permission.asked')) await tick();
  const asked = events.find(e => e.type === 'permission.asked');
  assert.equal(asked.title, 'Write plan.md?');
  session.respond(asked.id, 'deny');
  await idle(session);
  assert.deepEqual(agy.replies, [[7, { outcome: { outcome: 'selected', optionId: 'reject-once' } }]]);
  assert.deepEqual(agy.asked.map(([m]) => m), ['initialize', 'session/resume', 'session/set_model', 'session/set_config_option', 'session/prompt']);
  assert.deepEqual(agy.asked[2][1], { sessionId: 'agy-session-1', modelId: 'gemini-other' });
  assert.deepEqual(agy.asked[3][1], { sessionId: 'agy-session-1', configId: 'thinking_level', value: 'LEVEL_MAX' });
});

test('antigravity: signed out, the turn ends with its words, which mark the thread for sign-in', async () => {
  const agy = standIn({ initialize: hello, 'session/new': new Error('Authentication required') });
  const events = [];
  const session = open({ cwd: '/tmp', emit: e => events.push(e), server: agy.server });
  session.prompt(text('hello'));
  await idle(session);
  assert.deepEqual(events.at(-1), { type: 'turn.ended', reason: 'error', error: 'Authentication required' });
});

// Settings, Harnesses: `agy usage --json`, and `agy acp --login`, which prints Google's link and waits for its code.
test('antigravity: signed in or not from its usage; sign-in gives Google\'s link and hands over the pasted code', async () => {
  assert.deepEqual(signedIn('Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n'), { signedIn: false, plan: null }); // as 1.5.25 printed it
  assert.deepEqual(signedIn('{"tier": "Google AI Pro", "models": []}'), { signedIn: true, plan: 'Google AI Pro' });
  const login = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: { got: '', write(s) { this.got += s; } }, kill() { this.emit('exit', null); } });
  for (const code of [0, 1]) {
    const child = login(), flow = signIn({ start: () => child });
    child.stdout.emit('data', 'Open this link in a browser to log in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=invented');
    child.stdout.emit('data', '&state=xyz\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n');
    const { url, paste, send } = await flow;
    assert.deepEqual([url, paste], ['https://accounts.google.com/o/oauth2/auth?client_id=invented&state=xyz', true]);
    const sent = send(' 4/invented-code ');
    assert.equal(child.stdin.got, '4/invented-code\n');
    if (code) child.stdout.emit('data', 'login failed: invalid_grant\n');
    child.emit('exit', code);
    if (code === 0) await sent; else await assert.rejects(sent, /invalid_grant/);
  }
  const child = login(), flow = signIn({ start: () => child });
  child.kill();
  await assert.rejects(flow, /no sign-in link/);
});
