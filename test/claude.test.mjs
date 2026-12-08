// Replays streams recorded from the real Claude Code through the claude
// adapter, with no Claude Code running: stage 0's proofs (a, c, d, f), and
// 1a's (the kernel tools, an answer as a prompt, an uploaded picture).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adapterMade, essence, fixture } from '../tools/replay.mjs';
const { open, claudeEvents, claudeLimits, claudeUsage } = await import('../harness/claude.mjs');
import { readFileSync } from 'node:fs';

const blocksOf = content => content.map(b => b.type === 'image' ? { type: 'image', mimeType: b.source.media_type, data: b.source.data } : { type: 'text', text: b.text });

// A stand-in for the SDK's query(): it plays the recorded frames, and where
// the person spoke it has the test say the same words and checks what the
// adapter handed Claude Code.
function fakeQuery(stream, say) {
  return ({ prompt, options }) => {
    const input = prompt[Symbol.asyncIterator]();
    async function* play() {
      let first = true; // the test said the first one itself, which started this query
      for (const rec of stream) {
        if (rec.out) {
          if (!first) say(rec.out.message.content);
          first = false;
          const { value } = await input.next();
          assert.deepEqual(value.message.content, rec.out.message.content);
          assert.equal(value.priority, rec.out.priority);
        } else if (rec.canUseTool) {
          const r = await options.canUseTool(rec.canUseTool, rec.input, {});
          assert.equal(r.behavior, 'allow');
        } else yield rec;
      }
    }
    return Object.assign(play(), {
      accountInfo: async () => ({ subscriptionType: 'Claude Ultra', apiProvider: 'firstParty' }),
      interrupt: async () => {}, close() {},
    });
  };
}

for (const name of ['claude', 'claude.tools']) test(`claude: the recorded stream gives the events the live thread logged (${name})`, async () => {
  const stream = fixture(`${name}.stream.jsonl`);
  const live = adapterMade(fixture(`${name}.log.jsonl`));
  const events = [];
  let session;
  const ended = new Promise(resolve => {
    session = open({
      resume: null, cwd: '/tmp', mode: 'auto',
      emit: e => {
        events.push(e);
        // Answer as the person did.
        if (e.type === 'question.asked') setImmediate(() => session.respond(e.id, live.find(l => l.type === 'answered').answer));
        if (e.type === 'turn.ended' && events.filter(x => x.type === 'turn.ended').length === live.filter(x => x.type === 'turn.ended').length) resolve();
      },
      query: fakeQuery(stream, content => session.prompt(blocksOf(content))),
    });
  });
  const words = stream.find(r => r.out).out.message.content;
  session.prompt(blocksOf(words));
  await ended;
  // Claude Code says it is idle a frame after the turn's result.
  for (let i = 0; i < 20 && session.busy(); i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(essence(events), essence(live));
  assert.equal(events.filter(e => e.type === 'thread.started').length, 1);
  assert.ok(!events.some(e => e.type.startsWith('subagent.')), 'shell tasks are not sub-agents');
  assert.equal(session.busy(), false);
});

test('claude: a usage limit is a usage event (its reset in ms) and the turn ends on it', () => {
  const ctx = {};
  claudeEvents({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1800000000 } }, ctx);
  assert.deepEqual(claudeEvents({ type: 'assistant', error: 'rate_limit', message: { content: [] } }, ctx), [{ type: 'usage', limit: true, resets: 1800000000000 }]);
  assert.equal(claudeEvents({ type: 'result', subtype: 'success', usage: {} }, ctx).at(-1).reason, 'limit');
});

test('claude: a backgrounded shell command is a job, a foreground one only its tool call', () => {
  const ctx = {}, out = fixture('claude.stream.jsonl').filter(r => !r.out && !r.canUseTool).flatMap(f => claudeEvents(f, ctx));
  assert.deepEqual(out.filter(e => e.type.startsWith('job.')).map(e => [e.type, e.id]), [['job.started', 'f1e20069'], ['job.ended', 'f1e20069']]);
  assert.match(out.find(e => e.type === 'job.started').title, /Wait 20 seconds/);
});

