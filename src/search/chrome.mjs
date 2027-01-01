// src/search/chrome.mjs — Chrome launch, probe, port file management, and CDP wrapper
//
// Extracted from search.mjs to reduce file complexity.
//
// cdp() is re-exported from extractors/common.mjs to avoid duplication.
//
// Idle timeout: mode-specific — headless Chrome is auto-killed after
// GREEDY_SEARCH_IDLE_TIMEOUT_MINUTES (default 5). Visible Chrome (explicitly
// launched for captcha/cookie setup) uses GREEDY_SEARCH_VISIBLE_IDLE_TIMEOUT_MINUTES
// (default 60) because restarting it wastes the user's investment in solving captchas.
// Set either to 0 to disable idle cleanup for that mode.

import { spawn } from "node:child_process";
import {
	existsSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	cdp as _cdp,
	injectHeadlessStealth,
} from "../../extractors/common.mjs";
import {
	ACTIVE_PORT_FILE,
	GREEDY_PORT,
	PAGES_CACHE,
} from "./constants.mjs";
import {
	readMetadata,
	touchActivity as touchActivityBL,
	acquireLaunchLock,
	cleanupStaleSessions,
	isChromeHeadless,
	registerClient,
} from "./browser-lifecycle.mjs";
import { stopChrome } from "./launcher.mjs";

