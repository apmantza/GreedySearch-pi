export declare const SEARCH_BIN: string;
export declare function runSearchCli(
	args: readonly string[],
	query: string,
	options?: {
		readonly cwd?: string;
		readonly env?: Record<string, string | undefined>;
		readonly signal?: AbortSignal;
		readonly onLine?: (line: string) => void;
	},
): Promise<Record<string, unknown>>;
