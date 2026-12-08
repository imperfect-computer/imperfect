# imperfect

One place for your coding agents (Claude Code, Codex, Grok Build, Antigravity), on your own computer, from your desk and your
phone. A small server runs each conversation as a thread; a page shows them. No account, no cloud of ours.

## Install

macOS or Linux (on Windows, inside WSL):

    curl -fsSL https://imperfect.computer/install.sh | sh

It puts the code in `~/imperfect`, starts the server at login (launchd or a systemd user unit) and prints the page's
address. Run it again to update.

## What it needs

- Node.js 22 or newer (the installer fetches it if you have none) and git.
- At least one harness, installed and signed in with your own subscription:
  [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex),
  [Grok Build](https://x.ai/cli), [Antigravity](https://antigravity.google/docs/getting-started/) (its `agy` CLI,
  driven unmodified over the Agent Client Protocol, as Google's terms allow). With none signed in, the page opens on signing in to them; later, from Settings, Harnesses.

## How it is laid out

    server.mjs       serves the page and relays between windows and threads (127.0.0.1:5070)
    thread.mjs       one thread: runs a harness, writes its log, answers on a socket
    harness/         one adapter per harness, one contract (Grok Build and Antigravity share acp.mjs)
    tools/mcp.mjs    the four tools every agent gets: show, ask, notify, browser
    outside.mjs      imperfect as an MCP server, for agents elsewhere
    search.mjs       search over every thread's words
    prompt.md        what every agent is told
    page/            the page, plain files, no build step
    voice/           optional speech to text
    shell/desk       the desk app (Electron)
    shell/android    the Android app; its APK is on each release
    shell/ios        the iPhone app: a plan, not built yet
    test/            npm test

Your data lives in `~/.imperfect/v2`: threads, the pairing secret, and your own `apps.json` (web apps for the Apps
drawer) and `prompt.md` (added to what every agent is told).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed.
