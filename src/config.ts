/** Settings read from the environment. Pure: takes the environment as an argument. */

export interface Config {
	/** Refuse every tool call when this process is deeper than this. */
	maxDepth?: number;
	budgetUsd?: number;
	budgetTokens?: number;
	/** Refuse tool calls once a budget is spent; otherwise the meter only reports. */
	hard: boolean;
	/** Catalog model whose rates price token-only (zero-rate) usage, as an estimate. */
	priceAs?: { provider: string; id: string };
}

/** A finite number, or undefined for unset, blank or unparseable values. */
export function num(v: string | undefined): number | undefined {
	if (v === undefined || v.trim() === "") return undefined;
	const n = Number(v);
	return Number.isFinite(n) ? n : undefined;
}

export function readConfig(env: Record<string, string | undefined>): Config {
	const cfg: Config = {
		maxDepth: num(env.PI_FREEHAND_MAX_DEPTH),
		budgetUsd: num(env.PI_FREEHAND_BUDGET_USD),
		budgetTokens: num(env.PI_FREEHAND_BUDGET_TOKENS),
		hard: env.PI_FREEHAND_BUDGET_HARD === "1",
	};
	const pa = env.PI_FREEHAND_PRICE_AS;
	const i = pa?.indexOf("/") ?? -1;
	if (pa && i > 0 && i < pa.length - 1) cfg.priceAs = { provider: pa.slice(0, i), id: pa.slice(i + 1) };
	return cfg;
}
