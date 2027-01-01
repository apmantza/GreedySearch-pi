export type SearchParams = {
	readonly query: string;
	readonly engine?: string | undefined;
	readonly synthesize?: boolean | undefined;
	readonly depth?: string | undefined;
	readonly researchScale?: string | undefined;
	readonly locale?: string | undefined;
	readonly visible?: boolean | undefined;
};
export declare const SEARCH_BIN: string;
export declare function searchCall(params: SearchParams): {
	engine: string;
	research: boolean;
	synthesize: boolean;
	args: string[];
	env: Record<string, string | undefined>;
};
/** As OUTPUT_SCHEMA in tool-contract.mjs. */
export type SearchResult = Record<string, unknown> & {
	ok: boolean;
	error?: { code: string; message: string; retryable: boolean };
};
export declare function runSearch(
	params: SearchParams,
	options?: {
		readonly cwd?: string | undefined;
		readonly signal?: AbortSignal | undefined;
		readonly onLine?: ((line: string) => void) | undefined;
	},
): Promise<SearchResult>;
