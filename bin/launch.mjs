#!/usr/bin/env node
// launch.mjs — start, stop or look up GreedySearch's own Chrome.
//
// Usage:
//   node bin/launch.mjs --headless — start Chrome without a window (the default)
//   node bin/launch.mjs --kill     — stop it
//   node bin/launch.mjs --status   — check if it is running
//
// GREEDY_SEARCH_VISIBLE=1 without --headless starts it with a window, as bin/visible.mjs does.

import { chromeCommand } from "../src/search/launcher.mjs";

const flag = process.argv[2];
await chromeCommand(flag, {
	visible: process.env.GREEDY_SEARCH_VISIBLE === "1" && flag !== "--headless",
});
