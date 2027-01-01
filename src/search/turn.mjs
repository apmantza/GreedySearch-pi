// src/search/turn.mjs — one search at a time on this machine
//
// Every search drives the one Chrome on GREEDY_PORT, and two at once break each
// other (lost foreground, one's visible recovery killing the other's Chrome).
// The turn is a local port that the running search listens on: the system frees
// it however that process ends, so there is no stale lock to judge, and those
// waiting are connected to it, so they notice at once.

import { connect, createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";

export const TURN_PORT = 19222;
const GREETING = "greedysearch-turn";
/** A holder busy in a synchronous call greets late; anything slower is not ours. */
const GREETING_MS = 10_000;

/** @returns {Promise<import("node:net").Server|null>} null while the port is taken */
function tryHold(port) {
	return new Promise((resolve, reject) => {
		const server = createServer((socket) => {
			socket.on("error", () => {});
			socket.unref();
			socket.write(GREETING);
		});
		server.once("error", (error) =>
			error.code === "EADDRINUSE" ? resolve(null) : reject(error),
		);
		server.listen({ port, host: "127.0.0.1", exclusive: true }, () =>
			resolve(server),
		);
	});
}

/**
 * Waits for the process on `port` to go.
 * @returns {Promise<"gone"|"stranger">} stranger: it is not a search
 */
function holderGone(port) {
	return new Promise((resolve) => {
		let greeting = "";
		const socket = connect({ port, host: "127.0.0.1" });
		const end = (how) => {
			clearTimeout(timer);
			socket.destroy();
			resolve(how);
		};
		const timer = setTimeout(() => end("stranger"), GREETING_MS);
		socket.on("data", (data) => {
			greeting += data;
			if (greeting === GREETING) clearTimeout(timer);
			else if (!GREETING.startsWith(greeting)) end("stranger");
		});
		socket.on("error", () => end("gone"));
		socket.on("close", () => end("gone"));
	});
}

/**
 * Waits until no other search runs, then holds the turn until this process
 * exits. If the port cannot serve as the turn (another program has it), the
 * search goes ahead as it would without one, and says so.
 * @returns {Promise<import("node:net").Server|null>} null when it has no turn
 */
export async function takeTurn({
	port = TURN_PORT,
	log = (line) => process.stderr.write(`${line}\n`),
} = {}) {
	let waited = false;
	const without = (why) => {
		log(
			`[greedysearch] Port ${port} ${why}; running without waiting for other searches.`,
		);
		return null;
	};
	for (;;) {
		let server;
		try {
			server = await tryHold(port);
		} catch (error) {
			return without(`is not available (${error.code})`);
		}
		if (server) {
			server.unref();
			return server;
		}
		if (!waited) log("PROGRESS:turn:wait");
		waited = true;
		if ((await holderGone(port)) === "stranger") {
			return without("is used by another program");
		}
		await pause(20);
	}
}