test('claude: which kernel tools Claude Code loaded, from its first frame', async () => {
  const loaded = [];
  const query = () => Object.assign((async function* () {
    yield { type: 'system', subtype: 'init', session_id: 's', tools: ['Bash', 'mcp__imperfect__show', 'mcp__imperfect__ask', 'mcp__other__x'] };
  })(), { accountInfo: async () => undefined, close() {} });
  const session = open({ cwd: '/tmp', emit: () => {}, loaded: names => loaded.push(names), query });
  session.prompt([{ type: 'text', text: 'hi' }]);
  for (let i = 0; i < 20 && !loaded.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(loaded, [['show', 'ask']]);
  await session.close();
});

test('claude: each rate_limit_event is a usage event with the windows it names (recorded frames)', () => {
  const ctx = {}, [both, week] = fixture('claude.usage.jsonl');
  assert.deepEqual(claudeEvents(both, ctx), [{ type: 'usage', limits: [{ name: '5 hours', used: 0.37, resets: 1790281200000 }, { name: 'Week', used: 0.31, resets: 1790334000000 }] }]);
  assert.deepEqual(claudeEvents(week, ctx), [{ type: 'usage', limits: [{ name: 'Week', used: 0.81, resets: 1796382000000 }] }]);
  assert.deepEqual(claudeEvents(week, ctx), [], 'the same windows again are not said twice');
  // A refusal names its window without a number: it is full.
  assert.deepEqual(claudeEvents({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1800000000, rateLimitType: 'five_hour' } }, ctx).at(-1).limits, [{ name: '5 hours', used: 1, resets: 1800000000000 }]);
});

test('claude: a Fable thread\'s frame (recorded 3 Dec): the week and the week with extra usage', () => {
  const fable = fixture('claude.usage.jsonl')[2];
  assert.deepEqual(claudeEvents(fable, {})[0].limits, [{ name: 'Week', used: 0.86, resets: 1796382000000 }, { name: 'Week with extra usage', used: 0.93, resets: 1796382000000 }]);
});

const call = JSON.parse(readFileSync(new URL('fixtures/claude.usage-call.json', import.meta.url), 'utf8'));
const weeks = [{ name: 'Week', used: 0.856, resets: Date.parse('2026-12-04T11:00:00.418146Z') }, { name: 'Week (Fable)', used: 0.935, resets: Date.parse('2026-12-04T11:00:00.418310Z') }];
test('claude: the usage call (recorded answer): every window it lists, Fable\'s week by name, and the plan', () => {
  assert.deepEqual(claudeUsage(call), { limits: weeks, plan: 'Max' });
  // Without its list of limits, every field holding a utilization, and the per-model weeks.
  const { limits, ...older } = call.rate_limits;
  assert.deepEqual(claudeUsage({ ...call, rate_limits: older }), { limits: weeks, plan: 'Max' });
  // An API key: no plan windows at all.
  assert.deepEqual(claudeUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null }), { limits: [], plan: null });
});

test('claude: an unknown window and an unknown field survive; a shape not understood gives nothing and never throws', () => {
  assert.deepEqual(claudeLimits({ status: 'allowed', shiny: { a: 1 }, unifiedWindows: { seven_day_fable: { utilization: 0.5, resetsAt: 1800000000, glow: true }, three_day: { utilization: 0.1, resetsAt: 1800000000 } } }),
    [{ name: 'Week (Fable)', used: 0.5, resets: 1800000000000 }, { name: 'Three day', used: 0.1, resets: 1800000000000 }]);
  assert.deepEqual(claudeUsage({ subscription_type: 'team', rate_limits: { limits: [{ kind: 'monthly_cap', group: 'monthly', percent: 12, resets_at: null, scope: { surface: 'cowork' }, novel: 1 }] } }),
    { limits: [{ name: 'Monthly (cowork)', used: 0.12, resets: null }], plan: 'Team' });
  for (const odd of [null, 5, 'x', { unifiedWindows: 'x' }, { unifiedWindows: { a: null } }]) assert.deepEqual(claudeLimits(odd ?? {}), []);
  for (const odd of [null, 5, { rate_limits: { limits: 'x' } }, { rate_limits: { limits: [null, 3] } }]) assert.deepEqual(claudeUsage(odd).limits, []);
  assert.deepEqual(claudeEvents({ type: 'rate_limit_event', rate_limit_info: 7 }, {}), []);
});

