#!/usr/bin/env node
// gschrome.mjs — start, stop or look up GreedySearch's own Chrome, by command name.

import { chromeCommand } from "../src/search/launcher.mjs";

const COMMANDS = {
	"launch-headless": [undefined, { visible: false }],
	"launch-visible": [undefined, { visible: true }],
	kill: ["--kill"],
	status: ["--status"],
};

const name = process.argv[2];
if (Object.hasOwn(COMMANDS, name ?? "")) {
	await chromeCommand(...COMMANDS[name]);
} else {
	console.log(
		`Usage: node bin/gschrome.mjs <${Object.keys(COMMANDS).join("|")}>`,
	);
	process.exitCode = 1;
}
