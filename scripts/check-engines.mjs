#!/usr/bin/env node
// scripts/check-engines.mjs — Does every engine still answer?
//
//   node scripts/check-engines.mjs              # all of src/engines.mjs
//   node scripts/check-engines.mjs google gem   # only these
//
// Asks each engine the same question, in headless Chrome and one at a time, and
// ends with 1 when one fails, or 2 when it could not ask. It never opens a window, so it can run on a
// schedule (see docs/development.md); a search would retry in a visible Chrome.

import { lookup } from "node:dns/promises";
import { ENGINE_NAMES, ENGINES, findEngine } from "../src/engines.mjs";
import {
	closeTab,
	ensureChrome,
	openNewTab,
	probeGreedyChrome,
} from "../src/search/chrome.mjs";
import { stopChrome } from "../src/search/launcher.mjs";
import { runExtractor } from "../src/search/run-extractor.mjs";
import { takeTurn } from "../src/search/turn.mjs";

// Semantic Scholar matches words, and lists this title first. The names are not in
// the question, and are written the same in every language.
const QUESTION =
	"Who wrote Highly accurate protein structure prediction with AlphaFold?";
const AUTHORS = /Jumper|Hassabis/;

/** What is wrong with the engine's answer, or undefined. */
function wrongWith(engine, { answer, sources }) {
	if (!AUTHORS.test(answer))
		return `a wrong answer: ${JSON.stringify(String(answer).slice(0, 200))}`;
	if (ENGINES[engine].citesSources && !sources?.length)
		return "an answer without its sources";
}

async function check(engine) {
	let tab;
	try {
		tab = await openNewTab(ENGINES[engine].url);
		return wrongWith(engine, await runExtractor(engine, QUESTION, { tab }));
	} catch ({ message }) {
		// An extractor's message is all it logged; its own error says what to do.
		return message.match(/^Error: (.+)/m)?.[1] ?? message.split("\n")[0];
	} finally {
		if (tab) await closeTab(tab);
	}
}

const asked = process.argv.slice(2);
const unknown = asked.filter((word) => !findEngine(word));
if (unknown.length > 0) {
	console.error(
		`Unknown: ${unknown.join(", ")}. Engines: ${ENGINE_NAMES.join(", ")}`,
	);
	process.exit(2);
}

delete process.env.GREEDY_SEARCH_VISIBLE;
delete process.env.GREEDY_SEARCH_ALWAYS_VISIBLE;
process.env.GREEDY_SEARCH_HEADLESS = "1";
process.env.GREEDY_SEARCH_CHILD_STDERR = "0";

/** On stdout as well as the results: a notification shows what is there. */
function notChecked(why) {
	console.log(`Nothing was checked: ${why}`);
	process.exit(2);
}

const engines = asked.length > 0 ? asked.map(findEngine) : ENGINE_NAMES;
await Promise.any(
	engines.map((engine) => lookup(new URL(ENGINES[engine].url).hostname)),
).catch(() => notChecked("there is no internet connection."));

await takeTurn();
const wasRunning = await probeGreedyChrome();
await ensureChrome().catch((error) => notChecked(error.message));
let failed = false;
for (const engine of engines) {
	const started = Date.now();
	const problem = await check(engine);
	const seconds = Math.round((Date.now() - started) / 1000);
	console.log(
		problem
			? `FAILED  ${ENGINES[engine].label}: ${problem}`
			: `ok      ${ENGINES[engine].label} (${seconds}s)`,
	);
	failed ||= Boolean(problem);
}
if (!wasRunning) await stopChrome();
process.exit(failed ? 1 : 0);
