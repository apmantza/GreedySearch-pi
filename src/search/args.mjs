// src/search/args.mjs — What the words after `search.mjs` ask for
//
// Flags are declared once, in src/tool-contract.mjs, which --help also prints.

import {
	CLI_ONLY_PARAMS,
	RESEARCH_SCALE_PRESETS,
	TOOL_PARAMS,
} from "../tool-contract.mjs";

// Accepted, but not worth a line in --help: what happens anyway, or an old name.
const UNLISTED_FLAGS = ["--headless", "--short", "--deep", "--help"];

/** Each flag, and whether the next word is its value. */
const TAKES_VALUE = new Map([
	...Object.values(TOOL_PARAMS)
		.filter(({ flag }) => flag)
		.map(({ flag, kind }) => [flag, kind !== "boolean"]),
	...Object.values(CLI_ONLY_PARAMS).map(({ flag }) => {
		const [name, value] = flag.split(" ");
		return [name, value !== undefined];
	}),
	...UNLISTED_FLAGS.map((flag) => [flag, false]),
]);

/** Parts the flags from the other words. The first use of a flag counts; unknown ones are words. */
function splitArgs(argv) {
	const flags = new Map();
	const words = [];
	for (let i = 0; i < argv.length; i++) {
		const takesValue = TAKES_VALUE.get(argv[i]);
		if (takesValue === undefined) {
			words.push(argv[i]);
			continue;
		}
		const flag = argv[i];
		const value = takesValue ? argv[++i] : true;
		if (!flags.has(flag)) flags.set(flag, value);
	}
	return { flags, words };
}

/**
 * @param {string[]} argv
 * @returns the request. `notices` are lines for the user about flags that are old or wrong.
 */
export function parseSearchArgs(argv) {
	const { flags, words } = splitArgs(argv);
	const on = (flag) => flags.has(flag);
	const notices = [];

	const engine = words[0]?.toLowerCase();
	const depth = flags.get("--depth")?.toLowerCase();
	const fast = on("--fast") || depth === "fast";
	const deep = on("--deep") || depth === "deep";
	const oldSynthesisDepth = deep || depth === "standard";
	if (on("--deep-research"))
		notices.push(
			"--deep-research is deprecated; use --research or --depth research",
		);
	if (oldSynthesisDepth)
		notices.push(
			"depth fast|standard|deep is deprecated; use default grounded search plus --synthesize when needed",
		);

	const scale = flags.get("--research-scale");
	const preset = RESEARCH_SCALE_PRESETS[String(scale ?? "").toLowerCase()];
	if (on("--research-scale") && !preset)
		notices.push(
			`Unknown --research-scale "${scale ?? ""}" (expected quick|standard|deep) — ignoring.`,
		);

	const synthesize =
		engine === "all" && !fast && (on("--synthesize") || oldSynthesisDepth);
	const research =
		on("--research") || on("--deep-research") || depth === "research";

	return {
		engine,
		query: words.slice(1).join(" "),
		/** The query comes from stdin instead, so that no process list shows it. */
		stdin: on("--stdin"),
		visible: on("--visible") || on("--always-visible"),
		locale: flags.get("--locale"),
		/** Previews are for reading at a glance: what is made of the answers needs all of them. */
		short: !on("--full") && !synthesize,
		fast,
		synthesize,
		grounded: deep,
		synthesizer: flags.get("--synthesizer"),
		topSource: on("--fetch-top-source"),
		inline: on("--inline"),
		outFile: flags.get("--out"),
		research,
		// Left unset, the research itself decides how much effort the question needs.
		breadth: flags.get("--breadth") ?? preset?.breadth,
		iterations: flags.get("--iterations") ?? preset?.iterations,
		maxSources: flags.get("--max-sources") ?? preset?.maxSources,
		researchOutDir: flags.get("--research-out-dir"),
		writeBundle: !on("--no-research-bundle"),
		notices,
	};
}
