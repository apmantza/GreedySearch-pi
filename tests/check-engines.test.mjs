// scripts/check-engines.mjs: what counts as a broken engine. The real script, with stand-ins for Chrome and the engines.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { projectCopy, ROOT } from "./helpers.mjs";

const copy = projectCopy("src");
mkdirSync(copy.path("extractors"));
cpSync(join(ROOT, "scripts", "check-engines.mjs"), copy.path("scripts", "check-engines.mjs"));
const log = copy.path("log");
const said = (what) => `appendFileSync(${JSON.stringify(log)}, ${what} + "\\n")`;
writeFileSync(
	copy.path("src", "search", "chrome.mjs"),
	`import { appendFileSync } from "node:fs";
	export const probeGreedyChrome = async () => process.env.WAS_RUNNING === "1";
	export const ensureChrome = async () => { if (process.env.NO_CHROME) throw new Error("Chrome not found."); ${said(`"start, visible: " + process.env.GREEDY_SEARCH_VISIBLE`)}; };
	export const openNewTab = async (url) => url;
	export const closeTab = async (tab) => ${said(`"close " + tab`)};`,
);
writeFileSync(
	copy.path("src", "search", "launcher.mjs"),
	`import { appendFileSync } from "node:fs";\nexport const stopChrome = async () => ${said(`"stop"`)};`,
);
writeFileSync(copy.path("src", "search", "turn.mjs"), "export const takeTurn = async () => {};");

const answers = (answer, sources = []) => `console.log(${JSON.stringify(JSON.stringify({ answer, sources }))})`;
const RIGHT = answers("John Jumper and others", [{ url: "https://example.com" }]);
const NO_SOURCES = answers("John Jumper and others");
const FILES = ["perplexity", "google-ai", "chatgpt", "gemini", "semantic-scholar"];

/** In place of the system's name lookup, so that these tests need no connection. */
const dns = (lookup) =>
	`--import=data:text/javascript,${encodeURIComponent(`import d from"node:dns/promises";import{syncBuiltinESMExports as s}from"node:module";d.lookup=${lookup};s()`)}`;

/** Runs the check with these engines' answers in place of right ones. */
function check(args = [], changed = {}, env = {}) {
	for (const file of FILES) writeFileSync(copy.path("extractors", `${file}.mjs`), changed[file] ?? RIGHT);
	writeFileSync(log, "");
	const { status, stdout } = spawnSync(process.execPath, [copy.path("scripts", "check-engines.mjs"), ...args], {
		encoding: "utf8",
		env: { ...process.env, NODE_OPTIONS: dns("async()=>{}"), ...env },
	});
	return { status, failed: stdout.match(/^FAILED.*/gm) ?? [], lines: stdout.trim().split("\n"), log: readFileSync(log, "utf8") };
}

test("everyone answers: ends with 0, closes its tabs and the Chrome it started, and opens no window", () => {
	const { status, failed, lines, log } = check([], {}, { GREEDY_SEARCH_VISIBLE: "1" });
	assert.deepEqual([status, failed, lines.length], [0, [], FILES.length]);
	assert.match(log, /^start, visible: undefined\n/);
	assert.equal(log.match(/^close /gm).length, FILES.length);
	assert.match(log, /stop\n$/);
});

// Recurrence: Perplexity's "Sign up and repeat your request." came back as its answer, with no error.
test("wrong answers, missing sources and errors are failures, each with its reason", () => {
	const { status, failed } = check([], {
		perplexity: answers("Sign up and repeat your request."),
		"google-ai": NO_SOURCES,
		chatgpt: `console.error("[chatgpt] stage: nav (+5ms)\\nError: ChatGPT wants a sign-in"); process.exitCode = 1`,
	});
	assert.equal(status, 1);
	assert.deepEqual(failed, [
		'FAILED  Perplexity: a wrong answer: "Sign up and repeat your request."',
		"FAILED  Google AI: an answer without its sources",
		"FAILED  ChatGPT: ChatGPT wants a sign-in",
	]);
});

test("ChatGPT and Gemini may answer without searching, so without sources: not a failure", () =>
	assert.equal(check([], { chatgpt: NO_SOURCES, gemini: NO_SOURCES }).status, 0));

test("only the named engines, by any name, and a Chrome that already ran stays", () => {
	const { status, lines, log } = check(["gem", "s2"], {}, { WAS_RUNNING: "1" });
	assert.equal(status, 0);
	assert.deepEqual(lines.map((line) => line.replace(/ \(.*/, "")), ["ok      Gemini", "ok      Semantic Scholar"]);
	assert.doesNotMatch(log, /stop/);
});

test("an unknown engine is refused before anything starts", () => {
	const { status, log } = check(["gogle"]);
	assert.deepEqual([status, log], [2, ""]);
});

// Recurrence: a timer that catches up when the computer wakes reported every engine as broken.
test("no connection: says so, blames no engine and starts nothing", () => {
	const { status, lines, log } = check([], {}, { NODE_OPTIONS: dns('async()=>{throw new Error("ENOTFOUND")}') });
	assert.deepEqual([status, lines, log], [2, ["Nothing was checked: there is no internet connection."], ""]);
});

test("one engine's address is gone: the engines are still asked", () =>
	assert.equal(check([], {}, { NODE_OPTIONS: dns('async(h)=>{if(h.includes("perplexity"))throw 1}') }).lines.length, FILES.length));

test("no Chrome: says why", () => {
	const { status, lines } = check([], {}, { NO_CHROME: "1" });
	assert.deepEqual([status, lines], [2, ["Nothing was checked: Chrome not found."]]);
});
