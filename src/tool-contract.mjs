// src/tool-contract.mjs — single source of truth for the greedysearch tool
// contract, shared by all three surfaces:
//
//   * pi tool (src/tools/greedy-search-handler.ts) — renders TypeBox schemas
//   * MCP (bin/mcp.mjs)                            — renders JSON Schema
//   * CLI (bin/search.mjs)                         — renders --help text
//
// One change lands here; all three surfaces follow. Descriptions are
// deliberately terse — they sit in every agent context window.

import { ENGINES } from "./search/constants.mjs";

export const TOOL_NAME = "greedysearch";

export const TOOL_DESCRIPTION =
	'Searches the live web via Perplexity, Google AI, ChatGPT, and Gemini (no API keys), with opt-in Semantic Scholar. engine="all" fans out to the configured engines and fetches top sources; synthesize adds a synthesis pass; depth="research" runs an iterative, cited research bundle. Reports streaming progress as each engine completes.';

export const TOOL_PROMPT_SNIPPET =
	"Multi-engine AI web search with streaming progress";

// Canonical engine names, in fan-out order. Derived from the runtime
// registry (aliases map to the same extractor script) so the text can never
// list an engine the CLI cannot run.
const CANONICAL_ORDER = [
	"perplexity",
	"google",
	"chatgpt",
	"gemini",
	"semantic-scholar",
];
export const CANONICAL_ENGINES = CANONICAL_ORDER.filter(
	(e) => ENGINES[e] !== undefined,
);

export const CLI_ENGINE_ALIASES = {
	perplexity: "p",
	google: "g",
	chatgpt: "gpt",
	gemini: "gem",
	"semantic-scholar": "s2",
};

// Tool/MCP-facing engine enum: all + canonical engines.
export const ENGINE_ENUM = ["all", ...CANONICAL_ENGINES];

// Terse param list for engine descriptions (context economy).
export const ENGINES_TEXT_SHORT = CANONICAL_ENGINES.join(", ");

// CLI-facing engine line: "all, perplexity (p), google (g), ..."
export const ENGINES_TEXT_CLI = [
	"all",
	...CANONICAL_ENGINES.map((e) =>
		CLI_ENGINE_ALIASES[e] ? `${e} (${CLI_ENGINE_ALIASES[e]})` : e,
	),
].join(", ");

// The shared parameter contract. Every surface renders from this table;
// nothing outside this file spells out a parameter name, description, or
// default. Field semantics:
//   kind        — "boolean" | "number" | "string" | "enum"
//   flag        — CLI flag passed to search.mjs (null = positional/none)
//   required    — contract-level required (only query)
//   enum        — allowed values for kind "enum"
//   range       — numeric [min, max]
//   desc        — terse, single sentence
//   toolDefault — value surfaced as the tool/MCP default (undefined = none)
//   cliEnv      — env var that also feeds this knob (CLI layer)
export const TOOL_PARAMS = {
	query: {
		kind: "string",
		flag: null,
		required: true,
		desc: "The search query",
	},
	engine: {
		kind: "enum",
		flag: null,
		enum: ENGINE_ENUM,
		desc: `Engine: all (default) or ${ENGINES_TEXT_SHORT}. all fans out to the configured engines and fetches sources. Fan-out/aliases: ~/.pi/greedyconfig.`,
		toolDefault: "all",
	},
	synthesize: {
		kind: "boolean",
		flag: "--synthesize",
		desc: "With engine=all: synthesize the multi-engine results and fetched sources.",
		toolDefault: false,
	},
	depth: {
		kind: "enum",
		flag: "--depth",
		enum: ["research"],
		desc: 'depth="research" runs the iterative research workflow (planned queries, fetched sources, cited bundle).',
		cliDesc: "Research mode (legacy aliases: fast|standard|deep)",
	},
	researchScale: {
		kind: "enum",
		flag: "--research-scale",
		enum: ["quick", "standard", "deep"],
		desc: 'depth="research" only: effort preset — quick (1 direction, 1 round), standard (3x2), deep (5x3). Omit to auto-classify.',
	},
	locale: {
		kind: "string",
		flag: "--locale",
		cliEnv: "GREEDY_SEARCH_LOCALE",
		desc: "Results language (e.g. en, de, fr).",
	},
	visible: {
		kind: "boolean",
		flag: "--visible",
		cliEnv: "GREEDY_SEARCH_VISIBLE",
		desc: "Use visible Chrome for this run (headless default); helps when a login/captcha needs solving.",
	},
};

