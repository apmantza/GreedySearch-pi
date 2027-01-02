// src/search/model-json.mjs — Asks a chat engine for JSON, and reads what it gives

import { jsonrepair } from "jsonrepair";

/**
 * The part of a prompt that asks for an object like the example. In a code block, because elsewhere the engines treat
 * it as Markdown, where a backslash before a quote is lost.
 */
export function askForJson(example) {
	return [
		"Respond ONLY with one ```json code block that holds an object of this shape:",
		"```json",
		JSON.stringify(example, null, 2),
		"```",
	].join("\n");
}

/** What is in the answer, or null. */
export function parseStructuredJson(text) {
	const answer = String(text ?? "");
	// An introduction may have braces too. Inside the JSON, a block in a text has "\\n" and no real line break.
	const start = answer.indexOf("{", Math.max(answer.indexOf("```json\n"), 0));
	if (start === -1) return null;
	const end = answer.lastIndexOf("}") + 1;
	// Without its last brace, it was cut off.
	const json = end > start ? answer.slice(start, end) : answer.slice(start);
	for (const read of [JSON.parse, (it) => JSON.parse(jsonrepair(it))])
		try {
			return read(json);
		} catch {
			// Raw line breaks and unescaped quotes happen: see the second way.
		}
	return null;
}
