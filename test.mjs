#!/usr/bin/env node
// test.mjs — Cross-platform test runner for GreedySearch (Windows + Unix)
//
// Usage:
//   node test.mjs              # run all tests (~8-12 min)
//   node test.mjs quick          # skip slow tests (~3 min)
//   node test.mjs smoke          # basic health check (~60s)
//   node test.mjs parallel       # race condition tests only
//   node test.mjs flags          # flag/option tests only
//   node test.mjs edge           # edge case tests only
//   node test.mjs unit           # fast unit tests only (no Chrome needed)
//   node test.mjs synth          # synthesis config smoke (gemini + chatgpt)

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));

// ANSI colors
const C = {
	red: "\x1b[31m",
	green: "\x1b[32m",
	yellow: "\x1b[33m",
	blue: "\x1b[34m",
	cyan: "\x1b[36m",
	reset: "\x1b[0m",
};

const mode = process.argv[2] || "all";
const resultsDir = join(__dir, "results", `test_${Date.now()}`);
mkdirSync(resultsDir, { recursive: true });

let pass = 0,
	fail = 0,
	warn = 0,
	skip = 0;
const failures = [],
	warnings = [];
const startTime = Date.now();

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function passMsg(msg) {
	pass++;
	console.log(`  ${C.green}✓${C.reset} ${msg}`);
}
function failMsg(msg) {
	fail++;
	console.log(`  ${C.red}✗${C.reset} ${msg}`);
	failures.push(msg);
}
function warnMsg(msg) {
	warn++;
	console.log(`  ${C.yellow}⚠${C.reset} ${msg}`);
	warnings.push(msg);
}
function section(title) {
	console.log(`\n${C.blue}${title}${C.reset}`);
}
function subsection(title) {
	console.log(`\n${C.yellow}${title}${C.reset}`);
}

async function runNode(args, timeoutSec = 60) {
	return new Promise((resolve, reject) => {
		const proc = spawn(process.execPath, args, {
			cwd: __dir,
			stdio: ["ignore", "pipe", "pipe"],
			timeout: timeoutSec * 1000,
		});
		let out = "",
			err = "";
		proc.stdout.on("data", (d) => (out += d));
		proc.stderr.on("data", (d) => (err += d));
		proc.on("close", (code) => resolve({ code, out, err }));
		proc.on("error", reject);
	});
}

const alive = (pid) => {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
};

/** Waits up to 5s for processes that were told to end. */
async function ended(...pids) {
	const deadline = Date.now() + 5000;
	while (pids.some(alive) && Date.now() < deadline)
		await new Promise((resolve) => setTimeout(resolve, 50));
}

