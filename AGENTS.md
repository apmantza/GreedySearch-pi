# GreedySearch: guide for agents

GreedySearch gives agents the `greedysearch` tool: a council of AIs to ask for a second
opinion or cited research. It runs a Chrome of its own and reads the engines' pages
(Perplexity, Google AI, ChatGPT, Gemini, and Semantic Scholar on request). Pi, Pi Roam,
MCP clients and the command line use the same code.

Engineering principles: this project follows the project-neutral rules in
https://github.com/apmantza/engineering-principles (PRINCIPLES.md); every agent harness
on this machine carries a verbatim copy in its global instruction file. Read them first;
this file adds only what is specific to this repository and wins on conflict.

**Only using the tool?** [docs/usage.md](docs/usage.md) is all you need.

## Read before you change

| You change | Read |
| --- | --- |
| an extractor, an engine, stealth | [docs/engines.md](docs/engines.md) |
| Chrome, retries in a window, research, how a search runs | [docs/internals.md](docs/internals.md) |
| tests, checks, where a file belongs | [docs/development.md](docs/development.md) |
| a release | [docs/releases.md](docs/releases.md) |
| parameters or results | [docs/usage.md](docs/usage.md), `src/tool-contract.mjs` |
| settings, commands | [docs/runtime.md](docs/runtime.md) |

## Rules

**The user's own Chrome is off limits.**

- Never run `node bin/cdp.mjs` yourself: unless `CDP_PROFILE_DIR` names GreedySearch's
  profile, it can connect to the user's normal Chrome. Use `bin/cdp-greedy.mjs`.
- Chrome is started and stopped in `src/search/launcher.mjs` only, and its profile is never
  the user's: `src/search/profile.mjs`. Never stop or search with something else on port
  9222.

**Questions are private.**

- Keep `--stdin`: a question in a program's arguments shows in process lists.
- Keep the filter on a child search's stderr (`runFastAllSearch()`): only `PROGRESS:*`,
  `[greedysearch]` and extractor lines pass, so that pages don't flood the output.

**One thing at a time.**

- The searches of a research run go one after another. One may restart the Chrome that
  another is using.
- No `Page.bringToFront` in an extractor: only one tab can be in front (#74).

**Decided by the maintainer.**

- Google is not asked again in a window. Don't add it unless asked.
- It is not web search, and no wording may say so.
- No API keys, and no Firecrawl or OpenAI packages.
- No skill file. Agents learn the tool from its description and `docs/`.
- `coding_task` and `deep_research` were folded into `greedysearch`. Don't bring them back.

**One place for each thing.**

- Engines: `src/engines.mjs`. Parameters, results and wording: `src/tool-contract.mjs`.
  Time limit of a search: `src/time-limit.mjs`.
- The first two are loaded in the host's process, and must do nothing when loaded.

## Before you finish

```bash
npm run lint
npm run check:lockfile
npm test                  # without Chrome or the internet; Node 22+
npx --yes jiti ./index.ts # loads like in Pi
npm run test:pi-roam      # after a change to roam/, the contract or search-bin
npm run check:engines     # after a change to an extractor: asks the real engines
```

Add what users notice to `CHANGELOG.md` under `[Unreleased]`, and update the doc that
covers it. `README.md` stays short: details belong in `docs/`.
