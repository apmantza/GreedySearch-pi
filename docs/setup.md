# Setup

You need Chrome or Chromium, and Node.js 22.22.2 or newer. Chrome is found by itself;
set `CHROME_PATH` if it is somewhere unusual.

## Pi

```bash
pi install npm:@apmantza/greedysearch-pi
# or the newest code
pi install git:github.com/apmantza/GreedySearch-pi
```

Your agent now has the `greedysearch` tool, and you have these commands:

| Command | What it does |
| --- | --- |
| `/greedy-visible` | Opens GreedySearch's Chrome, to sign in or solve a challenge |
| `/greedy-status` | Says whether that Chrome runs |
| `/greedy-kill` | Closes it |
| `/set-greedy-locale de` | Sets the language of results; `--show` and `--clear` too |

## Pi Roam

```bash
pi-roam plugin install npm:@apmantza/greedysearch-pi
```

Needs Pi Roam 1.12 or newer. See [the plugin's own page](../roam/README.md).

## Claude Code and other MCP clients

Get the code, then register its server:

```bash
git clone https://github.com/apmantza/GreedySearch-pi
cd GreedySearch-pi && npm install
claude mcp add greedysearch -- node "$PWD/bin/mcp.mjs"
```

Another client needs the same command, `node /path/to/GreedySearch-pi/bin/mcp.mjs`,
which speaks MCP over stdio. Inside the checkout, Claude Code finds the server
through `.mcp.json` and asks you to approve it.

It has two tools:

- `greedysearch`: [the same as in Pi](usage.md).
- `greedy_fetch`: reads one page (`url`, and `maxChars`, 8000 by default).

A search takes one to five minutes, so give the client a time limit above that.

## Command line

From a checkout, as above:

```bash
node bin/search.mjs all "Prisma or Drizzle?" --synthesize --inline
node bin/search.mjs --help
```

`--inline` prints the result as JSON; without it, it is written to a file in
`results/`. Use `--stdin` for a question that other users of the machine should not
see in the list of programs:

```bash
echo "Prisma or Drizzle?" | node bin/search.mjs all --synthesize --inline --stdin
```

Two things differ from the tool: the answers are not combined without
`--synthesize`, and they are cut to about 300 characters without `--full`,
`--synthesize` or research.

## Sign in

Most engines answer without an account. When one wants you to sign in, the search
says so, and goes on with the others.

1. Open GreedySearch's Chrome: `/greedy-visible` in Pi, or `node bin/visible.mjs`.
2. Sign in to the engine there.
3. Ask again. The next search closes that window and keeps the sign-in.

This Chrome has a profile of its own, apart from your normal one. It is in the
system's temporary folder, so when that is emptied, which some systems do at every
start, you have to sign in again.
