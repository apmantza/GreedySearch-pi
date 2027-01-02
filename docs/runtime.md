# Settings and Chrome

GreedySearch has a Chrome of its own, and never touches your normal one. It is
invisible unless you ask for a window or a challenge needs you.

- Port: `9222`. When another program uses it, searches say so and leave it alone.
- Profile, with your sign-ins: a folder `greedysearch-chrome-profile`. It takes a few
  hundred MB. To remove it and sign out everywhere, stop Chrome (`/greedy-kill`) and
  delete that folder.

  | System | It is in |
  | --- | --- |
  | Linux | `~/.local/share` |
  | Linux, Chromium from a snap | `~/snap/chromium/common` |
  | macOS | `~/Library/Application Support` |
  | Windows | `%USERPROFILE%\AppData\Local` |

  Up to version 3.0.0 it was in the system's temporary folder. The first start of a later
  version moves it, with your sign-ins.

Who is asked, and who combines the answers, is set in
[`~/.pi/greedyconfig`](usage.md#engines).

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
- `GREEDY_SEARCH_PROFILE_DIR` — an absolute path: the folder to keep
  `greedysearch-chrome-profile` in, when the home folder can't be written to, as in some
  containers. Set the same one everywhere you use GreedySearch.
- `CHROME_PATH` — Chrome/Chromium executable path; auto-detected by default.

## One search at a time

All searches on a machine share that Chrome, so they take turns, whether they come
from Pi, Pi Roam, an MCP client or the command line. The searches inside a research
run share its turn, and `greedy_fetch` takes none.

A search that runs listens on local port `19222`. The others stay connected to it, and
go on when it ends, however it ends. `PROGRESS:turn:wait` on stderr says that a search
waits, and `PROGRESS:turn:start` that it begins, which is when its time limit starts.
When another program uses that port, searches say so and don't take turns.

## Commands

[In Pi](setup.md#pi), use `/greedy-visible`, `/greedy-status` and `/greedy-kill`.
Elsewhere, in the folder where GreedySearch is installed:

```bash
node bin/visible.mjs            # open a window
node bin/visible.mjs --status
node bin/visible.mjs --kill     # close it, visible or not
node bin/launch.mjs --headless  # start it without a window
```

To look into its tabs, use the commands that refuse any other Chrome:

```bash
node bin/cdp-greedy.mjs list    # cdp-visible.mjs and cdp-headless.mjs want that mode
```

Don't use `bin/cdp.mjs` itself: unless `CDP_PROFILE_DIR` names GreedySearch's profile,
it can connect to your normal Chrome.
