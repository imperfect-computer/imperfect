// Replays conversations recorded from the real Grok Build (2.0.9, `grok agent
// stdio`) through the grok adapter, with no Grok running. Grok was real; the
// model behind it was a stand-in endpoint that called the tools it was told to.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { adapterMade, essence, fixture } from '../tools/replay.mjs';
const { open, signedIn, signIn } = await import('../harness/grok.mjs');

const tick = () => new Promise(r => setImmediate(r));
const idle = async session => { while (session.busy()) await tick(); };
const text = t => [{ type: 'text', text: t }];

// A stand-in for `grok agent stdio`: each request the adapter makes must be
// the next one recorded, then what Grok sent is played until Grok next waited
// on the client. Where the person spoke or pressed stop, the test does the same.
function fakeServer(stream, { say, interrupt }) {
  let at = 0, first = true, answered = null, playing = Promise.resolve();
  const pending = new Map();
  return ({ onMessage }) => {
    async function play() {
      while (at < stream.length) {
        const { in: got, out } = stream[at];
        if (out?.method === 'session/cancel') interrupt();
        else if (out?.method === 'session/prompt' && !first) say(out.params.prompt);
        if (out?.method && out.id != null) return; // the adapter asks this next
        at++;
        if (got?.method) {
          onMessage(got);
          if (got.id != null) await new Promise(r => { answered = r; });
        } else if (got) { pending.get(got.id)?.(got.result); pending.delete(got.id); }
        await tick();
      }
    }
    return {
      // One play at a time: a request is looked up only once the last play is done.
      request(method, params) {
        return new Promise(resolve => {
          playing = playing.then(() => {
            const rec = stream[at++]?.out;
            assert.equal(rec?.method, method);
            if (method === 'session/prompt') { first = false; assert.deepEqual(params.prompt, rec.params.prompt); }
            if (rec.params._meta) assert.equal(params._meta.yoloMode, rec.params._meta.yoloMode);
            pending.set(rec.id, resolve);
            return play();
          });
        });
      },
      notify(method) { assert.equal(method, 'session/cancel'); },
      respond(id, result) {
        assert.deepEqual(result, stream[at].out.result); // play() is paused just before the adapter's recorded answer
        answered?.();
      },
      refuse() {}, close() {},
    };
  };
}

// grok: thinking, imperfect's show through Grok's MCP, a command, a sub-agent, Grok's own question.
// grok.ask: asking before acting (allowed, then declined, which ends Grok's turn), and a turn stopped by the person.
for (const name of ['grok', 'grok.ask']) test(`grok: the recorded stream gives the events the live thread logged (${name})`, async () => {
  const stream = fixture(`${name}.stream.jsonl`), live = adapterMade(fixture(`${name}.log.jsonl`));
  const events = [], answers = live.filter(e => e.type === 'answered').map(e => e.answer);
  const turns = live.filter(e => e.type === 'turn.ended').length;
  let session;
  await new Promise(resolve => {
    session = open({
      cwd: '/tmp', mode: name === 'grok' ? 'auto' : 'ask',
      emit: e => {
        events.push(e);
        if (/\.asked$/.test(e.type)) setImmediate(() => session.respond(e.id, answers.shift()));
        if (e.type === 'turn.ended' && events.filter(x => x.type === 'turn.ended').length === turns) resolve();
      },
      server: fakeServer(stream, { say: prompt => session.prompt(prompt), interrupt: () => session.interrupt() }),
    });
    session.prompt(stream.find(r => r.out?.method === 'session/prompt').out.params.prompt);
  });
  assert.deepEqual(essence(events), essence(live));
  assert.deepEqual(events.filter(e => e.type.startsWith('subagent.')).map(e => [e.type, e.title]), live.filter(e => e.type.startsWith('subagent.')).map(e => [e.type, e.title]));
  assert.equal(events.filter(e => e.type === 'thread.started').length, 1);
  await tick();
  assert.equal(session.busy(), false);
});

// A Grok that answers each method as the test says, and keeps what it was asked.
function scripted(answers) {
  const asked = [];
  return { asked, answers, server: () => ({
    request: async (method, params) => {
      asked.push([method, params]);
      if (answers[method] instanceof Error) throw answers[method];
      return answers[method] ?? {};
    },
    notify() {}, respond() {}, refuse() {}, close() {},
  }) };
}
const models = { currentModelId: 'grok-build', availableModels: [{ modelId: 'grok-build', _meta: { totalContextTokens: 500000 } }] };