test('claude: the usage call is asked when Claude Code starts and after each turn; without it the frames alone work', async () => {
  for (const has of [true, false]) {
    const events = [];
    let asked = 0;
    const query = ({ prompt }) => Object.assign((async function* () {
      yield { type: 'system', subtype: 'init', session_id: 's', tools: [] };
      for await (const m of prompt) { yield fixture('claude.usage.jsonl')[2]; yield { type: 'result', subtype: 'success', usage: {}, session_id: 's' }; break; }
    })(), { accountInfo: async () => undefined, close() {}, ...(has ? { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => { if (asked++) throw new Error('changed'); return call; } } : {}) });
    const session = open({ cwd: '/tmp', emit: e => events.push(e), query });
    session.prompt([{ type: 'text', text: 'hi' }]);
    for (let i = 0; i < 40 && !events.some(e => e.type === 'turn.ended'); i++) await new Promise(r => setTimeout(r, 5));
    await new Promise(r => setTimeout(r, 10));
    const said = events.filter(e => e.limits).map(e => [e.plan ?? null, e.limits.map(l => l.name)]);
    assert.deepEqual(said, has
      ? [['Max', ['Week', 'Week (Fable)']], [null, ['Week', 'Week with extra usage']]]
      : [[null, ['Week', 'Week with extra usage']]]);
    if (has) assert.equal(asked, 2, 'asked at the start and after the turn (that one failed, and nothing broke)');
    await session.close();
  }
});

// Settings, Harnesses: what `claude auth status --json` says, and /login's paste-a-code way through the SDK.
test('signed in or not, and the plan, from claude auth status', async () => {
  const { signedIn } = await import('../harness/claude.mjs');
  assert.deepEqual(signedIn({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }), { signedIn: false, plan: null });
  assert.deepEqual(signedIn({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'x@y' }), { signedIn: true, plan: 'Max' });
  assert.equal(signedIn({ loggedIn: true, authMethod: 'api_key' }).note, 'Not with a Claude subscription: imperfect will not use it.');
});

test('sign-in: the link to open, then the pasted code (code#state) handed to Claude Code', async () => {
  const { signIn } = await import('../harness/claude.mjs');
  const calls = [];
  let closed = false;
  const query = () => ({
    claudeAuthenticate: async claudeAi => { calls.push(['auth', claudeAi]); return { manualUrl: 'https://claude.com/cai/oauth/authorize?code=true&state=S1', automaticUrl: 'http://localhost:1/callback' }; },
    claudeOAuthCallback: async (code, state) => { calls.push(['callback', code, state]); if (code === 'bad') throw new Error("That code wasn't accepted."); },
    claudeOAuthWaitForCompletion: async () => { calls.push(['wait']); },
    close: () => { closed = true; },
  });
  const flow = await signIn({ query });
  assert.equal(flow.url, 'https://claude.com/cai/oauth/authorize?code=true&state=S1');
  assert.equal(flow.paste, true);
  await flow.send(' abc#S2 ');
  await flow.send('def');
  await assert.rejects(flow.send('bad'), /wasn't accepted/);
  assert.deepEqual(calls, [['auth', true], ['callback', 'abc', 'S2'], ['wait'], ['callback', 'def', 'S1'], ['wait'], ['callback', 'bad', 'S1']]);
  flow.close();
  assert.ok(closed);
});
