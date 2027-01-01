// What a tool call becomes: the arguments of the search CLI, the same for Pi, MCP and Pi Roam.
import assert from "node:assert/strict";
import { test } from "node:test";
import { searchCall } from "../src/search-bin.mjs";
import { ENGINES } from "../src/search/constants.mjs";
import {
	CANONICAL_ENGINES,
	CLI_ENGINE_ALIASES,
	CLI_ONLY_PARAMS,
	renderMcpSchema,
	RESEARCH_SCALE_PRESETS,
	TOOL_PARAMS,
} from "../src/tool-contract.mjs";

delete process.env.GREEDY_SEARCH_VISIBLE;

// Recurrence: each surface built these itself. One pushed --locale twice; Pi Roam always sent `en`.
const base = ["--inline", "--stdin", "--full"];
for (const [name, params, expected] of [
	["defaults: everyone, combined", {}, ["all", ...base, "--synthesize", "--headless"]],
	["quoted engine (issue #2)", { engine: '"perplexity"' }, ["perplexity", ...base, "--headless"]],
	["separate answers", { synthesize: false }, ["all", ...base, "--headless"]],
	["no synthesis for one engine", { engine: "google", synthesize: true }, ["google", ...base, "--headless"]],
	[
		"research takes all engines and its own synthesis",
		{ engine: "google", depth: '"research"', researchScale: '"quick"', synthesize: true },
		["all", ...base, "--depth", "research", "--research-scale", "quick", "--headless"],
	],
	["scale without research", { researchScale: "deep" }, ["all", ...base, "--synthesize", "--headless"]],
	["language and window", { locale: "de", visible: true }, ["all", ...base, "--synthesize", "--locale", "de", "--always-visible"]],
	["empty language is the machine's", { locale: "" }, ["all", ...base, "--synthesize", "--headless"]],
])
	test(`call: ${name}`, () =>
		assert.deepEqual(searchCall({ query: "secret", ...params }).args, expected));

test("call: a visible window reaches the CLI's environment", () =>
	assert.equal(searchCall({ visible: true }).env.GREEDY_SEARCH_ALWAYS_VISIBLE, "1"));

// Recurrence: the 2026-12 collapse left MCP with a locale param the Pi tool lacked, and three spellings
// (headless/visible/alwaysVisible) of one boolean. src/tool-contract.mjs is now the one place.
const schema = renderMcpSchema();

test("contract: MCP schema matches TOOL_PARAMS", () =>
	assert.deepEqual(Object.keys(schema.properties), Object.keys(TOOL_PARAMS)));
test("contract: required=[query]", () => assert.deepEqual(schema.required, ["query"]));

for (const engine of CANONICAL_ENGINES)
	test(`contract: engine ${engine} exists in registry`, () => assert.ok(ENGINES[engine]));
for (const [engine, alias] of Object.entries(CLI_ENGINE_ALIASES))
	test(`contract: alias ${alias} -> ${engine}`, () =>
		assert.equal(ENGINES[alias], ENGINES[engine]));

// researchScale replaced three of these, and the tool always asks for full answers.
test("contract: trimmed params stay out of TOOL_PARAMS", () => {
	for (const name of ["breadth", "iterations", "maxSources", "fullAnswer"])
		assert.ok(!(name in TOOL_PARAMS), name);
});
test("contract: researchScale enum matches presets", () => {
	assert.equal(TOOL_PARAMS.researchScale.kind, "enum");
	assert.deepEqual(TOOL_PARAMS.researchScale.enum, Object.keys(RESEARCH_SCALE_PRESETS));
});
// As an enum, not just in the description, so that a client can check the value.
test("contract: MCP schema renders enum constraints", () => {
	assert.ok(schema.properties.engine.enum.includes("all"));
	assert.ok(Array.isArray(schema.properties.researchScale.enum));
});
test("contract: researchScale presets within clamp ranges", () => {
	for (const [name, { breadth, iterations, maxSources }] of Object.entries(RESEARCH_SCALE_PRESETS)) {
		assert.ok(breadth >= 1 && breadth <= 5, `${name}: breadth ${breadth}`);
		assert.ok(iterations >= 1 && iterations <= 3, `${name}: iterations ${iterations}`);
		assert.ok(maxSources >= 3 && maxSources <= 12, `${name}: maxSources ${maxSources}`);
	}
});
for (const [name, { flag }] of Object.entries(CLI_ONLY_PARAMS))
	test(`contract: cli-only ${name} flag well-formed`, () => assert.match(flag, /^--/));
