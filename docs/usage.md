# Usage Guide

GreedySearch registers one Pi tool: `greedysearch`.

## Common Calls

```js
greedysearch({ query: "Prisma or Drizzle for a small team on Postgres?" });
greedysearch({ query: "Is WAL mode safe on a network drive?", synthesize: false });
greedysearch({ query: "Prisma vs Drizzle", engine: "perplexity" });
greedysearch({ query: "What is Redis?", depth: "research", researchScale: "quick" });
```

## Parameters

### Common

- `query` — required search/research question.
- `locale` — results language (e.g. `en`, `de`, `fr`).
- `visible` — use visible Chrome for this run (headless is the default;
  visible also helps when an engine needs a login/captcha solved
  interactively).

### Normal Search

- `engine` — `all` by default. Supported individual engines:
  `perplexity`, `google`, `chatgpt`, `gemini`, and `semantic-scholar`.
  `semantic-scholar` is an academic-paper search (use research queries,
  not trivia). When Perplexity or ChatGPT refuses signed-out questions
  (by network, or after too many free answers), that engine returns a clear
  "requires sign-in" error: sign in once via `/greedy-visible` (or
  `node bin/visible.mjs`) — the shared Chrome profile keeps the session
  for later headless runs. `engine: "all"` treats the wall as a
  non-fatal per-engine error and answers from the remaining engines.
- `synthesize` — on by default for `engine: "all"`: the synthesizer configured in
  `~/.pi/greedyconfig` (`synthesizer` key) combines the answers and fetched
  sources, and says where the engines agree and differ. `false` returns the
  separate answers, sooner. On the CLI it stays off without `--synthesize`.
- `depth` — set to `"research"` to run the iterative research workflow.
  The legacy `fast` / `standard` / `deep` aliases were removed in 2.2.0.

The tool path always returns the full answer (the ~300-char preview is a
CLI-only convenience: `--full`, `--synthesize` and research turn it off).

### Research

- `depth: "research"` — run the iterative research workflow.
- `researchScale` — optional effort preset: `quick` (1 direction × 1 round,
  ≤3 sources), `standard` (3×2, 8 sources), or `deep` (5×3, 12 sources).
  Omit it and the scale-aware classifier picks the effort per query.

## Search Modes

- **Individual engine** — calls one engine and returns its answer/sources.
- **Grounded all-engine search** — fans out to configured engines, ranks
  sources, fetches top source content, and returns confidence metadata.
- **All + synthesis** — adds a synthesis pass over engine answers and fetched
  source evidence.
- **Research** — runs planning, searches, source fetching, learning extraction,
  citation audit, and bundle writing.

## Configuration

Configure all-engine fan-out and synthesis in `~/.pi/greedyconfig`:

```json
{
  "engines": ["perplexity", "google", "chatgpt", "gemini"],
  "synthesizer": "gemini"
}
```

`semantic-scholar` is an opt-in research engine. It remains
available as an individual engine and can be added to `engines` when you want it
in normal `engine: "all"` fan-out.

Deep research child searches reuse the configured `engines` list and pass query
text through stdin to avoid leaking prompts in process arguments.

## Results

On Pi, MCP and Pi Roam a call returns readable text and the same data as typed
fields (`structuredContent` on Pi and MCP, the tool's value on Pi Roam).
`OUTPUT_SCHEMA` in `src/tool-contract.mjs` declares them; fields it does not name
pass through.

- `ok` — whether there is an answer (with research, a report). If not, `error` has `code`, `message` and
  `retryable`, and the result is marked as an error.
- `answer`, `sources` — with one engine.
- `perplexity`, `google`, `chatgpt`, `gemini`, … — with `engine: "all"`, each
  with its own `answer` and `sources`, or `error` as a text.
- `_sources` — all engines' sources merged, best first, with ids such as `S1`.
- `_synthesis` — the combined, cited answer, with `agreement` and `differences`.
- `_fetchedSources` — the sources' full text, in files at `contentPath`.

Pi Roam refuses a result that breaks the schema, so declare only what always
holds, and clean what a model writes before it gets there (`reportFields()`).
