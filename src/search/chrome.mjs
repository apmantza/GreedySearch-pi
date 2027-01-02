// src/search/chrome.mjs — Chrome for a search: running in the right mode, its tabs, and the CDP wrapper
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
	writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import {
	cdp as _cdp,
	injectHeadlessStealth,
} from "../../extractors/common.mjs";
import { ENGINES } from "../engines.mjs";
import {
	ACTIVITY_FILE,
	GREEDY_PORT,
} from "./constants.mjs";
import { isChromeHeadless } from "./browser-lifecycle.mjs";
import { stopChrome } from "./launcher.mjs";
import { httpGet } from "./minimize.mjs";

const LAUNCHER = fileURLToPath(new URL("../../bin/launch.mjs", import.meta.url));

// ─── Mode-specific idle timeouts ─────────────────────────────────────
// Headless: cheap to restart, aggressive cleanup after short idle.
// Visible: user invested time in captcha/cookies — long grace period.

/** 0 means never. */
const minutes = (value, standard) => {
	const number = Number.parseInt(value, 10);
	return Number.isNaN(number) ? standard : number;
};

/** Headless idle timeout (default 5 min). */
const HEADLESS_IDLE_TIMEOUT_MINUTES = minutes(
	process.env.GREEDY_SEARCH_IDLE_TIMEOUT_MINUTES,
	5,
);

/** Visible idle timeout (default 60 min). Much longer — captcha/cookie investment. */
const VISIBLE_IDLE_TIMEOUT_MINUTES = minutes(
	process.env.GREEDY_SEARCH_VISIBLE_IDLE_TIMEOUT_MINUTES,
	60,
);

/** Record that Chrome was just used / is active right now */
export function touchActivity() {
	try {
		writeFileSync(ACTIVITY_FILE, String(Date.now()), "utf8");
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
	const needsStealth = Object.values(ENGINES).some(
		(engine) => engine.opensBlank && new URL(engine.url).hostname === hostname,
	);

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

/** Asks Chrome itself: a command sent through another tab is lost when that one is closing too. */
export async function closeTab(targetId) {
	await httpGet(`http://localhost:${GREEDY_PORT}/json/close/${targetId}`);
}

/** @param {string[]} targetIds */
export async function closeTabs(targetIds) {
	await Promise.all(targetIds.map(closeTab));
	await cdp(["list"]).catch(() => null);
}

export async function probeGreedyChrome(timeoutMs = 3000) {
	return (await httpGet(`http://localhost:${GREEDY_PORT}/json/version`, timeoutMs)).ok;
}

/**
 * Has GreedySearch's Chrome run, in the mode the environment asks for.
 * @throws with the launcher's reason when it cannot, such as another program on its port
 */
export async function ensureChrome() {
	// The parent of a research child has seen to it, and decides when it stops or changes mode.
	if (process.env.GREEDY_SEARCH_RESEARCH_CHILD && (await probeGreedyChrome()))
		return;
	await checkAndKillIdle();

	// In a process of its own: a search that is cancelled takes its children with it, and Chrome must stay.
	const args = [LAUNCHER];
	if (process.env.GREEDY_SEARCH_VISIBLE !== "1") args.push("--headless");
	const launcher = spawn(process.execPath, args, {
		stdio: ["ignore", process.stderr, "pipe"],
	});
	let reason = "";
	launcher.stderr.on("data", (data) => (reason += data));
	await new Promise((resolve, reject) => {
		launcher.once("error", reject);
		launcher.once("close", (code) =>
			code === 0
				? resolve()
				: reject(new Error(reason.trim() || "Chrome could not be started.")),
		);
	});
}
