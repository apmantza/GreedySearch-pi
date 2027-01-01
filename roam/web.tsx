// The Greedy Search tool on the page: settings and transcript cards.

import { Stack } from "@earendil-works/elanor-react";
import { agentTool, defineFacet, type ThingId, Translations } from "@earendil-works/pi-roam/v1";
import { MANAGE } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckRow,
	ErrorLine,
	InputRow,
	type MakeProps,
	RowHeading,
	RowList,
	RowNote,
	SearchIcon,
	SwitchRow,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMakeState,
	useMessages,
	useOverriddenStart,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { ManageRow } from "@earendil-works/pi-roam/v1/web/harness";
import { type CardCall, type ToolCard, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { changed, DEFAULT_OPTIONS, type Options, type Switch, switched, TOOLS, type Tool, SearchKind } from "./contract.ts";
import { messages } from "./messages.ts";

const READ = ["disabled", "options"] as const;
type Fields = { readonly disabled: Switch[]; readonly options: Options };
type Input = Options & { readonly disabled: Switch[] };
const FIRST: Fields = { disabled: [], options: DEFAULT_OPTIONS };

function Rows({
	fields: { disabled, options },
	onSwitch,
	onOptions,
	row: Row,
}: {
	readonly fields: Fields;
	readonly onSwitch: ((tool: Switch, on: boolean) => void) | undefined;
	readonly onOptions: ((changes: Partial<Options>) => void) | undefined;
	readonly row: typeof SwitchRow | typeof CheckRow;
}) {
	const { t } = useMessages(messages);
	return (
		<>
			<RowNote>{t("toolsNote")}</RowNote>
			<RowList>
				{TOOLS.map((tool) => (
					<Row
						checked={!disabled.includes(tool)}
						description={t(`${tool}Line`)}
						key={tool}
						label={t(tool)}
						onChange={onSwitch && ((on: boolean) => onSwitch(tool, on))}
					/>
				))}
				<ManageRow off={disabled} onSwitch={onSwitch && ((on) => onSwitch(MANAGE, on))} row={Row} />
			</RowList>
			<RowHeading>{t("optionsHeading")}</RowHeading>
			<RowList>
				<InputRow
					label={t("localeLabel")}
					onChange={onOptions ? (locale: string) => onOptions({ locale }) : () => undefined}
					placeholder={t("localePlaceholder")}
					value={options.locale}
				/>
				<Row
					checked={options.visible}
					description={t("visibleLine")}
					label={t("visible")}
					onChange={onOptions && ((on: boolean) => onOptions({ visible: on }))}
				/>
			</RowList>
		</>
	);
}

function Make({ overrides, ...props }: MakeProps<Input>) {
	return overrides === undefined ? <MakeForm {...props} start={FIRST} /> : <MakeOver {...props} thing={overrides} />;
}

function MakeOver({ thing, ...props }: MakeProps<Input> & { readonly thing: ThingId }) {
	const { start } = useOverriddenStart(
		SearchKind,
		props.workspace,
		thing,
		READ,
		({ disabled, options }): Fields => ({ disabled: [...disabled], options }),
		FIRST,
	);
	return start === undefined ? null : <MakeForm {...props} start={start} />;
}

function MakeForm({ blocked, onState, start }: MakeProps<Input> & { readonly start: Fields }) {
	const [fields, setFields] = useState(start);
	useMakeState(onState, () => ({ kind: "ready", input: { disabled: fields.disabled, ...fields.options } }), [fields]);
	return (
		<Stack gap="xxSmall">
			<Rows
				fields={fields}
				onOptions={blocked ? undefined : (next) => setFields((now) => ({ ...now, options: changed(now.options, next) }))}
				onSwitch={blocked ? undefined : (tool, on) => setFields((now) => ({ ...now, disabled: switched(now.disabled, tool, on) }))}
				row={CheckRow}
			/>
		</Stack>
	);
}

type SettingsProps = ThingSettingsProps<typeof SearchKind>;

function SettingsBody({ held, readOnly }: SettingsProps) {
	const disabled = useWatch(held.can.read?.disabled);
	const options = useWatch(held.can.read?.options);
	const switching = useAction(held);
	const configuring = useAction(held);
	const edit = readOnly ? undefined : held.can.edit;
	if (disabled === undefined || options === undefined) return null;
	return (
		<Stack data-greedysearch-settings gap="xxSmall">
			<Rows
				fields={{ disabled: [...disabled], options }}
				onOptions={edit === undefined || configuring.pending ? undefined : (next) => void configuring.run((ctx) => edit.configure(next, ctx))}
				onSwitch={edit === undefined || switching.pending ? undefined : (tool, on) => void switching.run((ctx) => edit.switchTool({ tool, on }, ctx))}
				row={SwitchRow}
			/>
			<ErrorLine text={switching.error ?? configuring.error} />
		</Stack>
	);
}

function Settings(props: SettingsProps) {
	return <SettingsBody {...props} key={props.thing} />;
}

function aboutOf({ subject, args }: CardCall): string {
	if (typeof subject?.about === "string") return subject.about;
	if (args.kind !== "object") return "";
	for (const name of ["query", "question", "url", "urls", "id"] as const) {
		const value = args.value[name];
		const first = Array.isArray(value) ? value[0] : value;
		if (typeof first === "string") return first.slice(0, 300);
	}
	return "";
}

function cardOf(_tool: Tool): ToolCard {
	return {
		describe: (call) => {
			const object = aboutOf(call);
			const count = call.subject?.count;
			const args = call.args.kind === "object" ? (call.args.value as Record<string, unknown>) : {};
			const research = args.depth === "research";
			return {
				kind: "search",
				verb: messages.message(research ? "cardResearched" : "cardSearched", object),
				object,
				...(typeof count === "number" ? { extra: messages.message("countSources", count) } : {}),
			};
		},
		running: (call) => {
			const object = aboutOf(call);
			const args = call.args.kind === "object" ? (call.args.value as Record<string, unknown>) : {};
			const research = args.depth === "research";
			return { kind: "search", verb: messages.message(research ? "cardResearching" : "cardSearching", object), object };
		},
		summary: (number, place) => ({ message: messages.message("sumSearch", number, place), count: number }),
	};
}

export default defineFacet((_host, self) => {
	thingPage(self, SearchKind, {
		title: messages.message("kindTitle"),
		icon: SearchIcon,
		views: [],
		configuration: true,
		hiddenLine: messages.message("toolsHidden"),
		settings: { component: Settings },
		make: { component: Make },
	});
	for (const tool of TOOLS) toolCard(self, agentTool(SearchKind.name, tool), cardOf(tool));
	self.contribute(Translations, messages.translations);
});
