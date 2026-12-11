// What every harness is told when a thread opens: imperfect's prompt.md and the person's own addition to it
// ($IMPERFECT_HOME/prompt.md), then the person's instruction files the harness would not read by itself
// (including ~/.agents/AGENTS.md when the harness's own global file does not already point to it).
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { code, root } from '../home.mjs';

export function openingPrompt() {
  let own = '';
  try { own = readFileSync(join(root, 'prompt.md'), 'utf8').trim(); } catch {}
  const text = readFileSync(join(code, 'prompt.md'), 'utf8').trim() + (own ? `\n\n${own}` : '');
  return text.replaceAll('{memory}', root).replaceAll('{search}', join(code, 'search.mjs'));
}

// dir and every folder above it, outermost first.
export function ancestors(dir) {
  const out = [];
  for (let at = resolve(dir); ; at = dirname(at)) { out.unshift(at); if (dirname(at) === at) return out; }
}

// The folders above the nearest one holding .git: Codex reads AGENTS.md only
// from its project root down, so these are the ones it leaves out.
export function aboveGitRoot(cwd) {
  const dirs = ancestors(cwd);
  const at = dirs.findLastIndex(dir => existsSync(join(dir, '.git')));
  return dirs.slice(0, at === -1 ? -1 : at);
}

const real = p => { try { return realpathSync(p); } catch { return null; } };

// The person's unified ~/.agents/AGENTS.md (plus any extra global files a harness does not read itself),
// skipping anything the harness already reads via its own global dotfile/symlink.
export function globalInstructions({ alreadyRead = [], also = [] } = {}) {
  const seen = new Set(alreadyRead.map(real).filter(Boolean));
  const files = [];
  for (const path of [join(homedir(), '.agents', 'AGENTS.md'), ...also]) {
    const r = real(path);
    if (!r || seen.has(r)) continue;
    let text;
    try { text = readFileSync(r, 'utf8').trim(); } catch { continue; }
    if (!text) continue;
    seen.add(r);
    files.push({ path, text });
  }
  return files;
}

// From each folder, the first of `names` it has.
export function instructionFiles(dirs, names) {
  const files = [];
  for (const dir of dirs) for (const name of names) {
    let text;
    try { text = readFileSync(join(dir, name), 'utf8').trim(); } catch { continue; }
    if (text) files.push({ path: join(dir, name), text });
    break;
  }
  return files;
}

export function personInstructions(files) {
  const seen = new Set(), unique = [];
  for (const f of files) {
    const r = real(f.path) ?? f.path;
    if (seen.has(r)) continue;
    seen.add(r);
    unique.push(f);
  }
  if (!unique.length) return '';
  return [
    '# The person\'s instructions',
    'The person keeps these instructions for the agents on their computer, in files of their own. Follow them. Where two disagree, the later file, nearer the folder this thread works in, wins.',
    ...unique.map(f => `Contents of ${f.path}:\n\n${f.text}`),
  ].join('\n\n');
}
