// Research answers with its report. What it says when there is none.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { before, test } from "node:test";
import { projectCopy } from "./helpers.mjs";

// Recurrence: on 2027-01-01 Gemini failed through a whole research run, and the tool said ok with "no structured
// learnings were extracted" as the answer. The real runner and research code, with a Gemini that is down.
let research;

before(async () => {
	const copy = projectCopy("src", "extractors");
	writeFileSync(
		copy.path("src", "search", "synthesis-runner.mjs"),
		`export const runGeminiPrompt = async () => { throw new Error("Gemini is down"); };\n`,
	);
	writeFileSync(
		copy.path("src", "search", "child-search.mjs"),
		`export const runChildSearch = async (query) => query.startsWith("nothing") ? {} : { google: { answer: "A", sources: [{ url: "http://127.0.0.1:9/a", title: "A" }] } };\n`,
	);
	writeFileSync(
		copy.path("bin", "search.mjs"),
		`import { text } from "node:stream/consumers";
import { writeReport } from "../src/search/research/report.mjs";
import { runResearchMode } from "../src/search/research.mjs";
const query = await text(process.stdin);
const state = { query, rounds: [], sources: query === "learned" ? [] : [{ id: "S1" }], questions: [], evidence: [], learnings: query === "learned" ? ["Water is wet"] : [] };
const result = ["one round", "nothing"].includes(query)
	? await runResearchMode({ query, breadth: 1, iterations: 1, writeBundle: false })
	: { query, _research: {}, _sources: [{ id: "S1" }], _synthesis: await writeReport(state) };
console.log(JSON.stringify(result));
`,
	);
	const { runSearch } = await copy.load("src", "search-bin.mjs");
	research = (query) => runSearch({ query, depth: "research" }, { cwd: copy.path() });
});

for (const kind of ["rounds", "one round"])
	test(`no report (${kind}): fails, says why, and keeps the sources`, async () => {
		const result = await research(kind);
		assert.equal(result.ok, false);
		assert.equal(result.error.code, "no_answer");
		assert.match(result.error.message, /Gemini is down/);
		assert.ok(result._sources.length > 0);
	});

test("no report: says when the searches found nothing", async () => {
	const result = await research("nothing");
	assert.equal(result.ok, false);
	assert.match(result.error.message, /found no sources/);
});

test("no report: what the rounds learned still counts as an answer", async () => {
	const result = await research("learned");
	assert.equal(result.ok, true);
	assert.equal(result._synthesis.answer, "- Water is wet");
	assert.match(result._synthesis.error, /Gemini is down/); // it was asked for a report all the same
});
