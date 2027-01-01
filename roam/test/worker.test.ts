// The Greedy Search tool in a real session: managed settings tools work; search tool is offered.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { renderMcpSchema } from "@apmantza/greedysearch-pi/tool-contract";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { type SearchId, SearchKind } from "../contract.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

let t: TestServer;
let h: TestHarness;
let tools: SearchId;

before(async () => {
	t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
	const machine = await t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		return ids.thing(await until(one.thing, (id) => id !== "", within("this device", ctx)), ThisDevice);
	}, context);
	h = await testHarness(
		t,
		{ plugins: [root, builtInPlugin("environments")], location: { machine, folder: ids.folder("/tmp") } },
		context,
	);
	tools = await make();
});

after(async () => {
	await h?.close(context);
	await t?.close(context);
});

async function make(): Promise<SearchId> {
	const { person } = await owner(t, context);
	const { thing } = await t.host.root(
		async (ctx) =>
			makeThing(
				await ctx.get(Things, {}),
				SearchKind,
				{ workspace: h.workspace, name: "Greedy Search", input: { disabled: [] }, by: { kind: "person", person } },
				ctx,
			),
		context,
	);
	await h.held(thing, (held) => held.granted.has("use"), within("greedy search tools", context));
	return thing as SearchId;
}

async function script(code: string): Promise<{ readonly text: string; readonly isError: boolean }> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("ok")]),
	]);
	assert.equal((await h.ask("go", context)).status, "done");
	return h.results().filter(({ tool }) => tool === "codemode").at(-1)!;
}

async function value<T>(code: string): Promise<T> {
	const { text, isError } = await script(code);
	assert.equal(isError, false, text);
	return JSON.parse(text.slice(text.indexOf("Output:\n") + "Output:\n".length)) as T;
}

describe("the greedy search tool in a session", () => {
	it("offers the search tool and managed config tools", async () => {
		const { durable } = await h.harness(context);
		const { callable } = await (await durable.root(context)).agent(context);
		const names = callable.map(({ name }) => name);
		// Recurrence: the plugin had its own copy of the parameters, free to drift from Pi's and MCP's.
		const { properties, required } = callable.find(({ name }) => name === "greedysearch__tools__search")!.parameters as any;
		const shared = renderMcpSchema();
		const shape = (all: any) => Object.entries<any>(all).map(([name, { description }]) => [name, description]);
		assert.deepEqual(shape(properties), shape(shared.properties));
		assert.deepEqual(required, shared.required);
		assert.ok(names.includes("greedysearch__tools__search"));
		assert.ok(names.includes("greedysearch__tools__config"));
	});

	it("reads and changes config through code mode", async () => {
		const got = await value<{ disabled: string[]; options: { locale: string; visible: boolean } }>(
			`return await tools.greedysearch__tools__config({ thing: ${JSON.stringify(tools)} });`,
		);
		assert.deepEqual(got.disabled, []);
		assert.equal(got.options.locale, "");
		assert.equal(got.options.visible, false);
	});
});
