#!/usr/bin/env node
// bin/mcp.mjs — dependency-free MCP stdio server exposing GreedySearch as
// MCP tools (greedysearch, greedy_fetch) for Claude Code and any other
// MCP client.
//
// Hand-rolled JSON-RPC 2.0 over newline-delimited stdin/stdout. No SDK —
// this repo avoids adding new dependencies. CRITICAL: nothing but protocol
// JSON may ever reach stdout; all logging goes to stderr.
//
// Run directly: node bin/mcp.mjs
// Register with Claude Code: claude mcp add greedysearch -- node <path>/bin/mcp.mjs
// or via the project-scope .mcp.json checked into the repo root.

import { createInterface } from "node:readline";
import { runSearch, SEARCH_BIN } from "../src/search-bin.mjs";


const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "greedysearch", version: "1.0.0" };

function log(...args) {
	// All diagnostic output MUST go to stderr — stdout is reserved for
	// JSON-RPC frames.
	process.stderr.write(`[greedysearch-mcp] ${args.join(" ")}\n`);
}

function send(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
	if (id === undefined || id === null) return; // notification — no reply
	send({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message, data) {
	if (id === undefined || id === null) return;
	send({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
}

// ── Tool schemas ──────────────────────────────────────────────────────────
// Rendered from the shared contract (src/tool-contract.mjs) so the MCP
// surface always matches the pi tool and CLI help.

import { OUTPUT_SCHEMA, renderMcpSchema, TOOL_DESCRIPTION, TOOL_NAME } from "../src/tool-contract.mjs";

const GREEDY_SEARCH_SCHEMA = renderMcpSchema();

const GREEDY_FETCH_SCHEMA = {
	type: "object",
	properties: {
		url: { type: "string", description: "URL to fetch and extract content from" },
		maxChars: {
			type: "number",
			default: 8000,
			description: "Maximum characters of extracted content to return.",
		},
	},
	required: ["url"],
};

const TOOLS = [
	{
		name: TOOL_NAME,
		description: TOOL_DESCRIPTION,
		inputSchema: GREEDY_SEARCH_SCHEMA,
		outputSchema: OUTPUT_SCHEMA,
	},
	{
		name: "greedy_fetch",
		description:
			"Fetch a single URL and extract its readable content (title, byline, markdown body). " +
			"Uses HTTP first, falling back to Chrome/browser rendering for JS-heavy or blocked pages.",
		inputSchema: GREEDY_FETCH_SCHEMA,
	},
];

// ── greedysearch implementation ───────────────────────────────────────

// Minimal inline formatter — intentionally not importing the .ts formatter
// (src/formatters/results.ts) to keep this a dependency-free, pure-.mjs
// server. Produces a compact human-readable summary; full structured data
// is still returned as JSON alongside it.
/** Merged sources have a canonicalUrl, an engine's own a url. */
function sourceLines(sources, max) {
	if (!Array.isArray(sources) || sources.length === 0) return [];
	const links = sources.slice(0, max).map((source) => {
		const url = source.canonicalUrl ?? source.url;
		return `- [${source.title || url}](${url})`;
	});
	return ["\nSources:", ...links];
}

function formatSummary(data) {
	const lines = [];
	const needsHuman = data._needsHumanVerification;
	if (needsHuman) {
		lines.push("## Manual verification required");
		lines.push(
			String(
				needsHuman.message ||
					"Visible Chrome is open. Solve the verification challenge, then rerun the same search.",
			),
		);
	}

	if (!data.ok) {
		lines.push(`Error: ${data.error.message}`);
		return lines.join("\n").trim();
	}

	const synthesis = data._synthesis;
	if (synthesis?.answer) {
		lines.push(String(synthesis.answer));
		if (synthesis.agreement?.summary)
			lines.push(`\nAgreement: ${synthesis.agreement.summary}`);
		if (synthesis.differences?.length > 0)
			lines.push(
				"\nWhere they differ:",
				...synthesis.differences.map((difference) => `- ${difference}`),
			);
		lines.push(...sourceLines(data._sources, 8));
		return lines.join("\n").trim();
	}

	// Single-engine results are flat: {query, url, answer, sources, ...}.
	if (typeof data.answer === "string") {
		lines.push(data.answer);
		lines.push(...sourceLines(data.sources, 8));
		return lines.join("\n").trim();
	}

	// Fallback: all-engine results keyed by engine name.
	const engineKeys = Object.keys(data).filter(
		(k) => !k.startsWith("_") && data[k] && typeof data[k] === "object",
	);
	for (const key of engineKeys) {
		const eng = data[key];
		if (engineKeys.length > 1) {
			lines.push(`\n## ${key}`);
		}
		if (eng.error) {
			lines.push(`Error: ${eng.error}`);
			continue;
		}
		if (eng.answer) lines.push(String(eng.answer));
		lines.push(...sourceLines(eng.sources, 5));
	}
	return lines.join("\n").trim() || "No results returned.";
}

async function callGreedySearch(args, signal) {
	if (!args || typeof args.query !== "string" || !args.query.trim()) {
		throw new Error("query is required");
	}
	// Progress lines go to our own stderr for visibility, never stdout.
	const data = await runSearch(args, { signal, onLine: log });
	return {
		content: [
			{ type: "text", text: formatSummary(data) },
			{ type: "text", text: JSON.stringify(data) },
		],
		structuredContent: data,
		...(data.ok ? {} : { isError: true }),
	};
}

// ── greedy_fetch implementation ────────────────────────────────────────

let fetchSourceContentPromise;
function getFetchSourceContent() {
	if (!fetchSourceContentPromise) {
		fetchSourceContentPromise = import("../src/search/fetch-source.mjs").then(
			(m) => m.fetchSourceContent,
		);
	}
	return fetchSourceContentPromise;
}

async function callGreedyFetch(args) {
	if (!args || typeof args.url !== "string" || !args.url.trim()) {
		throw new Error("url is required");
	}
	const maxChars = typeof args.maxChars === "number" ? args.maxChars : 8000;
	const fetchSourceContent = await getFetchSourceContent();
	const result = await fetchSourceContent(args.url, maxChars);
	if (result?.error && !result.content) {
		return {
			content: [{ type: "text", text: `Fetch failed: ${result.error}` }],
			isError: true,
		};
	}
	const summary = [
		`# ${result.title || args.url}`,
		"",
		result.byline ? `By ${result.byline}` : null,
		result.siteName ? `Source: ${result.siteName}` : null,
		"",
		result.content || "(no content extracted)",
	]
		.filter((l) => l !== null)
		.join("\n");
	return {
		content: [
			{ type: "text", text: summary },
			{ type: "text", text: JSON.stringify(result) },
		],
	};
}

// ── JSON-RPC dispatch ───────────────────────────────────────────────────

/** Running tool calls by request id, for notifications/cancelled. */
const running = new Map();

async function handleRequest(msg) {
	const { id, method, params } = msg;

	switch (method) {
		case "initialize": {
			const clientVersion = params?.protocolVersion;
			sendResult(id, {
				protocolVersion:
					typeof clientVersion === "string" ? clientVersion : PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: SERVER_INFO,
			});
			return;
		}
		case "notifications/initialized":
		case "initialized":
			// No response required for notifications.
			return;
		case "notifications/cancelled":
			running.get(params?.requestId)?.abort();
			return;
		case "ping":
			sendResult(id, {});
			return;
		case "tools/list":
			sendResult(id, { tools: TOOLS });
			return;
		case "tools/call": {
			const name = params?.name;
			const toolArgs = params?.arguments ?? {};
			const cancel = new AbortController();
			running.set(id, cancel);
			try {
				let result;
				if (name === "greedysearch") result = await callGreedySearch(toolArgs, cancel.signal);
				else if (name === "greedy_fetch") result = await callGreedyFetch(toolArgs);
				else {
					sendError(id, -32602, `Unknown tool: ${name}`);
					return;
				}
				if (!cancel.signal.aborted) sendResult(id, result);
			} catch (e) {
				if (cancel.signal.aborted) return; // a cancelled request gets no response
				// Tool-level failures are reported as a successful JSON-RPC
				// response with isError:true per MCP convention, not a
				// JSON-RPC protocol error.
				sendResult(id, {
					content: [{ type: "text", text: `Error: ${e.message || String(e)}` }],
					isError: true,
				});
			} finally {
				running.delete(id);
			}
			return;
		}
		default:
			if (method && method.startsWith("notifications/")) return; // ignore unknown notifications
			sendError(id, -32601, `Method not found: ${method}`);
	}
}

function main() {
	const rl = createInterface({ input: process.stdin, terminal: false });
	rl.on("line", (line) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		let msg;
		try {
			msg = JSON.parse(trimmed);
		} catch {
			sendError(null, -32700, "Parse error");
			return;
		}
		handleRequest(msg).catch((e) => {
			log("Unhandled error:", e?.stack || String(e));
			sendError(msg?.id, -32603, "Internal error", String(e?.message || e));
		});
	});
	rl.on("close", () => process.exit(0));
	// A signal ends Node without its "exit" event, where runSearch stops a search that runs.
	for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
		process.on(signal, () => process.exit(0));
	process.on("uncaughtException", (e) => {
		log("Uncaught exception:", e?.stack || String(e));
	});
	log(`GreedySearch MCP server ready (${SEARCH_BIN})`);
}

main();
