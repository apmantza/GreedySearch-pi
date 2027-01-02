// The rounds of a research run: what each one asks, and when they end. The real loop, with stand-ins for Gemini, the
// searches and the page reader.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { projectCopy } from "./helpers.mjs";

const copy = projectCopy("src", "extractors");
const stub = (file, code) => writeFileSync(copy.path("src", "search", file), code);
stub("synthesis-runner.mjs", "export const runGeminiPrompt = async (prompt) => ({ answer: JSON.stringify(globalThis.gemini(prompt)) });");
stub(
	"child-search.mjs",
	`export const runChildSearch = async (query) => {
		globalThis.searches.push(query);
		return { google: { answer: "A", sources: [{ url: (globalThis.site ?? "https://example.com/") + globalThis.searches.length, title: "T" }] } };
	};`,
);
stub("fetch-source.mjs", `export const fetchMultipleSources = async () => []; export const fetchSourceContent = async () => ({});`);
const { runResearchMode } = await copy.load("src", "search", "research.mjs");

const QUESTION = "Does creatine harm the kidneys?";
const KINDS = { plan: "You are planning", learn: "two combined research tasks", judge: "evaluating the quality" };

/** Runs research with Gemini's answers by kind of prompt: an object, or a function of how often it was asked. */
async function research(answers, iterations = 2) {
	const asked = { plan: [], learn: [], judge: [] };
	globalThis.searches = [];
	globalThis.gemini = (prompt) => {
		const kind = Object.keys(KINDS).find((name) => prompt.includes(KINDS[name]));
		if (!kind) return { answer: "Report [S1]" };
		asked[kind].push(prompt);
		const answer = answers[kind];
		return (typeof answer === "function" ? answer(asked[kind].length) : answer) ?? {};
	};
	const result = await runResearchMode({ query: QUESTION, breadth: 2, iterations, maxSources: 3, writeBundle: false });
	const { rounds, terminationReason } = result._research.manifest;
	return { asked, rounds, terminationReason, searches: globalThis.searches };
}
const plan = (...queries) => ({ actions: queries.map((query) => ({ type: "search", query })) });
const goOn = { score: 3, shouldContinue: true };

// Recurrence: the searches for when Gemini has no plan were written for one question, about a headless browser. All
// others were asked about with "anti bot detection Cloudflare screenshots" and "GitHub" too.
test("without a plan, the searches fit any question", async () => {
	const { searches } = await research({ plan: {}, learn: { gaps: ["Effect of high doses"] }, judge: goOn });
	assert.equal(searches[0], QUESTION);
	assert.equal(searches[1], `${QUESTION} evidence and primary sources`);
	assert.equal(searches[2], "Effect of high doses");
	assert.doesNotMatch(searches.join(), /GitHub|benchmark|browser|Cloudflare|deployment/i);
});

// Recurrence: it was given the rounds without their searches, and judged every subject by its benchmarks.
test("the judge of a round sees what was searched for", async () => {
	const { asked } = await research({ plan: plan("creatine trials"), judge: goOn });
	assert.match(asked.judge[0], /"queries": \[\s*"Does creatine harm the kidneys\?",\s*"creatine trials"/);
	assert.doesNotMatch(asked.judge[0], /benchmark|production/i);
});

// Recurrence (#76): a round without a new search ran all the same, and counted.
test("follow-ups that repeat earlier searches: the round gets a plan of its own", async () => {
	const { asked, rounds, searches } = await research({
		plan: (time) => plan(time === 1 ? "creatine trials" : "dialysis patients"),
		learn: { followUpQueries: ["creatine trials"] },
		judge: goOn,
	});
	assert.deepEqual([asked.plan.length, rounds], [2, 2]);
	assert.deepEqual(searches, [QUESTION, "creatine trials", "dialysis patients"]);
});
test("nothing new left to ask: ends there, and counts the rounds that were", async () => {
	const { asked, rounds, terminationReason } = await research(
		{ plan: plan("creatine trials"), learn: { followUpQueries: ["creatine trials"] }, judge: goOn },
		3,
	);
	assert.deepEqual([rounds, terminationReason, asked.learn.length], [1, "no_novel_actions", 1]);
});
test("a paper to read is no plan: the round is planned all the same", async () => {
	globalThis.site = "https://arxiv.org/abs/2401.0000";
	const { asked } = await research({ plan: (time) => plan(`creatine trials ${time} ${"abc"[time]}`), judge: goOn }).finally(
		() => delete globalThis.site,
	);
	assert.equal(asked.plan.length, 2);
});
