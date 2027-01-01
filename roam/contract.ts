// What the Greedy Search settings are and who may change them.

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	method,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { AgentTools, MANAGE } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { greedySearchPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const TOOLS = ["search"] as const;
export type Tool = (typeof TOOLS)[number];

export const SWITCHES = [...TOOLS, MANAGE] as const;
export const Switch = oneOf(...SWITCHES);
export type Switch = (typeof SWITCHES)[number];
export const Disabled = arr(Switch);

/** What a person or an agent may set besides the switches. */
export const Options = obj({
	/** Default results language (a tag such as en, de, fr); empty is the machine's own (/set-greedy-locale). */
	locale: str({ max: 16 }),
	/** Run Chrome visibly by default (headless is default). */
	visible: bool(),
});
export type Options = Static<typeof Options>;

export const DEFAULT_OPTIONS: Options = { locale: "", visible: false };

export const OPTION_CHANGES = {
	locale: opt(str({ max: 16 })),
	visible: opt(bool()),
};

export const SearchKind = greedySearchPlugin.thing("tools", {
	implements: AgentTools,
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: { disabled: Disabled, options: Options },
	methods: {
		switchTool: method(obj({ tool: Switch, on: bool() }), Disabled),
		configure: method(obj(OPTION_CHANGES), Options),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["disabled", "options"], atLeast: viewer },
		use: { label: messages.message("tickUse"), for: "agents", gives: ["read"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "switchTool", "configure"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: obj({ disabled: Disabled, ...OPTION_CHANGES }),
	seed: { name: "Greedy Search", input: { disabled: [] } },
});

export type SearchId = IdOf<typeof SearchKind>;
export const SearchId = str<SearchId>();

/** `names`, each once, in the kind's order. */
export function inOrder<T extends string>(names: readonly T[], order: readonly T[]): T[] {
	return order.filter((name) => names.includes(name));
}

/** `disabled` with `tool` switched `on` or off. */
export function switched(disabled: readonly Switch[], tool: Switch, on: boolean): Switch[] {
	return inOrder(on ? disabled.filter((name) => name !== tool) : [...disabled, tool], SWITCHES);
}

/** `options` with the changes that were given. */
export function changed(options: Options, changes: { [K in keyof Options]?: Options[K] | undefined }): Options {
	return {
		locale: changes.locale ?? options.locale,
		visible: changes.visible ?? options.visible,
	};
}
