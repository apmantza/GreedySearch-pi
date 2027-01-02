# Contributing

Small, focused changes are the easiest to merge. [Development](docs/development.md) has
the setup, the layout and the checks; [AGENTS.md](AGENTS.md) has the rules, which are the
same for people and agents.

- **A new engine, or one whose page changed:** [Engines](docs/engines.md).
- **Anything else in a search:** [How it works](docs/internals.md).
- **A release:** [Releases](docs/releases.md).

## Style

- Plain JavaScript modules (`.mjs`) indented with tabs; TypeScript in `index.ts`,
  `src/tools/` and `roam/`.
- No regular expressions that can run away on a long text (`[^\]]*` and the like). Scan
  with `indexOf`, as `parseSourcesFromMarkdown*` does.

## Before you open a pull request

- [ ] `npm run lint`, `npm run check:lockfile` and `npm test` pass.
- [ ] The change has a test that fails without it.
- [ ] After a change to an extractor, `npm run check:engines` passes for it.
- [ ] `CHANGELOG.md` has an entry under `[Unreleased]`, and the doc that covers it is
      up to date.

## Reporting a problem

Look in [Troubleshooting](docs/troubleshooting.md) first, which also says what to put in
an [issue](https://github.com/apmantza/GreedySearch-pi/issues).

Contributions are under the [MIT License](LICENSE).