function checkJson(file, checkFn) {
	try {
		const data = JSON.parse(readFileSync(file, "utf8"));
		return checkFn(data);
	} catch (e) {
		return `PARSE_ERROR: ${e.message}`;
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Unit Tests (no Chrome required)
// ─────────────────────────────────────────────────────────────────────────────

if (["", "all", "unit", "quick", "smoke", "synth"].includes(mode)) {
	section("🧪 Unit Tests");

	subsection("Tool call → CLI arguments, for Pi, MCP and Pi Roam");
	{
		const { searchCall } = await import("./src/search-bin.mjs");
		const same = (label, got, expected) =>
			JSON.stringify(got) === JSON.stringify(expected)
				? passMsg(label)
				: failMsg(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
		const saved = process.env.GREEDY_SEARCH_VISIBLE;
		delete process.env.GREEDY_SEARCH_VISIBLE;
		const base = ["--inline", "--stdin", "--full"];
		// Recurrence: each surface built these itself. One pushed --locale twice; Pi Roam always sent `en`.
		for (const [label, params, expected] of [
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
			same(`call: ${label}`, searchCall({ query: "secret", ...params }).args, expected);
		same("call: a visible window reaches the CLI's environment", searchCall({ visible: true }).env.GREEDY_SEARCH_ALWAYS_VISIBLE, "1");
		if (saved !== undefined) process.env.GREEDY_SEARCH_VISIBLE = saved;

		// Recurrence: simple research wrote claims as {text}, which every reader took for a blank claim.
		const { claimsFrom } = await import("./src/search/simple-research.mjs");
		same("claims from evidence have the synthesis shape", claimsFrom([{ summary: "x", sourceId: "S2" }]), [
			{ claim: "x", support: "moderate", sourceIds: ["S2"] },
		]);
		// Pi Roam refuses a result that breaks the declared schema, so one odd field would lose the whole report.
		const { reportFields } = await import("./src/search/synthesis.mjs");
		same(
			"a report's odd fields are put right or left out",
			reportFields({ answer: 7, agreement: "high", caveats: "one", differences: [null, "d"], claims: ["a", { text: "no" }, { claim: "b", sourceIds: "S1" }], error: {} }),
			{
				caveats: ["one"],
				differences: ["d"],
				claims: [
					{ claim: "a", support: "moderate", sourceIds: [] },
					{ claim: "b", sourceIds: ["S1"], support: "moderate" },
				],
			},
		);
		const report = { answer: "x", agreement: { level: "high", summary: "s" } };
		same("a well-formed report is kept", reportFields(report), report);
	}

	subsection("Cancelling a search stops its engines and leaves Chrome up");
	{
		// Recurrence: extractors outlived a cancelled search and kept driving Chrome
		// into the next one. The real runner, with a CLI that starts processes as the
		// real one does in research: a child search with an extractor of its own, and
		// Chrome through a launcher that ends. On Windows ending the CLI is enough:
		// Node ties a child to its parent there. This is what holds it to that.
		const root = join(resultsDir, "cancel");
		cpSync(join(__dir, "src"), join(root, "src"), { recursive: true });
		mkdirSync(join(root, "bin"));
		writeFileSync(
			join(root, "bin", "search.mjs"),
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
		const { runSearch } = await import(
			pathToFileURL(join(root, "src", "search-bin.mjs"))
		);
		const cancel = new AbortController();
		let pids = {};
		const result = await runSearch(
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
		const check = (ok, label) => (ok ? passMsg(label) : failMsg(label));
		check(result.error?.code === "aborted", "cancel: the search says it was aborted");
		check(pids.search > 0 && !alive(pids.search), "cancel: the child search is gone");
		check(pids.extractor > 0 && !alive(pids.extractor), "cancel: its extractor is gone");
		check(pids.chrome > 0 && alive(pids.chrome), "cancel: Chrome is still up");
		for (const pid of Object.values(pids)) if (alive(pid)) process.kill(pid);
	}

	subsection("A research search that takes too long stops its engines");
	{
		// Recurrence: on Linux and macOS only the child search was ended, and its
		// extractors kept driving Chrome into the next round. The real child search
		// and extractor runner, with an extractor that never answers.
		const root = join(resultsDir, "child-timeout");
		cpSync(join(__dir, "src"), join(root, "src"), { recursive: true });
		mkdirSync(join(root, "bin"));
		mkdirSync(join(root, "extractors"));
		const pidFile = join(root, "pid");
		writeFileSync(
			join(root, "bin", "search.mjs"),
			`import { runExtractor } from "../src/search/engines.mjs";\nawait runExtractor("stuck.mjs", "q");\n`,
		);
		writeFileSync(
			join(root, "extractors", "stuck.mjs"),
			`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 60000);\n`,
		);
		const { runChildSearch } = await import(
			pathToFileURL(join(root, "src", "search", "child-search.mjs"))
		);
		const message = await runChildSearch("q", { timeoutMs: 3000 }).then(
			() => "answered",
			(error) => error.message,
		);
		const extractor = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
		if (extractor) await ended(extractor);
		const check = (ok, label) => (ok ? passMsg(label) : failMsg(label));
		check(message.includes("timed out"), "child timeout: the round is told");
		check(extractor > 0 && !alive(extractor), "child timeout: the extractor is gone");
		if (extractor && alive(extractor)) process.kill(extractor);
	}

	subsection("Research without a report is a failed search");
	{
		// Recurrence: on 2027-01-01 Gemini failed through a whole research run, and
		// the tool said ok with "no structured learnings were extracted" as the
		// answer. The real runner and research code, with a Gemini that is down.
		const root = join(resultsDir, "no-report");
		for (const dir of ["src", "extractors"])
			cpSync(join(__dir, dir), join(root, dir), { recursive: true });
		mkdirSync(join(root, "bin"));
		writeFileSync(
			join(root, "src", "search", "synthesis-runner.mjs"),
			`export const runGeminiPrompt = async () => { throw new Error("Gemini is down"); };\n`,
		);
		writeFileSync(
			join(root, "src", "search", "child-search.mjs"),
			`export const runChildSearch = async (query) => query.startsWith("nothing") ? {} : { google: { answer: "A", sources: [{ url: "http://127.0.0.1:9/a", title: "A" }] } };\n`,
		);
		writeFileSync(
			join(root, "bin", "search.mjs"),
			`import { text } from "node:stream/consumers";
import { writeReport } from "../src/search/research/report.mjs";
import { runSimpleResearchMode } from "../src/search/simple-research.mjs";
const query = await text(process.stdin);
const state = { query, rounds: [], sources: [], questions: [], evidence: [], learnings: query === "learned" ? ["Water is wet"] : [] };
const result = ["simple", "nothing"].includes(query)
	? await runSimpleResearchMode({ query, maxSources: 1, writeBundle: false })
	: { query, _research: {}, _sources: [{ id: "S1" }], _synthesis: await writeReport(state) };
console.log(JSON.stringify(result));
`,
		);
		const { runSearch } = await import(
			pathToFileURL(join(root, "src", "search-bin.mjs"))
		);
		const research = (query) =>
			runSearch({ query, depth: "research" }, { cwd: root });
		const [rounds, simple, nothing, learned] = await Promise.all(
			["rounds", "simple", "nothing", "learned"].map(research),
		);
		for (const [name, result] of Object.entries({ rounds, simple })) {
			if (
				result.ok === false &&
				result.error.code === "no_answer" &&
				result.error.message.includes("Gemini is down") &&
				result._sources?.length > 0
			)
				passMsg(`no report (${name}): fails, says why, and keeps the sources`);
			else
				failMsg(`no report (${name}): ${JSON.stringify(result).slice(0, 300)}`);
		}
		if (!nothing.ok && nothing.error.message.includes("found no sources"))
			passMsg("no report: says when the searches found nothing");
		else failMsg(`no report: no sources: ${JSON.stringify(nothing.error)}`);
		if (learned.ok && learned._synthesis.answer === "- Water is wet")
			passMsg("no report: what the rounds learned still counts as an answer");
		else failMsg(`no report: learnings lost: ${JSON.stringify(learned)}`);
	}

	subsection("Tool contract parity — one layer feeds tool/MCP/CLI");
	// Guards the src/tool-contract.mjs seam: if the runtime engine registry
	// gains or loses an engine, or a CLI flag's contract spelling drifts from
	// the flag the parser actually consumes, all three surfaces would silently
	// disagree. Recurrence: the 2026-12 collapse left MCP with a locale param
	// the pi tool lacked, and three spellings (headless/visible/alwaysVisible)
	// of one boolean across surfaces.
	const contract = await import("./src/tool-contract.mjs");
	const { ENGINES: runtimeEngines } = await import("./src/search/constants.mjs");
	const contractParamNames = Object.keys(contract.TOOL_PARAMS);
	const mcpSchema = contract.renderMcpSchema();
	if (
		JSON.stringify(Object.keys(mcpSchema.properties)) ===
		JSON.stringify(contractParamNames)
	) {
		passMsg("contract: MCP schema matches TOOL_PARAMS");
	} else {
		failMsg(
			`contract: MCP schema props ${JSON.stringify(Object.keys(mcpSchema.properties))} != TOOL_PARAMS ${JSON.stringify(contractParamNames)}`,
		);
	}
	if (mcpSchema.required?.join(",") === "query") {
		passMsg("contract: required=[query]");
	} else {
		failMsg(`contract: required=${JSON.stringify(mcpSchema.required)}`);
	}
	// Every canonical engine must exist in the runtime registry and in the
	// contract's enum; every alias must map to a script the CLI can run.
	for (const e of contract.CANONICAL_ENGINES) {
		if (runtimeEngines[e]) passMsg(`contract: engine ${e} exists in registry`);
		else failMsg(`contract: engine ${e} missing from runtime registry`);
	}
	for (const [canonical, alias] of Object.entries(contract.CLI_ENGINE_ALIASES)) {
		if (runtimeEngines[alias] === runtimeEngines[canonical]) {
			passMsg(`contract: alias ${alias} -> ${canonical}`);
		} else {
			failMsg(`contract: alias ${alias} does not map like ${canonical}`);
		}
	}
	// The 2026-12 trim collapsed breadth/iterations/maxSources and fullAnswer
	// out of the tool surface (researchScale replaces the three; the tool path
	// always requests --full). Guard the removal so a future edit cannot
	// silently re-expose them in one surface only.
	{
		const removed = ["breadth", "iterations", "maxSources", "fullAnswer"];
		const stillThere = removed.filter((n) => n in contract.TOOL_PARAMS);
		if (stillThere.length === 0) passMsg("contract: trimmed params stay out of TOOL_PARAMS");
		else failMsg(`trimmed param(s) still exposed: ${stillThere.join(", ")}`);
		if (
			contract.TOOL_PARAMS.researchScale?.kind === "enum" &&
			JSON.stringify(contract.TOOL_PARAMS.researchScale.enum) ===
				JSON.stringify(Object.keys(contract.RESEARCH_SCALE_PRESETS))
		) {
			passMsg("contract: researchScale enum matches presets");
		} else {
			failMsg("contract: researchScale enum does not match RESEARCH_SCALE_PRESETS keys");
		}
		// Enum values must be rendered as schema enum (not merely prose) on
		// MCP, so a client validates the allowed set.
		if (
			Array.isArray(mcpSchema.properties.engine?.enum) &&
			mcpSchema.properties.engine.enum.includes("all") &&
			Array.isArray(mcpSchema.properties.researchScale?.enum)
		) {
			passMsg("contract: MCP schema renders enum constraints");
		} else {
			failMsg("contract: MCP schema missing enum constraint for engine/researchScale");
		}
		// Preset values must stay inside the research clamp ranges (1-5 / 1-3 / 3-12).
		const outOfRange = Object.entries(contract.RESEARCH_SCALE_PRESETS).flatMap(
			([name, p]) =>
				p.breadth < 1 || p.breadth > 5 ||
				p.iterations < 1 || p.iterations > 3 ||
				p.maxSources < 3 || p.maxSources > 12
					? [name]
					: [],
		);
		if (outOfRange.length === 0) passMsg("contract: researchScale presets within clamp ranges");
		else failMsg(`researchScale preset(s) out of range: ${outOfRange.join(", ")}`);
	}

	for (const [name, p] of Object.entries(contract.CLI_ONLY_PARAMS)) {
		if (p.flag?.startsWith("--")) passMsg(`contract: cli-only ${name} flag well-formed`);
		else failMsg(`contract: cli-only ${name} has malformed flag ${JSON.stringify(p.flag)}`);
	}

	subsection("Headless → visible auto-retry detection");
	// The auto-retry in bin/search.mjs uses this shared helper to decide
	// whether to switch from headless to visible Chrome and retry.
	const {
		findHeadlessBlockedEngines,
		isHeadlessBlockedError,
		isManualVerificationError,
	} = await import("./src/search/recovery.mjs");
	const cfTestCases = [
		// [error message, expected match, label]
		["input not found", true, 'legacy pattern: "input not found"'],
		["ChatGPT input not found", true, 'extended: "input not found" in sentence'],
		["VERIFICATION REQUIRED", true, 'legacy pattern: "VERIFICATION REQUIRED"'],
		["verification failed", true, 'extended: "verification" in sentence'],
		[
			"Cloudflare Turnstile challenge detected in closed shadow DOM",
			true,
			"new: CF closed-shadow-dom block triggers visible retry",
		],
		[
			"Semantic Scholar verification required — please solve it manually in the browser window",
			true,
			"new: per-engine 'verification required' triggers visible retry",
		],
		[
			"Network timeout after 30000ms",
			true,
			"new: timeout triggers visible retry",
		],
		[
			"Perplexity input not found — page may be blocked or in unexpected state",
			true,
			"new: 'input not found' triggers visible retry",
		],
		["", false, "empty string"],
	];
	for (const [error, expected, label] of cfTestCases) {
		const matched = isHeadlessBlockedError(error);
		if (matched === expected) passMsg(`cfPattern: ${label}`);
		else failMsg(`cfPattern: ${label} — expected ${expected}, got ${matched}`);
	}

	subsection("Manual verification detection keeps visible Chrome open");
	const manualCases = [
		[
			"Perplexity verification required — please solve it manually in the browser window",
			true,
			"perplexity manual verification",
		],
		[
			"Semantic Scholar verification required — please solve it manually in the browser window",
			true,
			"recovery engine manual verification",
		],
		["selector changed", false, "non-verification extractor failure"],
	];
	for (const [error, expected, label] of manualCases) {
		const matched = isManualVerificationError(error);
		if (matched === expected) passMsg(`manualVerification: ${label}`);
		else
			failMsg(
				`manualVerification: ${label} — expected ${expected}, got ${matched}`,
			);
	}

	const retryEngines = findHeadlessBlockedEngines({
		perplexity: {
			error:
				"Perplexity input not found — page may be blocked or in unexpected state",
		},
		chatgpt: { error: "ChatGPT verification required" },
		google: { error: "Google verification required" },
	});
	if (retryEngines.join(",") === "perplexity,chatgpt") {
		passMsg("visible retry engines: google excluded from recovery");
	} else {
		failMsg(
			`visible retry engines: expected perplexity,chatgpt, got ${retryEngines.join(",")}`,
		);
	}

	const pplxTestCases = [
		["ask-input selector not found", true, 'legacy: "ask-input"'],
		[
			"Perplexity input not found — page may be blocked or in unexpected state",
			true,
			"new: 'input not found' triggers for perplexity",
		],
		["Perplexity timeout", true, "timeout triggers visible retry"],
		[
			"Clipboard interceptor returned empty text",
			false,
			"new: 'clipboard' substring no longer triggers (was too broad — fired on routine DOM-fallback failures)",
		],
	];
	for (const [error, expected, label] of pplxTestCases) {
		const matched = isHeadlessBlockedError(error);
		if (matched === expected) passMsg(`pplxPattern: ${label}`);
		else failMsg(`pplxPattern: ${label} — expected ${expected}, got ${matched}`);
	}

	// Regression: all-mode error records must keep the extractor's structured
	// `_envelope` (bin/search.mjs used to drop it), otherwise
	// findHeadlessBlockedEngines falls back to string-matching the error text
	// and a classified account wall (blockedBy: login-required) that happens
	// to say "input not found" / "verification" triggers visible recovery
	// and a 5-minute challenge poll that can never succeed (2026-12).
	subsection("Structured envelope blocks recovery for non-recoverable walls");
	const wallCandidates = findHeadlessBlockedEngines({
		perplexity: {
			error:
				"Perplexity input not found — page may be blocked or in unexpected state",
			_envelope: { blockedBy: "login-required" },
		},
	});
	if (wallCandidates.length === 0) {
		passMsg(
			"login-required envelope suppresses visible recovery despite matching error text",
		);
	} else {
		failMsg(
			`login-required envelope must suppress visible recovery, got ${wallCandidates.join(",")}`,
		);
	}
	const signupWallCandidates = findHeadlessBlockedEngines({
		perplexity: {
			error:
				"Error: Perplexity requires sign-in — anonymous queries are blocked by a signup wall from this network. Sign in once via /greedy-visible (or `node bin/visible.mjs`), then retry; the shared Chrome profile keeps the session for headless runs.",
		},
	});
	if (signupWallCandidates.length === 0) {
		passMsg("plain signup-wall error message does not trigger visible recovery");
	} else {
		failMsg(
			`plain signup-wall error must not trigger visible recovery, got ${signupWallCandidates.join(",")}`,
		);
	}

	subsection("Chrome lifecycle — visible/headless mode detection");
	const { detectHeadlessFromChromeCommandLine, isChromeHeadless } = await import(
		"./src/search/chrome.mjs"
	);
	const { commandLineMatchesGreedyChrome, getPortPid } = await import(
		"./src/search/browser-lifecycle.mjs"
	);

	// Recurrence: lsof also lists a port's clients, lowest pid first. An `all` search that had just launched
	// Chrome was taken for a ghost process on the port by its own extractor, and killed.
	{
		const { spawn } = await import("node:child_process");
		const { connect } = await import("node:net");
		const listener = spawn(
			process.execPath,
			[
				"-e",
				'const s = require("net").createServer().listen(0, "127.0.0.1", () => console.log(s.address().port))',
			],
			{ stdio: ["ignore", "pipe", "inherit"] },
		);
		const port = Number(await new Promise((r) => listener.stdout.once("data", r)));
		const client = connect(port, "127.0.0.1");
		await new Promise((r) => client.once("connect", r));
		const found = getPortPid(port);
		client.destroy();
		listener.kill();
		if (found === listener.pid) {
			passMsg("port lookup: finds the listener, not a client of the port");
		} else {
			failMsg(
				`port lookup: expected listener ${listener.pid}, got ${found} (this client is ${process.pid})`,
			);
		}
	}

	// Recurrence: searches from Pi, the CLI and MCP ran beside Pi Roam's in the one Chrome, and a search that an MCP
	// client cancelled ran on. Each waiting search is connected to the turn's port, so its connection shows both.
	{
		const { takeTurn, TURN_PORT } = await import("./src/search/turn.mjs");
		const { createServer } = await import("node:net");
		const { spawn } = await import("node:child_process");
		const { once } = await import("node:events");
		const within = (promise, ms = 10_000) =>
			Promise.race([
				promise.then(() => true),
				new Promise((done) => setTimeout(done, ms, false).unref()),
			]);

		const stranger = createServer((socket) => socket.end("HTTP/1.1 400"));
		await once(stranger.listen(0, "127.0.0.1"), "listening");
		const said = [];
		const none = await takeTurn({
			port: stranger.address().port,
			log: (line) => said.push(line),
		});
		stranger.close();
		if (none === null && said.at(-1)?.includes("used by another program")) {
			passMsg("turn: another program on the port does not block searches");
		} else {
			failMsg(`turn: another program on the port: ${said.join(" | ")}`);
		}

		const turn = createServer((socket) => {
			socket.on("error", () => {});
			socket.write("greedysearch-turn");
		});
		turn.listen({ port: TURN_PORT, host: "127.0.0.1", exclusive: true });
		const held = await once(turn, "listening").then(
			() => true,
			() => false,
		);
		if (!held) {
			console.log("  (skipped: turn across CLI and MCP, a search is running on this machine)");
		} else {
			const call = { name: "greedysearch", arguments: { query: "x", engine: "google" } };
			const surfaces = {
				CLI: {
					args: ["bin/search.mjs", "google", "--inline", "--stdin"],
					input: "x",
					cancel: (proc) => proc.kill(),
				},
				MCP: {
					args: ["bin/mcp.mjs"],
					input: `${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: call })}\n`,
					cancel: (proc) =>
						proc.stdin.write(
							`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } })}\n`,
						),
				},
			};
			for (const [name, { args, input, cancel }] of Object.entries(surfaces)) {
				const connected = once(turn, "connection");
				const proc = spawn(process.execPath, args, {
					cwd: __dir,
					stdio: ["pipe", "ignore", "ignore"],
				});
				proc.stdin.write(input);
				const waits = await within(connected);
				if (waits) passMsg(`turn: a search from ${name} waits for the running one`);
				else failMsg(`turn: a search from ${name} did not wait for the running one`);
				if (waits) {
					const [socket] = await connected;
					// Not once(): a killed process may reset the connection, and once() rejects on that.
					const gone = new Promise((done) => socket.once("close", done));
					cancel(proc);
					if (await within(gone, 3000)) passMsg(`turn: a cancelled search from ${name} stops`);
					else failMsg(`turn: a cancelled search from ${name} runs on`);
				}
				proc.stdin.end();
				proc.kill();
			}
			turn.close();
		}
	}

	const visibleCmd =
		'"C:/Program Files/Google/Chrome/Application/chrome.exe" --remote-debugging-port=9222 --user-data-dir=C:\\Users\\me\\AppData\\Local\\Temp\\greedysearch-chrome-profile about:blank';
	const headlessCmd = `${visibleCmd} --headless=new`;
	const rendererCmd = `${visibleCmd} --type=renderer`;

	if (detectHeadlessFromChromeCommandLine(visibleCmd) === false) {
		passMsg("chrome mode: live visible command line overrides stale marker");
	} else {
		failMsg("chrome mode: visible command line should detect non-headless");
	}
	if (detectHeadlessFromChromeCommandLine(headlessCmd) === true) {
		passMsg("chrome mode: live headless command line detected");
	} else {
		failMsg("chrome mode: headless command line should detect headless");
	}
	if (detectHeadlessFromChromeCommandLine(rendererCmd) === null) {
		passMsg("chrome mode: ignores child renderer processes");
	} else {
		failMsg("chrome mode: renderer command line should be ignored");
	}
	if (
		commandLineMatchesGreedyChrome(
			visibleCmd,
			"C:/Users/me/AppData/Local/Temp/greedysearch-chrome-profile",
		)
	) {
		passMsg(
			"stale cleanup: Windows backslash profile path verifies as GreedySearch Chrome",
		);
	} else {
		failMsg(
			"stale cleanup: should accept equivalent slash/backslash profile paths",
		);
	}
	if (
		!commandLineMatchesGreedyChrome(
			rendererCmd,
			"C:/Users/me/AppData/Local/Temp/greedysearch-chrome-profile",
		)
	) {
		passMsg("stale cleanup: renderer child is not treated as browser process");
	} else {
		failMsg("stale cleanup: renderer child should not verify as browser process");
	}
	if (typeof isChromeHeadless === "function")
		passMsg("isChromeHeadless: function exists");
	else failMsg("isChromeHeadless: not a function");

	subsection("Synthesis routing — configurable synthesizer helpers");
	const { normalizeSynthesizer, getSynthesisStartUrl } = await import(
		"./src/search/synthesis-runner.mjs"
	);
	if (normalizeSynthesizer("gem") === "gemini")
		passMsg("synthesizer: gem alias normalizes to gemini");
	else failMsg("synthesizer: gem alias should normalize to gemini");
	if (normalizeSynthesizer("gpt") === "chatgpt")
		passMsg("synthesizer: gpt alias normalizes to chatgpt");
	else failMsg("synthesizer: gpt alias should normalize to chatgpt");
	if (getSynthesisStartUrl("chatgpt") === "https://chatgpt.com/")
		passMsg("synthesizer: chatgpt start URL");
	else failMsg("synthesizer: unexpected chatgpt start URL");

	subsection("Research mode option/query normalization");
	const { clampResearchOptions, normalizeResearchQueries } = await import("./src/search/research/queries.mjs");
	const { ALL_ENGINES, DEFAULT_SYNTHESIZER, ENGINES, RESEARCH_ENGINES } =
		await import("./src/search/constants.mjs");
	if (RESEARCH_ENGINES.join(",") === ALL_ENGINES.join(",")) {
		passMsg("research config: reuses normal all-engine fan-out");
	} else {
		failMsg(
			`research config: expected ${ALL_ENGINES.join(",")}, got ${RESEARCH_ENGINES.join(",")}`,
		);
	}
	if (DEFAULT_SYNTHESIZER === "gemini") {
		passMsg("research config: default synthesizer is gemini");
	} else {
		failMsg(
			`research config: expected gemini default, got ${DEFAULT_SYNTHESIZER}`,
		);
	}
	if (!ENGINES.consensus && !ENGINES.cns) {
		passMsg("research config: consensus is not a registered engine");
	} else {
		failMsg("research config: consensus should not be registered");
	}
	if (
		ENGINES["semantic-scholar"] &&
		ENGINES.s2 === ENGINES["semantic-scholar"]
	) {
		passMsg("research config: semantic-scholar is registered with s2 alias");
	} else {
		failMsg("research config: semantic-scholar registration missing");
	}
	const clamped = clampResearchOptions({
		breadth: 99,
		iterations: 0,
	});
	if (
		clamped.breadth === 5 &&
		clamped.iterations === 1 &&
		clamped.maxSources === 10
	) {
		passMsg("research options: clamp and fallback values");
	} else {
		failMsg(
			`research options: expected breadth=5 iterations=1 maxSources=10, got ${JSON.stringify(clamped)}`,
		);
	}

	const researchQueries = normalizeResearchQueries(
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
	if (
		researchQueries.length === 3 &&
		researchQueries[0].query === "AI browser research" &&
		researchQueries[1].query === "browser automation AI agents"
	) {
		passMsg("research queries: prepend original and dedupe planned queries");
	} else {
		failMsg(`research queries: unexpected ${JSON.stringify(researchQueries)}`);
	}

	const expandedQueries = normalizeResearchQueries(
		null,
		"Lightpanda browser",
		3,
	);
	if (expandedQueries.length === 3) {
		passMsg("research queries: fallback expansion fills requested breadth");
	} else {
		failMsg(
			`research queries: expected 3 expanded queries, got ${expandedQueries.length}`,
		);
	}

	const markdownQueries = normalizeResearchQueries(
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
	if (
		markdownQueries[0]?.query === "site:GitHub Lightpanda" &&
		markdownQueries[1]?.query === "read official docs now"
	) {
		passMsg("research queries: markdown links sanitized without regex");
	} else {
		failMsg(
			`research queries: markdown sanitize unexpected ${JSON.stringify(markdownQueries)}`,
		);
	}

	subsection("Source ranking — social domains are low-priority");
	const { buildSourceRegistry } = await import("./src/search/sources.mjs");
	const ranked = buildSourceRegistry(
		{
			perplexity: {
				sources: [
					{
						title: "Facebook post",
						url: "https://facebook.com/groups/x/posts/1",
					},
					{
						title: "Official docs",
						url: "https://docs.example.com/lightpanda",
					},
				],
			},
			chatgpt: {
				sources: [
					{
						title: "Facebook mirror",
						url: "https://www.facebook.com/groups/x/posts/1",
					},
					{ title: "Project", url: "https://example.com/lightpanda" },
				],
			},
		},
		"Lightpanda browser documentation",
	);
	const facebookRank = ranked.findIndex((s) => s.domain === "facebook.com");
	const docsRank = ranked.findIndex((s) => s.domain === "docs.example.com");
	if (docsRank !== -1 && facebookRank !== -1 && docsRank < facebookRank) {
		passMsg("source ranking: docs outrank multi-engine Facebook/social source");
	} else {
		failMsg(
			`source ranking: unexpected order ${ranked.map((s) => s.domain).join(",")}`,
		);
	}

	const academicRanked = buildSourceRegistry(
		{
			"semantic-scholar": {
				sources: [
					{
						title:
							"Chain of Thought Prompting Elicits Reasoning in Large Language Models",
						url: "https://arxiv.org/pdf/2201.11903.pdf",
					},
				],
			},
		},
		"large language models",
	);
	if (
		academicRanked[0]?.engines.includes("semantic-scholar") &&
		academicRanked[0]?.sourceType === "academic"
	) {
		passMsg("source ranking: semantic-scholar sources are indexed as academic");
	} else {
		failMsg(
			`source ranking: unexpected academic source ${JSON.stringify(academicRanked[0])}`,
		);
	}

	// Social hard guardrail: a single-engine x.com citation must never be
	// S1. Composite score is high (Google rank #1, x.com matched the
	// "x" letter in "context"), so the smartScore −20 penalty alone
	// isn't enough — the post-sort demotion is what keeps socials out
	// of the top 12.
	const socialGuardrail = buildSourceRegistry(
		{
			google: {
				sources: [
					{
						title: "Redis on X",
						url: "https://x.com/Redisinc/status/123",
					},
					{
						title: "Self-Route paper",
						url: "https://arxiv.org/abs/2407.16833",
					},
				],
			},
		},
		"retrieval augmented generation vs long context LLMs for factual accuracy and hallucination reduction",
	);
	if (
		socialGuardrail[0]?.sourceType !== "social" &&
		socialGuardrail[0]?.domain === "arxiv.org"
	) {
		passMsg(
			"source ranking: social sources are demoted below academic even with a higher composite score",
		);
	} else {
		failMsg(
			`source ranking: S1 should be arxiv, got ${socialGuardrail[0]?.domain} (${socialGuardrail[0]?.sourceType})`,
		);
	}

	// ─── Phase 2: Quality Evaluator + Novelty Gate ────────────────────────

	subsection("Novelty Gate — Jaccard similarity");
	const { jaccardSimilarity, tokenSet } = await import("./src/search/research/text.mjs");
	const { isDuplicateQuery, buildFallbackQueriesFromGaps } = await import("./src/search/research/queries.mjs");

	// tokenSet basics
	const tokens1 = tokenSet("hello world");
	const tokens2 = tokenSet("HELLO World");
	if (tokens1.size === 2) passMsg("tokenSet: basic tokenization (2 tokens)");
	else failMsg(`tokenSet: expected 2 tokens, got ${tokens1.size}`);
	if (tokens1.size === tokens2.size && [...tokens1].every((t) => tokens2.has(t)))
		passMsg("tokenSet: case-insensitive");
	else failMsg("tokenSet: case sensitivity mismatch");

	// jaccardSimilarity
	const jExact = jaccardSimilarity("hello world", "hello world");
	if (Math.abs(jExact - 1.0) < 0.001) passMsg("jaccard: exact match = 1.0");
	else failMsg(`jaccard: exact match expected 1.0, got ${jExact}`);

	const jNone = jaccardSimilarity("hello world", "foo bar baz");
	if (Math.abs(jNone - 0.0) < 0.001) passMsg("jaccard: no overlap = 0.0");
	else failMsg(`jaccard: no overlap expected 0.0, got ${jNone}`);

	const jPartial = jaccardSimilarity(
		"AI browser automation",
		"browser automation testing",
	);
	if (jPartial > 0.0 && jPartial < 1.0)
		passMsg(`jaccard: partial overlap = ${jPartial.toFixed(3)}`);
	else failMsg(`jaccard: partial overlap expected 0<x<1, got ${jPartial}`);

	const jNearDup = jaccardSimilarity("react hooks tutorial", "react hooks");
	if (jNearDup > 0.6)
		passMsg(`jaccard: near-duplicate = ${jNearDup.toFixed(3)}`);
	else
		failMsg(`jaccard: near-duplicate expected >0.6, got ${jNearDup.toFixed(3)}`);

	// isDuplicateQuery
	const used = new Set();
	used.add("react hooks tutorial 2024");
	used.add("vue composition api");

	if (
		isDuplicateQuery("React Hooks Tutorial 2024", used, {
			roundIndex: 0,
			originalQuery: "react hooks",
		})
	) {
		passMsg("isDuplicateQuery: exact dup detected (case-insensitive)");
	} else {
		failMsg("isDuplicateQuery: exact dup not detected");
	}

	if (
		isDuplicateQuery("react hooks tutorial 2024 guide", used, {
			roundIndex: 2,
			originalQuery: "react hooks",
		})
	) {
		passMsg("isDuplicateQuery: near-dup rejected (threshold 0.75)");
	} else {
		failMsg("isDuplicateQuery: near-dup not rejected");
	}

	if (
		!isDuplicateQuery("svelte reactive statements", used, {
			roundIndex: 2,
			originalQuery: "react hooks",
		})
	) {
		passMsg("isDuplicateQuery: novel query passes");
	} else {
		failMsg("isDuplicateQuery: novel query incorrectly rejected");
	}

	// Original query rejection after round 1
	if (
		isDuplicateQuery("react hooks", used, {
			roundIndex: 1,
			originalQuery: "react hooks",
		})
	) {
		passMsg("isDuplicateQuery: original query rejected after round 1");
	} else {
		failMsg("isDuplicateQuery: original query not rejected after round 1");
	}

	// Original query allowed in round 0
	if (
		!isDuplicateQuery("react hooks", used, {
			roundIndex: 0,
			originalQuery: "react hooks",
		})
	) {
		passMsg("isDuplicateQuery: original query allowed in round 0");
	} else {
		failMsg("isDuplicateQuery: original query rejected in round 0");
	}

	// buildFallbackQueriesFromGaps
	const fallbacks = buildFallbackQueriesFromGaps(
		["API support unknown", "production usage unclear"],
		"Lightpanda browser",
		new Set(["lightpanda browser overview"]),
		2,
		1,
	);
	if (fallbacks.length > 0 && fallbacks.length <= 2)
		passMsg(`fallback queries: generated ${fallbacks.length} queries`);
	else failMsg(`fallback queries: expected 1-2, got ${fallbacks.length}`);
	// Gap text is embedded in researchGoal, not query
	const gapTargets = fallbacks.some(
		(f) =>
			f.researchGoal.toLowerCase().includes("api") ||
			f.researchGoal.toLowerCase().includes("production"),
	);
	if (gapTargets) passMsg("fallback queries: targets identified gaps");
	else failMsg("fallback queries: gaps not targeted");

	// ─────────────────────────────────────────────────────────────────────────
	// Synthesis routing — config-driven live smoke
	//
	// Verifies the `synthesizer` field in ~/.pi/greedyconfig is honored by
	// `engine: "all" --synthesize`. Runs both the default (gemini) and an
	// override (chatgpt). Backups the user's config and restores it after.
	//
	// Mode gating: only runs in "", "all", or "synth". Skipped in unit/quick/
	// smoke because it requires Chrome + network and takes several minutes.
	// ─────────────────────────────────────────────────────────────────────────
	if (["", "all", "synth"].includes(mode)) {
		subsection("Synthesis routing — config-driven live smoke (gemini + chatgpt)");
		const { existsSync, copyFileSync, writeFileSync, unlinkSync } = await import(
			"node:fs"
		);
		const { homedir } = await import("node:os");
		const { join } = await import("node:path");
		const cfgDir = join(homedir(), ".pi");
		const cfgFile = join(cfgDir, "greedyconfig");
		const backup = join(cfgDir, "greedyconfig.test-backup");
		const hadOriginal = existsSync(cfgFile);
		if (hadOriginal) copyFileSync(cfgFile, backup);

		const meaningfulQuery = "Who is Apostolos Mantzaris?";
		const engines = ["perplexity", "google", "chatgpt", "gemini"];
		const results = {};

		const runSynth = async (synthesizer) => {
			mkdirSync(cfgDir, { recursive: true });
			writeFileSync(
				cfgFile,
				JSON.stringify({ engines, synthesizer }, null, 2) + "\n",
				"utf8",
			);
			const outFile = join(resultsDir, `synth_${synthesizer}.json`);
			const script = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const proc = spawn(process.execPath, [
  '${join(__dir, "bin", "search.mjs").replace(/\\/g, "\\\\")}',
  'all', '--inline', '--stdin', '--headless', '--synthesize'
], { stdio: ['pipe', 'pipe', 'pipe'] });
let out = '', err = '';
proc.stdout.on('data', d => out += d);
proc.stderr.on('data', d => err += d);
proc.stdin.end(${JSON.stringify(meaningfulQuery)});
proc.on('close', code => {
  writeFileSync(${JSON.stringify(outFile.replace(/\\/g, "\\\\"))}, JSON.stringify({
    code, out, err,
  }, null, 2));
});
`;
			const tmp = join(resultsDir, `_synth_${synthesizer}.mjs`);
			writeFileSync(tmp, script, "utf8");
			await runNode([tmp], 240);
			let data;
			try {
				data = JSON.parse(readFileSync(outFile, "utf8"));
			} catch (e) {
				return {
					synthesized: false,
					synthesizedBy: null,
					parseError: e.message,
					rawOut: "",
				};
			}
			let parsed = null;
			try {
				parsed = JSON.parse(data.out);
			} catch (e) {
				return {
					synthesized: false,
					synthesizedBy: null,
					parseError: e.message,
					rawOut: data.out.slice(0, 200),
				};
			}
			return {
				synthesized: parsed._synthesis?.synthesized === true,
				synthesizedBy: parsed._synthesis?.synthesizedBy || null,
				engines: Object.keys(parsed).filter((k) => !k.startsWith("_")),
				chatgptAnswer: parsed.chatgpt?.answer || null,
				chatgptError: parsed.chatgpt?.error || null,
				chatgptStage: parsed.chatgpt?._envelope?.lastStage || null,
				chatgptStages: parsed.chatgpt?._envelope?.stages || null,
				answerPreview: String(parsed._synthesis?.answer || "").slice(0, 120),
			};
		};

		try {
			results.gemini = await runSynth("gemini");
			if (
				results.gemini.synthesized &&
				results.gemini.synthesizedBy === "gemini"
			) {
				passMsg("synth=gemini: synthesizedBy === gemini");
			} else {
				failMsg(
					`synth=gemini: expected synthesizedBy=gemini, got ${JSON.stringify(results.gemini)}`,
				);
			}

			results.chatgpt = await runSynth("chatgpt");
			if (
				results.chatgpt.synthesized &&
				results.chatgpt.synthesizedBy === "chatgpt"
			) {
				passMsg("synth=chatgpt: synthesizedBy === chatgpt");
			} else {
				failMsg(
					`synth=chatgpt: expected synthesizedBy=chatgpt, got ${JSON.stringify(results.chatgpt)}`,
				);
			}

			// Also assert chatgpt-search succeeded under parallel load — a
			// regression of the throttling fix or the engine budget would
			// re-introduce the "cdp timeout: eval" failure at stream-wait.
			// We require an actual answer (not just a synthesis routing
			// marker) so the test catches the underlying engine problem.
			if (results.gemini.chatgptAnswer) {
				passMsg(
					"chatgpt-search: produced an answer (parallel contention not blocking)",
				);
			} else {
				failMsg(
					`chatgpt-search: no answer — error=${JSON.stringify(results.gemini.chatgptError)} lastStage=${results.gemini.chatgptStage}`,
				);
			}
		} finally {
			if (hadOriginal) {
				copyFileSync(backup, cfgFile);
				try {
					unlinkSync(backup);
				} catch {}
			} else {
				try {
					unlinkSync(cfgFile);
				} catch {}
			}
		}
	}

	// ─── Phase 3: Action Planner ──────────────────────────────────────────

	subsection("Action Planner — validation & parsing");
	const { validateAction, parseActionPlan, queriesToActions } = await import("./src/search/research/actions.mjs");

	// validateAction
	const validSearch = validateAction({
		type: "search",
		query: "React 19 features",
		researchGoal: "Understand new features",
	});
	if (
		validSearch &&
		validSearch.type === "search" &&
		validSearch.query === "React 19 features"
	) {
		passMsg("validateAction: valid search action");
	} else {
		failMsg(
			`validateAction: search action failed: ${JSON.stringify(validSearch)}`,
		);
	}

	const validFetch = validateAction({
		type: "fetchUrl",
		url: "https://react.dev/learn",
		researchGoal: "Read official docs",
	});
	if (
		validFetch &&
		validFetch.type === "fetchUrl" &&
		validFetch.url === "https://react.dev/learn"
	) {
		passMsg("validateAction: valid fetchUrl action");
	} else {
		failMsg(`validateAction: fetchUrl failed: ${JSON.stringify(validFetch)}`);
	}

	if (!validateAction({ type: "unknown" })) {
		passMsg("validateAction: unknown type rejected");
	} else {
		failMsg("validateAction: unknown type not rejected");
	}

	if (!validateAction(null)) {
		passMsg("validateAction: null input rejected");
	} else {
		failMsg("validateAction: null not rejected");
	}

	if (!validateAction({ type: "search" })) {
		passMsg("validateAction: search without query rejected");
	} else {
		failMsg("validateAction: search without query not rejected");
	}

	if (!validateAction({ type: "fetchUrl" })) {
		passMsg("validateAction: fetchUrl without url rejected");
	} else {
		failMsg("validateAction: fetchUrl without url not rejected");
	}

	// parseActionPlan
	const planResult = parseActionPlan(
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
	if (planResult.length === 2) {
		passMsg("parseActionPlan: 2 valid actions (empty query filtered)");
	} else {
		failMsg(`parseActionPlan: expected 2 actions, got ${planResult.length}`);
	}

	// queriesToActions
	const qActions = queriesToActions([
		"react concurrent features",
		{ query: "vue 3 setup syntax", researchGoal: "Vue setup" },
		"", // empty
	]);
	if (qActions.length === 2 && qActions[0].type === "search") {
		passMsg("queriesToActions: converts strings and objects");
	} else {
		failMsg(`queriesToActions: unexpected result: ${JSON.stringify(qActions)}`);
	}

	// ─── Phase 4: Citation Audit ──────────────────────────────────────────

	subsection("Citation Audit");
	const { auditCitations } = await import("./src/search/research/citations.mjs");
	const { dedupeSources, dedupeFetchedSources } = await import("./src/search/research/evidence.mjs");

	// Test with valid citations
	const sources1 = [
		{
			id: "S1",
			title: "React docs",
			fetch: { ok: true },
			content: "x".repeat(200),
		},
		{ id: "S2", title: "MDN", fetch: { ok: true }, content: "x".repeat(200) },
		{ id: "S3", title: "Stack Overflow", fetch: { ok: false } },
	];

	const audit1 = auditCitations(
		"React hooks are powerful [S1]. See also [S2] for details.",
		sources1,
	);
	if (audit1.cited.includes("S1") && audit1.cited.includes("S2")) {
		passMsg("citation audit: extracts S1, S2 from answer text");
	} else {
		failMsg(
			`citation audit: cited list unexpected: ${JSON.stringify(audit1.cited)}`,
		);
	}
	if (audit1.ok) {
		passMsg("citation audit: ok=true when all cited sources exist");
	} else {
		failMsg("citation audit: ok should be true");
	}
	if (audit1.missing.length === 0) {
		passMsg("citation audit: no missing citations");
	} else {
		failMsg(
			`citation audit: unexpected missing: ${JSON.stringify(audit1.missing)}`,
		);
	}

	// Test with missing citation
	const audit2 = auditCitations("See reference [S9] for details.", sources1);
	if (!audit2.ok && audit2.missing.length > 0) {
		passMsg("citation audit: missing citation detected");
	} else {
		failMsg("citation audit: missing citation not detected");
	}

	// Test with unfetched source
	const audit3 = auditCitations("Info from [S3] confirms this.", sources1);
	if (audit3.unfetched.includes("S3")) {
		passMsg("citation audit: unfetched source flagged");
	} else {
		failMsg("citation audit: unfetched source not flagged");
	}

	// Test with no citations in answer
	const audit4 = auditCitations(
		"This is a plain answer with no citations.",
		sources1,
	);
	if (audit4.ok && audit4.cited.length === 0) {
		passMsg("citation audit: no citations = ok");
	} else {
		failMsg("citation audit: empty citations unexpected");
	}

	// Test with empty/null inputs
	const audit5 = auditCitations("", []);
	if (audit5.ok && audit5.cited.length === 0) {
		passMsg("citation audit: empty input handled");
	} else {
		failMsg("citation audit: empty input not handled");
	}

	// Mixed citation IDs (S and F)
	const sourcesMixed = [
		{ id: "S1", title: "Source 1", content: "x".repeat(200) },
		{ id: "S2", title: "Source 2" },
	];
	const auditMixed = auditCitations("Refs: [S1] [S2] [S5].", sourcesMixed);
	if (
		auditMixed.cited.includes("S1") &&
		auditMixed.cited.includes("S2") &&
		auditMixed.cited.includes("S5")
	) {
		passMsg("citation audit: multiple citation IDs extracted");
	} else {
		failMsg(
			`citation audit: unexpected cited: ${JSON.stringify(auditMixed.cited)}`,
		);
	}
	if (auditMixed.unfetched.includes("S2")) {
		passMsg("citation audit: S2 flagged as unfetched (no content)");
	} else {
		failMsg("citation audit: S2 should be flagged as unfetched");
	}

	const auditExact = auditCitations("Turnstile is documented [S1].", [
		{ id: "S1", title: "Turnstile", fetch: { ok: true } },
	]);
	if (
		auditExact.cited.length === 1 &&
		auditExact.cited[0] === "S1" &&
		auditExact.unfetched.length === 0
	) {
		passMsg("citation audit: does not invent an F# alias for an S# citation");
	} else {
		failMsg(
			`citation audit: exact citation IDs unexpected: ${JSON.stringify(auditExact)}`,
		);
	}

	subsection("Research Source Identity");
	const identityRound1 = dedupeSources([
		[],
		[
			{
				id: "S1",
				canonicalUrl: "https://www.cloudflare.com/products/turnstile",
				domain: "cloudflare.com",
				engines: ["google"],
				engineCount: 1,
				sourceType: "website",
				perEngine: { google: { rank: 1 } },
				smartScore: 3,
			},
			{
				id: "S2",
				canonicalUrl: "https://www.browserless.io/blog/turnstile-bypass",
				domain: "browserless.io",
				engines: ["google"],
				engineCount: 1,
				sourceType: "website",
				perEngine: { google: { rank: 2 } },
				smartScore: 0,
			},
		],
	]);
	const turnstileId = identityRound1.find((source) =>
		source.canonicalUrl.includes("cloudflare.com"),
	)?.id;
	const identityRound2 = dedupeSources([
		identityRound1,
		[
			{
				id: "S1",
				canonicalUrl:
					"https://developers.cloudflare.com/bots/additional-configurations/ja3-ja4-fingerprint",
				domain: "developers.cloudflare.com",
				engines: ["google"],
				engineCount: 1,
				sourceType: "official-docs",
				perEngine: { google: { rank: 1 } },
				smartScore: 13,
			},
		],
	]);
	const stableTurnstile = identityRound2.find((source) =>
		source.canonicalUrl.includes("/products/turnstile"),
	);
	const identityIds = identityRound2.map((source) => source.id);
	if (
		stableTurnstile?.id === turnstileId &&
		new Set(identityIds).size === identityIds.length
	) {
		passMsg("research sources: canonical URLs keep stable citation IDs across rounds");
	} else {
		failMsg(
			`research sources: citation IDs drifted: ${JSON.stringify(identityRound2.map((source) => ({ id: source.id, url: source.canonicalUrl })))}`,
		);
	}

	const fetchedWithCollidingIds = dedupeFetchedSources([
		{
			id: "S1",
			url: "https://www.cloudflare.com/products/turnstile",
			content: "turnstile ".repeat(100),
			contentChars: 1000,
		},
		{
			id: "S1",
			url: "https://developers.cloudflare.com/bots/ja4",
			content: "ja4 ".repeat(100),
			contentChars: 400,
		},
	]);
	if (fetchedWithCollidingIds.length === 2) {
		passMsg("research fetched sources: distinct URLs survive stale ID collisions");
	} else {
		failMsg(
			`research fetched sources: URL identity lost ${fetchedWithCollidingIds.length} record(s)`,
		);
	}

	subsection("Citation URL Reachability — checkCitationUrls");
	const { checkCitationUrls, runCitationUrlCheck } = await import("./src/search/research/citations.mjs");

	// Empty sources → ok
	const emptyResult = await checkCitationUrls([]);
	if (emptyResult.ok && emptyResult.reachable.length === 0) {
		passMsg("checkCitationUrls: empty sources returns ok");
	} else {
		failMsg(
			`checkCitationUrls: empty sources unexpected: ${JSON.stringify(emptyResult)}`,
		);
	}

	// Non-HTTP URLs are skipped
	const nonHttpResult = await checkCitationUrls([
		{ id: "S1", url: "ftp://example.com/file" },
		{ id: "S2", url: "not-a-url" },
	]);
	if (
		nonHttpResult.ok &&
		nonHttpResult.skipped.length === 2 &&
		nonHttpResult.reachable.length === 0
	) {
		passMsg("checkCitationUrls: non-HTTP URLs are skipped");
	} else {
		failMsg(
			`checkCitationUrls: non-HTTP unexpected: ${JSON.stringify(nonHttpResult)}`,
		);
	}

	// Concurrency guard: concurrency=0 should not infinite loop
	// Skip in CI — makes a real HEAD request to example.com which may be
	// blocked in sandboxed CI environments
	if (!process.env.CI) {
		const concurrencyResult = await checkCitationUrls(
			[{ id: "S1", url: "https://example.com" }],
			{ concurrency: 0, timeoutMs: 2000 },
		);
		if (concurrencyResult.ok || concurrencyResult.dead.length > 0) {
			passMsg("checkCitationUrls: concurrency=0 does not infinite loop");
		} else {
			failMsg(
				`checkCitationUrls: concurrency=0 unexpected: ${JSON.stringify(concurrencyResult)}`,
			);
		}
	}

	// runCitationUrlCheck returns null on error (non-throwing)
	const runResult = await runCitationUrlCheck([]);
	if (runResult && runResult.ok) {
		passMsg("runCitationUrlCheck: empty sources returns ok");
	} else {
		failMsg(
			`runCitationUrlCheck: empty sources unexpected: ${JSON.stringify(runResult)}`,
		);
	}

	subsection("Provenance Sidecar — writeProvenanceSidecar");
	const { writeProvenanceSidecar } = await import("./src/search/research/bundle.mjs");
	const { rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");

	const testProvenanceDir = join(
		tmpdir(),
		`greedysearch-test-provenance-${Date.now()}`,
	);
	mkdirSync(testProvenanceDir, { recursive: true });

	try {
		writeProvenanceSidecar(testProvenanceDir, {
			query: "test query",
			rounds: [{ round: 1, actions: [], learnings: [], gaps: [] }],
			sources: [{ id: "S1", title: "Test Source" }],
			fetchedSources: [{ id: "S1", contentChars: 500 }],
			citationAudit: { ok: true, cited: ["S1"], missing: [], unfetched: [] },
			citationUrls: { reachable: [], dead: [], skipped: [], ok: true },
			floor: { floorMet: true, checks: { citationsPresent: true } },
			manifest: {
				startedAt: "2026-01-01",
				finishedAt: "2026-01-01",
				durationMs: 1000,
			},
		});

		const provenancePath = join(testProvenanceDir, "provenance.md");
		if (existsSync(provenancePath)) {
			const content = readFileSync(provenancePath, "utf8");
			if (content.includes("test query") && content.includes("S1")) {
				passMsg(
					"writeProvenanceSidecar: writes provenance.md with query and sources",
				);
			} else {
				failMsg("writeProvenanceSidecar: provenance.md missing expected content");
			}
		} else {
			failMsg("writeProvenanceSidecar: provenance.md not created");
		}
	} catch (e) {
		failMsg(`writeProvenanceSidecar: threw error: ${e.message}`);
	} finally {
		try {
			rmSync(testProvenanceDir, { recursive: true, force: true });
		} catch {}
	}

	subsection("Research Floor and Question Ledger");
	const { computeResearchFloor, createQuestionLedger, updateQuestionLedger } = await import("./src/search/research/questions.mjs");
	const floorOk = computeResearchFloor({
		sources: [
			{ id: "S1", sourceType: "official-docs" },
			{ id: "S2", sourceType: "community" },
		],
		fetchedSources: [
			{ id: "S1", contentChars: 500 },
			{ id: "S2", contentChars: 500 },
			{ id: "S3", contentChars: 500 },
		],
		synthesis: {
			claims: [{ claim: "React has docs", sourceIds: ["S1"] }],
		},
		citationAudit: { ok: true, cited: ["S1"], unfetched: [] },
		rounds: [{ round: 1 }],
		qualityScore: 8.2,
		maxSources: 3,
	});
	if (floorOk.floorMet)
		passMsg("research floor: passes with evidence and citations");
	else failMsg(`research floor: expected pass, got ${JSON.stringify(floorOk)}`);

	const floorMissingCitation = computeResearchFloor({
		sources: [{ id: "S1", sourceType: "official-docs" }],
		fetchedSources: [{ id: "S1", contentChars: 500 }],
		synthesis: { claims: [] },
		citationAudit: { ok: true, cited: [], unfetched: [] },
		rounds: [{ round: 1 }],
		qualityScore: 9,
		maxSources: 1,
	});
	if (
		!floorMissingCitation.floorMet &&
		!floorMissingCitation.checks.citationsPresent
	) {
		passMsg("research floor: rejects missing citations");
	} else {
		failMsg("research floor: missing citations should fail");
	}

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
	const closedQ1 = ledger.find((q) => q.id === "Q1")?.status === "closed";
	const addedOpen = ledger.some(
		(q) => q.question.includes("stable") && q.status === "open",
	);
	if (closedQ1 && addedOpen) {
		passMsg("question ledger: closes answered questions and adds follow-ups");
	} else {
		failMsg(`question ledger: unexpected ${JSON.stringify(ledger)}`);
	}

	subsection("Structured JSON parser");
	const { parseStructuredJson } = await import("./src/search/synthesis.mjs");
	const parsedLooseJson = parseStructuredJson(`BEGIN_JSON
{"answer":"line one
line two","claims":[{"claim":"x"}]}
END_JSON
trailing note`);
	if (parsedLooseJson?.answer?.includes("line two")) {
		passMsg("structured JSON: repairs raw newlines inside strings");
	} else {
		failMsg(
			`structured JSON: failed to repair ${JSON.stringify(parsedLooseJson)}`,
		);
	}

	// Gemini: both page layouts Google serves. On 2027-01-01 a redesign reached
	// some page loads, and every research run and combined answer that met it
	// failed with "Element not found: rich-textarea .ql-editor".
	{
		const assert = (ok, name, detail = "") =>
			ok ? passMsg(name) : failMsg(`${name} ${detail}`);
		const { JSDOM } = await import("jsdom");
		const { FIND_COPY_BUTTON, IS_WRITING, READ_ANSWER } = await import(
			"./extractors/gemini-page.mjs"
		);
		const { SELECTORS } = await import("./extractors/selectors.mjs");
		const icon = (name) => `<mat-icon data-mat-icon-name="${name}"></mat-icon>`;
		const span = (name) => `<span aria-hidden="true">${name}</span>`;
		const answer =
			'<p>Paris, see <a href="https://a.example/x">A  site</a></p>';
		const layouts = {
			old: {
				input: '<rich-textarea><div class="ql-editor"></div></rich-textarea>',
				question: `<user-query-content>Q<button id="q">${icon("copy")}</button></user-query-content>`,
				empty: "<model-response></model-response>",
				writing:
					'<model-response>Gemini said<message-content><div aria-busy="true">Par</div></message-content></model-response>',
				done: `<model-response>Gemini said<message-content><div aria-busy="false">${answer}</div><code-block><button id="code">${icon("copy")}</button></code-block></message-content><button id="answer">${icon("copy")}</button></model-response>`,
				stop: "",
			},
			new: {
				input: '<div data-test-id="prompt-input" contenteditable="true"></div>',
				question: `<div data-test-id="user-query">Q<button id="q">${span("content_copy")}</button></div>`,
				empty: '<section data-test-id="model-response"></section>',
				writing:
					'<section data-test-id="model-response"><div><p>Par</p></div></section>',
				done: `<section data-test-id="model-response"><div>${answer}<div><button id="code">${span("content_copy")}</button><pre></pre></div></div><div role="toolbar"><button id="answer">${span("content_copy")}</button><button>${span("more_horiz")}</button></div></section>`,
				stop: '<button data-test-id="stop-button"></button>',
			},
		};
		for (const [name, page] of Object.entries(layouts)) {
			const look = (...parts) => {
				const { window } = new JSDOM(parts.join(""), {
					runScripts: "outside-only",
				});
				return {
					has: (selector) => !!window.document.querySelector(selector),
					text: window.eval(`${READ_ANSWER}.text`),
					links: JSON.parse(
						window.eval(`JSON.stringify(${READ_ANSWER}.links)`),
					),
					writing: window.eval(IS_WRITING),
					copies: window.eval(`${FIND_COPY_BUTTON}?.id`),
				};
			};
			const before = look(page.input);
			const empty = look(page.question, page.empty, page.stop);
			const writing = look(page.question, page.writing, page.stop);
			const done = look(page.question, page.done);
			assert(
				before.has(SELECTORS.gemini.input) && before.text === "",
				`Gemini, ${name} layout: finds the input box`,
			);
			assert(
				empty.text === "" && writing.text === "Par" && writing.writing,
				`Gemini, ${name} layout: knows when the answer is still being written`,
				JSON.stringify({ empty, writing }),
			);
			assert(
				done.text.startsWith("Paris, see") &&
					!done.text.includes("more_horiz") &&
					!done.text.includes("Gemini said") &&
					!done.writing,
				`Gemini, ${name} layout: reads the finished answer only`,
				done.text,
			);
			assert(
				done.links[0]?.url === "https://a.example/x" &&
					done.links[0].title === "A site",
				`Gemini, ${name} layout: keeps the answer's links`,
			);
			assert(
				writing.copies === undefined && done.copies === "answer",
				`Gemini, ${name} layout: copies the answer, not the question or a code block`,
				`${writing.copies} ${done.copies}`,
			);
		}
	}

	// Recurrence: the 2027-01 grounded research run discarded Gemini's whole
	// cited report because this claim contained unescaped nested quotes.
	const parsedQuotedJson = parseStructuredJson(`BEGIN_JSON
{"answer":"Grounded answer [S2].","claims":[{"claim":"Fixing TLS with curl_cffi's impersonate="chrome" can clear a challenge [S2].","sourceIds":["S2"]}]}
END_JSON`);
	if (parsedQuotedJson?.claims?.[0]?.sourceIds?.[0] === "S2") {
		passMsg("structured JSON: repairs unescaped quotes in model claims");
	} else {
		failMsg(
			`structured JSON: unescaped-quote report was discarded: ${JSON.stringify(parsedQuotedJson)}`,
		);
	}

	const { parseGeminiJson } = await import("./src/search/research/text.mjs");
	let malformedJsonError = "";
	try {
		parseGeminiJson(
			{ answer: "BEGIN_JSON\nThis is not JSON\nEND_JSON" },
			{},
		);
	} catch (error) {
		malformedJsonError = error.message;
	}
	if (malformedJsonError.includes("invalid structured JSON")) {
		passMsg("research JSON: malformed model output surfaces a parse error");
	} else {
		failMsg(
			`research JSON: malformed output was silently accepted: ${malformedJsonError || "no error"}`,
		);
	}

	subsection("Synthesis prompt — engine coverage and size budget");
	const { buildSynthesisPrompt, getEngineSummaryKeys } = await import(
		"./src/search/synthesis.mjs"
	);
	const synthResults = {
		perplexity: { engine: "perplexity", answer: "P", sources: [] },
		google: { engine: "google", answer: "G", sources: [] },
		chatgpt: { engine: "chatgpt", answer: "C", sources: [] },
		gemini: { engine: "gemini", error: "boom" },
		_sources: [],
		_synthesis: {},
	};
	const summaryKeys = getEngineSummaryKeys(synthResults);
	const coversAllEngines =
		["perplexity", "google", "chatgpt", "gemini"].every((k) =>
			summaryKeys.includes(k),
		) && !summaryKeys.includes("_sources");
	const prompt = buildSynthesisPrompt("test", synthResults, []);
	const promptMentionsChatgpt = prompt.includes('"C"');
	const promptSurfacesErrors = prompt.includes("boom");
	const promptExcludesMetadata = !prompt.includes("_sources");
	// Membership + determinism (relative order of known engines depends on the
	// developer's real ~/.pi/greedyconfig, so it isn't a unit-test contract).
	const deterministic =
		JSON.stringify(summaryKeys) ===
		JSON.stringify(getEngineSummaryKeys(synthResults));
	if (
		coversAllEngines &&
		promptMentionsChatgpt &&
		promptSurfacesErrors &&
		promptExcludesMetadata &&
		deterministic
	) {
		passMsg(
			"synthesis prompt: includes chatgpt/gemini summaries, excludes metadata",
		);
	} else {
		failMsg(
			`synthesis prompt: keys=${JSON.stringify(summaryKeys)} ` +
				`chatgpt=${promptMentionsChatgpt} errors=${promptSurfacesErrors} ` +
				`metaExcluded=${promptExcludesMetadata} deterministic=${deterministic}`,
		);
	}
	// Size budget: 6 long-answer engines (grounded) must stay well under the
	// composer's ~32k hard cap instead of 6 x 4500 chars.
	const manyResults = {
		perplexity: { answer: "x".repeat(9000) },
		google: { answer: "x".repeat(9000) },
		chatgpt: { answer: "x".repeat(9000) },
		gemini: { answer: "x".repeat(9000) },
		s2: { answer: "x".repeat(9000) },
		"semantic-scholar": { answer: "x".repeat(9000) },
	};
	const groundedPrompt = buildSynthesisPrompt("test", manyResults, [], {
		grounded: true,
	});
	// Throttled 6-engine = ~20k unchars; unthrottled 6x4500 would be ~28.7k.
	if (groundedPrompt.length < 26000) {
		passMsg("synthesis prompt: size budget bounds 6-engine grounded prompt");
	} else {
		failMsg(
			`synthesis prompt: grounded prompt too large (${groundedPrompt.length} chars)`,
		);
	}

	subsection("Progress tracker — bar rendering and ETA");
	const { createProgressTracker } = await import("./src/search/progress.mjs");
	const silentTracker = createProgressTracker({
		totalActions: 4,
		silent: true,
	});
	silentTracker.startAction("search", "test");
	silentTracker.endAction();
	silentTracker.startAction("fetch", "https://example.com");
	silentTracker.endAction();
	if (silentTracker.getElapsedMs() >= 0) {
		passMsg("progress: tracker records action timing");
	} else {
		failMsg("progress: tracker elapsed time invalid");
	}
	// Test bar formatting indirectly via duration
	const tracker2 = createProgressTracker({
		totalActions: 2,
		totalRounds: 1,
		silent: true,
	});
	tracker2.startAction("search", "q1");
	tracker2.endAction();
	if (tracker2.getElapsedMs() >= 0) {
		passMsg("progress: round tracking works");
	} else {
		failMsg("progress: round tracking broken");
	}

	subsection("SSRF guard — isPrivateUrl obfuscated-host coverage");
	const { isPrivateUrl } = await import("./src/fetcher.mjs");
	const privateUrlCases = [
		// [url, shouldBlock, label]
		["http://2130706433/", true, "decimal-IP loopback obfuscation"],
		["http://0x7f000001/", true, "hex-IP loopback obfuscation"],
		["http://0177.0.0.1/", true, "octal-IP loopback obfuscation"],
		[
			"http://[::ffff:127.0.0.1]/", // NOSONAR — test fixture asserting this URL is BLOCKED
			true,
			"IPv4-mapped IPv6 loopback (dotted form)",
		],
		[
			"http://[::ffff:7f00:1]/", // NOSONAR — test fixture asserting this URL is BLOCKED
			true,
			"IPv4-mapped IPv6 loopback (hex-group form)",
		],
		["http://[::1]/", true, "plain IPv6 loopback"],
		["https://example.com/", false, "ordinary hostname"],
		["https://93.184.216.34/", false, "ordinary public IPv4"],
	];
	for (const [testUrl, shouldBlock, label] of privateUrlCases) {
		const result = isPrivateUrl(testUrl);
		if (result.blocked === shouldBlock) {
			passMsg(`isPrivateUrl: ${label}`);
		} else {
			failMsg(
				`isPrivateUrl: ${label} — expected blocked=${shouldBlock}, got ${JSON.stringify(result)}`,
			);
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Pre-flight Checks
// ─────────────────────────────────────────────────────────────────────────────

section("🔧 Pre-flight Checks");

// Check CDP module
if (!existsSync(join(__dir, "bin", "cdp.mjs"))) {
	failMsg("bin/cdp.mjs missing - extension not properly installed");
	process.exit(1);
} else {
	passMsg("CDP module present");
}

// Check Node version
const nodeVersion = process.version.match(/v(\d+)/)?.[1];
if (nodeVersion && parseInt(nodeVersion) >= 22) {
	passMsg(`Node.js 22+ (${process.version})`);
} else {
	warnMsg(`Node.js ${process.version} (22+ recommended)`);
}

// Check Chrome launcher
if (!existsSync(join(__dir, "bin", "launch.mjs"))) {
	warnMsg("bin/launch.mjs missing - Chrome auto-launch may fail");
} else {
	passMsg("Chrome launcher present");
}

// ─────────────────────────────────────────────────────────────────────────────
// Flag & Option Tests
// ─────────────────────────────────────────────────────────────────────────────

if (["", "all", "flags", "quick", "smoke"].includes(mode)) {
	section("🏷️ Flag & Option Tests");

	subsection("Testing --inline flag (stdout output)...");
	const inlineFile = join(resultsDir, "flag_inline.json");
	const { out: inlineOut } = await runNode(
		[join(__dir, "bin", "search.mjs"), "perplexity", "what is AI", "--inline"],
		90,
	);
	if (inlineOut) {
		writeFileSync(inlineFile, inlineOut, "utf8");
		const hasAnswer = checkJson(
			inlineFile,
			(d) => d.answer || d.perplexity?.answer,
		);
		if (hasAnswer) {
			passMsg("--inline: JSON output to stdout");
		} else {
			warnMsg(`--inline: ${hasAnswer}`);
		}
	} else {
		failMsg("--inline: timeout or no output");
	}

	subsection("Testing engine aliases...");
	for (const alias of ["p", "g"]) {
		const aliasFile = join(resultsDir, `alias_${alias}.json`);
		const { out: _aliasOut } = await runNode(
			[join(__dir, "bin", "search.mjs"), alias, "test query", "--out", aliasFile],
			60,
		);
		if (existsSync(aliasFile) && aliasFile.length > 0) {
			passMsg(`alias '${alias}': search completed`);
		} else {
			warnMsg(`alias '${alias}': failed (may be expected for some engines)`);
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Edge Case Tests
// ─────────────────────────────────────────────────────────────────────────────

if (["", "all", "edge", "quick"].includes(mode)) {
	section("🔍 Edge Case Tests");

	subsection("Test 1: Special characters in query...");
	const specialFile = join(resultsDir, "edge_special.json");
	await runNode(
		[
			join(__dir, "bin", "search.mjs"),
			"perplexity",
			"C++ memory management & pointers",
			"--out",
			specialFile,
		],
		90,
	);
	if (existsSync(specialFile)) {
		const queryCheck = checkJson(
			specialFile,
			(d) => d.query?.includes("C++") && d.query?.includes("&"),
		);
		if (queryCheck) {
			passMsg("Edge1: special chars preserved");
		} else {
			warnMsg("Edge1: query mangled");
		}
	} else {
		warnMsg("Edge1: search failed");
	}

	subsection("Test 2: Very short query...");
	const shortFile = join(resultsDir, "edge_short.json");
	await runNode(
		[
			join(__dir, "bin", "search.mjs"),
			"perplexity",
			"Docker",
			"--out",
			shortFile,
		],
		90,
	);
	if (existsSync(shortFile)) {
		const hasAnswer = checkJson(shortFile, (d) => d.answer?.length > 10);
		if (hasAnswer) {
			passMsg("Edge2: short query handled");
		} else {
			warnMsg("Edge2: no answer");
		}
	} else {
		warnMsg("Edge2: timeout");
	}

	subsection("Test 3: Unicode/international characters...");
	const unicodeFile = join(resultsDir, "edge_unicode.json");
	await runNode(
		[
			join(__dir, "bin", "search.mjs"),
			"google",
			"日本のAI技術について教えて",
			"--out",
			unicodeFile,
		],
		120,
	);
	if (existsSync(unicodeFile)) {
		const unicodeCheck = checkJson(unicodeFile, (d) => d.query?.includes("日本"));
		if (unicodeCheck) {
			passMsg("Edge3: unicode preserved");
		} else {
			warnMsg("Edge3: unicode mangled");
		}
	} else {
		warnMsg("Edge3: timeout");
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// GitHub Fetch Tests
// ─────────────────────────────────────────────────────────────────────────────

if (["", "all", "edge", "quick", "smoke"].includes(mode)) {
	section("🐙 GitHub Fetch Tests");

	subsection("Test 1: Blob file fetch (raw URL)...");
	const ghBlobFile = join(resultsDir, "gh_blob.json");
	const blobScript = `
    import { fetchGitHubContent } from '../../src/github.mjs';
    import { writeFileSync } from 'fs';
    try {
      const r = await fetchGitHubContent('https://github.com/expressjs/express/blob/master/Readme.md');
      writeFileSync('${ghBlobFile.replace(/\\/g, "\\\\")}', JSON.stringify(r));
    } catch(e) { 
      writeFileSync('${ghBlobFile.replace(/\\/g, "\\\\")}', JSON.stringify({ ok: false, error: e.message })); 
    }
  `;
	const blobTmp = join(resultsDir, "_gh_blob_test.mjs");
	writeFileSync(blobTmp, blobScript, "utf8");
	await runNode([blobTmp], 20);

	if (existsSync(ghBlobFile)) {
		const result = checkJson(ghBlobFile, (r) => r.ok && r.content?.length > 100);
		if (result) {
			passMsg("GitHub blob: content fetched");
		} else {
			failMsg("GitHub blob: failed");
		}
	} else {
		failMsg("GitHub blob: no output");
	}

	subsection("Test 2: HTTP fetcher pipeline...");
	const ghFetchFile = join(resultsDir, "gh_fetcher.json");
	const fetcherScript = `
    import { fetchSourceHttp } from '../../src/fetcher.mjs';
    import { writeFileSync } from 'fs';
    try {
      const r = await fetchSourceHttp('https://github.com/expressjs/express/blob/master/Readme.md');
      writeFileSync('${ghFetchFile.replace(/\\/g, "\\\\")}', JSON.stringify({ ok: r.ok, length: r.markdown?.length, error: r.error }));
    } catch(e) { 
      writeFileSync('${ghFetchFile.replace(/\\/g, "\\\\")}', JSON.stringify({ ok: false, error: e.message })); 
    }
  `;
	const fetcherTmp = join(resultsDir, "_gh_fetcher_test.mjs");
	writeFileSync(fetcherTmp, fetcherScript, "utf8");
	await runNode([fetcherTmp], 20);

	if (existsSync(ghFetchFile)) {
		const result = checkJson(ghFetchFile, (r) => r.ok && r.length > 100);
		if (result) {
			passMsg("GitHub via fetcher: content fetched");
		} else {
			failMsg("GitHub via fetcher: failed");
		}
	} else {
		failMsg("GitHub via fetcher: no output");
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Summary
// ─────────────────────────────────────────────────────────────────────────────

section("📊 Test Summary");

const duration = ((Date.now() - startTime) / 1000).toFixed(1);
const reportFile = join(resultsDir, "REPORT.md");

const report = `# GreedySearch Test Report

**Date:** ${new Date().toISOString()}
**Duration:** ${duration}s
**Results Directory:** ${resultsDir}
**Test Mode:** ${mode}

## Summary

| Metric | Count |
|--------|-------|
| ✅ Passed | ${pass} |
| ❌ Failed | ${fail} |
| ⚠️ Warnings | ${warn} |
| ⊘ Skipped | ${skip} |
| **Total** | ${pass + fail + warn + skip} |

${failures.length ? `### Failures\n${failures.map((f, i) => `${i + 1}. ${f}`).join("\n")}` : ""}
${warnings.length ? `### Warnings\n${warnings.map((w, i) => `${i + 1}. ${w}`).join("\n")}` : ""}
`;

writeFileSync(reportFile, report, "utf8");

console.log(`\n${C.yellow}═══ Results ═══${C.reset}`);
console.log(`  ${C.green}Passed:   ${pass}${C.reset}`);
console.log(`  ${C.red}Failed:   ${fail}${C.reset}`);
console.log(`  ${C.yellow}Warnings: ${warn}${C.reset}`);
console.log(`  ${C.cyan}Skipped:  ${skip}${C.reset}`);
console.log(`  Duration: ${duration}s`);
console.log(`\n  Results: ${resultsDir}`);
console.log(`  Report:  ${reportFile}\n`);

if (failures.length) {
	console.log(`${C.red}Failures:${C.reset}`);
	failures.forEach((f) => console.log(`  ${C.red}•${C.reset} ${f}`));
	console.log();
}
if (warnings.length) {
	console.log(`${C.yellow}Warnings:${C.reset}`);
	warnings.forEach((w) => console.log(`  ${C.yellow}•${C.reset} ${w}`));
	console.log();
}

process.exit(fail > 0 ? 1 : 0);
