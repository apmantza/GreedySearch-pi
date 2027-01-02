// The real engines, through the real CLI and GreedySearch's own Chrome. Takes several minutes: `npm run test:live`.
// An engine that asks for a sign-in or a captcha fails here too; /greedy-visible opens the window to solve it in.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { profileHome } from "../../src/search/profile.mjs";
import { ROOT, tempDir } from "../helpers.mjs";

const GREEDY_SEARCH_PROFILE_DIR = profileHome();

/** Runs the CLI with settings of its own, so that the user's ~/.pi/greedyconfig is neither read nor changed. The sign-ins are the user's. */
function search(args, { query, settings = {}, minutes = 2 } = {}) {
	const home = tempDir();
	mkdirSync(join(home, ".pi"));
	writeFileSync(join(home, ".pi", "greedyconfig"), JSON.stringify(settings));
	return new Promise((resolve, reject) => {
		const cli = execFile(
			process.execPath,
			[join(ROOT, "bin", "search.mjs"), ...args],
			{
				cwd: ROOT,
				env: { ...process.env, HOME: home, USERPROFILE: home, GREEDY_SEARCH_PROFILE_DIR },
				timeout: minutes * 60_000,
				maxBuffer: 1 << 26,
			},
			(error, stdout, stderr) =>
				error ? reject(new Error(`${error.message}\n${stderr.slice(-2000)}`)) : resolve(stdout),
		);
		cli.stdin.end(query);
	});
}
const ask = async (query, args, options) =>
	JSON.parse(await search([...args, "--inline", "--stdin"], { query, ...options }));

// Each engine, and between them the kinds of query that have gone wrong.
test("perplexity: special characters, as an argument and into a file", async () => {
	const query = "C++ memory management & pointers";
	const file = join(tempDir(), "answer.json");
	await search(["p", query, "--out", file]);
	const result = JSON.parse(readFileSync(file, "utf8"));
	assert.equal(result.query, query);
	assert.ok(result.answer?.length > 10, JSON.stringify(result));
	assert.ok(result.sources.length > 0);
});
test("google: other alphabets, and a short answer unless --full", async () => {
	const query = "日本のAI技術について教えて";
	const result = await ask(query, ["g"]);
	assert.equal(result.query, query);
	assert.ok(result.answer?.length > 10 && result.answer.length <= 350, JSON.stringify(result));
	assert.ok(result.sources.length > 0);
});
test("chatgpt: one word", async () => {
	const result = await ask("Docker", ["chatgpt", "--full"]);
	assert.ok(result.answer?.length > 10, JSON.stringify(result));
});
test("gemini: a long query", async () => {
	const query = `In two sentences: ${"which trade-offs matter when choosing a database, ".repeat(20)}and why?`;
	const result = await ask(query, ["gemini", "--full"]);
	assert.equal(result.query, query);
	assert.ok(result.answer?.length > 10, JSON.stringify(result));
});

// Recurrence: ChatGPT stalled beside three other engines ("cdp timeout: eval"), so its own answer is checked too.
for (const synthesizer of ["gemini", "chatgpt"])
	test(`all engines, combined by ${synthesizer} as set in greedyconfig`, async () => {
		const query = "What is retrieval augmented generation?";
		const engines = ["perplexity", "google", "chatgpt", "gemini"];
		const result = await ask(query, ["all", "--synthesize"], {
			settings: { engines, synthesizer },
			minutes: 5,
		});
		for (const engine of engines)
			assert.ok(result[engine]?.answer, `${engine}: ${JSON.stringify(result[engine]?.error)}`);
		assert.equal(result._synthesis.synthesizedBy, synthesizer);
		assert.ok(result._synthesis.answer);
		assert.ok(result._sources.length > 0);
	});

// Recurrence: searches started together typed into each other's tabs. Now they take turns.
test("two searches at once: each gets the answer to its own question", async () => {
	const answers = await Promise.all(
		["Paris", "Tokyo"].map((city) =>
			ask(`Which country is ${city} the capital of? Answer with its name.`, ["google", "--full"], { minutes: 4 }),
		),
	);
	assert.match(answers[0].answer, /France/);
	assert.match(answers[1].answer, /Japan/);
});

test("research: a report with sources", async () => {
	const result = await ask(
		"When should AI agents use the Lightpanda browser?",
		["all", "--depth", "research", "--breadth", "1", "--iterations", "1", "--max-sources", "3", "--no-research-bundle"],
		{ minutes: 8 },
	);
	assert.ok(result._synthesis?.answer, JSON.stringify(result._synthesis));
	assert.ok(result._sources.length > 0);
});