const __dir =
	import.meta.dirname ||
	new URL(".", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");

// ─── Mode-specific idle timeouts ─────────────────────────────────────
// Headless: cheap to restart, aggressive cleanup after short idle.
// Visible: user invested time in captcha/cookies — long grace period.

const _tmp = tmpdir().replaceAll("\\", "/");
const ACTIVITY_FILE = `${_tmp}/greedysearch-chrome-last-activity`;

/** Headless idle timeout (default 5 min). Set to 0 to disable. */
const HEADLESS_IDLE_TIMEOUT_MINUTES =
	Number.parseInt(process.env.GREEDY_SEARCH_IDLE_TIMEOUT_MINUTES || "5", 10) ||
	5;

/** Visible idle timeout (default 60 min). Much longer — captcha/cookie investment. */
const VISIBLE_IDLE_TIMEOUT_MINUTES =
	Number.parseInt(
		process.env.GREEDY_SEARCH_VISIBLE_IDLE_TIMEOUT_MINUTES || "60",
		10,
	) || 60;

/** Record that Chrome was just used / is active right now */
export function touchActivity() {
	try {
		writeFileSync(ACTIVITY_FILE, String(Date.now()), "utf8");
	} catch {}
	// Also update structured metadata if it exists
	try {
		const md = readMetadata();
		if (md) touchActivityBL(md);
	} catch {}
}

/**
 * Stop the Chrome on GREEDY_PORT, with a window or without, so that a search can start another.
 * @returns {Promise<boolean>} whether there was one and it has stopped
 */
export async function killChrome() {
	try {
		const pid = await stopChrome();
		if (!pid) return false;
		process.stderr.write(
			`[greedysearch] Stopped Chrome on port ${GREEDY_PORT}.\n`,
		);
		return true;
	} catch (error) {
		process.stderr.write(`[greedysearch] ${error.message}\n`);
		return false;
	}
}

// Backward-compat alias
export const killHeadlessChrome = killChrome;

/**
 * Check if Chrome has been idle too long and kill if so.
 * Uses mode-specific timeouts: headless → 5 min, visible → 60 min (defaults).
 * Visible Chrome has a much longer grace period because the user explicitly
 * launched it and invested time in captcha/cookie setup.
 * Returns true if Chrome was killed (caller should re-launch).
 */
export async function checkAndKillIdle() {
	const headless = isChromeHeadless();
	const timeoutMinutes = headless
		? HEADLESS_IDLE_TIMEOUT_MINUTES
		: VISIBLE_IDLE_TIMEOUT_MINUTES;

	// Disable idle cleanup for this mode
	if (timeoutMinutes <= 0) return false;

	if (!existsSync(ACTIVITY_FILE)) {
		touchActivity();
		return false;
	}

	try {
		const lastActivity = Number.parseInt(
			readFileSync(ACTIVITY_FILE, "utf8").trim(),
			10,
		);
		if (!lastActivity) return false;

		const idleMs = Date.now() - lastActivity;
		const idleMinutes = idleMs / 60000;

		if (idleMinutes >= timeoutMinutes) {
			return killChrome();
		}
	} catch {}

	return false;
}

/** Re-export cdp() from the canonical location in extractors/common.mjs */
export const cdp = _cdp;

export async function getAnyTab() {
	const list = await cdp(["list"]);
	const first = list.split("\n")[0];
	if (!first) throw new Error("No Chrome tabs found");
	return first.slice(0, 8);
}

export async function openNewTab(url = "about:blank") {
	const anchor = await getAnyTab();
	let hostname;
	try {
		hostname = new URL(url).hostname;
	} catch {
		throw new Error(`openNewTab: invalid URL "${url}"`);
	}
	const needsStealth =
		hostname === "www.perplexity.ai" ||
		hostname === "perplexity.ai" ||
		hostname.endsWith(".perplexity.ai");

	if (needsStealth) {
		// Perplexity: create blank tab, inject stealth (fire-and-forget), return.
		// The extractor handles its own navigation, and Page.addScriptToEvaluateOnNewDocument
		// runs the stealth script before any page scripts. Stealth is fire-and-forget
		// because Perplexity's anti-bot detects the aggressive canvas/console patches,
		// so we don't block on the CDP response.
		const raw = await cdp([
			"evalraw",
			anchor,
			"Target.createTarget",
			JSON.stringify({ url: "about:blank" }),
		]);
		let targetId;
		try {
			({ targetId } = JSON.parse(raw));
		} catch {
			throw new Error(
				"openNewTab: unexpected CDP response for Target.createTarget — browser gone?",
			);
		}
		const tid = targetId.slice(0, 8);
		await cdp(["list"]).catch(() => null);

		injectHeadlessStealth(tid).catch(() => {});

		await cdp(["list"]).catch(() => null);
		return targetId;
	}

	// Google / other engines: pre-seed with URL directly.  Target.createTarget
	// navigation is less detectable than CDP Page.navigate.
	const raw = await cdp([
		"evalraw",
		anchor,
		"Target.createTarget",
		JSON.stringify({ url }),
	]);
	let targetId;
	try {
		({ targetId } = JSON.parse(raw));
	} catch {
		throw new Error(
			"openNewTab: unexpected CDP response for Target.createTarget — browser gone?",
		);
	}
	await cdp(["list"]).catch(() => null);
	return targetId;
}

export async function activateTab(targetId) {
	try {
		const anchor = await getAnyTab();
		await cdp([
			"evalraw",
			anchor,
			"Target.activateTarget",
			JSON.stringify({ targetId }),
		]);
	} catch {
		// best-effort
	}
}

export async function closeTab(targetId) {
	try {
		const anchor = await getAnyTab();
		await cdp([
			"evalraw",
			anchor,
			"Target.closeTarget",
			JSON.stringify({ targetId }),
		]);
	} catch {
		/* best-effort */
	}
}

export async function closeTabs(targetIds = []) {
	await Promise.all(
		targetIds.filter(Boolean).map((tid) => closeTab(tid).catch(() => {})),
	);
	if (targetIds.length > 0) {
		await cdp(["list"]).catch(() => null);
	}
}

export function getFullTabFromCache(engine, engineDomains) {
	try {
		if (!existsSync(PAGES_CACHE)) return null;
		const pages = JSON.parse(readFileSync(PAGES_CACHE, "utf8"));
		const found = pages.find((p) => p.url.includes(engineDomains[engine]));
		return found ? found.targetId : null;
	} catch {
		return null;
	}
}

export function probeGreedyChrome(timeoutMs = 3000) {
	return new Promise((resolve) => {
		const req = http.get(
			`http://localhost:${GREEDY_PORT}/json/version`,
			(res) => {
				res.resume();
				resolve(res.statusCode === 200);
			},
		);
		req.on("error", () => resolve(false));
		req.setTimeout(timeoutMs, () => {
			req.destroy();
			resolve(false);
		});
	});
}

export async function refreshPortFile() {
	const LOCK_FILE = `${ACTIVE_PORT_FILE}.lock`;
	const TEMP_FILE = `${ACTIVE_PORT_FILE}.tmp`;
	const LOCK_STALE_MS = 5000;
	const LOCK_WAIT_MS = 1000;

	// File-based lock with exclusive create + stale lock recovery
	const lockAcquired = await new Promise((resolve) => {
		const start = Date.now();
		const tryLock = () => {
			try {
				const payload = JSON.stringify({ pid: process.pid, ts: Date.now() });
				writeFileSync(LOCK_FILE, payload, { encoding: "utf8", flag: "wx" });
				resolve(true);
			} catch (e) {
				if (e?.code !== "EEXIST") {
					if (Date.now() - start < LOCK_WAIT_MS) {
						setTimeout(tryLock, 50);
					} else {
						resolve(false);
					}
					return;
				}

				try {
					const lockRaw = readFileSync(LOCK_FILE, "utf8").trim();
					const parsed = lockRaw.startsWith("{")
						? JSON.parse(lockRaw)
						: { ts: Number(lockRaw) };
					const lockTime = Number(parsed?.ts) || 0;

					if (lockTime > 0 && Date.now() - lockTime > LOCK_STALE_MS) {
						try {
							unlinkSync(LOCK_FILE);
						} catch {}
					}

					if (Date.now() - start < LOCK_WAIT_MS) {
						setTimeout(tryLock, 50);
					} else {
						resolve(false);
					}
				} catch {
					if (Date.now() - start < LOCK_WAIT_MS) {
						setTimeout(tryLock, 50);
					} else {
						resolve(false);
					}
				}
			}
		};
		tryLock();
	});

	try {
		const body = await new Promise((res, rej) => {
			const req = http.get(`http://localhost:${GREEDY_PORT}/json/version`, (r) => {
				let b = "";
				r.on("data", (d) => (b += d));
				r.on("end", () => res(b));
			});
			req.on("error", rej);
			req.setTimeout(3000, () => {
				req.destroy();
				rej(new Error("timeout"));
			});
		});
		const { webSocketDebuggerUrl } = JSON.parse(body);
		const wsPath = new URL(webSocketDebuggerUrl).pathname;

		// Atomic write: write to temp file, then rename
		if (lockAcquired) {
			writeFileSync(TEMP_FILE, `${GREEDY_PORT}\n${wsPath}`, "utf8");
			try {
				unlinkSync(ACTIVE_PORT_FILE);
			} catch {}
			renameSync(TEMP_FILE, ACTIVE_PORT_FILE);
		}
	} catch {
		/* best-effort — launch.mjs already wrote the file on first start */
	} finally {
		if (lockAcquired) {
			try {
				unlinkSync(LOCK_FILE);
			} catch {}
		}
	}
}

export async function ensureChrome() {
	// Research children inherit a live Chrome from their parent — the parent
	// owns the lifecycle (idle checks, mode switches), so a child only needs
	// to confirm the port is up before proceeding.
	if (process.env.GREEDY_SEARCH_RESEARCH_CHILD && (await probeGreedyChrome())) {
		await refreshPortFile();
		try {
			const md = readMetadata();
			if (md) {
				touchActivityBL(md);
				registerClient(md);
			}
		} catch {}
		return;
	}

	// ── Stale session cleanup (once per process) + mode-specific idle check ──
	cleanupStaleSessions();
	const wasKilled = await checkAndKillIdle();

	let ready = wasKilled ? false : await probeGreedyChrome();
	if (!ready && !wasKilled) {
		await new Promise((r) => setTimeout(r, 500));
		ready = await probeGreedyChrome();
	}

	// If Chrome is running but in wrong mode, kill it so we relaunch in the correct mode.
	let forceRelaunch = false;
	if (ready) {
		const headless = isChromeHeadless();
		const wantsVisible = process.env.GREEDY_SEARCH_VISIBLE === "1";
		if (!wantsVisible && !headless) {
			// Headless requested (default) but visible Chrome is running — switch back
			process.stderr.write(
				"[greedysearch] Visible Chrome detected — switching to headless mode...\n",
			);
			await killHeadlessChrome();
			forceRelaunch = true;
		} else if (wantsVisible && headless) {
			// Visible requested but headless Chrome is running — switch
			process.stderr.write(
				"[greedysearch] Headless Chrome detected — switching to visible mode...\n",
			);
			await killHeadlessChrome();
			forceRelaunch = true;
		}
	}

	const readyAfterModeCheck = forceRelaunch ? false : await probeGreedyChrome();
	if (readyAfterModeCheck) {
		// Chrome already running in correct mode — refresh port file, touch activity, register client
		await refreshPortFile();
		try {
			const md = readMetadata();
			if (md) {
				touchActivityBL(md);
				registerClient(md);
			}
		} catch {}
		return;
	}

	// ── Cross-process launch lock: prevent race between concurrent ensureChrome calls ──
	const lock = acquireLaunchLock();
	if (!lock.acquired) {
		// Another process is launching Chrome — poll until it comes up or we
		// give up and conclude the other launcher crashed.
		const deadline = Date.now() + 12000;
		let reReady = false;
		while (Date.now() < deadline) {
			reReady = await probeGreedyChrome(500);
			if (reReady) break;
			await new Promise((r) => setTimeout(r, 250));
		}
		if (reReady) {
			await refreshPortFile();
			return;
		}
		// Still not ready — launch ourselves (the other launcher may have crashed)
	}

	try {
		// Double-check after acquiring lock (other process may have finished)
		const reCheck = await probeGreedyChrome(1000);
		if (reCheck) {
			await refreshPortFile();
			return;
		}

		process.stderr.write(
			`GreedySearch Chrome not running on port ${GREEDY_PORT} — auto-launching...\n`,
		);
		const launchArgs = [join(__dir, "..", "..", "bin", "launch.mjs")];
		// Headless is the default unless GREEDY_SEARCH_VISIBLE=1
		if (process.env.GREEDY_SEARCH_VISIBLE !== "1") launchArgs.push("--headless");
		await new Promise((resolve, reject) => {
			// Use process.execPath instead of bare "node" so we are not relying on PATH
			// (SonarCloud S4036).
			const proc = spawn(process.execPath, launchArgs, {
				stdio: ["ignore", process.stderr, process.stderr],
			});
			proc.on("close", (code) =>
				code === 0 ? resolve() : reject(new Error("launch.mjs failed")),
			);
		});
	} finally {
		lock.release();
	}
}
