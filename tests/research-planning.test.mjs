// What research does next: its options, queries, actions, open questions, and when it has done enough.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import {
	ALL_ENGINES,
	DEFAULT_SYNTHESIZER,
	RESEARCH_ENGINES,
} from "../src/search/constants.mjs";
import { parseActionPlan, queriesToActions, validateAction } from "../src/search/research/actions.mjs";
import {
	buildFallbackQueriesFromGaps,
	clampResearchOptions,
	isDuplicateQuery,
	normalizeResearchQueries,
} from "../src/search/research/queries.mjs";
import {
	computeResearchFloor,
	createQuestionLedger,
	updateQuestionLedger,
} from "../src/search/research/questions.mjs";
import { jaccardSimilarity, tokenSet } from "../src/search/research/text.mjs";
import { projectCopy } from "./helpers.mjs";

// ── Options ──

test("research config: reuses normal all-engine fan-out", () =>
	assert.deepEqual(RESEARCH_ENGINES, ALL_ENGINES));
test("research config: default synthesizer is gemini", () =>
	assert.equal(DEFAULT_SYNTHESIZER, "gemini"));
test("research options: clamp and fallback values", () => {
	const { breadth, iterations, maxSources } = clampResearchOptions({ breadth: 99, iterations: 0 });
	assert.deepEqual({ breadth, iterations, maxSources }, { breadth: 5, iterations: 1, maxSources: 10 });
});

// ── Queries ──

test("research queries: prepend original and dedupe planned queries", () => {
	const queries = normalizeResearchQueries(
		{
			queries: [
				{ query: "  browser automation AI agents  ", researchGoal: "Compare" },
				{ query: "browser automation AI agents", researchGoal: "duplicate" },
				"Lightpanda browser CDP automation",
			],
		},
		"AI browser research",
		3,
	);
	assert.equal(queries.length, 3);
	assert.equal(queries[0].query, "AI browser research");
	assert.equal(queries[1].query, "browser automation AI agents");
});
test("research queries: fallback expansion fills requested breadth", () =>
	assert.equal(normalizeResearchQueries(null, "Lightpanda browser", 3).length, 3));
test("research queries: markdown links sanitized without regex", () => {
	const queries = normalizeResearchQueries(
		{
			queries: [
				"site:[GitHub](https://github.com) Lightpanda",
				"read [official docs](https://example.com/docs) now",
			],
		},
		"Lightpanda browser",
		3,
		{ includeOriginal: false, expand: false },
	);
	assert.equal(queries[0].query, "site:GitHub Lightpanda");
	assert.equal(queries[1].query, "read official docs now");
});

test("tokenSet: basic tokenization (2 tokens)", () => assert.equal(tokenSet("hello world").size, 2));
test("tokenSet: case-insensitive", () =>
	assert.deepEqual(tokenSet("HELLO World"), tokenSet("hello world")));

test("jaccard: exact match = 1.0", () =>
	assert.equal(jaccardSimilarity("hello world", "hello world"), 1));
test("jaccard: no overlap = 0.0", () =>
	assert.equal(jaccardSimilarity("hello world", "foo bar baz"), 0));
test("jaccard: partial overlap = 0.500", () =>
	assert.equal(jaccardSimilarity("AI browser automation", "browser automation testing"), 0.5));
test("jaccard: near-duplicate = 0.667", () =>
	assert.equal(jaccardSimilarity("react hooks tutorial", "react hooks"), 2 / 3));

for (const [name, query, roundIndex, duplicate] of [
	["exact dup detected (case-insensitive)", "React Hooks Tutorial 2024", 0, true],
	["near-dup rejected (threshold 0.75)", "react hooks tutorial 2024 guide", 2, true],
	["novel query passes", "svelte reactive statements", 2, false],
	["original query rejected after round 1", "react hooks", 1, true],
	["original query allowed in round 0", "react hooks", 0, false],
])
	test(`isDuplicateQuery: ${name}`, () => {
		const used = new Set(["react hooks tutorial 2024", "vue composition api"]);
		assert.equal(isDuplicateQuery(query, used, { roundIndex, originalQuery: "react hooks" }), duplicate);
	});

const fallbacks = () =>
	buildFallbackQueriesFromGaps(
		["API support unknown", "production usage unclear"],
		"Lightpanda browser",
		new Set(["lightpanda browser overview"]),
		2,
		1,
	);
