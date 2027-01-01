// One search at a time on this machine, whoever asks. A waiting search is connected to the turn's port, so its
// connection shows that it waits, and that it stops when cancelled.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { after, before, describe, test } from "node:test";
import { takeTurn, TURN_PORT } from "../src/search/turn.mjs";
import { ROOT } from "./helpers.mjs";

const within = (promise, ms = 10_000) =>
	Promise.race([
		promise.then(() => true),
		new Promise((done) => setTimeout(done, ms, false).unref()),
	]);

test("turn: another program on the port does not block searches", async () => {
	const stranger = createServer((socket) => socket.end("HTTP/1.1 400"));
	await once(stranger.listen(0, "127.0.0.1"), "listening");
	const said = [];
	const turn = await takeTurn({
		port: stranger.address().port,
		log: (line) => said.push(line),
	});
	stranger.close();
	assert.equal(turn, null);
	assert.match(said.at(-1), /used by another program/);
});

// Recurrence: searches from Pi, the CLI and MCP ran beside Pi Roam's in the one Chrome, and a search that an MCP
// client cancelled ran on.
describe("searches from the CLI and MCP", () => {
	const waiting = new Set();
	const turn = createServer((socket) => {
		waiting.add(socket);
		socket.on("error", () => {});
		socket.write("greedysearch-turn");
	});
	let busy = false;

	before(async () => {
		turn.listen({ port: TURN_PORT, host: "127.0.0.1", exclusive: true });
		await once(turn, "listening").catch(() => {
			busy = true;
		});
	});
	after(() => {
		turn.close();
		// A search that ran on would keep its connection, and this file from ending.
		for (const socket of waiting) socket.destroy();
	});

	const message = (fields) => `${JSON.stringify({ jsonrpc: "2.0", ...fields })}\n`;
	const toolCall = message({
		id: 7,
		method: "tools/call",
		params: { name: "greedysearch", arguments: { query: "x", engine: "google" } },
	});
	for (const [name, { args, input, cancel }] of Object.entries({
		CLI: {
			args: ["bin/search.mjs", "google", "--inline", "--stdin"],
			input: "x",
			cancel: (proc) => proc.kill(),
		},
		MCP: {
			args: ["bin/mcp.mjs"],
			input: toolCall,
			cancel: (proc) =>
				proc.stdin.write(
					message({ method: "notifications/cancelled", params: { requestId: 7 } }),
				),
		},
		// Recurrence: a server ended by a signal left its search running.
		"a killed MCP server": {
			args: ["bin/mcp.mjs"],
			input: toolCall,
			cancel: (proc) => proc.kill(),
		},
	})) {
		let proc;
		let connection;
		after(() => {
			proc?.stdin.end();
			proc?.kill();
		});

		test(`turn: a search from ${name} waits for the running one`, async (t) => {
			if (busy) return t.skip("a search is running on this machine");
			const connected = once(turn, "connection").then(([socket]) => {
				connection = socket;
			});
			proc = spawn(process.execPath, args, {
				cwd: ROOT,
				stdio: ["pipe", "ignore", "ignore"],
			});
			proc.stdin.write(input);
			assert.ok(await within(connected));
		});
		test(`turn: a cancelled search from ${name} stops`, async (t) => {
			if (busy) return t.skip("a search is running on this machine");
			assert.ok(connection, "the search never waited");
			// Not once(): a killed process may reset the connection, and once() rejects on that.
			const gone = new Promise((done) => connection.once("close", done));
			cancel(proc);
			assert.ok(await within(gone, 3000));
		});
	}
});
