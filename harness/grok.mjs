// Grok Build through `grok agent stdio`: the Agent Client Protocol (JSON-RPC,
// one message a line, over stdio), with Grok's own additions under _x.ai/.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { acpEvents, acpServer, mcpServers, openAcp } from './acp.mjs';
import { aboveGitRoot, globalInstructions, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

export const id = 'grok';

export async function detect() {
  let version = null;
  try { version = /\d+\.\d+\.\d+/.exec(execFileSync('grok', ['--version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? null; } catch {}
  return { installed: Boolean(version), version, can: { steer: false, images: true, subagents: true, limits: false } };
}

// Signing in (Settings): Grok's own sign-in, started and shown; imperfect never reads a credential.
export const install = 'curl -fsSL https://x.ai/cli/unified/install.sh | bash';
const cli = args => new Promise(done => execFile('grok', args, { timeout: 20_000 }, (e, out) => done(out)));
export function signedIn(a) { return { signedIn: a?.isAuthenticated === true, plan: null }; }
export async function account() { return signedIn(JSON.parse(await cli(['whoami', '--format', 'json']))); }
export async function signOut() { await cli(['logout']); }
// Its way for a computer without a browser: it prints a link to open anywhere, and ends once the person has signed in there.
export function signIn({ start = () => spawn('grok', ['login', '--device-auth'], { stdio: ['ignore', 'pipe', 'pipe'] }) } = {}) {
  const child = start(), close = () => child.kill();
  let said = '';
  const done = new Promise((ok, no) => child.on('error', no).on('exit', code => code === 0 ? ok() : no(new Error('Grok stopped before the sign-in finished.'))));
  done.catch(() => {});
  return new Promise((ok, no) => {
    done.finally(() => no(new Error('Grok gave no sign-in link.'))).catch(() => {});
    for (const out of [child.stdout, child.stderr]) out.on('data', chunk => {
      const url = /(https:\/\/\S+)\s/.exec(said += chunk)?.[1];
      if (url) ok({ url, done, close });
    });
  });
}

// imperfect's own tools arrive as <server>__<tool>; another tool is named by its kind, described by its first update.
function started(first, u) {
  const input = first.rawInput ?? {}, mcp = /^(.+?)__(.+)$/.exec(input.tool_name ?? '');
  return { type: 'tool.started', id: first.toolCallId, name: mcp ? `mcp__${mcp[1]}__${mcp[2]}` : first.title,
    title: mcp ? mcp[2] : input.command ?? u.title ?? first.title };
}
// Grok's sub-agents, in its own notifications.
function more(u) {
  if (u.sessionUpdate === 'subagent_spawned') return [{ type: 'subagent.started', id: u.subagent_id, title: u.description ?? '' }];
  if (u.sessionUpdate === 'subagent_finished') return [{ type: 'subagent.ended', id: u.subagent_id, title: '', status: u.status }];
  return [];
}
export const grokEvents = (u, ctx) => acpEvents(u, ctx, { started, more });

const grok = {
  id, name: 'Grok', server: acpServer('Grok', 'grok', ['agent', 'stdio']), started, more, methods: ['_x.ai/session_notification'],
  // The sign-in Grok already holds; with none, starting the session says so.
  async authenticate(current, hello) {
    const offered = (hello.authMethods ?? []).map(m => m.id);
    const methodId = ['cached_token', hello._meta?.defaultAuthMethodId, 'xai.api_key'].find(m => offered.includes(m));
    if (methodId) await current.request('authenticate', { methodId, _meta: { headless: true } });
  },
  // The folder, the kernel tools, whether it asks before acting, and imperfect's prompt with the person's instruction
  // files Grok does not read itself (it reads AGENTS.md and CLAUDE.md from its project root down, and ~/.claude/CLAUDE.md).
  session: ({ cwd, mode, mcp }) => ({ cwd, mcpServers: mcpServers(mcp), _meta: { yoloMode: mode === 'auto',
    rules: [openingPrompt(), personInstructions([
      ...globalInstructions({ alreadyRead: [join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'CLAUDE.md')] }),
      ...instructionFiles(aboveGitRoot(cwd), ['AGENTS.md', 'CLAUDE.md']),
    ])].filter(Boolean).join('\n\n') } }),
  // Grok's own question, answered by the question's words.
  asks: {
    '_x.ai/ask_user_question'(params, wait, reply) {
      const questions = (params.questions ?? []).map(q => ({ id: q.id, question: q.question, options: q.options ?? [] }));
      wait(answer => {
        const given = typeof answer === 'string' ? { [questions[0]?.id]: answer } : answer ?? {};
        reply(answer == null ? { outcome: 'cancelled' }
          : { outcome: 'accepted', answers: Object.fromEntries(questions.map(q => [q.question, [].concat(given[q.id] ?? given[q.question] ?? []).join(', ')])) });
      });
      return { type: 'question.asked', questions };
    },
  },
  // Model and effort by its config options; a changed mode by resuming the session again.
  async settle(current, sessionId, want, set, emit) {
    for (const [configId, value] of [['model', want.model], ['reasoning_effort', want.effort]]) {
      if (!value || set[configId] === value) continue;
      set[configId] = value;
      await current.request('session/set_config_option', { sessionId, configId, value }).catch(e => emit({ type: 'notice', level: 'warn', text: `Grok did not take ${configId.replace('_', ' ')} ${value}: ${e.message}` }));
    }
    if (set.mode !== want.mode) { set.mode = want.mode; await current.request('session/resume', { sessionId, ...grok.session(want) }); }
  },
};
export const open = options => openAcp(grok, options);
