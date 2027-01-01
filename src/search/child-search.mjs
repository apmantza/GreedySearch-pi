// src/search/child-search.mjs — the searches inside a research run, each a CLI
// process of its own.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { endWithThisProcess } from "../utils/child.mjs";
import { ALL_ENGINES } from "./constants.mjs";

const SEARCH_BIN = fileURLToPath(
	new URL("../../bin/search.mjs", import.meta.url),
);

// From ALL_ENGINES, so that a new engine's lines are passed on too.
const _enginePattern = ALL_ENGINES.join("|");
const _engineRegex = new RegExp(`^\\[(${_enginePattern})\\]`);

function shouldForwardChildStderr(line) {
	return (
		/^PROGRESS:/.test(line) ||
		/^\[greedysearch\]/.test(line) ||
		_engineRegex.test(line) ||
		/^GreedySearch Chrome/.test(line) ||
		/^Launching GreedySearch Chrome/.test(line) ||
		/^Headless mode/.test(line) ||
		/^Ready\.?$/.test(line)
	);
}

function runFastAllSearch(
	query,
	{ locale = null, short = true, timeoutMs = 140000 } = {},
) {
	const args = [SEARCH_BIN, "all", "--inline", "--stdin", "--fast"];
	if (!short) args.push("--full");
	if (locale) args.push("--locale", locale);

	return new Promise((resolve, reject) => {
		const proc = endWithThisProcess(
			spawn(process.execPath, args, {
				stdio: ["pipe", "pipe", "pipe"],
				env: { ...process.env, GREEDY_SEARCH_RESEARCH_CHILD: "1" },
			}),
		);
		proc.stdin.write(query);
		proc.stdin.end();

		let out = "";
		let err = "";
		let stderrBuffer = "";
		proc.stdout.on("data", (d) => (out += d));
		proc.stderr.on("data", (d) => {
			err += d;
			stderrBuffer += d.toString();
			const lines = stderrBuffer.split("\n");
			stderrBuffer = lines.pop() || "";
			for (const line of lines) {
				if (shouldForwardChildStderr(line)) {
					process.stderr.write(`${line}\n`);
				}
			}
		});
		const t = setTimeout(() => {
			proc.kill();
			reject(new Error(`research child search timed out for: ${query}`));
		}, timeoutMs);
		proc.on("close", (code) => {
			clearTimeout(t);
			if (code !== 0) {
				reject(new Error(err.trim() || `search child exited with code ${code}`));
				return;
			}
			try {
				resolve(JSON.parse(out.trim()));
			} catch {
				reject(new Error(`Invalid JSON from research child: ${out.slice(0, 200)}`));
			}
		});
	});
}

// Research rounds run up to 3 actions in parallel, but every child search is
// an `all` fan-out sharing the SAME Chrome on port 9222. Parallel fan-outs
// break each other: ChatGPT's anonymous tab loses foreground / its stream wait
// times out, which triggers visible recovery — killing the Chrome the sibling
// child is using (repro'd 2027-01: two concurrent research children -> child 1
// ChatGPT failed and went visible, both took 97s). Fetch actions stay
// concurrent; searches run one at a time through this queue.
let _childSearchQueue = Promise.resolve();

export function runChildSearch(query, options) {
	const run = _childSearchQueue.then(
		() => runFastAllSearch(query, options),
		() => runFastAllSearch(query, options),
	);
	_childSearchQueue = run.catch(() => {});
	return run;
}
