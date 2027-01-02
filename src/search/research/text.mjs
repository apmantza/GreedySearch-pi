// src/search/research/text.mjs — What the research steps share: log lines, and working on text.

import { parseStructuredJson } from "../model-json.mjs";
import { trimText } from "../sources.mjs";

/** Say something on stderr; Pi and the terminal show these lines. */
export function log(message) {
	process.stderr.write(`[greedysearch] ${message}\n`);
}

/** Tell the caller which step a research run has reached. */
export function progress(step) {
	process.stderr.write(`PROGRESS:research:${step}\n`);
}

export function uniqueStrings(items, limit = Infinity) {
	const seen = new Set();
	const out = [];
	for (const item of items || []) {
		const clean = trimText(String(item || ""), 1000);
		if (!clean || seen.has(clean)) continue;
		seen.add(clean);
		out.push(clean);
		if (out.length >= limit) break;
	}
	return out;
}

function stripMarkdownLinks(value) {
	let output = "";
	let index = 0;
	while (index < value.length) {
		const openLabel = value.indexOf("[", index);
		if (openLabel === -1) {
			output += value.slice(index);
			break;
		}
		const closeLabel = value.indexOf("]", openLabel + 1);
		if (
			closeLabel === -1 ||
			value[closeLabel + 1] !== "(" ||
			closeLabel === openLabel + 1
		) {
			output += value.slice(index, openLabel + 1);
			index = openLabel + 1;
			continue;
		}
		const closeUrl = value.indexOf(")", closeLabel + 2);
		if (closeUrl === -1) {
			output += value.slice(index, openLabel + 1);
			index = openLabel + 1;
			continue;
		}
		const url = value.slice(closeLabel + 2, closeUrl).trimStart();
		if (!url.startsWith("http://") && !url.startsWith("https://")) {
			output += value.slice(index, openLabel + 1);
			index = openLabel + 1;
			continue;
		}
		output += value.slice(index, openLabel);
		output += value.slice(openLabel + 1, closeLabel);
		index = closeUrl + 1;
	}
	return output;
}

function collapseWhitespace(value) {
	let output = "";
	let previousWasWhitespace = false;
	for (const char of value) {
		if (char === " " || char === "\t" || char === "\n" || char === "\r") {
			if (!previousWasWhitespace) output += " ";
			previousWasWhitespace = true;
		} else {
			output += char;
			previousWasWhitespace = false;
		}
	}
	return output.trim();
}

export function sanitizeResearchQuery(query) {
	return collapseWhitespace(stripMarkdownLinks(String(query)));
}

/**
 * Tokenize a string into lowercase word tokens for Jaccard similarity.
 */
export function tokenSet(value) {
	return new Set(
		String(value)
			.toLowerCase()
			.normalize("NFD")
			.replaceAll(/[\u0300-\u036f]/g, "")
			.split(/[^\w]+/)
			.filter((t) => t.length > 1),
	);
}

/**
 * Jaccard similarity between two strings based on word tokens.
 * Returns 0..1 where 1 = identical token sets.
 */
export function jaccardSimilarity(a, b) {
	const tokensA = tokenSet(a);
	const tokensB = tokenSet(b);
	const unionSize = new Set([...tokensA, ...tokensB]).size;
	if (unionSize === 0) return 1;
	let intersection = 0;
	for (const t of tokensA) {
		if (tokensB.has(t)) intersection++;
	}
	return intersection / unionSize;
}

export function parseGeminiJson(raw, fallback = {}) {
	const answer = raw?.answer || "";
	if (!String(answer).trim()) return fallback;
	const parsed = parseStructuredJson(answer);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Gemini returned invalid structured JSON");
	}
	return parsed;
}
