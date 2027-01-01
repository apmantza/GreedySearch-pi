// src/search-bin.mjs — runs the search CLI for the surfaces that wrap it: the
// Pi tool, the MCP server and the Pi Roam plugin. Pi Roam builds roam/ into a
// script with no import.meta.url of its own, so the plugin gets this from the
// installed package, which chord.external keeps out of that build.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const SEARCH_BIN = fileURLToPath(
	new URL("../bin/search.mjs", import.meta.url),
);

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ERR = 50 * 1024;

function timeoutMs() {
	const set = Number.parseInt(process.env.GREEDY_SEARCH_TIMEOUT_MS || "", 10);
	return set > 0 ? set : DEFAULT_TIMEOUT_MS;
}

/**
 * Stops the CLI and its extractors. Chrome is in a group of its own and stays up.
 * On Windows ending the CLI is enough, since Node's children end with it there;
 * elsewhere they outlive it, so the whole group is signalled. tests/stopping.test.mjs checks both.
 */
function stopAll(proc) {
	if (process.platform === "win32" || proc.pid === undefined) {
		proc.kill();
		return;
	}
	try {
		process.kill(-proc.pid, "SIGTERM");
	} catch {
		// The group is gone already: it ended on its own.
	}
}

/** Some hosts wrap string params in double quotes of their own (issue #2). */
const clean = (value) =>
	typeof value === "string" ? value.trim().replace(/^"|"$/g, "") : "";

/**
 * How the CLI is called for a tool call's params (TOOL_PARAMS in
 * tool-contract.mjs): its arguments and environment, and what they ask for.
 */
export function searchCall(params) {
	const research = clean(params.depth) === "research";
	const engine = research ? "all" : clean(params.engine) || "all";
	const synthesize = !research && engine === "all" && params.synthesize !== false;
	const visible =
		params.visible === true || process.env.GREEDY_SEARCH_VISIBLE === "1";
	// Always the full answer: the CLI's ~300-char preview is for people, and
	// would silently cut what an agent reasons over.
	const args = [engine, "--inline", "--stdin", "--full"];
	if (research) args.push("--depth", "research");
	const scale = clean(params.researchScale);
	if (research && scale) args.push("--research-scale", scale);
	if (synthesize) args.push("--synthesize");
	// Left out, the CLI takes the machine's: GREEDY_SEARCH_LOCALE, then /set-greedy-locale.
	const locale = clean(params.locale);
	if (locale) args.push("--locale", locale);
	args.push(visible ? "--always-visible" : "--headless");
	const env = visible
		? {
				...process.env,
				GREEDY_SEARCH_VISIBLE: "1",
				GREEDY_SEARCH_ALWAYS_VISIBLE: "1",
			}
		: process.env;
	return { engine, research, synthesize, args, env };
}

/**
 * Why a search that ended well has no answer, or undefined when it has one. A
 * single engine's `error` is a text at the top of the result; with several
 * engines each has its own, and research answers with its report.
 */
function failureOf(result) {
	if (typeof result.error === "string") return result.error;
	if (result._research) {
		const { answer, error = "no usable answer from Gemini" } =
			result._synthesis ?? {};
		return answer ? undefined : `no report was written: ${error}`;
	}
	const engines = Object.entries(result).filter(
		([name, value]) =>
			!name.startsWith("_") &&
			typeof value === "object" &&
			value !== null &&
			!Array.isArray(value),
	);
	if (engines.length === 0 || engines.some(([, { error }]) => !error)) return;
	const reasons = engines.map(([name, { error }]) => `${name}: ${error}`);
	return `no engine answered: ${reasons.join("; ")}`;
}

/**
 * Runs the search of a tool call and resolves with its result as OUTPUT_SCHEMA
 * in tool-contract.mjs has it: a search that failed says so in `ok` and `error`,
 * and never rejects. `error.code` is "no_answer", "aborted", "timeout",
 * "exit_error", "bad_json" or the spawn's own.
 */
export async function runSearch(params, options) {
	const failed = (code, message) => ({
		ok: false,
		error: { code, message, retryable: code !== "bad_json" },
	});
	try {
		const result = await runCli(params, options);
		const failure = failureOf(result);
		return failure === undefined
			? { ok: true, ...result }
			: { ...result, ...failed("no_answer", failure) };
	} catch (error) {
		return failed(error.code ?? "search_failed", error.message);
	}
}

/**
 * The CLI's JSON. The query goes on stdin so that the process list does not show
 * it. It settles once the process is gone. The time limit starts when the
 * search gets its turn.
 */
function runCli(params, { cwd, signal, onLine = () => {} } = {}) {
	const { args, env } = searchCall(params);
	return new Promise((resolve, reject) => {
		const fail = (code, message) =>
			reject(Object.assign(new Error(message), { code }));
		if (signal?.aborted) return fail("aborted", "Aborted");
		const proc = spawn(process.execPath, [SEARCH_BIN, ...args], {
			cwd,
			env,
			stdio: ["pipe", "pipe", "pipe"],
			// A process group of its own, for stopAll.
			detached: process.platform !== "win32",
		});
		let out = "";
		let err = "";
		let partial = "";
		let timer;
		let stopped;
		const stop = (code, message) => {
			stopped ??= { code, message };
			stopAll(proc);
		};
		const onAbort = () => stop("aborted", "Aborted");
		// In a group of its own it would outlive a host that exits.
		const onExit = () => stopAll(proc);
		process.once("exit", onExit);
		const over = () => {
			clearTimeout(timer);
			process.off("exit", onExit);
			signal?.removeEventListener("abort", onAbort);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		const line = (text) => {
			if (text === "PROGRESS:turn:start") {
				const limit = timeoutMs();
				timer ??= setTimeout(
					() => stop("timeout", `greedysearch timed out after ${limit}ms`),
					limit,
				);
			}
			// PROGRESS lines are for onLine; the rest says what went wrong.
			if (!text.startsWith("PROGRESS:")) err = `${err}${text}\n`.slice(-MAX_ERR);
			onLine(text);
		};
		proc.stdout.setEncoding("utf8").on("data", (text) => (out += text));
		proc.stderr.setEncoding("utf8").on("data", (text) => {
			const lines = (partial + text).split("\n");
			partial = lines.pop();
			for (const each of lines) line(each);
		});
		proc.on("error", (error) => {
			over();
			reject(error);
		});
		proc.on("close", (code) => {
			over();
			if (partial) line(partial);
			clearTimeout(timer);
			if (stopped) return fail(stopped.code, stopped.message);
			if (code !== 0)
				return fail(
					"exit_error",
					err.trim() || `search.mjs exited with code ${code}`,
				);
			try {
				resolve(JSON.parse(out.trim()));
			} catch {
				fail("bad_json", `Invalid JSON from search.mjs: ${out.slice(0, 200)}`);
			}
		});
		// A process that ended before it read the query closes the pipe; `close` says how it ended.
		proc.stdin.on("error", () => {});
		proc.stdin.end(params.query);
	});
}
