// The search tool in real sessions, with a stand-in for the search CLI (stub-search.mjs). Run by
// scripts/test-pi-roam-plugin.mjs, which puts the stand-in in the place of bin/search.mjs.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, beforeEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { ask, giveSettings, lastResult, root, server, session, value } from "./session.ts";

const LOG = join(mkdtempSync(join(tmpdir(), "stub-")), "log");
process.env.STUB_LOG = LOG;
// Not the port of this machine's real searches.
process.env.STUB_TURN_PORT = "19322";

type Logged = { event: "start" | "end" | "killed"; query: string; args: string[]; cwd: string };

let t: TestServer;
let one: TestHarness;
let two: TestHarness;

before(async () => {
	assert.match(readFileSync(join(root, "bin/search.mjs"), "utf8"), /STUB_LOG/, "bin/search.mjs is not the stand-in");
	t = await server();
	one = (await session(t)).h;
	two = (await session(t)).h;
});

after(async () => {
	await one?.close(context);
	await two?.close(context);
	await t?.close(context);
});

beforeEach(() => {
	delete process.env.GREEDY_SEARCH_TIMEOUT_MS;
	writeFileSync(LOG, "");
});

const search = (query: string) => `tools.greedysearch__tools__search({ query: ${JSON.stringify(query)}, engine: "google" })`;

const logged = (): Logged[] =>
	readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Logged);
const events = () => logged().map(({ event, query }) => `${event} ${query}`);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function logHas(event: string): Promise<void> {
	for (let i = 0; i < 200 && !events().includes(event); i++) await pause(50);
	assert.ok(events().includes(event), `no "${event}" in ${events().join(", ")}`);
}

