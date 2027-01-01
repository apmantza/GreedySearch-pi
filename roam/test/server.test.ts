// The Greedy Search tool's settings on the server.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, withTicks } from "@earendil-works/pi-roam/v1";
import { ids, type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_OPTIONS, SearchKind } from "../contract.ts";
import server from "../server.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

let n: KindServer<typeof SearchKind>;
let place: Awaited<ReturnType<typeof n.workspace>>;

beforeEach(async () => {
	n = await kindServer({ name: "greedysearch", root, server }, SearchKind, context);
	place = await n.workspace(ids.session("s1"));
});

afterEach(async () => {
	await n.close();
});

describe("the greedy search tool on the server", () => {
	it("keeps what a make gives and changes settings", async () => {
		const tools = await n.thingIn(place, "Search", { disabled: ["search"], visible: true, locale: "de" });
		const kim = await n.person("Kim");
		await n.holding(kim, place, tools, async (ref, ctx) => {
			const edit = withTicks(ref, "edit")!;
			assert.deepEqual(edit.disabled.value, ["search"]);
			assert.deepEqual(edit.options.value, { locale: "de", visible: true });
			await Promise.all([
				edit.switchTool({ tool: "search", on: true }, ctx),
				edit.configure({ locale: "fr" }, ctx),
			]);
		});
		await n.holding(kim, place, tools, async (ref) => {
			const read = withTicks(ref, "read")!;
			assert.deepEqual(read.disabled.value, []);
			assert.deepEqual(read.options.value, { ...DEFAULT_OPTIONS, locale: "fr", visible: true });
		});
	});

	it("lets a viewer read and not edit", async () => {
		const tools = await n.thingIn(place, "Search", { disabled: [] });
		const leo = await n.person("Leo");
		await n.role(n.pi, n.pi, { kind: "person", person: leo.person }, "viewer");
		await n.holding(leo, place, tools, async (ref) => {
			assert.deepEqual(withTicks(ref, "read")?.disabled.value, []);
			assert.deepEqual(withTicks(ref, "read")?.options.value, DEFAULT_OPTIONS);
			assert.equal(withTicks(ref, "edit"), undefined);
			assert.equal(withTicks(ref, "use"), undefined);
		});
	});
});
