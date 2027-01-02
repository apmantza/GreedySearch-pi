// src/search/profile.mjs — Which Chrome GreedySearch uses, and where that one's profile is.
//
// A profile of its own, never the user's: Chrome can't share one between two running browsers.

import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	renameSync,
	rmSync,
} from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const CHROME_PATHS = {
	win32: [
		"C:/Program Files/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
	],
	darwin: [
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
	],
	linux: [
		"/usr/bin/google-chrome",
		"/usr/bin/google-chrome-stable",
		"/usr/bin/chromium-browser",
		"/usr/bin/chromium",
		"/snap/bin/chromium",
	],
};

export const findChrome = () =>
	process.env.CHROME_PATH ||
	(CHROME_PATHS[platform()] ?? CHROME_PATHS.linux).find(existsSync);

/** The profile's folder has this name wherever it is: launcher.mjs knows our Chrome by it. */
export const PROFILE_NAME = "greedysearch-chrome-profile";

/**
 * The folder that the profile is in. It doesn't follow XDG_DATA_HOME or LOCALAPPDATA: an MCP client may not pass
 * them on, and its searches would then have a profile without the sign-ins.
 */
export function profileHome(
	system = platform(),
	home = homedir(),
	chrome = findChrome(),
) {
	if (process.env.GREEDY_SEARCH_PROFILE_DIR)
		return resolve(process.env.GREEDY_SEARCH_PROFILE_DIR);
	if (system === "win32") return join(home, "AppData", "Local");
	if (system === "darwin") return join(home, "Library", "Application Support");
	// A snap can't open hidden folders in the home folder. Ubuntu's /usr/bin/chromium-browser starts the snap too.
	if (chrome?.startsWith("/snap/") || (chrome?.includes("chromium") && existsSync("/snap/bin/chromium")))
		return join(home, "snap", "chromium", "common");
	return join(home, ".local", "share");
}

export const PROFILE_DIR = join(profileHome(), PROFILE_NAME).replaceAll("\\", "/");

/** Chrome makes these again. The locks belong to the Chrome that had the profile before. */
const NOT_MOVED = /^(Cache|Code Cache|GPUCache|component_crx_cache|Singleton.*)$/;

/**
 * Makes the profile's folder. The first time, it takes over the one that versions up to 3.0.0 had in the temporary
 * folder, for its sign-ins. No Chrome may be using that.
 */
export function prepareProfile() {
	if (existsSync(PROFILE_DIR)) return;
	// Under another name until it is whole.
	const fresh = `${PROFILE_DIR}.part`;
	try {
		rmSync(fresh, { recursive: true, force: true });
		mkdirSync(fresh, { recursive: true, mode: 0o700 });
	} catch (error) {
		throw new Error(
			`Can't make the Chrome profile's folder (${error.message}). Set GREEDY_SEARCH_PROFILE_DIR to a folder that can be written to.`,
		);
	}
	const old = join(tmpdir(), PROFILE_NAME);
	const found = lstatSync(old, { throwIfNoEntry: false });
	// Anyone may put a folder in /tmp, and a profile can bring extensions.
	const ours = found?.isDirectory() && found.uid === (process.getuid?.() ?? found.uid);
	if (ours)
		try {
			// Not renamed: the temporary folder is often another disk.
			cpSync(old, fresh, {
				recursive: true,
				filter: (path) => !NOT_MOVED.test(basename(path)),
			});
		} catch (error) {
			throw new Error(
				`Could not move the Chrome profile, with its sign-ins, from ${old} (${error.message}). Try again, or delete that folder to start with a new one.`,
			);
		}
	renameSync(fresh, PROFILE_DIR);
	if (ours) {
		rmSync(old, { recursive: true, force: true });
		console.log(`Moved the Chrome profile, with its sign-ins, to ${PROFILE_DIR}`);
	}
}
