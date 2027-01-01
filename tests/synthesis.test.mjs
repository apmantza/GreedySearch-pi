// The combined answer: who writes it, what they are asked, and reading what comes back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGeminiJson } from "../src/search/research/text.mjs";
import { claimsFrom } from "../src/search/simple-research.mjs";
import { getSynthesisStartUrl, normalizeSynthesizer } from "../src/search/synthesis-runner.mjs";
import {
	buildSynthesisPrompt,
	getEngineSummaryKeys,
	parseStructuredJson,
	reportFields,
} from "../src/search/synthesis.mjs";

test("synthesizer: gem alias normalizes to gemini", () =>
	assert.equal(normalizeSynthesizer("gem"), "gemini"));
test("synthesizer: gpt alias normalizes to chatgpt", () =>
	assert.equal(normalizeSynthesizer("gpt"), "chatgpt"));
test("synthesizer: chatgpt start URL", () =>
	assert.equal(getSynthesisStartUrl("chatgpt"), "https://chatgpt.com/"));

test("synthesis prompt: includes chatgpt/gemini summaries, excludes metadata", () => {
	const results = {
		perplexity: { engine: "perplexity", answer: "P", sources: [] },
		google: { engine: "google", answer: "G", sources: [] },
		chatgpt: { engine: "chatgpt", answer: "C", sources: [] },
		gemini: { engine: "gemini", error: "boom" },
		_sources: [],
		_synthesis: {},
	};
	// The order follows the user's ~/.pi/greedyconfig, so only who is in it is checked, and that it is stable.
	const keys = getEngineSummaryKeys(results);
	for (const engine of ["perplexity", "google", "chatgpt", "gemini"])
		assert.ok(keys.includes(engine), engine);
	assert.ok(!keys.includes("_sources"));
	assert.deepEqual(getEngineSummaryKeys(results), keys);

	const prompt = buildSynthesisPrompt("test", results, []);
	assert.ok(prompt.includes('"C"'));
	assert.ok(prompt.includes("boom"));
	assert.ok(!prompt.includes("_sources"));
});

// Gemini's input box takes about 32k characters. Six uncut answers would be about 28.7k before the sources.
test("synthesis prompt: size budget bounds 6-engine grounded prompt", () => {
	const results = Object.fromEntries(
		["perplexity", "google", "chatgpt", "gemini", "s2", "semantic-scholar"].map(
			(engine) => [engine, { answer: "x".repeat(9000) }],
		),
	);
	const prompt = buildSynthesisPrompt("test", results, [], { grounded: true });
	assert.ok(prompt.length < 26000, `${prompt.length} characters`);
});

test("structured JSON: repairs raw newlines inside strings", () => {
	const parsed = parseStructuredJson(`BEGIN_JSON
{"answer":"line one
line two","claims":[{"claim":"x"}]}
END_JSON
trailing note`);
	assert.match(parsed.answer, /line two/);
});
// Recurrence: a 2027-01 research run threw away Gemini's whole cited report because of the quotes in this claim.
test("structured JSON: repairs unescaped quotes in model claims", () => {
	const parsed = parseStructuredJson(`BEGIN_JSON
{"answer":"Grounded answer [S2].","claims":[{"claim":"Fixing TLS with curl_cffi's impersonate="chrome" can clear a challenge [S2].","sourceIds":["S2"]}]}
END_JSON`);
	assert.equal(parsed.claims[0].sourceIds[0], "S2");
});
test("research JSON: malformed model output surfaces a parse error", () =>
	assert.throws(
		() => parseGeminiJson({ answer: "BEGIN_JSON\nThis is not JSON\nEND_JSON" }, {}),
		/invalid structured JSON/,
	));

// Recurrence: simple research wrote claims as {text}, which every reader took for a blank claim.
test("claims from evidence have the synthesis shape", () =>
	assert.deepEqual(claimsFrom([{ summary: "x", sourceId: "S2" }]), [
		{ claim: "x", support: "moderate", sourceIds: ["S2"] },
	]));
// Pi Roam refuses a result that breaks the declared schema, so one odd field would lose the whole report.
test("a report's odd fields are put right or left out", () =>
	assert.deepEqual(
		reportFields({
			answer: 7,
			agreement: "high",
			caveats: "one",
			differences: [null, "d"],
			claims: ["a", { text: "no" }, { claim: "b", sourceIds: "S1" }],
			error: {},
		}),
		{
			caveats: ["one"],
			differences: ["d"],
			claims: [
				{ claim: "a", support: "moderate", sourceIds: [] },
				{ claim: "b", sourceIds: ["S1"], support: "moderate" },
			],
		},
	));
test("a well-formed report is kept", () => {
	const report = { answer: "x", agreement: { level: "high", summary: "s" } };
	assert.deepEqual(reportFields(report), report);
});
