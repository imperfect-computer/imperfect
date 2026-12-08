// Google Antigravity through its own CLI's ACP server, `agy acp`, unmodified. Google's terms allow exactly this
// (a third-party UI over the Agent Client Protocol); imperfect never touches its sign-in or its tokens.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { acpServer, mcpServers, openAcp } from './acp.mjs';
import { aboveGitRoot, instructionFiles, openingPrompt, personInstructions } from './instructions.mjs';

export const id = 'antigravity';

export async function detect() {
  let version = null;
  try { version = /\d+\.\d+\.\d+/.exec(execFileSync('agy', ['--version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? null; } catch {}
  return { installed: Boolean(version), version, can: { steer: false, images: true, subagents: false, limits: false } };
}

// Signing in (Settings): Antigravity's own sign-in, started and shown; imperfect never reads a credential.
export const install = 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
const cli = args => new Promise(done => execFile('agy', args, { timeout: 30_000 }, (e, out, err) => done(`${out ?? ''}${err ?? ''}`)));
// `agy usage --json` answers with the account's quota when signed in, and asks to sign in when not.
export function signedIn(out) {
  let a;
  try { a = JSON.parse(out); } catch { return { signedIn: /sign in|log ?in|authenticat/i.test(out) ? false : null, plan: null }; }
  const plan = [a?.tier, a?.plan, a?.subscription, a?.userTier].find(v => typeof v === 'string' && v) ?? a?.tier?.name ?? null;
  return { signedIn: true, plan };
}
export async function account() { return signedIn(await cli(['usage', '--json'])); }
// Out: its ACP server's own logout.
export async function signOut({ server = acpServer('Antigravity', 'agy', ['acp']) } = {}) {
  const s = server({ onMessage: () => {}, onExit: () => {} });
  try { await s.request('initialize', { protocolVersion: 1, clientCapabilities: {} }); await s.request('logout', {}); } finally { s.close(); }
}
// In: `agy acp --login` prints a Google link and waits for the code Google's page shows; it ends once signed in.
export function signIn({ start = () => spawn('agy', ['acp', '--login'], { stdio: ['pipe', 'pipe', 'pipe'] }) } = {}) {
  const child = start(), close = () => child.kill();
  let said = '';
  const exited = new Promise(ok => child.on('exit', code => ok(code)));
  const send = async code => {
    child.stdin.write(`${code.trim()}\n`);
    if (await exited !== 0) throw new Error(said.trim().split('\n').at(-1) || 'Google did not take that code.');
  };
  return new Promise((ok, no) => {
    child.on('error', no);
    exited.then(() => no(new Error('Antigravity gave no sign-in link.')));
    for (const out of [child.stdout, child.stderr]) out.on('data', chunk => {
      const url = /(https:\/\/accounts\.google\.com\/\S+)\s/.exec(said += chunk)?.[1];
      if (url) ok({ url, paste: true, send, close });
    });
  });
}

const antigravity = {
  id, name: 'Antigravity', server: acpServer('Antigravity', 'agy', ['acp']), autoAllow: true,
  // The folder, the kernel tools, and imperfect's prompt (with the person's instruction files above the project, which
  // Antigravity does not read itself) appended to its own system prompt.
  session: ({ cwd, mcp }) => ({ cwd, mcpServers: mcpServers(mcp), _meta: { antigravity: { systemPrompt: {
    append: [openingPrompt(), personInstructions(instructionFiles(aboveGitRoot(cwd), ['AGENTS.md', 'GEMINI.md']))].filter(Boolean).join('\n\n') } } } }),
  // The model by session/set_model; the effort by its thinking-level option, matched by the option's value or name.
  async settle(current, sessionId, want, set, emit) {
    const warn = (what, e) => emit({ type: 'notice', level: 'warn', text: `Antigravity did not take ${what}: ${e.message}` });
    if (want.model && set.model !== want.model) {
      set.model = want.model;
      await current.request('session/set_model', { sessionId, modelId: want.model }).catch(e => warn(`model ${want.model}`, e));
    }
    if (want.effort && set.effort !== want.effort) {
      set.effort = want.effort;
      const option = set.options.find(o => /thinking|effort|reason/i.test(`${o.id} ${o.name}`));
      const value = option?.options?.find(v => [v.value, v.name].some(x => String(x).toLowerCase() === want.effort))?.value;
      if (option && value) await current.request('session/set_config_option', { sessionId, configId: option.id, value }).catch(e => warn(`effort ${want.effort}`, e));
    }
  },
};
export const open = options => openAcp(antigravity, options);