test("fallback queries: generated 2 queries", () => assert.equal(fallbacks().length, 2));
// The gap is in the goal, not in the query.
test("fallback queries: targets identified gaps", () =>
	assert.ok(fallbacks().some(({ researchGoal }) => /api|production/i.test(researchGoal))));

// ── Actions ──

test("validateAction: valid search action", () => {
	const action = validateAction({
		type: "search",
		query: "React 19 features",
		researchGoal: "Understand new features",
	});
	assert.equal(action.type, "search");
	assert.equal(action.query, "React 19 features");
});
test("validateAction: valid fetchUrl action", () => {
	const action = validateAction({
		type: "fetchUrl",
		url: "https://react.dev/learn",
		researchGoal: "Read official docs",
	});
	assert.equal(action.type, "fetchUrl");
	assert.equal(action.url, "https://react.dev/learn");
});
for (const [name, action] of [
	["unknown type", { type: "unknown" }],
	["null input", null],
	["search without query", { type: "search" }],
	["fetchUrl without url", { type: "fetchUrl" }],
])
	test(`validateAction: ${name} rejected`, () => assert.ok(!validateAction(action)));

test("parseActionPlan: 2 valid actions (empty query filtered)", () => {
	const plan = parseActionPlan(
		{
			answer: `BEGIN_JSON
{"actions": [
  {"type":"search","query":"React 19 server components","researchGoal":"SSR info"},
  {"type":"fetchUrl","url":"https://react.dev/blog","researchGoal":"Blog post"},
  {"type":"search","query":"","researchGoal":"Empty query"}
]}
END_JSON`,
		},
		3,
	);
	assert.equal(plan.length, 2);
});
test("queriesToActions: converts strings and objects", () => {
	const actions = queriesToActions([
		"react concurrent features",
		{ query: "vue 3 setup syntax", researchGoal: "Vue setup" },
		"",
	]);
	assert.equal(actions.length, 2);
	assert.equal(actions[0].type, "search");
});

// ── Enough? ──

test("research floor: passes with evidence and citations", () => {
	const floor = computeResearchFloor({
		sources: [
			{ id: "S1", sourceType: "official-docs" },
			{ id: "S2", sourceType: "community" },
		],
		fetchedSources: ["S1", "S2", "S3"].map((id) => ({ id, contentChars: 500 })),
		synthesis: { claims: [{ claim: "React has docs", sourceIds: ["S1"] }] },
		citationAudit: { ok: true, cited: ["S1"], unfetched: [] },
		rounds: [{ round: 1 }],
		qualityScore: 8.2,
		maxSources: 3,
	});
	assert.ok(floor.floorMet, JSON.stringify(floor));
});
test("research floor: rejects missing citations", () => {
	const floor = computeResearchFloor({
		sources: [{ id: "S1", sourceType: "official-docs" }],
		fetchedSources: [{ id: "S1", contentChars: 500 }],
		synthesis: { claims: [] },
		citationAudit: { ok: true, cited: [], unfetched: [] },
		rounds: [{ round: 1 }],
		qualityScore: 9,
		maxSources: 1,
	});
	assert.ok(!floor.floorMet);
	assert.ok(!floor.checks.citationsPresent);
});
test("question ledger: closes answered questions and adds follow-ups", () => {
	const ledger = createQuestionLedger("What is React 19?");
	updateQuestionLedger(ledger, {
		roundNumber: 1,
		actions: [
			{
				type: "search",
				query: "React 19 actions",
				researchGoal: "Find React 19 feature list",
			},
		],
		learningPayload: {
			answeredQuestions: [
				{ id: "Q1", evidence: "React 19 is documented", sourceIds: ["S1"] },
			],
			newQuestions: ["Which React 19 features are stable?"],
		},
	});
	assert.equal(ledger.find(({ id }) => id === "Q1").status, "closed");
	assert.ok(ledger.some(({ question, status }) => question.includes("stable") && status === "open"));
});

// Recurrence: research on the CLI worked with the first 300 characters of each answer unless it was given --full.
test("a search within research asks for whole answers", async () => {
	const copy = projectCopy("src");
	writeFileSync(copy.path("bin", "search.mjs"), "console.log(JSON.stringify(process.argv.slice(2)))");
	const { runChildSearch } = await copy.load("src", "search", "child-search.mjs");
	assert.ok((await runChildSearch("q")).includes("--full"));
});
