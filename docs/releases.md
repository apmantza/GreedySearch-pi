# Releases

A new version in `package.json` on `master` is a release:
`.github/workflows/release.yml` makes the tag, the GitHub release and the npm package.

## Make one

1. Set the version in `package.json` and `package-lock.json`
   (`npm version <version> --no-git-tag-version`), and in `roam/plugin.json`.
   - **Patch** (`2.1.7`): fixes and inner changes.
   - **Minor** (`2.2.0`): new features, engines or parameters.
   - **Major** (`3.0.0`): people must change something to upgrade. Say what in the
     changelog.
2. Close the changelog's `[Unreleased]` section under that version:

   ```bash
   npm run changelog:release
   ```

3. Run `npm run check:lockfile`, `npm run lint` and `npm test`. The workflow runs the
   first and the last again, but only on Linux, and it does not wait for CI.
4. Commit as `release: <version>` and push to `master`.

## What the workflow does

It runs on every push to `master`, and does only what is missing for the version in
`package.json`:

1. It checks that the changelog has that version, and that the package is sound.
2. Without a tag `v<version>`: it makes the tag, and a GitHub release with the changelog's
   text.
3. Without that version on npm: it publishes it. npm trusts this workflow file of this
   repository (npmjs.com, the package's settings, "Trusted publisher"), so there is no
   token to keep.

To repeat one that failed, start the workflow by hand in GitHub's Actions tab.

## Changelog commands

- `npm run changelog:check`: is there anything under `[Unreleased]`?
- `npm run changelog:release`: closes that section under the version in `package.json`. To
  choose: `node scripts/changelog-release.mjs 2.2.0 --date 2026-07-03`.
- `npm run changelog:extract -- <version>`: prints a version's notes.

## Correct the notes of old releases

Preview the update plan:

```bash
npm run release:backfill-notes
```

Apply it with the GitHub CLI authenticated:

```bash
node scripts/backfill-github-releases.mjs --apply
```

Limit to specific tags:

```bash
node scripts/backfill-github-releases.mjs --apply --only v2.1.3,v2.1.2
```

Use `--full` to write the full changelog prose instead of the summarized body.
