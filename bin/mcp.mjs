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
import { runSearchCli, SEARCH_BIN } from "../src/search-bin.mjs";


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

import { renderMcpSchema, TOOL_DESCRIPTION, TOOL_NAME } from "../src/tool-contract.mjs";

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
// Same flags/env contract as src/tools/shared.ts runSearch().

function buildSearchFlags(args) {
	const engine = String(args.engine ?? "all").trim() || "all";
	const depthRaw = String(args.depth ?? "").trim();
	const researchMode = depthRaw === "research";
	const synthesize = engine === "all" && args.synthesize === true;
	const effectiveEngine = researchMode ? "all" : engine;
	const visible = args.visible === true || process.env.GREEDY_SEARCH_VISIBLE === "1";

	const flags = [];
	// Always full answer on the tool path (see greedy-search-handler.ts).
	flags.push("--full");

	if (researchMode) {
		flags.push("--depth", "research");
		const scale = String(args.researchScale ?? "").trim();
		if (scale) flags.push("--research-scale", scale);
	} else if (synthesize) {
		flags.push("--synthesize");
	}
	if (typeof args.locale === "string" && args.locale) {
		flags.push("--locale", args.locale);
	}
	if (visible) flags.push("--always-visible");
	else flags.push("--headless");

	return { engine: effectiveEngine, flags, visible };
}

function runSearch(query, args, signal) {
	const { engine, flags, visible } = buildSearchFlags(args);
	const env = { ...process.env };
	if (visible) {
		env.GREEDY_SEARCH_VISIBLE = "1";
		env.GREEDY_SEARCH_ALWAYS_VISIBLE = "1";
	}
	// Progress lines go to our own stderr for visibility, never stdout.
	return runSearchCli([engine, "--inline", "--stdin", ...flags], query, {
		env,
		signal,
		onLine: log,
	});
}

// Minimal inline formatter — intentionally not importing the .ts formatter
// (src/formatters/results.ts) to keep this a dependency-free, pure-.mjs
// server. Produces a compact human-readable summary; full structured data
// is still returned as JSON alongside it.
function formatSummary(engine, data) {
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

	const synthesis = data._synthesis;
	if (synthesis?.answer) {
		lines.push(String(synthesis.answer));
		const sources = Array.isArray(data._sources) ? data._sources : [];
		if (sources.length > 0) {
			lines.push("\nSources:");
			for (const s of sources.slice(0, 8)) {
				lines.push(`- [${s.title || s.url}](${s.url})`);
			}
		}
		return lines.join("\n").trim();
	}

	// Single-engine results are flat: {query, url, answer, sources, ...}.
	if (typeof data.answer === "string") {
		lines.push(data.answer);
		const sources = Array.isArray(data.sources) ? data.sources : [];
		if (sources.length > 0) {
			lines.push("\nSources:");
			for (const s of sources.slice(0, 8)) {
				lines.push(`- [${s.title || s.url}](${s.url})`);
			}
		}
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
		const sources = Array.isArray(eng.sources) ? eng.sources : [];
		if (sources.length > 0) {
			lines.push("\nSources:");
			for (const s of sources.slice(0, 5)) {
				lines.push(`- [${s.title || s.url}](${s.url})`);
			}
		}
	}
	return lines.join("\n").trim() || "No results returned.";
}

async function callGreedySearch(args, signal) {
	if (!args || typeof args.query !== "string" || !args.query.trim()) {
		throw new Error("query is required");
	}
	const data = await runSearch(args.query, args, signal);
	const summary = formatSummary(args.engine ?? "all", data);
	return {
		content: [
			{ type: "text", text: summary || "No results returned." },
			{ type: "text", text: JSON.stringify(data) },
		],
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
	process.on("uncaughtException", (e) => {
		log("Uncaught exception:", e?.stack || String(e));
	});
	log(`GreedySearch MCP server ready (${SEARCH_BIN})`);
}

main();
