#!/usr/bin/env node

// search.mjs — asks one engine, all of them, or runs research. `--help` lists the engines and flags.
//
// Output: JSON to stdout or a file, progress and errors to stderr

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findEngine } from "../src/engines.mjs";
import { parseSearchArgs } from "../src/search/args.mjs";
import { askEngines } from "../src/search/ask-engines.mjs";
import { ensureChrome, touchActivity } from "../src/search/chrome.mjs";
import { GREEDY_PORT, SYNTHESIZER } from "../src/search/constants.mjs";
import { askCouncil, needsHumanVerification } from "../src/search/council.mjs";
import { fetchTopSource } from "../src/search/fetch-source.mjs";
import { minimizeViaCDP } from "../src/search/minimize.mjs";
import { writeOutput } from "../src/search/output.mjs";
import { normalizeQuery } from "../src/search/query.mjs";
import { runResearchMode } from "../src/search/research.mjs";
import { normalizeSynthesizer } from "../src/search/synthesis-runner.mjs";
import { takeTurn } from "../src/search/turn.mjs";
import { startClock } from "../src/time-limit.mjs";
import { ENGINES_TEXT_CLI, renderCliHelp } from "../src/tool-contract.mjs";

const CONFIG_DIR = join(homedir(), ".config", "greedysearch");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

function loadUserConfig() {
	try {
		if (existsSync(CONFIG_FILE)) {
			return JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
		}
	} catch {
		// Ignore errors
	}
	return {};
}

/** Read query/prompt from stdin (used with --stdin to avoid command-line leakage) */
async function readStdin() {
	return new Promise((resolve) => {
		let data = "";
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (chunk) => (data += chunk));
		process.stdin.on("end", () => resolve(data.trim()));
		if (process.stdin.isTTY) resolve("");
	});
}

/** Whether the user chose to see Chrome, rather than a retry that needed a window. */
let userWantsWindow = false;

async function main() {
	const args = process.argv.slice(2);
	if (args.length < 2 || args[0] === "--help") {
		process.stderr.write(
			`${[
				'Usage: node search.mjs <engine> "<query>"',
				"",
				`Engines: ${ENGINES_TEXT_CLI}`,
				"",
				renderCliHelp(),
				"",
				"Examples:",
				'  node search.mjs all "Node.js streams"              # Grounded: engines + fetched sources',
				'  node search.mjs all "Node.js streams" --synthesize # Add Gemini synthesis',
				'  node search.mjs all "quick check" --fast           # Legacy fast: no sources/synthesis',
				'  node search.mjs all "browser automation" --research --breadth 3 --iterations 2',
				'  node search.mjs p "what is memoization"            # Single engine search',
			].join("\n")}\n`,
		);
		process.exit(1);
	}

	const request = parseSearchArgs(args);
	const { engine, inline, outFile } = request;
	if (!request.research && engine !== "all" && !findEngine(engine)) {
		process.stderr.write(
			`Unknown engine: "${engine}"\nAvailable: ${ENGINES_TEXT_CLI}\n`,
		);
		process.exit(1);
	}
	for (const notice of request.notices)
		process.stderr.write(`[greedysearch] ${notice}\n`);

	if (
		request.visible ||
		process.env.GREEDY_SEARCH_ALWAYS_VISIBLE === "1"
	) {
		process.env.GREEDY_SEARCH_VISIBLE = "1";
		process.env.GREEDY_SEARCH_ALWAYS_VISIBLE = "1";
		delete process.env.GREEDY_SEARCH_HEADLESS;
	} else if (process.env.GREEDY_SEARCH_VISIBLE !== "1") {
		// Establish the desired mode BEFORE ensureChrome() so a stale visible
		// recovery browser is switched back to headless before research planning
		// and Gemini synthesis tabs are opened.
		process.env.GREEDY_SEARCH_HEADLESS = "1";
	}

	userWantsWindow = process.env.GREEDY_SEARCH_VISIBLE === "1";

	// A research child searches within its parent's turn.
	if (!process.env.GREEDY_SEARCH_RESEARCH_CHILD) {
		await takeTurn();
		process.stderr.write("PROGRESS:turn:start\n");
	}
	if (!request.research) startClock();
	try {
		await ensureChrome();
	} catch (error) {
		// What to do about it, without a stack trace around it. Ends here: what runs on that port may not be ours to touch.
		process.stderr.write(`[greedysearch] ${error.message}\n`);
		process.exit(1);
	}

	// Track activity for headless idle timeout
	touchActivity();

	const locale =
		request.locale ||
		process.env.GREEDY_SEARCH_LOCALE ||
		loadUserConfig().locale ||
		"en";
	const query = request.stdin ? await readStdin() : request.query;

	if (request.research) {
		if (engine !== "all") {
			process.stderr.write(
				`[greedysearch] Research mode uses all engines; ignoring engine "${engine}".\n`,
			);
		}
		const out = await runResearchMode({
			query: normalizeQuery(query),
			breadth: request.breadth,
			iterations: request.iterations,
			maxSources: request.maxSources,
			locale,
			writeBundle: request.writeBundle,
			researchOutDir: request.researchOutDir,
		});
		writeOutput(out, outFile, {
			inline,
			synthesize: true,
			query,
		});
		return;
	}

	const output = (out) =>
		writeOutput(out, outFile, {
			inline,
			synthesize: request.synthesize,
			query,
		});
	const options = {
		...request,
		locale,
		synthesizer: normalizeSynthesizer(request.synthesizer ?? SYNTHESIZER),
	};
	if (engine === "all") return output(await askCouncil(query, options));

	const asked = findEngine(engine);
	const { results, needsHuman } = await askEngines(
		[asked],
		normalizeQuery(query),
		// --fast is for "all": one engine keeps its full time.
		{ ...options, fast: false },
	);
	const result = results[asked];
	if (needsHuman.length)
		return output({
			query,
			error: result.error,
			_needsHumanVerification: needsHumanVerification(needsHuman),
		});
	// It has said why on stderr.
	if (result.error) process.exit(1);
	if (request.topSource && result.sources?.length > 0)
		result.topSource = await fetchTopSource(result.sources[0].url);
	output(result);
}

main().finally(async () => {
	touchActivity();
	// Out of the way again. A window that waits for somebody to solve a challenge stays in front.
	if (userWantsWindow) await minimizeViaCDP(GREEDY_PORT);
});