// Effort presets for the single researchScale knob. Each expands onto the
// CLI's legacy per-axis knobs (--breadth/--iterations/--max-sources), which
// stay CLI-only so scripts keep working. Omitting researchScale leaves all
// three unset so the scale-aware classifier picks the effort.
export const RESEARCH_SCALE_PRESETS = {
	quick: { breadth: 1, iterations: 1, maxSources: 3 },
	standard: { breadth: 3, iterations: 2, maxSources: 8 },
	deep: { breadth: 5, iterations: 3, maxSources: 12 },
};

// CLI-only knobs — documented in --help, never exposed as tool/MCP params.
// "flag" carries the full help label, including value placeholders.
export const CLI_ONLY_PARAMS = {
	synthesizer: { flag: "--synthesizer <engine>", desc: "Synthesis engine (default from ~/.pi/greedyconfig)" },
	fast: { flag: "--fast", desc: "Legacy quick mode: no source fetching or synthesis" },
	"always-visible": { flag: "--always-visible", desc: "Alias for --visible" },
	"deep-research": { flag: "--deep-research", desc: "Deprecated alias for --research" },
	research: { flag: "--research", desc: "Iterative research mode (alias: --depth research)" },
	"research-out-dir": { flag: "--research-out-dir <dir>", desc: "Write research bundle to a specific directory" },
	"no-research-bundle": { flag: "--no-research-bundle", desc: "Disable the default .pi/greedysearch-research bundle" },
	"fetch-top-source": { flag: "--fetch-top-source", desc: "Fetch content from the top source" },
	inline: { flag: "--inline", desc: "Output JSON to stdout (for piping)" },
	stdin: { flag: "--stdin", desc: "Read query from stdin (avoids command-line leakage)" },
	full: { flag: "--full", desc: "Return the full answer instead of a ~300-char preview" },
	breadth: { flag: "--breadth <value>", desc: "Research directions per round (1-5); overrides --research-scale" },
	iterations: { flag: "--iterations <value>", desc: "Research rounds (1-3); overrides --research-scale" },
	"max-sources": { flag: "--max-sources <value>", desc: "Fetched-source cap (3-12); overrides --research-scale" },
};

// ── Renderers ───────────────────────────────────────────────────────────────
// Each surface renders its own dialect from the one table.

/** pi tool (TypeBox). Pass the host's Type module. */
export function renderToolSchema(Type) {
	const props = {};
	for (const [name, p] of Object.entries(TOOL_PARAMS)) {
		const base = { description: p.desc };
		if (p.toolDefault !== undefined) base.default = p.toolDefault;
		let schema;
		if (p.kind === "boolean") schema = Type.Boolean(base);
		else if (p.kind === "number") schema = Type.Number(base);
		else if (p.kind === "enum")
			schema = Type.String({ ...base, ...(p.enum ? { enum: p.enum } : {}) });
		else schema = Type.String(base);
		props[name] = p.required ? schema : Type.Optional(schema);
	}
	return Type.Object(props);
}

/** MCP (plain JSON Schema object). */
export function renderMcpSchema() {
	const props = {};
	for (const [name, p] of Object.entries(TOOL_PARAMS)) {
		const spec = { type: p.kind === "enum" ? "string" : p.kind, description: p.desc };
		if (p.enum) spec.enum = p.enum;
		if (p.toolDefault !== undefined) spec.default = p.toolDefault;
		props[name] = spec;
	}
	return { type: "object", properties: props, required: ["query"] };
}

/** CLI --help block for flags/environment. */
export function renderCliHelp() {
	const lines = [];
	lines.push("Flags:");
	for (const p of Object.values(TOOL_PARAMS)) {
		if (!p.flag) continue;
		const label = p.kind === "boolean" ? p.flag : `${p.flag} <value>`;
		lines.push(`  ${label.padEnd(24)} ${p.cliDesc ?? p.desc}`);
	}
	for (const p of Object.values(CLI_ONLY_PARAMS)) {
		lines.push(`  ${p.flag.padEnd(24)} ${p.desc}`);
	}
	lines.push("");
	lines.push("Environment:");
	lines.push(`  ${"GREEDY_SEARCH_VISIBLE".padEnd(30)} Set to 1 to show Chrome window`);
	lines.push(`  ${"GREEDY_SEARCH_ALWAYS_VISIBLE".padEnd(30)} Set to 1 to force visible mode for all runs`);
	if (TOOL_PARAMS.locale.cliEnv)
		lines.push(`  ${TOOL_PARAMS.locale.cliEnv.padEnd(30)} Default locale (default: en)`);
	return lines.join("\n");
}
