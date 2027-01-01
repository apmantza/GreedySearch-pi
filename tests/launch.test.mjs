// A Chrome that does not start must not stay behind.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { ROOT, alive, ended, projectCopy } from "./helpers.mjs";

// Recurrence (2027-01-01): with the screen locked, a visible Chrome on Wayland never opens its port. The launchers
// gave up on it but left it running on the shared profile, and the next headless search could not start.
// The real launchers, on a port of their own and less patient, with a "Chrome" that only sleeps.
for (const [file, args, patience] of [
	["launch.mjs", [], ["timeoutMs = 15000", "timeoutMs = 500"]],
	["launch-visible.mjs", [], ["timeoutMs = 15000", "timeoutMs = 500"]],
	["gschrome.mjs", ["launch-visible"], ["i < 30", "i < 1"]],
])
	test(`${file}: stops a Chrome that does not get ready`, { skip: process.platform === "win32" }, async () => {
		const copy = projectCopy("src");
		const chrome = copy.path("chrome");
		writeFileSync(chrome, "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
		let code = readFileSync(`${ROOT}/bin/${file}`, "utf8");
		for (const [from, to] of [["const PORT = 9222", "const PORT = 9229"], patience]) {
			assert.ok(code.includes(from), `${file} has no "${from}"`);
			code = code.replace(from, to);
		}
		writeFileSync(copy.path("bin", file), code);
		const { status, stderr } = spawnSync(process.execPath, [copy.path("bin", file), ...args], {
			encoding: "utf8",
			env: { ...process.env, CHROME_PATH: chrome, TMPDIR: copy.path(), GREEDY_SEARCH_VISIBLE: "1" },
		});
		const pid = Number(readFileSync(copy.path("greedysearch-chrome.pid"), "utf8"));
		await ended(pid);
		const left = alive(pid);
		if (left) process.kill(pid);
		assert.equal(status, 1);
		assert.match(stderr, /did not become ready/);
		assert.ok(!left, "it still runs");
	});
