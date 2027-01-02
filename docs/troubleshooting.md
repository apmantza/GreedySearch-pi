# Troubleshooting

In Pi, `/greedy-visible` opens GreedySearch's Chrome and `/greedy-kill` closes it.
Elsewhere that is `node bin/visible.mjs` and `node bin/visible.mjs --kill`, in the
folder where GreedySearch is installed.

## "Requires sign-in"

Perplexity and ChatGPT answer only some questions without an account, depending on
your network and on how much you asked. [Sign in once](setup.md#sign-in), or try
again later. The other engines answer meanwhile.

## A Chrome window opened by itself

Perplexity, ChatGPT or Semantic Scholar wanted proof that you are human. Solve the
challenge there and the search goes on by itself, if that takes less than two
minutes. After that, the window stays open and the result says so: solve it and ask
again.

On a machine without a screen no window can open, and the other engines answer.

## It takes long, or "timed out"

- Searches take turns, as there is one Chrome. Yours may be waiting for another.
- A search is stopped after 5 minutes, not counting that wait. Raise
  [`GREEDY_SEARCH_TIMEOUT_MS`](runtime.md#environment-variables), mostly for `deep`
  research.
- For a faster answer, ask one engine, or set `synthesize: false`.

## "Another program uses port 9222"

GreedySearch's Chrome needs that port. It never stops somebody else's program, so
close it yourself; often it is a Chrome that was started for debugging.

## "Chrome ended before it was ready", or "did not become ready"

The message goes on with what Chrome itself said. Two common ones:

- **"Socket path too long"**: the temporary folder's path is too long for Chrome. Set
  `TMPDIR` to a short one, such as `/tmp`.
- **"cannot open shared object file"**: a library that Chrome needs is missing, often in a
  container. Install Chrome with your system's package manager, which adds them.

## One engine always fails

Its page may have changed. In a checkout, this asks each engine one question and says
what is wrong:

```bash
npm run check:engines
```

Update GreedySearch, and if that doesn't help,
[open an issue](https://github.com/apmantza/GreedySearch-pi/issues) with what it
printed.

## Something else

Close GreedySearch's Chrome and ask again: the next search starts a new one. Still
broken? Open an issue with the error, and with the last lines of
`greedysearch-visible-recovery.jsonl` in the system's temporary folder if a window was
involved. Your questions are not in that file.
