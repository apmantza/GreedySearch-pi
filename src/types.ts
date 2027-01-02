// What the Pi tool sends back.

/** Progress update sent via onUpdate during long-running searches */
export interface ProgressUpdate {
	content: Array<{ type: "text"; text: string }>;
	details: { _progress: true };
}

/** Pi tool result format */
export interface ToolResult {
	content: Array<{ type: "text"; text: string }>;
	details: Record<string, unknown>;
}
