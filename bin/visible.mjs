#!/usr/bin/env node
// visible.mjs — start GreedySearch's own Chrome with a window.
//
// Usage:
//   node bin/visible.mjs          — start it, in place of one without a window
//   node bin/visible.mjs --kill   — stop it
//   node bin/visible.mjs --status — check if it is running
//
// Use this when engines get blocked by bot detection and you need
// to solve a CAPTCHA or sign in by hand.

import { chromeCommand } from "../src/search/launcher.mjs";

await chromeCommand(process.argv[2], { visible: true });
