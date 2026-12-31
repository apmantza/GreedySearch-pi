/**
 * greedy_search tool handler — multi-engine AI web search
 */

import { Type } from "@sinclair/typebox";
import {
	renderToolSchema,
	TOOL_DESCRIPTION,
	TOOL_NAME,
	TOOL_PROMPT_SNIPPET,
} from "../tool-contract.mjs";

type ExtensionAPI = {
	registerTool(tool: Record<string, unknown>): void;
};
import { formatResults } from "../formatters/results.js";
import {
	ALL_ENGINES,
	cdpAvailable,
	cdpMissingResult,
	errorResult,
	makeProgressTracker,
	runSearch,
	stripQuotes,
	type ProgressUpdate,
	type ToolResult,
} from "./shared.js";

type GreedySearchParams = {
	query: string;
	engine?: string;
	synthesize?: boolean;
	depth?: "research" | string;
	breadth?: number;
	iterations?: number;
	maxSources?: number;
	locale?: string;
	fullAnswer?: boolean;
	visible?: boolean;
};

type ToolTheme = {
	fg(style: string, text: string): string;
	bold(text: string): string;
};

type RenderState = {
	expanded: boolean;
	isPartial?: boolean;
};

class Text {
	constructor(
		private text: string,
		private paddingX = 0,
		private paddingY = 0,
	) {}

	render(width: number): string[] {
		const horizontal = " ".repeat(this.paddingX);
		const blank = "";
		const contentWidth = Math.max(1, width - this.paddingX * 2);
		const lines = this.text.split("\n").flatMap((line) => {
			if (line.length <= contentWidth) return [`${horizontal}${line}`];
			const wrapped: string[] = [];
			for (let i = 0; i < line.length; i += contentWidth) {
				wrapped.push(`${horizontal}${line.slice(i, i + contentWidth)}`);
			}
			return wrapped;
		});
		return [
			...Array.from({ length: this.paddingY }, () => blank),
			...lines,
			...Array.from({ length: this.paddingY }, () => blank),
		];
	}

	invalidate() {}
}

