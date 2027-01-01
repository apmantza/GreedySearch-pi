// A session with the Greedy Search tool granted, and a scripted model that runs code mode in it.

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type ThingId, until } from "@earendil-works/pi-roam/v1";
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
import { SearchKind } from "../contract.ts";

export const root = fileURLToPath(new URL("../../", import.meta.url));

export const server = (): Promise<TestServer> => testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);

/** A session and the Greedy Search settings in it. */
export async function session(t: TestServer): Promise<{ h: TestHarness; settings: ThingId }> {
	const machine = await t.host.root(async (ctx) => {
		const device = await ctx.get(OneThing, { kind: ThisDevice.name });
		return ids.thing(await until(device.thing, (id) => id !== "", within("this device", ctx)), ThisDevice);
	}, context);
	const h = await testHarness(
		t,
		{ plugins: [root, builtInPlugin("environments")], location: { machine, folder: ids.folder("/tmp") } },
		context,
	);
	return { h, settings: await giveSettings(t, h) };
}

/** Gives the session's workspace Greedy Search settings, in the place of `old` if it has some. */
export async function giveSettings(t: TestServer, h: TestHarness, locale = "en", old?: ThingId): Promise<ThingId> {
	const { person } = await owner(t, context);
	const { thing } = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		if (old !== undefined) await things.remove({ thing: old }, ctx);
		return makeThing(
			things,
			SearchKind,
			{ workspace: h.workspace, name: "Greedy Search", input: { disabled: [], locale }, by: { kind: "person", person } },
			ctx,
		);
	}, context);
	await h.held(thing, (held) => held.granted.has("use"), within("greedy search tools", context));
	return thing;
}

export function ask(h: TestHarness, code: string) {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("ok")]),
	]);
	return h.ask("go", context);
}

/** What the last code mode call answered. */
export const lastResult = (h: TestHarness) => h.results().filter(({ tool }) => tool === "codemode").at(-1)!;

export async function value(h: TestHarness, code: string): Promise<any> {
	assert.equal((await ask(h, code)).status, "done");
	const { text, isError } = lastResult(h);
	assert.equal(isError, false, text);
	return JSON.parse(text.slice(text.indexOf("Output:\n") + "Output:\n".length));
}
