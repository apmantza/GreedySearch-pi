// src/search/profile.mjs: where the profile is. tests/launch.test.mjs has how it gets there.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { profileHome } from "../src/search/profile.mjs";

delete process.env.GREEDY_SEARCH_PROFILE_DIR;
for (const [system, chrome, ...folder] of [
	["linux", "/usr/bin/google-chrome", ".local", "share"],
	// A snap can't open hidden folders, so Chromium from a snap would not start with the folder above.
	["linux", "/snap/bin/chromium", "snap", "chromium", "common"],
	["linux", undefined, ".local", "share"],
	["darwin", "/Applications/Chromium.app/Contents/MacOS/Chromium", "Library", "Application Support"],
	["win32", "C:/Program Files/Google/Chrome/Application/chrome.exe", "AppData", "Local"],
])
	test(`the profile's place on ${system} with ${chrome}`, () =>
		assert.equal(profileHome(system, "home", chrome), join("home", ...folder)));