test('grok: a thread resumed by its session; a later prompt waits its turn; model, effort and mode go with the next turn', async () => {
  const grok = scripted({ initialize: { authMethods: [{ id: 'cached_token' }, { id: 'grok.com' }] }, 'session/resume': { models },
    'session/prompt': { stopReason: 'end_turn', _meta: { totalTokens: 1000, modelId: 'grok-build' } } });
  const events = [];
  const session = open({ resume: 'S1', cwd: '/tmp', mode: 'auto', emit: e => events.push(e), server: grok.server,
    mcp: { command: 'node', args: ['mcp.mjs', 't1'], env: { IMPERFECT_HOME: '/h' } } });
  assert.deepEqual([session.prompt(text('one')), session.prompt(text('two'))], [{ queued: false }, { queued: true }]);
  await idle(session);
  session.set({ model: 'grok-4.7', effort: 'high', mode: 'ask' });
  session.prompt(text('three'));
  await idle(session);
  assert.deepEqual(grok.asked.map(([method]) => method), ['initialize', 'authenticate', 'session/resume', 'session/prompt', 'session/prompt',
    'session/set_config_option', 'session/set_config_option', 'session/resume', 'session/prompt']);
  const [, [, auth], [, resumed], , , [, model], [, effort], [, asking]] = grok.asked;
  assert.equal(auth.methodId, 'cached_token');
  assert.equal(resumed.sessionId, 'S1');
  assert.deepEqual(resumed.mcpServers, [{ name: 'imperfect', command: 'node', args: ['mcp.mjs', 't1'], env: [{ name: 'IMPERFECT_HOME', value: '/h' }] }]);
  assert.match(resumed._meta.rules, /imperfect/);
  assert.deepEqual([resumed._meta.yoloMode, asking._meta.yoloMode], [true, false]);
  assert.deepEqual([model, effort].map(p => [p.configId, p.value]), [['model', 'grok-4.7'], ['reasoning_effort', 'high']]);
  assert.deepEqual(events.filter(e => e.type === 'thread.started'), [{ type: 'thread.started', harness: 'grok', model: 'grok-build', cwd: '/tmp', session: 'S1', resumed: true }]);
  assert.deepEqual(events.find(e => e.type === 'usage'), { type: 'usage', context: { used: 1000, size: 500000 } });
  assert.equal(events.filter(e => e.type === 'turn.ended' && e.reason === 'done').length, 3);
});

test('grok: signed out, the turn ends saying so (the words Grok 2.0.9 gave); signed in since, the next prompt starts the session', async () => {
  const grok = scripted({ initialize: { authMethods: [{ id: 'grok.com' }] }, 'session/new': new Error('Authentication required: no auth method id provided') });
  const events = [];
  const session = open({ cwd: '/tmp', emit: e => events.push(e), server: grok.server });
  session.prompt(text('hello'));
  await idle(session);
  assert.deepEqual(grok.asked.map(([method]) => method), ['initialize', 'session/new']);
  assert.deepEqual(events.at(-1), { type: 'turn.ended', reason: 'error', error: 'Authentication required: no auth method id provided' });
  Object.assign(grok.answers, { 'session/new': { sessionId: 'S2', models }, 'session/prompt': { stopReason: 'end_turn' } });
  session.prompt(text('hello'));
  await idle(session);
  assert.equal(events.find(e => e.type === 'thread.started').session, 'S2');
  assert.deepEqual(events.at(-1), { type: 'turn.ended', reason: 'done' });
});

// Settings, Harnesses: `grok whoami --format json`, and `grok login --device-auth`, which prints a link and waits.
test('grok: signed in or not from whoami; sign-in gives the link Grok prints, done when Grok exits well', async () => {
  assert.deepEqual(signedIn({ status: 'unauthenticated', isAuthenticated: false, message: 'Not logged in' }), { signedIn: false, plan: null }); // as 2.0.9 printed it
  assert.deepEqual(signedIn({ status: 'authenticated', isAuthenticated: true }), { signedIn: true, plan: null });
  const login = () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { this.emit('exit', null); } });
  for (const code of [0, 1]) {
    const child = login(), flow = signIn({ start: () => child });
    child.stderr.emit('data', 'Open this URL in a browser to sign in:\n\n  https://cursor.com/api/auth/login?redirect_uri=%2Flogin');
    child.stderr.emit('data', 'DeepControl%3Fchallenge%3Dabc\n\nWaiting for the sign-in to finish...\n');
    const { url, done } = await flow;
    assert.equal(url, 'https://cursor.com/api/auth/login?redirect_uri=%2FloginDeepControl%3Fchallenge%3Dabc');
    child.emit('exit', code);
    if (code === 0) await done; else await assert.rejects(done, /before the sign-in finished/);
  }
  const child = login(), flow = signIn({ start: () => child });
  child.kill();
  await assert.rejects(flow, /no sign-in link/);
});
