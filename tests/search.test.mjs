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
	let mode;
	export const ensureChrome = async () => {
		if (process.env.GREEDY_SEARCH_RESEARCH_CHILD && mode) return; // as the real one does
		const wanted = process.env.GREEDY_SEARCH_VISIBLE === "1" ? "visible" : "headless";
		if (wanted === process.env.NO_CHROME) throw new Error("launch.mjs failed");
		if (wanted !== mode) log("chrome", (mode = wanted));
	};
	export const killChrome = async () => { mode = undefined; };
	export const openNewTab = async (url) => (log("open", "tab" + ++tabs, url), "tab" + tabs);
	export const closeTab = async (tab) => log("close", tab);
	export const closeTabs = async (tabs) => { for (const tab of tabs) await closeTab(tab); };`,
);
standIn("challenge-detect.mjs", `export const waitForChallengeCleared = async (tab, { atMostMs }) => (log("wait", tab, atMostMs), process.env.SOLVED === "1");`);
standIn("turn.mjs", "export const takeTurn = async () => {};");
standIn("minimize.mjs", `export const minimizeViaCDP = async () => log("minimize");`);
standIn("research.mjs", `export const runResearchMode = async (options) => (log("research", options), {});`);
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
		const before = readFileSync(${JSON.stringify(log)}, "utf8").split('["ask","${file}"').length - 1;
		log("ask", ${JSON.stringify(file)}, query, process.argv.slice(3), process.env.GREEDY_SEARCH_VISIBLE === "1" ? "visible" : "headless");
		const turns = JSON.parse(process.env.ANSWERS || "{}")["${file}"] ?? ["ok"];
		const blockedBy = turns[Math.min(before, turns.length - 1)];
		if (blockedBy === "slow") setTimeout(() => {}, 10_000);
		else if (blockedBy === "ok") console.log(JSON.stringify({ answer: "${file} says hi", sources: [] }));
		else {
			console.log(JSON.stringify({ error: blockedBy, _envelope: { blockedBy } }));
			console.error("Error: " + blockedBy);
			process.exitCode = 1;
		}`,
	);

// So short that only an engine that is given its full time answers.
const engines = copy.path("src", "engines.mjs");
writeFileSync(engines, readFileSync(engines, "utf8").replaceAll("fastTimeLimitMs: 35_000", "fastTimeLimitMs: 1"));