export function registerGreedySearchTool(pi: ExtensionAPI, baseDir: string) {
	pi.registerTool({
		name: TOOL_NAME,
		label: "Greedy Search",
		description: TOOL_DESCRIPTION,
		promptSnippet: TOOL_PROMPT_SNIPPET,
		parameters: renderToolSchema(Type),
		execute: async (
			_toolCallId: string,
			params: GreedySearchParams,
			signal?: AbortSignal,
			onUpdate?: (update: ProgressUpdate) => void,
		) => {
			const { query, fullAnswer: fullAnswerParam } = params;
			const engine = stripQuotes(params.engine ?? "all") || "all";
			const depthRaw = stripQuotes(params.depth ?? "") as "research" | "";
			const researchMode = depthRaw === "research";
			const synthesize = engine === "all" && params.synthesize === true;
			const effectiveEngine = researchMode ? "all" : engine;
			const env = process.env as Record<string, string | undefined>;
			const visible =
				params.visible === true || env.GREEDY_SEARCH_VISIBLE === "1";
			const headless = !visible;

			if (!cdpAvailable(baseDir)) return cdpMissingResult();

			const flags: string[] = [];
			const fullAnswer = fullAnswerParam ?? effectiveEngine !== "all";
			if (fullAnswer) flags.push("--full");
			if (researchMode) {
				flags.push("--depth", "research");
				if (typeof params.breadth === "number")
					flags.push("--breadth", String(params.breadth));
				if (typeof params.iterations === "number")
					flags.push("--iterations", String(params.iterations));
				if (typeof params.maxSources === "number")
					flags.push("--max-sources", String(params.maxSources));
			} else if (synthesize) flags.push("--synthesize");
			if (typeof params.locale === "string" && params.locale)
				flags.push("--locale", params.locale);
			if (typeof params.locale === "string" && params.locale)
				flags.push("--locale", params.locale);

			const onProgress = makeProgressTracker(
				effectiveEngine === "all" ? ALL_ENGINES : [effectiveEngine],
				onUpdate,
				researchMode ? "Researching" : "Searching",
				synthesize && effectiveEngine === "all",
				query,
			);

			try {
				const data = await runSearch(
					effectiveEngine,
					query,
					flags,
					`${baseDir}/bin/search.mjs`,
					signal,
					onProgress,
					{ headless },
				);
				const text = formatResults(effectiveEngine, data);
				return {
					content: [{ type: "text", text: text || "No results returned." }],
					details: { raw: data },
				};
			} catch (e) {
				return errorResult("Search failed", e);
			}
		},

		renderCall(args: Partial<GreedySearchParams>, theme: ToolTheme) {
			const q = (args.query || "").slice(0, 60);
			const qDisplay = q.length < (args.query || "").length ? `${q}...` : q;
			const engineDisplay =
				args.engine && args.engine !== "all"
					? theme.fg("dim", ` (${args.engine})`)
					: "";
			return new Text(
				`${theme.fg("toolTitle", theme.bold("greedy_search"))} "${theme.fg("accent", qDisplay)}"${engineDisplay}`,
				0,
				0,
			);
		},

		renderResult(
			result: ToolResult,
			{ expanded, isPartial }: RenderState,
			theme: ToolTheme,
		) {
			if (isPartial) {
				const progressText = result.content.find((c) => c.type === "text")?.text;
				const display = progressText
					? progressText.replace(/\*\*/g, "")
					: "Searching...";
				return new Text(theme.fg("warning", display), 0, 0);
			}

			const textContent = result.content.find((c) => c.type === "text");
			const raw = result.details?.raw as Record<string, unknown> | undefined;

			// Collapsed: one-line summary only
			if (!expanded) {
				const needsHuman = raw?._needsHumanVerification as
					| Record<string, unknown>
					| undefined;
				if (needsHuman) {
					return new Text(
						theme.fg("warning", " → Manual verification required"),
						0,
						0,
					);
				}

				const synthesis = raw?._synthesis as Record<string, unknown> | undefined;
				const sources = raw?._sources as Array<unknown> | undefined;
				if (synthesis) {
					const sourceCount = Array.isArray(sources) ? sources.length : 0;
					const agreement = (
						synthesis.agreement as Record<string, unknown> | undefined
					)?.level as string | undefined;
					let summary = " → Synthesized";
					if (sourceCount > 0)
						summary += ` · ${sourceCount} source${sourceCount > 1 ? "s" : ""}`;
					if (agreement) summary += ` · ${agreement}`;
					return new Text(theme.fg("muted", summary), 0, 0);
				}

				// Single engine: count its sources
				const engineKeys = Object.keys(raw || {}).filter((k) => !k.startsWith("_"));
				let totalSources = 0;
				for (const key of engineKeys) {
					const eng = raw?.[key] as Record<string, unknown> | undefined;
					const s = eng?.sources as Array<unknown> | undefined;
					if (Array.isArray(s)) totalSources += s.length;
				}
				if (totalSources > 0) {
					return new Text(
						theme.fg(
							"muted",
							` → ${totalSources} source${totalSources > 1 ? "s" : ""}`,
						),
						0,
						0,
					);
				}

				// No structured data — show content text as error/fallback
				const snippet = textContent?.text;
				if (snippet) {
					return new Text(theme.fg("warning", ` → ${snippet.slice(0, 80)}`), 0, 0);
				}
				return new Text(theme.fg("muted", " → Done"), 0, 0);
			}

			// Expanded: full output
			if (!textContent || textContent.type !== "text") {
				return new Text("", 0, 0);
			}

			const lines = textContent.text
				.split("\n")
				.map((line) => theme.fg("toolOutput", line))
				.join("\n");
			return new Text(`\n${lines}`, 0, 0);
		},
	});
}
