# Runtime and Chrome

GreedySearch uses a dedicated Chrome profile and debug port. It must not attach
to your normal Chrome profile.

- Profile: OS temp directory `greedysearch-chrome-profile`
- Port: `9222`. When another program uses it, searches say so and leave it alone.
- Default mode: headless

## One search at a time

All searches on a machine share that one Chrome, so they take turns, whether
they come from Pi, Pi Roam, the MCP server or the CLI. A running search listens
on local port `19222`; the others stay connected to it and go on when it ends,
however it ends. A waiting search prints `PROGRESS:turn:wait` to stderr, and
each prints `PROGRESS:turn:start` when it begins; its time limit counts from
there. If another program uses that port, searches say so and run without taking
turns. The searches inside a research run share its turn. `greedy_fetch` (MCP)
does not take one.

## Pi Commands

```text
/greedy-visible      # launch visible Chrome for captcha/login/cookie setup
/greedy-status       # show GreedySearch Chrome status
/greedy-kill         # stop GreedySearch Chrome
/set-greedy-locale   # set default result language
```

## Environment Variables

- `GREEDY_SEARCH_VISIBLE` — set `1` to show Chrome instead of headless.
- `GREEDY_SEARCH_ALWAYS_VISIBLE` — set `1` to force visible mode for all runs.
- `GREEDY_SEARCH_IDLE_TIMEOUT_MINUTES` — a search starts a new
  headless Chrome when the last one was used longer ago than this; default `5`,
  `0` for never. `GREEDY_SEARCH_VISIBLE_IDLE_TIMEOUT_MINUTES` is the same for a
  visible one; default `60`.
- `GREEDY_SEARCH_TIMEOUT_MS` — how long a search from Pi, Pi Roam or the MCP
  server may run, in milliseconds and not counting its wait for other searches;
  default 5 minutes. A search ends its steps in time to give the answers it has,
  also on the command line. Research does not.
  Raise it for `deep` research, which can need longer.
- `GREEDY_SEARCH_CHALLENGE_WAIT_MS` — how long a search waits for you to solve
  a challenge in the window it opened; default 2 minutes, or less when the time
  limit is near.
- `GREEDY_SEARCH_LOCALE` — default result language; default `en`.
- `CHROME_PATH` — Chrome/Chromium executable path; auto-detected by default.

## Runtime Helpers

Git install path:

```bash
GS=~/.pi/agent/git/github.com/apmantza/GreedySearch-pi
node "$GS/bin/launch.mjs" --status
node "$GS/bin/visible.mjs"
node "$GS/bin/visible.mjs" --kill
node "$GS/bin/cdp-visible.mjs" list
node "$GS/bin/cdp-headless.mjs" list
node "$GS/bin/cdp-greedy.mjs" list
```

npm global install path:

```bash
GS="$(npm root -g)/@apmantza/greedysearch-pi"
node "$GS/bin/launch.mjs" --status
node "$GS/bin/visible.mjs"
node "$GS/bin/visible.mjs" --kill
node "$GS/bin/cdp-visible.mjs" list
node "$GS/bin/cdp-headless.mjs" list
node "$GS/bin/cdp-greedy.mjs" list
```

## CDP Safety

Use only the safe wrappers for manual debugging:

- `bin/cdp-visible.mjs` — refuses unless GreedySearch Chrome is visible.
- `bin/cdp-headless.mjs` — refuses unless GreedySearch Chrome is headless.
- `bin/cdp-greedy.mjs` — attaches only to the GreedySearch Chrome profile.

Avoid raw `bin/cdp.mjs` unless `CDP_PROFILE_DIR` explicitly points at the
GreedySearch profile.
