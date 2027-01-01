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

/** Stops the CLI and its extractors, which outlive it otherwise. Chrome is in a group of its own and stays up. */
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

/**
 * One run of the CLI, the query on stdin so that the process list does not show
 * it. Resolves with its JSON; rejects with an Error whose `code` is "aborted",
 * "timeout", "exit_error", "bad_json" or the spawn's own. It settles once the
 * process is gone. The time limit starts when the search gets its turn.
 */
export function runSearchCli(
	args,
	query,
	{ cwd, env = process.env, signal, onLine = () => {} } = {},
) {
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
		proc.stdin.end(query);
	});
}
