# imperfect

One place for your coding agents (Claude Code, Codex, Grok Build, Antigravity), on your own computer, from your desk and
your phone. A small server runs each conversation as a thread; a page shows them. No account, no cloud of ours.
Website: [imperfect.computer](https://imperfect.computer).

## Install

macOS or Linux (on Windows, inside WSL):

    curl -fsSL https://imperfect.computer/install.sh | sh

It puts the code in `~/imperfect`, installs Node.js 22 if you have none, starts the server at login (launchd or a
systemd user unit), and prints your local link (`http://127.0.0.1:5070/#<secret>`). Run it again to update.

## First run

1. Open the link `install.sh` prints (or start the desk app: `cd ~/imperfect/shell/desk && npm install && npm start`).
2. With no harness signed in yet, imperfect opens on **Sign in to your agents**. Install at least one coding agent
   with your own subscription—[Claude Code](https://docs.claude.com/en/docs/claude-code),
   [Codex](https://github.com/openai/codex), [Grok Build](https://x.ai/cli), or
   [Antigravity](https://antigravity.google/docs/getting-started/) (driven unmodified over the Agent Client Protocol)—and
   sign in right from that screen (or later from **Settings → Harnesses**). imperfect never sees or stores your credentials.
3. Press **Continue** and that first agent opens a **Welcome to imperfect** thread to show how `show` and `ask` work
   and offer to set up the rest for you—including optional offline speech-to-text (downloads the ~480 MB Parakeet model
   into `~/.imperfect/models/`, turns on immediately with no restart), the desk app, phone pairing, or the other agents.
4. **Use it from your phone:** Install [Tailscale](https://tailscale.com) on your computer and phone, then expose your
   server privately over HTTPS with one command:

       tailscale serve --bg http://127.0.0.1:5070

   **Settings → Pair your phone** automatically picks up that private HTTPS address and builds your pairing link.
   - **Android:** download [`imperfect-android.apk`](https://github.com/imperfect-computer/imperfect/releases/latest/download/imperfect-android.apk)
     on your phone, install it (allow installing from your browser once), and paste your pairing link.
   - **iPhone:** the native iOS app is not built yet (see [shell/ios/README.md](shell/ios/README.md) if you want to help
     build it); you can open your pairing link in Safari in the meantime.

## Memory

imperfect does not build a bespoke memory layer on top of your conversations. Hand-crafted memory systems—custom
extraction pipelines, lossy summaries, proprietary schemas—bake in today's limits and quietly drift from what you
actually said as models and context windows outgrow them.

Instead, imperfect keeps **ground truth**, verbatim, in plain files on your own computer (`~/.imperfect/v2`):

- **What gets kept:** every word you send, every final reply your agents write, every `ask` question and answer, and
  every artifact finalized and `show`n (copied into `threads/<id>/shown/` so it stays durable even if a working folder
  moves). Ephemeral tool-call exhaust is not treated as memory.
- **Intelligence builds its own memory on the fly:** when an agent needs context—what you meant, what you decided, what
  you were working on—it queries the ground truth directly, derives whatever working view it needs for the task, and
  discards it when done. Your newest word always wins.
- **One memory across every harness:** because the record lives locally in plain JSONL and files rather than inside one
  provider's cloud, Claude Code, Codex, Grok Build, Antigravity, and whatever comes next all share the same ground truth.
  Nothing is locked inside one vendor's account.

Every agent gets `search.mjs` to read it directly (and can inspect the files themselves whenever a task needs more):

    node ~/imperfect/search.mjs <words…>          # your words first, then shown artifacts and agents', newest first
    node ~/imperfect/search.mjs --thread <id>     # one thread's clean ground truth
    node ~/imperfect/search.mjs --since 7d        # chronological ground truth (24h, 7d, 2w, or YYYY-MM-DD; optional --until)

## How it is laid out

    server.mjs       serves the page and relays between windows and threads (127.0.0.1:5070)
    thread.mjs       one thread: runs a harness, writes its log, answers on a socket
    harness/         one adapter per harness, one contract (Grok Build and Antigravity share acp.mjs)
    tools/mcp.mjs    the four kernel tools every agent gets: show, ask, notify, browser
    outside.mjs      imperfect as an MCP server (/mcp), for agents elsewhere
    search.mjs       ground-truth memory: keyword search, --thread <id>, --since/--until <7d|date>
    prompt.md        what every agent is told
    page/            the web UI, plain ES modules, no build step (browse.js handles the agent's browser)
    voice/           optional local speech to text (Parakeet via sherpa-onnx)
    shell/desk       the desk app (Electron)
    shell/android    the Android app; its APK is on each release
    shell/ios        the iPhone app: a plan, not built yet
    test/            npm test (55+ fast offline tests, no live harness needed)

Your data lives in `~/.imperfect/v2`: `threads/` (each thread's log, uploads, and kept `shown/` artifacts), `record/`
(optional imported conversation history), the pairing `secret`, and your own `apps.json` (web apps and programs for the
Apps drawer) and `prompt.md` (appended to what every agent is told).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed.
