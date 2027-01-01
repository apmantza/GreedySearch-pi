// Telling GreedySearch's own Chrome from everything else on the machine.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { test } from "node:test";
import { commandLineMatchesGreedyChrome, getPortPid } from "../src/search/browser-lifecycle.mjs";
import { detectHeadlessFromChromeCommandLine, isChromeHeadless } from "../src/search/chrome.mjs";

// Recurrence: lsof also lists a port's clients, lowest pid first. An `all` search that had just launched Chrome was
// taken for a ghost process on the port by its own extractor, and killed.
test("port lookup: finds the listener, not a client of the port", async () => {
	const listener = spawn(
		process.execPath,
		["-e", 'const s = require("net").createServer().listen(0, "127.0.0.1", () => console.log(s.address().port))'],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	const [port] = await once(listener.stdout, "data");
	const client = connect(Number(port), "127.0.0.1");
	await once(client, "connect");
	try {
		assert.equal(getPortPid(Number(port)), listener.pid, `this client is ${process.pid}`);
	} finally {
		client.destroy();
		listener.kill();
	}
});

const visible =
	'"C:/Program Files/Google/Chrome/Application/chrome.exe" --remote-debugging-port=9222 --user-data-dir=C:\\Users\\me\\AppData\\Local\\Temp\\greedysearch-chrome-profile about:blank';
const renderer = `${visible} --type=renderer`;
const profile = "C:/Users/me/AppData/Local/Temp/greedysearch-chrome-profile";

test("chrome mode: live visible command line overrides stale marker", () =>
	assert.equal(detectHeadlessFromChromeCommandLine(visible), false));
test("chrome mode: live headless command line detected", () =>
	assert.equal(detectHeadlessFromChromeCommandLine(`${visible} --headless=new`), true));
test("chrome mode: ignores child renderer processes", () =>
	assert.equal(detectHeadlessFromChromeCommandLine(renderer), null));
test("stale cleanup: Windows backslash profile path verifies as GreedySearch Chrome", () =>
	assert.ok(commandLineMatchesGreedyChrome(visible, profile)));
test("stale cleanup: renderer child is not treated as browser process", () =>
	assert.ok(!commandLineMatchesGreedyChrome(renderer, profile)));
test("isChromeHeadless: function exists", () => assert.equal(typeof isChromeHeadless, "function"));