// And an engine that is asked again leaves 1.5 seconds rather than a minute.
const timeLimit = copy.path("src", "time-limit.mjs");
writeFileSync(
	timeLimit,
	readFileSync(timeLimit, "utf8").replace("= 60_000", "= 1500").replace("= 30_000", "= 500").replace("= 10_000", "= 300"),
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

// A blocked engine is asked again in a window. One engine or all: the same rules.
//
// Recurrence: each had its own copy of this. Alone, an engine that turned out to want a sign-in was still waited for,
// for five minutes. With all, a solved challenge whose page then failed was neither an error nor left open.
const WALL = "login-required";
const CHECK = "verification";
const seen = ({ did }) => {
	const closed = did("close").flat();
	return {
		chrome: did("chrome").flat(),
		asked: did("ask").filter(([name]) => name === "perplexity").map(([, , , mode]) => mode),
		waited: did("wait").length,
		leftOpen: did("open").map(([tab]) => tab).filter((tab) => !closed.includes(tab)).length,
	};
};
for (const engine of ["perplexity", "all"]) {
	const ask = (perplexity, env = {}) => {
		const run = search([engine, "what is Redis", "--inline"], { env: { ANSWERS: JSON.stringify({ perplexity }), ...env } });
		const json = run.stdout ? JSON.parse(run.stdout) : {};
		return { ...run, json, result: engine === "all" ? json.perplexity : json };
	};
	const HEADLESS_AGAIN = ["headless", "visible", "headless"];

	test(`${engine}: a blocked engine answers in a window, and Chrome is headless again`, () => {
		const run = ask([CHECK, "ok"]);
		assert.equal(run.result.answer, "perplexity says hi");
		assert.deepEqual(seen(run), { chrome: HEADLESS_AGAIN, asked: ["headless", "visible"], waited: 0, leftOpen: 0 });
		assert.match(run.stderr, /^PROGRESS:perplexity:done$/m);
	});

	// Recurrence: a search within a research run uses the Chrome it finds, so unless that is stopped there is no window.
	test(`${engine}: the same within a research run`, () =>
		assert.deepEqual(seen(ask([CHECK, "ok"], { GREEDY_SEARCH_RESEARCH_CHILD: "1" })).asked, ["headless", "visible"]));

	// On a server without a screen.
	test(`${engine}: when no window can open, the search ends with what it has`, () => {
		const run = ask([CHECK], { NO_CHROME: "visible" });
		assert.match(run.stderr, /^Error: verification$/m);
		assert.equal(run.status, engine === "all" ? 0 : 1);
		if (engine === "all") assert.equal(run.json.gemini.answer, "gemini says hi");
		assert.deepEqual(seen(run).chrome, ["headless", "headless"]);
	});

	// Solving a challenge can navigate the page away under the first try; the second finds the cookies it left.
	test(`${engine}: a second try in the window comes before asking for help`, () =>
		assert.deepEqual(seen(ask([CHECK, CHECK, "ok"])), {
			chrome: HEADLESS_AGAIN, asked: ["headless", "visible", "visible"], waited: 0, leftOpen: 0,
		}));

	test(`${engine}: no window for an engine that wants a sign-in`, () => {
		const run = ask([WALL]);
		assert.equal(run.status, engine === "all" ? 0 : 1);
		assert.deepEqual(seen(run), { chrome: ["headless"], asked: ["headless"], waited: 0, leftOpen: 0 });
	});

	test(`${engine}: a sign-in page in the window is an error, not something to wait for`, () => {
		const run = ask([CHECK, WALL]);
		assert.deepEqual(seen(run), { chrome: HEADLESS_AGAIN, asked: ["headless", "visible"], waited: 0, leftOpen: 0 });
		assert.equal(run.json._needsHumanVerification, undefined);
		assert.match(run.stderr, /login-required/);
	});

	test(`${engine}: when somebody solves the challenge, the search goes on`, () => {
		const run = ask([CHECK, CHECK, CHECK, "ok"], { SOLVED: "1" });
		assert.equal(run.result.answer, "perplexity says hi");
		assert.deepEqual(seen(run), {
			chrome: HEADLESS_AGAIN, asked: ["headless", "visible", "visible", "visible"], waited: 1, leftOpen: 0,
		});
		// Said before the wait, or nobody would know to look at the window.
		assert.match(run.stderr, /^PROGRESS:perplexity:needs-human$[^]*^PROGRESS:perplexity:done$/m);
	});

	test(`${engine}: a search that had a window from the start doesn't try again`, () => {
		const run = ask([CHECK], { GREEDY_SEARCH_VISIBLE: "1" });
		assert.deepEqual(seen(run), { chrome: ["visible"], asked: ["visible"], waited: 0, leftOpen: 0 });
	});

	for (const [name, env, tries] of [["nobody solves it", {}, 3], ["it stays blocked after that", { SOLVED: "1" }, 4]])
		test(`${engine}: the window stays open when ${name}`, () => {
			const run = ask([CHECK], env);
			assert.equal(run.status, 0);
			assert.deepEqual(run.json._needsHumanVerification.engines, ["perplexity"]);
			assert.equal(run.result.error, "Error: verification");
			assert.deepEqual(seen(run).chrome, ["headless", "visible"]);
			assert.equal(seen(run).asked.length, tries);
			assert.equal(seen(run).leftOpen, 1);
			assert.doesNotMatch(run.stderr, /PROGRESS:perplexity:error/);
			// Recurrence: it was minimized right after the user was asked to solve what is in it.
			assert.deepEqual(run.did("minimize"), []);
			if (engine === "all") assert.equal(run.json.gemini.answer, "gemini says hi");
		});
}

// Recurrence (#57): trying a blocked engine again could take eight minutes. Pi stops a search after five, and then the
// answers of the other engines were lost too.
for (const [name, turns, limitMs, modes] of [
	["a blocked engine that hangs in the window", [CHECK, "slow"], 5000, ["headless", "visible"]],
	["an engine that hangs the second time", [CHECK, CHECK, "slow"], 5000, ["headless", "visible", "visible"]],
	["an engine that hangs from the start", ["slow"], 3000, ["headless"]],
])
	test(`${name} does not cost the other answers`, () => {
		const started = Date.now();
		const { stdout, stderr, did } = search(["all", "what is Redis", "--inline", "--synthesize"], {
			env: { ANSWERS: JSON.stringify({ perplexity: turns }), GREEDY_SEARCH_TIMEOUT_MS: String(limitMs) },
		});
		// The program itself needs a moment to start, before its clock does.
		assert.ok(Date.now() - started < limitMs + 1000);
		const result = JSON.parse(stdout);
		assert.equal(result.google.answer, "google-ai says hi");
		assert.match(result.perplexity.error, /timed out/);
		assert.deepEqual(seen({ did }).asked, modes);
		assert.equal(did("wait").length, 0);
		const inWindow = modes.includes("visible");
		assert.equal(did("chrome").flat().includes("visible"), inWindow, "no window without time to use it");
		if (inWindow) assert.doesNotMatch(stderr, /Synthesis failed/);
	});

test("waiting for somebody leaves time to ask once more, and for the answer", () => {
	const wait = (env) =>
		search(["all", "what is Redis", "--inline"], { env: { ANSWERS: JSON.stringify({ perplexity: [CHECK] }), ...env } }).did("wait")[0][1];
	assert.ok(wait({ GREEDY_SEARCH_TIMEOUT_MS: "20000" }) <= 20_000 - 1500 - 500);
	assert.ok(wait({}) > 200_000);
});

// Recurrence: the engines' answers were cut to previews of 300 characters, and only those were combined.
for (const [flags, previews] of [["", 4], ["--full", 0], ["--synthesize", 0]])
	test(`all ${flags}: ${previews ? "gives previews" : "asks for whole answers"}`, () => {
		const asked = search(["all", "what is Redis", ...flags.split(" ").filter(Boolean)]).did("ask").slice(0, 4);
		assert.equal(asked.filter(([, , args]) => args.includes("--short")).length, previews);
	});

test("--fast shortens the time of all engines, but not of one asked alone", () => {
	assert.match(JSON.parse(search(["all", "what is Redis", "--fast", "--inline"]).stdout).gemini.error, /timed out/);
	assert.equal(JSON.parse(search(["gemini", "what is Redis", "--fast", "--inline"]).stdout).answer, "gemini says hi");
});

test("an engine that is never retried fails without a window", () => {
	const run = search(["google", "what is Redis"], { env: { ANSWERS: JSON.stringify({ "google-ai": [CHECK] }) } });
	assert.equal(run.status, 1);
	assert.deepEqual(run.did("chrome"), [["headless"]]);
	assert.equal(run.stderr.match(/Error: verification/g).length, 1);
});

for (const [name, flags, env] of [["--visible", ["--visible"], {}], ["GREEDY_SEARCH_VISIBLE", [], { GREEDY_SEARCH_VISIBLE: "1" }]])
	test(`a window asked for with ${name} is minimized after the search`, () =>
		assert.equal(search(["google", "what is Redis", ...flags], { env }).did("minimize").length, 1));

// Recurrence: a pool opened one more tab per engine that nothing used or closed: 9 tabs after two searches.
// An engine asked alone left its page open too.
for (const engine of ["all", "gemini"])
	test(`${engine}: every tab that a search opens is its own, and closed after it`, () => {
		const { did } = search([engine, "what is Redis", "--inline"]);
		const opened = did("open").map(([tab]) => tab);
		assert.deepEqual(did("close").flat().sort(), opened.sort());
		assert.deepEqual(did("ask").map(([, , args]) => args[args.indexOf("--tab") + 1]).sort(), opened);
	});
