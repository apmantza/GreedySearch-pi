// src/search/launcher.mjs — Starts and stops GreedySearch's own Chrome.
//
// There is one, on GREEDY_PORT, with a window or without. bin/launch.mjs,
// bin/visible.mjs and the other Chrome commands are ways to call this, and
// searches stop Chrome through it too.

import { execFileSync, spawn } from "node:child_process";
import {
	closeSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { platform } from "node:os";
import { dirname } from "node:path";
import {
	forceKillProcess,
	getPortPid,
	isChromeHeadless,
	PID_FILE,
	processExists,
	verifyBrowserProcess,
} from "./browser-lifecycle.mjs";
import {
	ACTIVE_PORT_FILE,
	ACTIVITY_FILE,
	CHROME_MODE_FILE,
	GREEDY_PORT,
	GREEDY_PROFILE_DIR,
} from "./constants.mjs";
import { httpGet, minimizeViaCDP } from "./minimize.mjs";
import { findChrome, prepareProfile, PROFILE_NAME } from "./profile.mjs";

const CHROME_LOG = `${GREEDY_PROFILE_DIR}/greedysearch-start.log`;
const READY_MS = 15_000;
/** Chrome writes its cookies to disk as it closes, a fresh sign-in among them. */
const CLOSE_MS = 3_000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function majorVersion(chrome) {
	// On Windows, where `--version` would open a window, a folder beside Chrome has the version as its name.
	try {
		const folder = readdirSync(dirname(chrome)).find((name) =>
			/^\d{1,10}(\.\d{1,10}){3}$/.test(name),
		);
		if (folder) return folder.split(".")[0];
	} catch {}
	if (platform() === "win32") return null;
	try {
		const version = execFileSync(chrome, ["--version"], {
			encoding: "utf8",
			timeout: 5000,
		});
		return version.match(/(\d{1,10})\.\d{1,10}\.\d{1,10}/)?.[1] ?? null;
	} catch {
		return null;
	}
}

function chromeFlags(chrome, visible) {
	const flags = [
		`--remote-debugging-port=${GREEDY_PORT}`,
		"--disable-features=DevToolsPrivacyUI",
		// The profile stays for good, and its cache would grow with the free disk space.
		"--disk-cache-size=52428800",
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-default-apps",
		// Anti-detection: suppress the AutomationControlled flag that exposes CDP usage.
		// Must be set for BOTH headless and visible — Cloudflare / DataDome detect it.
		"--disable-blink-features=AutomationControlled",
		`--user-data-dir=${GREEDY_PROFILE_DIR}`,
		"--profile-directory=Default",
		"--window-size=1920,1080",
		"--lang=en-US",
		"--force-color-profile=srgb",
		// Background-tab throttling kills parallel extractions: Chrome clamps
		// setTimeout to ~1Hz in unfocused tabs, so a streaming response that
		// finishes in 5s solo takes 60s+ when 4 engines share one Chrome.
		// The trio below restores full-speed JS in every tab. Safe for our
		// anti-bot stealth — Cloudflare detects CDP/webdriver artifacts, not
		// timer-throttling behavior. Same flags Playwright/Puppeteer add.
		"--disable-background-timer-throttling",
		"--disable-renderer-backgrounding",
		"--disable-backgrounding-occluded-windows",
	];
	if (!visible) {
		flags.push(
			"--headless=new",
			`--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${majorVersion(chrome) ?? "136"}.0.0.0 Safari/537.36`,
		);
	}
	return [...flags, "about:blank"];
}

/** What Chrome says about itself on its debugging port, or null when it does not answer. */
async function askChrome(timeoutMs = 1500) {
	const { ok, body } = await httpGet(
		`http://localhost:${GREEDY_PORT}/json/version`,
		timeoutMs,
	);
	if (!ok) return null;
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
}

/** Whether this process is a GreedySearch Chrome, perhaps one whose profile is in another folder. */
const isOurs = (pid) => verifyBrowserProcess(pid, PROFILE_NAME);
/** Whether our Chrome has its profile in another folder, as versions up to 3.0.0 did. */
const hasOtherProfile = (pid) =>
	isOurs(pid) && !verifyBrowserProcess(pid, GREEDY_PROFILE_DIR);

function startedPid() {
	try {
		return Number.parseInt(readFileSync(PID_FILE, "utf8"), 10) || null;
	} catch {
		return null;
	}
}

/**
 * @returns {Promise<number|null>} the process id of GreedySearch's Chrome, or null when it does not run
 * @throws when another program has its port: that one is neither ours to stop nor ours to search with
 */
async function chromePid() {
	const listener = getPortPid();
	const started = startedPid();
	if (listener && (listener === started || isOurs(listener))) return listener;
	// Without a listener it may still be starting, or the system did not say who listens.
	if (!listener && started && isOurs(started)) return started;
	if (listener || (await askChrome()))
		throw new Error(
			`Another program uses port ${GREEDY_PORT}${listener ? ` (pid ${listener})` : ""}, which GreedySearch needs for its own Chrome. Close that program, then try again.`,
		);
	return null;
}

/** Asks Chrome to close itself. */
async function askToClose() {
	const url = (await askChrome(1000))?.webSocketDebuggerUrl;
	if (!url) return false;
	return new Promise((resolve) => {
		const ws = new WebSocket(url);
		const over = (sent) => {
			clearTimeout(timer);
			ws.close();
			resolve(sent);
		};
		const timer = setTimeout(over, 1000, false);
		ws.onerror = () => over(false);
		ws.onclose = () => over(true);
		ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
	});
}

/**
 * Stops Chrome: asks it to close, and ends it by force when it does not.
 * @returns {Promise<number|null>} the process id it had, or null when there was none
 * @throws when it still runs after that, or when another program has its port
 */
export async function stopChrome() {
	const pid = await chromePid();
	if (pid) {
		if (await askToClose()) {
			const deadline = Date.now() + CLOSE_MS;
			while (processExists(pid) && Date.now() < deadline) await pause(50);
		}
		if (processExists(pid)) forceKillProcess(pid);
		// The next Chrome cannot start while this one holds the profile.
		const deadline = Date.now() + CLOSE_MS;
		while (processExists(pid) && Date.now() < deadline) await pause(50);
		// Asked this way because a process that has ended keeps its id until its parent takes note of it.
		if (getPortPid() === pid || isOurs(pid))
			throw new Error(`Could not stop Chrome (pid ${pid}).`);
	}
	for (const file of [PID_FILE, CHROME_MODE_FILE, ACTIVITY_FILE, ACTIVE_PORT_FILE])
		rmSync(file, { force: true });
	return pid;
}

/** Waits for Chrome, and writes down the address that bin/cdp.mjs finds it by. */
async function waitUntilReady(timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const url = (await askChrome())?.webSocketDebuggerUrl;
		if (url) {
			writeFileSync(
				ACTIVE_PORT_FILE,
				`${GREEDY_PORT}\n${new URL(url).pathname}`,
				"utf8",
			);
			return true;
		}
		await pause(200);
	}
	return false;
}

