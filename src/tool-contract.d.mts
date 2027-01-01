export type ToolParam = {
	readonly kind: "boolean" | "number" | "string" | "enum";
	readonly required?: boolean;
	readonly enum?: readonly string[];
	readonly desc: string;
};
export declare const TOOL_NAME: string;
export declare const TOOL_DESCRIPTION: string;
export declare const TOOL_PROMPT_SNIPPET: string;
export declare const TOOL_PARAMS: Readonly<Record<string, ToolParam>>;
export declare const OUTPUT_SCHEMA: {
	readonly type: "object";
	readonly properties: Readonly<Record<string, object>>;
	readonly required: string[];
	readonly additionalProperties: boolean;
};
export declare function renderToolSchema(Type: unknown): Record<string, unknown>;
export declare function renderMcpSchema(): {
	type: "object";
	properties: Record<string, Record<string, unknown>>;
	required: string[];
};
