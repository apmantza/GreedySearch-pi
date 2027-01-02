# Research

For a hard question. The council is asked in several rounds, each about the gaps
that the last one left, and you get a cited report with its citations checked. It
takes several minutes.

```js
greedysearch({
  query: "Evaluate browser automation options for AI agents",
  depth: "research",
  researchScale: "standard",
});
```

## How much effort

| `researchScale` | Questions per round | Rounds | Sources read |
| --- | --- | --- | --- |
| `quick` | 1 | 1 | 3 |
| `standard` | 3 | 2 | 8 |
| `deep` | 5 | 3 | 12 |

Without it, Gemini judges how hard the question is, and a simple one gets one round.

A call is stopped after 5 minutes, which `deep` can need more than: raise
[`GREEDY_SEARCH_TIMEOUT_MS`](runtime.md#environment-variables). The command line has
no limit for research.

## What happens

1. Gemini plans what to ask. The first question is always your own.
2. The engines answer, and the best sources are read.
3. Gemini notes what was learned and what is still open. That is the next round.
4. Gemini writes the report.
5. The report is checked: does it cite only sources it has, can they be reached, and
   were all of your questions answered?

`_research.terminationReason` says why the rounds ended: `quality_threshold` (good
enough), `max_rounds`, or `no_novel_actions` (nothing new to ask). `floorMet` says
whether the report passed the checks.

## The files

They are written to `.pi/greedysearch-research/<timestamp>_<query>/`, and in Pi Roam
to the session's own folder. Start with `reports/SUMMARY.md`; `provenance.md` says
what was checked and how that went.

```text
STATUS.md              # floor status, question ledger, and gaps
OUTLINE.md             # bundle table of contents
provenance.md          # run metadata and verification summary
reports/SUMMARY.md     # final cited report
reports/CLAIMS.md      # claims mapped to source IDs
reports/EVIDENCE.md    # extracted source evidence
reports/GAPS.md        # caveats and remaining uncertainties
sources/               # fetched source markdown files
data/manifest.json     # metadata, stop reason, floor checks, citation audit
data/rounds.json       # per-round actions/learnings/gaps
data/sources.json      # ranked source registry
data/questions.json    # open/closed question ledger
data/evidence.json     # structured evidence per useful source
```

A source that refuses automatic checks (such as with a 403) is left out of the check,
and not called dead.

## Command line

```bash
node bin/search.mjs all "Browser automation for AI agents" --inline --research \
  --research-scale standard
```

- `--breadth`, `--iterations`, `--max-sources`: questions per round, rounds and
  sources, each instead of what the scale says.
- `--research-out-dir <folder>`: where to write the files.
- `--no-research-bundle`: write none.