/** What Chrome said as it failed to start: its fatal error, or else its last line. */
function chromeSaid() {
	const lines = readFileSync(CHROME_LOG, "utf8").split("\n").filter((line) => line.trim());
	const line = lines.find((line) => line.includes(":FATAL:")) ?? lines.at(-1);
	// Without "[process:thread:time:FATAL:file(line)] ".
	return line ? ` It said: ${line.replace(/^\[[^\]]*\] /, "").slice(0, 300)}` : "";
}

/** Starts Chrome in the mode asked for, unless it runs in that mode already. Throws when it does not start. */
async function startChrome({ visible }) {
	const running = await chromePid();
	if (running) {
		if (
			!hasOtherProfile(running) &&
			isChromeHeadless() === !visible &&
			(await waitUntilReady(5000))
		) {
			console.log(`GreedySearch Chrome already running (pid ${running}).`);
			return;
		}
		console.log(`Stopping the Chrome on port ${GREEDY_PORT} (pid ${running})...`);
		await stopChrome();
	}

	const chrome = findChrome();
	if (!chrome) throw new Error("Chrome not found. Set CHROME_PATH env var.");

	console.log(
		`Launching ${visible ? "visible" : "headless"} GreedySearch Chrome on port ${GREEDY_PORT}...`,
	);
	prepareProfile();
	// A file, as a pipe would end with this process, and Chrome goes on.
	const log = openSync(CHROME_LOG, "w", 0o600);
	const proc = spawn(chrome, chromeFlags(chrome, visible), {
		detached: true,
		stdio: ["ignore", "ignore", log],
	});
	closeSync(log);
	proc.unref();
	// Not when it ends well: on Windows it may have handed over to another process.
	const ended = new Promise((resolve) =>
		proc.once("exit", (code) => code !== 0 && resolve("ended")),
	);
	const failed = new Promise((_, reject) => proc.once("error", reject));
	await Promise.race([new Promise((started) => proc.once("spawn", started)), failed]);
	writeFileSync(PID_FILE, String(proc.pid));
	writeFileSync(CHROME_MODE_FILE, visible ? "visible" : "headless", "utf8");

	const ready = await Promise.race([waitUntilReady(READY_MS), ended]);
	if (ready !== true) {
		// It would hold the profile, and no other Chrome could start.
		proc.kill("SIGKILL");
		throw new Error(
			`Chrome ${ready === "ended" ? "ended before it was ready" : `did not become ready within ${READY_MS / 1000}s`}.${chromeSaid()}`,
		);
	}
	if (visible) await minimizeViaCDP(GREEDY_PORT);
	console.log("Ready.");
}

async function showStatus() {
	const pid = await chromePid();
	if (!pid) return console.log("GreedySearch Chrome is not running.");
	const mode = isChromeHeadless() ? "headless" : "visible";
	console.log(`Running — ${mode}, pid ${pid}, port ${GREEDY_PORT}`);
}

/**
 * A Chrome command: `--kill`, `--status`, or start Chrome.
 * @param {string|undefined} flag
 * @param {{ visible: boolean }} mode for starting it
 */
export async function chromeCommand(flag, mode) {
	try {
		if (flag === "--status") return await showStatus();
		if (flag !== "--kill") return await startChrome(mode);
		const pid = await stopChrome();
		console.log(
			pid
				? `Stopped Chrome (pid ${pid}).`
				: "GreedySearch Chrome is not running.",
		);
	} catch (error) {
		console.error(error.message);
		// Not exitCode: the connection to a Chrome that would not stop is still open, and would keep this running.
		process.exit(1);
	}
}