/** One call of the MCP server, which ends with its input: that stays open until the answer. */
async function overMcp(query: string): Promise<any> {
	const mcp = spawn(process.execPath, [join(root, "bin/mcp.mjs")], { stdio: ["pipe", "pipe", "ignore"] });
	const call = { name: "greedysearch", arguments: { query } };
	mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: call })}\n`);
	const [line] = (await once(createInterface({ input: mcp.stdout }), "line")) as [string];
	mcp.stdin.end();
	return JSON.parse(line).result;
}

/** The tool as the Pi extension registers it. Pi's loader finds `./x.ts` for `./x.js`; Node needs telling. */
async function piTool(): Promise<any> {
	const hooks = registerHooks({
		resolve: (name, from, next) => {
			try {
				return next(name, from);
			} catch (error) {
				if (!name.startsWith(".") || !name.endsWith(".js")) throw error;
				return next(name.replace(/js$/, "ts"), from);
			}
		},
	});
	try {
		const { registerGreedySearchTool } = await import(pathToFileURL(join(root, "src/tools/greedy-search-handler.ts")).href);
		let tool: unknown;
		registerGreedySearchTool({ registerTool: (given: unknown) => (tool = given) }, root);
		return tool;
	} finally {
		hooks.deregister();
	}
}

describe("a search in a session", () => {
	it("gives the CLI the query on stdin and returns its JSON", async () => {
		const got = await value(one, `return await ${search("cats")};`);
		assert.equal(got.answer, "about cats");
		const [start] = logged();
		assert.equal(start?.query, "cats");
		// A query among the arguments would show in the machine's process list.
		assert.doesNotMatch(start!.args.join(" "), /cats/);
		assert.equal(start!.args[0], "google");
		assert.ok(start!.args.includes("--stdin"));
	});

	// Recurrence: sources and research bundles landed in `.pi/` of whatever folder the server was started in.
	it("keeps the files of a search in its own session's folder", async () => {
		const a = (await value(one, `return await ${search("cats")};`))._sources[0].contentPath as string;
		const b = (await value(two, `return await ${search("dogs")};`))._sources[0].contentPath as string;
		assert.ok(!a.startsWith(process.cwd()), a);
		assert.notEqual(a, b);
		assert.equal(readFileSync(a, "utf8"), "cats");
		assert.ok(existsSync(b));
	});

	// Recurrence: a cancelled run killed the running search, and its queued one still started and finished. The running
	// one's extractors also lived on, driving Chrome for seconds under whatever search came next.
	it("stops all of a cancelled run's searches: the running one with its extractors, and the waiting one", async () => {
		// Whichever of the two gets the turn first.
		const asked = ask(one, `return await Promise.all([${search("slow with extractor a")}, ${search("slow with extractor b")}]);`).catch(
			() => undefined,
		);
		for (let i = 0; i < 200 && events().length === 0; i++) await pause(50);
		const [running] = events();
		await (await (await one.harness(context)).durable.root(context)).abort(context);
		await asked;
		await pause(1000);
		assert.deepEqual(events(), [running, running?.replace("start", "killed")]);
		// And the cancelled ones hold nothing up.
		assert.equal((await value(one, `return await ${search("next")};`)).answer, "about next");
	});

	// Recurrence: the queue was one per session, so two sessions drove the one Chrome at once.
	it("runs one search at a time across sessions", async () => {
		await Promise.all([value(one, `return await ${search("slow a")};`), value(two, `return await ${search("slow b")};`)]);
		const order = events();
		assert.equal(order.length, 4);
		for (const i of [0, 2]) assert.equal(order[i + 1], order[i]!.replace("start", "end"), order.join(", "));
	});

	// Recurrence: the plugin had a fixed limit of its own and ignored the variable, which long research needs.
	it("stops a search at GREEDY_SEARCH_TIMEOUT_MS", async () => {
		process.env.GREEDY_SEARCH_TIMEOUT_MS = "400";
		const got = await ask(one, `return await ${search("slow a")};`);
		assert.equal(got.status, "done");
		assert.match(lastResult(one).text, /timed out after 400ms/);
		await logHas("killed slow a");
	});

	// Recurrence: agents are told to check `ok`, and a search that worked did not have it.
	it("says in `ok` whether a search got an answer", async () => {
		const oks = await value(
			one,
			`const r = {}; for (const query of ["cats", "one fails", "all fail", "needs a person", "fails"]) {
				const { ok, error, _needsHumanVerification: human } = await tools.greedysearch__tools__search({ query });
				r[query] = [ok, error?.message, human?.message];
			} return r;`,
		);
		assert.deepEqual(oks, {
			cats: [true, null, null],
			"one fails": [true, null, null],
			"all fail": [false, "no engine answered: google: timed out; gemini: no input", null],
			"needs a person": [false, "blocked", "Solve it."],
			fails: [false, "no engine answered", null],
		});
	});

	// Pi Roam looks the tool up at each call, so a running script gets the new settings. If that ever changes, the tool
	// needs a check of its own that its settings are still the ones in effect.
	it("follows settings that are replaced while the script runs", async () => {
		const { h, settings } = await session(t);
		try {
			const asked = ask(h, `await ${search("slow a")}; return await ${search("late")};`);
			await logHas("start slow a");
			await giveSettings(t, h, "de", settings);
			await asked;
			const locales = logged().filter(({ event }) => event === "start").map(({ args }) => args.includes("--locale") && args[args.indexOf("--locale") + 1]);
			// No language of its own: the CLI then takes the machine's, which the plugin used to override with `en`.
			assert.deepEqual(locales, [false, "de"]);
		} finally {
			await h.close(context);
		}
	});

	// Recurrence: the schema was "any object", so nobody was told the fields; Pi and MCP gave no typed result at all.
	it("gives Pi, MCP and a Pi Roam script the same typed result", async () => {
		const pi = await piTool();
		const said = { synthesis: "Yes [S1]", "engine fails": "timed out", "all fail": "no input", fails: "no engine answered" };
		for (const [query, text] of Object.entries(said)) {
			// Pi Roam itself refuses a value that breaks the declared schema.
			const script = await value(one, `return await ${search(query)};`);
			assert.equal(script.ok, query === "synthesis", JSON.stringify(script));
			const results = { mcp: await overMcp(query), pi: await pi.execute("1", { query }) };
			for (const [name, { structuredContent, isError = false, content }] of Object.entries<any>(results)) {
				assert.deepEqual(structuredContent, script, `${name}: ${query}`);
				assert.equal(isError, !script.ok, `${name}: ${query}`);
				assert.ok(content[0].text.includes(text), `${name}: ${content[0].text}`);
			}
			// Recurrence: merged sources have no `url`, and MCP linked each one to `undefined`.
			// The tool promises where they agree and differ, which MCP's text left out.
			if (script.ok)
				for (const part of ["[A](https://a.test/)", "Both say so.", "One is brief."])
					assert.ok(results.mcp.content[0].text.includes(part), results.mcp.content[0].text);
		}
	});

	// Recurrence: the card of a failed search said only "No results returned."
	it("tells the reader why no engine answered", async () => {
		// A script gets only the structured result; the text beside it is the tool's own to give.
		const { durable } = await one.harness(context);
		const { callable } = await (await durable.root(context)).agent(context);
		const tool = callable.find(({ name }) => name === "greedysearch__tools__search")!;
		const call = { conversationId: "c", callId: "1", taskId: "t" } as never;
		const { output } = await tool.execute({ query: "engine fails" }, call, context);
		assert.match(JSON.stringify(output), /Error: timed out/);
	});

	it("reports a failed CLI as an error and lets the next search run", async () => {
		await ask(one, `return await ${search("fails")};`);
		assert.match(lastResult(one).text, /no engine answered/);
		assert.equal((await value(one, `return await ${search("next")};`)).answer, "about next");
	});
});
