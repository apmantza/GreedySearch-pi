// The table of engines, and the user's choice from it in ~/.pi/greedyconfig.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectCopy, ROOT, tempDir } from "./helpers.mjs";

/** What the search makes of a greedyconfig. */
function configured(settings) {
	const home = tempDir();
	mkdirSync(join(home, ".pi"));
	writeFileSync(join(home, ".pi", "greedyconfig"), JSON.stringify(settings));
	const constants = pathToFileURL(join(ROOT, "src", "search", "constants.mjs")).href;
	const { stdout, stderr } = spawnSync(
		process.execPath,
		["--input-type=module", "-e", `const c = await import("${constants}"); console.log(JSON.stringify([c.ALL_ENGINES, c.SYNTHESIZER]))`],
		{ encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } },
	);
	const [engines, synthesizer] = JSON.parse(stdout);
	return { engines, synthesizer, said: stderr };
}

// Recurrence: an alias was kept as it was written, so that engine had no visible retry, no progress in Pi, and its
// answer under a name that the tool does not declare. Written both ways, it was asked twice.
test("greedyconfig: engines and synthesizer by any of their names", () => {
	const { engines, synthesizer } = configured({ engines: ["p", "s2", "Perplexity"], synthesizer: "gpt" });
	assert.deepEqual(engines, ["perplexity", "semantic-scholar"]);
	assert.equal(synthesizer, "chatgpt");
});

// Recurrence: names that every JavaScript object has, such as this one, passed as engines.
test("greedyconfig: unknown engines are left out and named", () => {
	const { engines, said } = configured({ engines: ["google", "constructor", "gogle"] });
	assert.deepEqual(engines, ["google"]);
	assert.match(said, /constructor, gogle/);
});

describe("the table", async () => {
	const { COUNCIL, ENGINES, findEngine } = await import("../src/engines.mjs");

	for (const [name, { aliases, extractor }] of Object.entries(ENGINES))
		test(`${name}: has its extractor, and its names are its own`, () => {
			assert.ok(existsSync(join(ROOT, "extractors", extractor)), extractor);
			for (const word of [name, ...aliases]) assert.equal(findEngine(word), name, word);
		});

	test("the council is everyone but the paper search", () =>
		assert.deepEqual(COUNCIL, ["perplexity", "google", "chatgpt", "gemini"]));

	// The maintainer's choice, see AGENTS.md: Google is not to get one.
	test("who gets a visible retry", () =>
		assert.deepEqual(
			Object.keys(ENGINES).filter((name) => ENGINES[name].retryVisible),
			["perplexity", "chatgpt", "semantic-scholar"],
		));
});

// Recurrence: a new engine had to be added in up to ten files, and a forgotten one showed only when it was used.
describe("a new engine needs only an extractor and a row", () => {
	const copy = projectCopy("src");
	const table = copy.path("src", "engines.mjs");
	const start = "export const ENGINES = {";
	const row = {
		label: "Oracle",
		aliases: ["o"],
		extractor: "oracle.mjs",
		url: "https://oracle.example/",
		timeLimitMs: 1500,
		fastTimeLimitMs: 1500,
		inCouncil: true,
		retryVisible: true,
		canSynthesize: true,
	};
	writeFileSync(table, readFileSync(table, "utf8").replace(start, `${start} oracle: ${JSON.stringify(row)},`));
	mkdirSync(copy.path("extractors"));
	const log = copy.path("log");
	writeFileSync(
		copy.path("src", "search", "chrome.mjs"),
		`import { appendFileSync } from "node:fs";
		const log = (did) => appendFileSync(${JSON.stringify(log)}, did + " ");
		export const ensureChrome = async () => log("chrome");
		export const openNewTab = async (url) => (log("open " + url), "tab1");
		export const closeTab = async (tab) => log("close " + tab);`,
	);
	const answerWith = (code) => writeFileSync(copy.path("extractors", "oracle.mjs"), code);

	test("the tool and --help offer it", async () => {
		const contract = await copy.load("src", "tool-contract.mjs");
		assert.ok(contract.ENGINE_ENUM.includes("oracle"));
		assert.ok(contract.OUTPUT_SCHEMA.properties.oracle);
		assert.match(contract.TOOL_DESCRIPTION, /to Oracle, Perplexity/);
		assert.match(contract.ENGINES_TEXT_CLI, /oracle \(o\)/);
	});
	test("it is asked again in a visible Chrome", async () => {
		const { findBlockedEngines } = await copy.load("src", "search", "recovery.mjs");
		const blocked = { error: "Cloudflare verification" };
		assert.deepEqual(findBlockedEngines({ oracle: blocked, google: blocked }), ["oracle"]);
	});
	test("it is asked, and stopped at its time limit", async () => {
		const { runExtractor } = await copy.load("src", "search", "run-extractor.mjs");
		answerWith(`console.log(JSON.stringify({ answer: "42" }))`);
		assert.equal((await runExtractor("oracle", "q")).answer, "42");
		answerWith("setTimeout(() => {}, 20000)");
		await assert.rejects(runExtractor("oracle", "q"), /timed out/);
	});
	test("it can combine the answers", async () => {
		const { runSynthesisPrompt } = await copy.load("src", "search", "synthesis-runner.mjs");
		answerWith("console.log(JSON.stringify({ answer: process.argv.slice(2).join(' ') }))");
		assert.equal((await runSynthesisPrompt("o", "p")).answer, "--stdin --tab tab1");
		// Recurrence: research left a tab open for everything it asked Gemini.
		assert.equal(readFileSync(log, "utf8"), "chrome open https://oracle.example/ close tab1 ");
	});
	test("its tab is closed when it can't", async () => {
		const { runSynthesisPrompt } = await copy.load("src", "search", "synthesis-runner.mjs");
		writeFileSync(log, "");
		answerWith("process.exitCode = 1");
		await assert.rejects(runSynthesisPrompt("o", "p"));
		assert.match(readFileSync(log, "utf8"), /close tab1 $/);
	});
	// Recurrence: it was always asked headlessly, so a research run in a window closed that window for every question.
	test("it combines them in the window that the search runs in", async () => {
		const { runSynthesisPrompt } = await copy.load("src", "search", "synthesis-runner.mjs");
		answerWith("console.log(JSON.stringify({ answer: process.env.GREEDY_SEARCH_VISIBLE }))");
		process.env.GREEDY_SEARCH_VISIBLE = "1";
		try {
			assert.equal((await runSynthesisPrompt("o", "p")).answer, "1");
		} finally {
			delete process.env.GREEDY_SEARCH_VISIBLE;
		}
	});
});
