// A search that is cancelled or takes too long takes its engines with it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { alive, ended, projectCopy } from "./helpers.mjs";

// Recurrence: extractors outlived a cancelled search and kept driving Chrome into the next one. The real runner,
// with a CLI that starts processes as the real one does in research: a child search with an extractor of its own,
// and Chrome through a launcher that ends. On Windows ending the CLI is enough: Node ties a child to its parent
// there. This is what holds it to that.
describe("a cancelled search", () => {
	let pids = {};
	let result;

	before(async () => {
		const copy = projectCopy("src");
		writeFileSync(
			copy.path("bin", "search.mjs"),
			`import { spawn, spawnSync } from "node:child_process";
const idle = "setTimeout(() => {}, 60000)";
const launcher = \`const p = require("child_process").spawn(process.execPath, ["-e", "\${idle}"], { detached: true, stdio: "ignore" }); p.unref(); console.log(p.pid);\`;
const chrome = Number(spawnSync(process.execPath, ["-e", launcher], { encoding: "utf8" }).stdout);
const child = \`console.log(require("child_process").spawn(process.execPath, ["-e", "\${idle}"], { stdio: "pipe" }).pid); \${idle}\`;
const search = spawn(process.execPath, ["-e", child], { stdio: "pipe" });
search.stdout.once("data", (pid) => console.error(JSON.stringify({ chrome, search: search.pid, extractor: Number(pid) })));
setTimeout(() => {}, 60000);
`,
		);
		const { runSearch } = await copy.load("src", "search-bin.mjs");
		const cancel = new AbortController();
		result = await runSearch(
			{ query: "q" },
			{
				signal: cancel.signal,
				onLine: (line) => {
					if (!line.startsWith("{")) return;
					pids = JSON.parse(line);
					cancel.abort();
				},
			},
		);
		await ended(pids.search, pids.extractor);
	});
	after(() => {
		for (const pid of Object.values(pids)) if (alive(pid)) process.kill(pid);
	});

	test("cancel: the search says it was aborted", () => assert.equal(result.error?.code, "aborted"));
	test("cancel: the child search is gone", () => assert.ok(pids.search > 0 && !alive(pids.search)));
	test("cancel: its extractor is gone", () =>
		assert.ok(pids.extractor > 0 && !alive(pids.extractor)));
	test("cancel: Chrome is still up", () => assert.ok(pids.chrome > 0 && alive(pids.chrome)));
});

// Recurrence: on Linux and macOS only the child search was ended, and its extractors kept driving Chrome into the
// next round. The real child search and extractor runner, with an extractor that never answers.
describe("a research search that takes too long", () => {
	let extractor = 0;
	let message;

	before(async () => {
		const copy = projectCopy("src");
		mkdirSync(copy.path("extractors"));
		const pidFile = copy.path("pid");
		writeFileSync(
			copy.path("bin", "search.mjs"),
			`import { runExtractor } from "../src/search/run-extractor.mjs";\nawait runExtractor("perplexity", "q");\n`,
		);
		writeFileSync(
			copy.path("extractors", "perplexity.mjs"),
			`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 60000);\n`,
		);
		const { runChildSearch } = await copy.load("src", "search", "child-search.mjs");
		message = await runChildSearch("q", { timeoutMs: 3000 }).then(
			() => "answered",
			(error) => error.message,
		);
		if (existsSync(pidFile)) extractor = Number(readFileSync(pidFile, "utf8"));
		if (extractor) await ended(extractor);
	});
	after(() => {
		if (extractor && alive(extractor)) process.kill(extractor);
	});

	test("child timeout: the round is told", () => assert.match(message, /timed out/));
	test("child timeout: the extractor is gone", () => assert.ok(extractor > 0 && !alive(extractor)));
});
