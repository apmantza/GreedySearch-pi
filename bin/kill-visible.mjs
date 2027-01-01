#!/usr/bin/env node
// kill-visible.mjs — stop GreedySearch's own Chrome, as `visible.mjs --kill` does.

import { chromeCommand } from "../src/search/launcher.mjs";

await chromeCommand("--kill");
