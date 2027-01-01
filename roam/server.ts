// The Greedy Search tool on the server: its settings. No secrets or external keys.

import { type Ctx, defineFacet, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	changed,
	DEFAULT_OPTIONS,
	Disabled,
	inOrder,
	Options,
	type Switch,
	SWITCHES,
	switched,
	SearchKind,
} from "./contract.ts";
import { greedySearchPlugin } from "./plugin.ts";

const Settings = greedySearchPlugin.thingValue(SearchKind, "settings", {
	version: 1,
	schema: obj({ disabled: Disabled, options: Options }),
	empty: { disabled: [], options: DEFAULT_OPTIONS },
});

export default defineFacet((host) => {
	thingServer(host, SearchKind, {
		values: [Settings],
		implement: ({ thing, self }) => {
			const settings = Settings.at(self, thing);
			return {
				disabled: () => self.derive([settings.value], ([now]) => now.disabled),
				options: () => self.derive([settings.value], ([now]) => now.options),
				switchTool: async ({ tool, on }, ctx: Ctx<PiRoamPrincipal>) => {
					let disabled: Switch[] = [];
					await settings.update((current) => {
						disabled = switched(current.disabled, tool, on);
						return { ...current, disabled };
					}, ctx);
					return disabled;
				},
				configure: async (changes, ctx: Ctx<PiRoamPrincipal>) => {
					let options = DEFAULT_OPTIONS;
					await settings.update((current) => {
						options = changed(current.options, changes);
						return { ...current, options };
					}, ctx);
					return options;
				},
			};
		},
		making: async ({ thing, input: { disabled, ...changes } }, ctx) => {
			await Settings.start(
				thing,
				{ disabled: inOrder(disabled, SWITCHES), options: changed(DEFAULT_OPTIONS, changes) },
				ctx,
			);
		},
	});
});
