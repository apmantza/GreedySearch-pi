#!/usr/bin/env node
// Regression smoke for the anonymous ChatGPT all-mode foreground bug.
// A short answer finishes before Gemini's keepalive steals foreground; this
// research-length query kept streaming and previously stalled at 0-17 chars,
// triggering visible recovery instead of returning a headless answer. The same
// query exposes Google /goto citations, so also assert real research sources.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const launch = (flag) =>
	spawnSync(process.execPath, [join(root, "bin", "launch.mjs"), flag], {
		cwd: root,
		stdio: "ignore",
	});

launch("--kill");
if (launch("--headless").status !== 0) {
	console.error("FAIL: could not launch dedicated headless GreedySearch Chrome");
	process.exit(1);
}

const query =
	"How do Cloudflare Turnstile and modern anti-bot systems detect headless Chrome, and which browser automation strategies remain reliable?";
const child = spawn(
	process.execPath,
	[join(root, "bin", "search.mjs"), "all", "--fast", "--inline", "--stdin"],
	{ cwd: root, stdio: ["pipe", "pipe", "pipe"] },
);
let stdout = "";
let stderr = "";
let timedOut = false;
const timeout = setTimeout(() => {
	timedOut = true;
	child.kill("SIGKILL");
}, 120000);
child.stdout.on("data", (chunk) => {
	stdout += chunk;
});
child.stderr.on("data", (chunk) => {
	stderr += chunk;
});
child.stdin.end(`${query}\n`);

child.on("close", (code) => {
	clearTimeout(timeout);
	const failures = [];
	let result;
	try {
		result = JSON.parse(stdout);
	} catch (error) {
		failures.push(`invalid JSON: ${error.message}`);
	}
	if (timedOut) failures.push("search exceeded 120s");
	if (code !== 0) failures.push(`search exited with code ${code}`);
	if (/retrying visible|recovery starting|Second visible/i.test(stderr)) {
		failures.push("visible recovery was triggered");
	}
	if (result?._needsHumanVerification) {
		failures.push("manual verification was requested");
	}
	if (!result?.chatgpt?.answer) {
		failures.push(
			`ChatGPT returned no answer: ${result?.chatgpt?.error || "missing record"}`,
		);
	}
	if (!result?.google?.sources?.length) {
		failures.push("Google returned no source links");
	}
	if (result?.google?.sources?.some((source) => source.url?.includes("google.com/goto"))) {
		failures.push("Google sources still contain unresolved /goto URLs");
	}
	const targets = spawnSync(
		process.execPath,
		[join(root, "bin", "cdp-greedy.mjs"), "list"],
		{ cwd: root, encoding: "utf8" },
	);
	if (targets.stdout?.includes("/goto?url=")) {
		failures.push("Google source-resolver tabs were not closed");
	}

	if (failures.length > 0) {
		console.error(`FAIL: ${failures.join("; ")}`);
		console.error(stderr.split("\n").slice(-20).join("\n"));
		if (result?._needsHumanVerification) {
			console.error("Visible Chrome left open for manual verification.");
		} else {
			launch("--kill"); // Clean up only when no human action is required.
		}
		process.exit(1);
	}
	console.log(
		`PASS: long ChatGPT answer completed headlessly in all mode (${result.chatgpt._envelope?.durationMs || "?"}ms); no visible recovery; Google sources: ${result.google.sources.length}; no redirect tabs leaked`,
	);
});
