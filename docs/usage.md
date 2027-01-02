# Usage

One tool, `greedysearch`, for a second opinion or for cited research.

```js
greedysearch({ query: "Prisma or Drizzle for a small team on Postgres?" });
greedysearch({ query: "Is WAL mode safe on a network drive?", synthesize: false });
greedysearch({ query: "Prisma vs Drizzle", engine: "perplexity" });
greedysearch({ query: "State of WebGPU in browsers", depth: "research" });
```

## When to use it

- **Yes:** a decision, a comparison, checking a claim or a plan.
- **No:** finding a page, or a simple fact. It is slow for that, and not web search.

Put everything needed to answer into `query`: the engines see nothing else, neither
your files nor the conversation. Agreement is no proof, as they may have read the
same pages; look at the sources.

## Parameters

| Parameter | Default | |
| --- | --- | --- |
| `query` | | The question. Required. |
| `engine` | `"all"` | Who to ask: `all`, or one of the engines below |
| `synthesize` | `true` | With `all`: combine the answers. `false` gives the separate ones, sooner. |
| `depth` | | `"research"` for [a cited report](research.md) |
| `researchScale` | chosen per question | With research: `quick`, `standard` or `deep` |
| `locale` | `en` | Language of the results, such as `de` |
| `visible` | `false` | Show Chrome, to sign in or solve a challenge |

About a minute with `all`, less with one engine, several minutes with research.

## Engines

| `engine` | |
| --- | --- |
| `perplexity`, `google`, `chatgpt`, `gemini` | The council, which `all` asks |
| `semantic-scholar` | No AI: it finds academic papers. Ask for a topic, not a question. |

When an engine fails or wants a sign-in, the others still answer.

To change who is asked, edit `~/.pi/greedyconfig`:

```json
{
  "engines": ["perplexity", "google", "chatgpt", "gemini"],
  "synthesizer": "gemini"
}
```

`synthesizer` combines the answers, and is `gemini` or `chatgpt`. Research asks the
same `engines`, but always plans and writes with Gemini.

## Results

Pi, MCP and Pi Roam give readable text and the same as data (`structuredContent` in
Pi and MCP, the tool's value in Pi Roam).

| Field | |
| --- | --- |
| `ok` | Whether there is an answer, or with research a report. If not, see `error`. |
| `error` | `code`, `message`, and `retryable` |
| `answer`, `sources` | With one engine |
| `perplexity`, `google`, … | With `all`: each engine's `answer` and `sources`, or its `error` as text |
| `_synthesis` | The combined `answer`, citing `[S1]`, with `agreement` and `differences` |
| `_sources` | All sources merged, best first, with the ids that `_synthesis` cites |
| `_fetchedSources` | The sources' full text, each in the file at `contentPath` |
| `_research` | With research: open `gaps`, and the report's files in `bundle` |
| `_needsHumanVerification` | A person must solve a challenge in the open Chrome window |

Check `ok` first, then read `_synthesis.answer` (or `answer` with one engine).
Fields that are not listed may change. The full list is `OUTPUT_SCHEMA` in
`src/tool-contract.mjs`.

## Sources

With `all`, the best sources are read and given to the synthesizer with the answers:
web pages, PDFs, GitHub repositories and files, and Reddit threads. Social media
pages rank below everything else. Each source has, as far as the page tells, its
title, author, site, date and language.

Addresses in private networks are refused, also when a page redirects to one.
