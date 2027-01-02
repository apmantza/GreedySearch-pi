# Development

```bash
git clone https://github.com/apmantza/GreedySearch-pi
cd GreedySearch-pi
npm install
npm test
```

GreedySearch runs on Node.js 20.11+, its tests need 22+. Nothing is compiled.

## Where things are

| | |
| --- | --- |
| `index.ts`, `src/tools/` | The Pi extension |
| `roam/` | The Pi Roam plugin |
| `bin/mcp.mjs`, `bin/search.mjs` | The MCP server, and the command line program that does the work |
| `src/tool-contract.mjs` | Parameters, results and wording, for all of these |
| `src/engines.mjs`, `extractors/` | The list of engines, and what reads their pages |
| `src/search/` | Chrome, asking, sources, combining, research |
| `tests/` | One file per area, without Chrome or the internet |
| `tests/live/` | Asks the real engines |
| `tla/` | Formal models of the parts that had the most bugs |

[How it works](internals.md) follows a question through them.

## Checks

```bash
npm run lint
npm run check:lockfile
npm test                    # under a minute
npx --yes jiti ./index.ts   # loads like in Pi
npm run test:pi-roam        # needs Node 26.15.1+ and Chrome
```

CI runs them on Linux, macOS and Windows, the last one on Linux only. One area, or one
test by name:

```bash
node --test tests/recovery.test.mjs
node --test --test-name-pattern "signup wall" "tests/*.test.mjs"
```

`test:pi-roam` packs the plugin as it ships and runs it in a real Pi Roam. With
`-- --live` it also does a Google search.

## With the real engines

These use GreedySearch's own Chrome, so run them on your own machine: the engines mostly
block GitHub's servers.

```bash
npm run check:engines                   # does each one still answer? About a minute
npm run check:engines -- google gemini
npm run test:live                       # everything, several minutes
node scripts/smoke-chatgpt-long.mjs     # a long ChatGPT answer without a window
```

`check:engines` ends with 1 when an engine fails, and says why: a changed page, a wrong
answer, missing sources, or a sign-in that is wanted. It ends with 2 when it could not
ask them, for example without an internet connection. It waits its turn among searches and
never opens a window. `test:live` uses settings of its own instead of
`~/.pi/greedyconfig`.

One search by hand:

```bash
node bin/search.mjs perplexity "hello world" --inline
node bin/search.mjs all "What is Redis" --inline --research --research-scale quick
```

### Run the check every week

To be told when one breaks, on Linux, save these in `~/.config/systemd/user/`,
with the paths of your checkout and of `node` (`which node`):

```ini
# greedysearch-check.service
[Service]
Type=oneshot
WorkingDirectory=/path/to/GreedySearch-pi
ExecStart=/bin/sh -c 'out=$(/path/to/node scripts/check-engines.mjs) || notify-send "GreedySearch: engine check" "$(echo "$out" | grep -v ^ok)"; echo "$out"'

# greedysearch-check.timer
[Timer]
OnCalendar=Mon 10:00
Persistent=true
[Install]
WantedBy=timers.target
```

Then `systemctl --user enable --now greedysearch-check.timer`. A Monday missed
while the machine was off is made up for. `journalctl --user -u greedysearch-check`
shows the past results.
