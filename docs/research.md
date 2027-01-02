# Research Mode

Set `depth: "research"` to run GreedySearch's iterative research workflow.

```js
greedysearch({
  query: "Evaluate browser automation options for AI agents",
  depth: "research",
  researchScale: "standard",
});
```

`researchScale` is an optional preset: `quick` (breadth 1 × 1 round, 3
sources), `standard` (3 × 2, 8 sources), `deep` (5 × 3, 12 sources). CLI
scripts can still set the underlying knobs directly with
`--breadth`/`--iterations`/`--max-sources` (explicit flags win over the
preset).

## Workflow

Research mode performs:

1. Query complexity classification when `researchScale` is not explicit.
2. Action planning with Gemini. The first search is always the question itself,
   so a run with room for one skips this.
3. Fast all-engine child searches using the configured engine list.
4. Direct URL fetches when useful.
5. Source ranking, dedupe, and source-content fetching.
6. Evidence and learning extraction.
7. Final cited synthesis.
8. Citation audit, URL reachability checks, and deterministic floor checks.

A simple question is one round with that one search. An explicit `researchScale`
(expanded to breadth/iterations) always overrides classifier suggestions.

`terminationReason` says why the rounds ended: `quality_threshold` (good enough
to stop early), `max_rounds`, or `no_novel_actions` (nothing new left to ask).
Whether the result passes the fixed checks is `floorMet`.

Source IDs are stable canonical-URL identities across rounds: ranking may
reorder the registry, but it does not renumber an existing `S#`, and new URLs
receive unused IDs. Fetched pages are deduplicated by URL rather than registry
ID. The citation audit checks exactly the IDs present in the answer; it does
not synthesize `F#` aliases for `S#` citations.

Gemini is asked for its structured responses in a code block
(`src/search/model-json.mjs`): elsewhere it treats them as Markdown, and the
backslash before a quote is lost. They are parsed as strict JSON first, then with
`jsonrepair` when model output contains defects such as raw newlines or
unescaped nested quotes. A nonempty response that still cannot produce a JSON
object raises a parse error into the existing learning/final-report error path;
it is not silently treated as empty evidence.

## Bundle Layout

Research bundles are written by default under
`.pi/greedysearch-research/<timestamp>_<query>/`.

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

## CLI

```bash
node bin/search.mjs all --inline --stdin --depth research \
  --breadth 3 --iterations 2 --max-sources 8 <<'EOF'
Evaluate browser automation options for AI agents
EOF

node bin/search.mjs all --inline --stdin --depth research \
  --research-out-dir ./research-topic <<'EOF'
Topic
EOF

node bin/search.mjs all --inline --stdin --depth research \
  --no-research-bundle <<'EOF'
Topic
EOF
```

## Verification

The provenance sidecar records:

- sources consulted, fetched, and cited;
- primary/official source counts;
- citation audit status;
- citation URL reachability;
- floor checks and overall status.

Bot-protected or HEAD-disallowing hosts are skipped in URL reachability rather
than marked dead when they return common anti-bot statuses such as 403.
