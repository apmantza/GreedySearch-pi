/**
 * Utility helpers for formatting
 * Consolidated from single-use functions in index.ts
 */

import { ENGINES } from "../engines.mjs";

/**
 * Format engine name for display
 */
export function formatEngineName(engine: string): string {
	return (
		ENGINES[engine]?.label ??
		engine.charAt(0).toUpperCase() + engine.slice(1)
	);
}

/**
 * Humanize source type labels
 */
export function humanizeSourceType(sourceType: string): string {
	if (!sourceType) return "";
	if (sourceType === "official-docs") return "official docs";
	return sourceType.replace(/-/g, " ");
}

/**
 * Format agreement level with proper capitalization
 */
export function formatAgreementLevel(level: string): string {
	if (!level) return "Mixed";
	return level.charAt(0).toUpperCase() + level.slice(1);
}
