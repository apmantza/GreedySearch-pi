// src/search/constants.mjs — Shared constants for GreedySearch search pipeline

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	COUNCIL,
	ENGINE_NAMES,
	findEngine,
	SYNTHESIZERS,
} from "../engines.mjs";

export const GREEDY_PORT = 9222;
export const GREEDY_PROFILE_DIR = `${tmpdir().replaceAll("\\", "/")}/greedysearch-chrome-profile`;
export const ACTIVE_PORT_FILE = `${GREEDY_PROFILE_DIR}/DevToolsActivePort`;
export const PAGES_CACHE = `${tmpdir().replaceAll("\\", "/")}/cdp-pages.json`;
export const CHROME_MODE_FILE = `${tmpdir().replaceAll("\\", "/")}/greedysearch-chrome-mode`;
/** When a search last used Chrome. */
export const ACTIVITY_FILE = `${tmpdir().replaceAll("\\", "/")}/greedysearch-chrome-last-activity`;
export const VISIBLE_RECOVERY_LOG = `${tmpdir().replaceAll("\\", "/")}/greedysearch-visible-recovery.jsonl`;

// ── User config: ~/.pi/greedyconfig ────────────────────────────────────────
// Users can override which engines participate in the "all" fan-out and which
// engine performs optional synthesis.
// By default that is the council in src/engines.mjs, with Gemini for synthesis.

const CONFIG_DIR = join(homedir(), ".pi");
const CONFIG_FILE = join(CONFIG_DIR, "greedyconfig");

export const DEFAULT_SYNTHESIZER = "gemini";

function loadUserEngines() {
	try {
		if (existsSync(CONFIG_FILE)) {
			const raw = readFileSync(CONFIG_FILE, "utf8");
			const config = JSON.parse(raw);
			if (
				Array.isArray(config.engines) &&
				config.engines.length > 0 &&
				config.engines.every((e) => typeof e === "string")
			) {
				// Aliases become the engine's own name, which results, progress
				// and retries go by. Unknown names are left out, and said, so
				// that a typo doesn't quietly shrink the council.
				const valid = [
					...new Set(config.engines.map(findEngine).filter(Boolean)),
				];
				const invalid = config.engines.filter((e) => !findEngine(e));
				if (invalid.length > 0) {
					process.stderr.write(
						`[greedysearch] Warning: ignoring unknown engine(s) in ${CONFIG_FILE}: ${invalid.join(", ")}\n` +
							`[greedysearch] Available engines: ${ENGINE_NAMES.join(", ")}\n`,
					);
				}
				if (valid.length > 0) return valid;
				process.stderr.write(
					`[greedysearch] Warning: no valid engines in ${CONFIG_FILE}, falling back to defaults: ${COUNCIL.join(", ")}\n`,
				);
			}
		}
	} catch {
		// Ignore parse/read errors — fall through to default
	}
	return COUNCIL;
}

function ensureDefaultConfig() {
	try {
		if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
		if (!existsSync(CONFIG_FILE)) {
			writeFileSync(
				CONFIG_FILE,
				JSON.stringify(
					{ engines: COUNCIL, synthesizer: DEFAULT_SYNTHESIZER },
					null,
					2,
				) + "\n",
				"utf8",
			);
		}
	} catch {
		// Best-effort — don't crash if we can't write the config file
	}
}

ensureDefaultConfig();

function loadUserSynthesizer() {
	try {
		if (existsSync(CONFIG_FILE)) {
			const raw = readFileSync(CONFIG_FILE, "utf8");
			const config = JSON.parse(raw);
			if (typeof config.synthesizer === "string") {
				const engine = findEngine(config.synthesizer);
				if (SYNTHESIZERS.includes(engine)) return engine;
				process.stderr.write(
					`[greedysearch] Warning: unknown synthesizer "${config.synthesizer}" in ${CONFIG_FILE}\n` +
						`[greedysearch] Available synthesizers: ${SYNTHESIZERS.join(", ")}\n` +
						`[greedysearch] Falling back to default: ${DEFAULT_SYNTHESIZER}\n`,
				);
			}
		}
	} catch {
		// Ignore parse/read errors — fall through to default
	}
	return DEFAULT_SYNTHESIZER;
}

// ALL_ENGINES drives the "all" fan-out. Edit ~/.pi/greedyconfig to customize.
export const ALL_ENGINES = loadUserEngines();

// Research child searches intentionally reuse the normal configured fan-out.
// Gemini remains the research planner/final-report synthesizer.
export const RESEARCH_ENGINES = ALL_ENGINES;

// SYNTHESIZER drives optional all-search synthesis. Edit ~/.pi/greedyconfig to customize.
export const SYNTHESIZER = loadUserSynthesizer();

export const SOURCE_FETCH_CONCURRENCY = Math.max(
	1,
	Number.parseInt(process.env.GREEDY_FETCH_CONCURRENCY || "5", 10) || 5,
);

// Tell cdp.mjs to prefer the GreedySearch Chrome profile's DevToolsActivePort
process.env.CDP_PROFILE_DIR = GREEDY_PROFILE_DIR;
