# Greedy Search

Ask a council of AIs for a second opinion, or for cited research, from Pi Roam. It is not web search. Native plugin inside the `@apmantza/greedysearch-pi` package.

## Install

```sh
pi-roam plugin install npm:@apmantza/greedysearch-pi
```

Requires Pi Roam 1.12+ and a machine with Google Chrome/Chromium available (GreedySearch runs a dedicated local Chrome on port 9222).

## What it adds

**Agent tool** (code mode): `greedysearch__tools__search`

Puts a question to Perplexity, Google AI, ChatGPT, and Gemini (no API keys) and combines their answers. Semantic Scholar can be added in the engine config.

- `engine="all"` (default): asks the configured engines and fetches their top sources.
- `synthesize: false`: returns the separate answers, without the combined one, sooner.
- `depth: "research"`: runs iterative, cited research (long-running).
- `visible: true`: uses a visible Chrome window for this run (useful for login/captcha).

The tool returns typed JSON (the search envelope) with `ok`. When no engine answered, `ok` is false and `error.message` says why. It includes `_needsHumanVerification` when a manual challenge must be solved.

```js
const r = await tools.greedysearch__tools__search({ query: "SQLite or Postgres for a single-server web app with 50 writes per second?" });
return r.ok ? r._synthesis : r.error;
```

**Settings** (per workspace): enable/disable the tool, default language (empty: this machine's, as set by `/set-greedy-locale` or `GREEDY_SEARCH_LOCALE`), and default visible/headless mode.

## Notes

- Searches share one local Chrome and its profile (`greedysearch-chrome-profile` in the system's temporary folder), so they run one at a time on a machine, whether they come from Pi Roam, Pi, the CLI or the MCP server; the others wait.
- Cancelling a run stops its search and drops the ones it has waiting. Chrome stays open.
- A search may run for 5 minutes, not counting its wait. Set `GREEDY_SEARCH_TIMEOUT_MS` in the server's environment to change that.
- Fetched sources and research bundles are kept in the session's own folder and go when the session does.
- Headless is the default. If a run requires manual verification, solve it in the opened Chrome window and rerun.
- Research mode can take several minutes.
