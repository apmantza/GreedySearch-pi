<p align="center">
  <img src="docs/banner.svg" alt="GreedySearch for Pi" width="1100">
</p>

# GreedySearch

**Ask a council of AIs.** Your agent's question goes to Perplexity, Google AI,
ChatGPT and Gemini. Back comes one combined answer, where they agree or differ,
and their sources. No API keys: it uses a Chrome of its own.

Use it for decisions, comparisons, and checking a claim or a plan. **It is not web
search**: don't use it to find a page or look up a simple fact. Agreement is no
proof either, as the engines may have read the same pages.

Sparta had its *gerousia*, a council of elders that advised while others decided.
This is one for your agent.

## Install

You need Chrome or Chromium, and Node.js 22.22.2 or newer.

```bash
pi install npm:@apmantza/greedysearch-pi
```

It also runs in [Pi Roam, Claude Code and other MCP clients, and on the command
line](docs/setup.md).

## Use

Ask your agent for a second opinion, and it calls the `greedysearch` tool:

```js
// One combined answer, in about a minute
greedysearch({ query: "Prisma or Drizzle for a small team on Postgres?" });

// Several rounds and a cited report, in several minutes
greedysearch({ query: "Browser automation options for AI agents", depth: "research" });

// Only one of them
greedysearch({ query: "Is WAL mode safe on a network drive?", engine: "perplexity" });
```

An engine may want you to sign in. Type `/greedy-visible` in Pi, sign in there
once, and ask again.

## Documentation

| | |
| --- | --- |
| [Setup](docs/setup.md) | Install it in Pi, Pi Roam, an MCP client or a terminal; sign in |
| [Usage](docs/usage.md) | Parameters, engines, results, and choosing who is asked |
| [Research](docs/research.md) | Cited reports: how much effort, and which files you get |
| [Settings and Chrome](docs/runtime.md) | Environment variables, commands, one search at a time |
| [Troubleshooting](docs/troubleshooting.md) | Sign-ins, challenges, time limits, a port in use |
| [Contributing](CONTRIBUTING.md) | Change the code; agents start at [AGENTS.md](AGENTS.md) |

[MIT License](LICENSE)

## Contributors

Thanks goes to these wonderful people:

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
<tbody>
<tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/wastedC"><img src="https://avatars.githubusercontent.com/u/917574?v=4" width="100px;" alt=""/><br /><sub><b>wastedC</b></sub></a><br /><a href="#code-wastedC" title="Code">💻</a> <a href="#ideas-wastedC" title="Ideas & Planning">🤔</a> <a href="#maintenance-wastedC" title="Maintenance">🚧</a> <a href="#review-wastedC" title="Reviewed Pull Requests">👀</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/apmantza"><img src="https://avatars.githubusercontent.com/u/247365598?v=4" width="100px;" alt=""/><br /><sub><b>Apostolos Mantzaris</b></sub></a><br /><a href="#code-apmantza" title="Code">💻</a> <a href="#doc-apmantza" title="Documentation">📖</a> <a href="#ideas-apmantza" title="Ideas & Planning">🤔</a> <a href="#maintenance-apmantza" title="Maintenance">🚧</a> <a href="#review-apmantza" title="Reviewed Pull Requests">👀</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/apps/dependabot"><img src="https://avatars.githubusercontent.com/in/29110?v=4" width="100px;" alt=""/><br /><sub><b>Dependabot</b></sub></a><br /><a href="#maintenance-dependabot[bot]" title="Maintenance">🚧</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/peyloride"><img src="https://avatars.githubusercontent.com/u/10589068?v=4" width="100px;" alt=""/><br /><sub><b>peyloride</b></sub></a><br /><a href="#bug-peyloride" title="Bug reports">🐛</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/hypnoglow"><img src="https://avatars.githubusercontent.com/u/4853075?v=4" width="100px;" alt=""/><br /><sub><b>hypnoglow</b></sub></a><br /><a href="#bug-hypnoglow" title="Bug reports">🐛</a></td>
    </tr>
</tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->
<!-- ALL-CONTRIBUTORS-LIST:END -->

If you land a pull request or report an issue that gets fixed, we'll add you here.
