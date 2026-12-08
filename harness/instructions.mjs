// What every harness is told when a thread opens: imperfect's prompt.md and the person's own addition to it
// ($IMPERFECT_HOME/prompt.md), then the person's instruction files the harness would not read by itself.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { code, root, threadsDir } from '../home.mjs';

export function openingPrompt() {
  let own = '';
  try { own = readFileSync(join(root, 'prompt.md'), 'utf8').trim(); } catch {}
  const text = readFileSync(join(code, 'prompt.md'), 'utf8').trim() + (own ? `\n\n${own}` : '');
  return text.replaceAll('{memory}', threadsDir).replaceAll('{search}', join(code, 'search.mjs'));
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
  if (!files.length) return '';
  return [
    '# The person\'s instructions',
    'The person keeps these instructions for the agents on their computer, in files of their own. Follow them. Where two disagree, the later file, nearer the folder this thread works in, wins.',
    ...files.map(f => `Contents of ${f.path}:\n\n${f.text}`),
  ].join('\n\n');
}
