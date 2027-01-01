# Development

## Project Layout

- `index.ts` — Pi extension entrypoint.
- `src/tools/greedy-search-handler.ts` — Pi tool registration/handler.
- `bin/search.mjs` — CLI orchestration.
- `extractors/` — engine-specific browser automation.
- `src/search/` — search pipeline, Chrome lifecycle, recovery, synthesis,
  source ranking, and research orchestration.
- `tests/` — tests by area, without Chrome or the internet; `tests/live/` asks the
  real engines. `test-suite/` and `test/` hold sample pages and fetcher tools.

Pi loads this extension through `jiti`; TypeScript does not need to be
precompiled for Pi runtime.

## Checks

```bash
npm run check:lockfile
npm run lint
npm test                 # a few seconds; also run by CI
npm pack --dry-run --json
```

One area, or one test by name (Node 22+):

```bash
node --test tests/recovery.test.mjs
node --test --test-name-pattern "signup wall" "tests/*.test.mjs"
```

The real engines, in GreedySearch's own Chrome. Takes several minutes, and uses settings of its own instead of `~/.pi/greedyconfig`:

```bash
npm run test:live
```

Jiti load check:

```bash
node - <<'NODE'
import { createJiti } from 'file:///C:/Users/R3LiC/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/node_modules/jiti/lib/jiti.mjs';
const jiti = createJiti(import.meta.url, { interopDefault: true });
const mod = await jiti.import('./index.ts');
console.log('jiti ok', typeof mod.default);
NODE
```

## Pi Roam Plugin Checks

`roam/` is checked as it ships: packed, unpacked beside a real Pi Roam, then run through its plugin check, type-check and tests. CI runs this too. It needs Node 26.15.1+ and Chrome.

```bash
npm run test:pi-roam
npm run test:pi-roam -- --live   # plus one real Google search; needs port 9222 free
```

`roam/test/search.test.ts` runs the search tool against `stub-search.mjs`, a stand-in for `bin/search.mjs`.

## Useful Headless Smoke Checks

```bash
# Long anonymous ChatGPT stream must not trigger visible recovery
node scripts/smoke-chatgpt-long.mjs

node bin/launch.mjs --kill || node bin/kill-visible.mjs
node bin/search.mjs all --inline --stdin --full <<'EOF'
TypeScript 5.8 5.9 Node.js ESM module-resolution changes
EOF

node bin/search.mjs all --inline --stdin --depth research \
  --breadth 1 --iterations 1 --max-sources 3 <<'EOF'
Node.js native TypeScript type stripping for CLI authors
EOF
```

## Extractor Notes

When adding or changing an extractor:

1. Reuse `extractors/common.mjs` utilities.
2. Prefer single in-browser polling evals over Node-side CDP polling loops.
3. Use language-agnostic selectors and data attributes where possible.
4. Avoid matching English UI strings except as a last resort.
5. Register new engines in both `src/search/constants.mjs` and `bin/search.mjs`
   when they need all-mode pre-seeding.
6. Update `README.md`, `docs/`, `src/tools/greedy-search-handler.ts`, and
   `CHANGELOG.md`.

See [`AGENTS.md`](../AGENTS.md) for the full extractor and recovery guide.
