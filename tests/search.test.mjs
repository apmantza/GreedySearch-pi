// bin/search.mjs: the whole program, with stand-ins for Chrome, the network and the engines' pages.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { projectCopy, ROOT } from "./helpers.mjs";

const copy = projectCopy("src");
cpSync(join(ROOT, "bin", "search.mjs"), copy.path("bin", "search.mjs"));
for (const folder of ["extractors", "home", "tmp"]) mkdirSync(copy.path(folder));

// Everything the stand-ins are told to do is a line in this file.
const log = copy.path("log");
writeFileSync(
	copy.path("src", "log.mjs"),
	`import { appendFileSync } from "node:fs";
	export const log = (...did) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(did) + "\\n");`,
);
const standIn = (file, code) =>
	writeFileSync(copy.path("src", "search", file), `import { log } from "../log.mjs";\n${code}`);
standIn(
	"chrome.mjs",
	`let tabs = 0;
	export const cdp = async () => "";
	export const touchActivity = () => {};
	export const ensureChrome = async () => log("chrome", process.env.GREEDY_SEARCH_VISIBLE === "1" ? "visible" : "headless");
	export const killHeadlessChrome = async () => log("chrome", "stop");
	export const openNewTab = async () => "tab" + ++tabs;
	export const closeTab = async (tab) => log("close", tab);
	export const closeTabs = async (tabs) => { for (const tab of tabs) await closeTab(tab); };`,
);
standIn("challenge-detect.mjs", "export const waitForChallengeCleared = async () => ({ cleared: false });");
standIn("turn.mjs", "export const takeTurn = async () => {};");
standIn("minimize.mjs", "export const minimizeViaCDP = async () => {};");
standIn("research.mjs", `export const runResearchMode = async (options) => (log("research", options), {});`);
standIn(
	"cdp-broker.mjs",
	"export const cdpIsAvailable = async () => false;\nexport const ensureWarmPool = async () => {};\nexport const warmPoolStats = () => ({});",
);
standIn(
	"fetch-source.mjs",
	"export const fetchMultipleSources = async () => [];\nexport const fetchTopSource = async (url) => ({ url });",
);
for (const file of ["perplexity", "google-ai", "chatgpt", "gemini", "semantic-scholar"])
	writeFileSync(
		copy.path("extractors", `${file}.mjs`),
		`import { readFileSync } from "node:fs";
		import { log } from "../src/log.mjs";
		const query = readFileSync(0, "utf8");
		log("ask", ${JSON.stringify(file)}, query, process.argv.slice(3));
		console.log(JSON.stringify({ answer: "${file} says hi", sources: [] }));`,
	);

/** Runs the program. `did(what)` gives what the stand-ins of that name were told, in order. */
function search(args, { input = "", env = {} } = {}) {
	rmSync(log, { force: true });
	const { status, stdout, stderr } = spawnSync(process.execPath, [copy.path("bin", "search.mjs"), ...args], {
		cwd: copy.path(),
		encoding: "utf8",
		input,
		env: {
			...process.env,
			GREEDY_SEARCH_VISIBLE: "",
			GREEDY_SEARCH_LOCALE: "",
			HOME: copy.path("home"),
			USERPROFILE: copy.path("home"),
			TMPDIR: copy.path("tmp"),
			TEMP: copy.path("tmp"),
			...env,
		},
	});
	const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
	return {
		status,
		stdout,
		stderr,
		did: (what) => lines.filter(([name]) => name === what).map(([, ...rest]) => rest),
	};
}

// Recurrence: every flag was listed by hand a second time to keep it out of the question, and --research-scale was not.
for (const [args, asked] of [
	[["all", "what is Redis", "--research", "--research-scale", "quick"], "what is Redis"],
	[["all", "--research-scale", "quick", "--research", "what", "is", "Redis"], "what is Redis"],
	[["--depth", "research", "all", "what is Redis"], "what is Redis"],
])
	test(`the question keeps no flag or its value: ${args.join(" ")}`, () =>
		assert.equal(search(args).did("research")[0]?.[0].query, asked));

// Recurrence: the engine was "the first word without dashes", so here it was "de", and no source was fetched.
test("a flag's value before the engine is not taken for the engine", () => {
	const { stderr } = search(["--locale", "de", "all", "what is Redis", "--synthesize"]);
	assert.match(stderr, /^PROGRESS:synthesis:start$/m);
});

// --out was missing from --help, whose tables now decide what is a flag.
test("--out writes the answer to that file, and is not part of the question", () => {
	const { did } = search(["g", "what is Redis", "--out", "answer.json"]);
	assert.equal(did("ask")[0][1], "what is Redis");
	assert.match(JSON.parse(readFileSync(copy.path("answer.json"), "utf8")).answer, /says hi/);
});

test("words that look like unknown flags are part of the question", () =>
	assert.equal(search(["g", "--watch", "in node"]).did("ask")[0][1], "--watch in node"));

test("an unknown engine is refused before Chrome starts", () => {
	const { status, stderr, did } = search(["gogle", "what is Redis"]);
	assert.equal(status, 1);
	assert.match(stderr, /Unknown engine: "gogle"/);
	assert.deepEqual(did("chrome"), []);
});
