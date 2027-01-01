// src/utils/child.mjs — child processes that end with this one.

const running = new Set();

/**
 * Ends `proc` when this process is told to stop. Node's children outlive their
 * parent on Linux and macOS, so a search stopped on its own (a research child
 * that took too long) left its extractors driving the shared Chrome. Windows
 * ends them by itself.
 */
export function endWithThisProcess(proc) {
	if (running.size === 0) process.on("SIGTERM", endAll);
	running.add(proc);
	proc.once("close", () => {
		running.delete(proc);
		if (running.size === 0) process.off("SIGTERM", endAll);
	});
	return proc;
}

function endAll() {
	for (const proc of running) proc.kill();
	process.exit(143);
}
