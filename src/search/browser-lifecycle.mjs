// src/search/browser-lifecycle.mjs — Finding Chrome's process, and telling whose it is.

import { execFileSync, execSync } from "node:child_process";
import {
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import {
	CHROME_MODE_FILE,
	GREEDY_PORT,
} from "./constants.mjs";
import { resolveSystemCmd } from "../utils/system-cmds.mjs";

const _tmp = tmpdir().replaceAll("\\", "/");

// ─── Paths ───────────────────────────────────────────────────────────

/** The process id of the Chrome that launcher.mjs started. */
export const PID_FILE = `${_tmp}/greedysearch-chrome.pid`;

// ─── Process verification ────────────────────────────────────────────

/**
 * Check if a process exists by PID using process.kill(pid, 0).
 * @param {number} pid
 * @returns {boolean}
 */
export function processExists(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/**
 * Get the command line of a process by PID.
 * Uses PowerShell on Windows, ps on Unix.
 * @param {number} pid
 * @returns {string|null} command line or null if unavailable
 */
function getProcessCommandLine(pid) {
	if (!processExists(pid)) return null;
	try {
		if (platform() === "win32") {
			const output = execFileSync(
				resolveSystemCmd("powershell"),
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`,
				],
				{ encoding: "utf8", windowsHide: true, timeout: 5000 },
			);
			return output.trim() || null;
		}
		const output = execFileSync(
			resolveSystemCmd("ps"),
			["-p", String(pid), "-o", "command="],
			{
				encoding: "utf8",
				timeout: 5000,
			},
		);
		return output.trim() || null;
	} catch {
		return null;
	}
}

/**
 * Verify that a PID actually belongs to the GreedySearch Chrome by
 * checking its command line contains both the profile dir and debug port.
 * This catches cases where a different process reuses the same PID.
 * @param {number} pid
 * @param {string} tempDir - expected Chrome profile directory
 * @param {number} debugPort - expected debug port
 * @returns {boolean}
 */
export function commandLineMatchesGreedyChrome(
	cmdLine,
	tempDir,
	debugPort = GREEDY_PORT,
) {
	if (!cmdLine) return false;
	// Windows may report Chrome command lines with backslashes while the shared
	// GREEDY_PROFILE_DIR constant is normalized to forward slashes. Compare a
	// normalized form, or a live GreedySearch Chrome counts as somebody else's.
	const normalize = (value) =>
		String(value || "")
			.replaceAll("\\", "/")
			.toLowerCase();
	const normalizedCmdLine = normalize(cmdLine);
	const normalizedTempDir = normalize(tempDir);

	return (
		normalizedCmdLine.includes(normalizedTempDir) &&
		normalizedCmdLine.includes(`--remote-debugging-port=${debugPort}`) &&
		!normalizedCmdLine.includes("--type=")
	);
}

export function verifyBrowserProcess(pid, tempDir, debugPort = GREEDY_PORT) {
	return commandLineMatchesGreedyChrome(
		getProcessCommandLine(pid),
		tempDir,
		debugPort,
	);
}

// ─── PID resolution via port ────────────────────────────────────────

/**
 * Find the PID of the process listening on a port via OS tools.
 * Only the listener: its clients, this process among them, must never be taken for Chrome.
 * @param {number} port
 * @returns {number|null}
 */
export function getPortPid(port = GREEDY_PORT) {
	try {
		if (platform() === "win32") {
			const out = execSync(`${resolveSystemCmd("netstat")} -ano -p TCP 2>nul`, {
				encoding: "utf8",
			});
			const re = new RegExp(
				String.raw`TCP\s+\S+:${port}\s+\S+:0\s+LISTENING\s+(\d+)`,
				"i",
			);
			const m = out.match(re);
			return m ? Number.parseInt(m[1], 10) : null;
		}
		const out = execSync(
			`${resolveSystemCmd("lsof")} -iTCP:${port} -sTCP:LISTEN -t 2>/dev/null || ${resolveSystemCmd("ss")} -tlnp 2>/dev/null | ${resolveSystemCmd("grep")} :${port} | ${resolveSystemCmd("grep")} -oP 'pid=\\K\\d+'`,
			{ encoding: "utf8" },
		).trim();
		return out ? Number.parseInt(out.split("\n")[0], 10) : null;
	} catch {
		return null;
	}
}

export function detectHeadlessFromChromeCommandLine(
	cmdLine,
	debugPort = GREEDY_PORT,
) {
	const normalized = String(cmdLine || "").toLowerCase();
	if (
		!normalized.includes(`--remote-debugging-port=${debugPort}`) ||
		normalized.includes("--type=")
	) {
		return null;
	}
	return normalized.includes("--headless");
}

/** Check if the running Chrome was launched in headless mode */
export function isChromeHeadless() {
	// Prefer the live Chrome command line over the mode marker. The marker can be
	// stale after cross-process relaunches; using it as authoritative made Gemini
	// synthesis kill a visible Chrome immediately after opening its tab.
	try {
		const portPid = getPortPid();
		const cmdLine = portPid ? getProcessCommandLine(portPid) : null;
		const headless = detectHeadlessFromChromeCommandLine(cmdLine);
		if (headless !== null) {
			try {
				writeFileSync(CHROME_MODE_FILE, headless ? "headless" : "visible", "utf8");
			} catch {}
			return headless;
		}
	} catch {}

	try {
		if (!existsSync(CHROME_MODE_FILE)) return true; // default: headless
		return readFileSync(CHROME_MODE_FILE, "utf8").trim() === "headless";
	} catch {
		return true;
	}
}

// ─── Force-kill ──────────────────────────────────────────────────────

/**
 * Force-kill a process by PID (and its children on Windows via /T).
 * @param {number} pid
 * @returns {boolean} true if kill was attempted
 */
export function forceKillProcess(pid) {
	try {
		if (platform() === "win32") {
			execSync(`${resolveSystemCmd("taskkill")} /F /T /PID ${pid}`, {
				stdio: "ignore",
			});
		} else {
			try {
				process.kill(-pid, "SIGKILL"); // process group
			} catch {}
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
		return true;
	} catch {
		return false;
	}
}
