// src/search/run-extractor.mjs — Asks one engine, in a process of its own

import { spawn } from "node:child_process";
import { join } from "node:path";
import { endWithThisProcess } from "../utils/child.mjs";
import { ENGINES } from "../engines.mjs";
import { KEEP_FOR_END_MS, timeLeftMs } from "../time-limit.mjs";
import { GREEDY_PROFILE_DIR } from "./constants.mjs";

const __dir =
	import.meta.dirname ||
	new URL(".", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");

/**
 * @param {string} engine - its name in src/engines.mjs
 * @param {string} query
 * @param {{ tab?: string, short?: boolean, timeLimitMs?: number, keepMs?: number, locale?: string }} [options] - it is
 *   stopped at timeLimitMs, and sooner when less than keepMs of the search's time would be left
 * @returns {Promise<object>} its answer. When it fails, what blocked it is in the error's `envelope`.
 */
export function runExtractor(
	engine,
	query,
	{
		tab,
		short,
		timeLimitMs = ENGINES[engine].timeLimitMs,
		keepMs = KEEP_FOR_END_MS,
		locale,
	} = {},
) {
	const limitMs = Math.max(0, Math.min(timeLimitMs, timeLeftMs() - keepMs));
	const script = ENGINES[engine].extractor;
	return new Promise((resolve, reject) => {
		const proc = endWithThisProcess(
			spawn(
				process.execPath,
				[
					join(__dir, "..", "..", "extractors", script),
					// Not as an argument: those are shown in the list of processes.
					"--stdin",
					...(tab ? ["--tab", tab] : []),
					...(short ? ["--short"] : []),
					...(locale ? ["--locale", locale] : []),
				],
				{ env: { ...process.env, CDP_PROFILE_DIR: GREEDY_PROFILE_DIR } },
			),
		);
		proc.stdin.end(query);
		let out = "";
		let err = "";
		proc.stdout.on("data", (d) => (out += d));
		proc.stderr.on("data", (d) => {
			err += d;
			if (process.env.GREEDY_SEARCH_CHILD_STDERR !== "0")
				process.stderr.write(d);
		});
		const timer = setTimeout(() => {
			proc.kill();
			reject(new Error(`${script} timed out after ${Math.round(limitMs / 1000)}s`));
		}, limitMs);
		proc.on("close", (code) => {
			clearTimeout(timer);
			let answer;
			try {
				answer = JSON.parse(out);
			} catch {}
			if (code === 0 && answer) return resolve(answer);
			const error = new Error(
				code === 0
					? `bad JSON from ${script}: ${out.slice(0, 100)}`
					: err.trim() || `extractor exit ${code}`,
			);
			if (answer?._envelope) error.envelope = answer._envelope;
			reject(error);
		});
	});
}
