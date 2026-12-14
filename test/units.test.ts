import { describe, expect, it } from "vitest";
import { DEFAULT_TOOLS, keeps, num, readConfig } from "../src/config.ts";
import { extractMarkers, formatMarker, type MarkerPayload, newer, summaryLine } from "../src/marker.ts";
import { meterLine } from "../src/meter.ts";
import { tallyMessage, tallyToolUsage } from "../src/pricing.ts";
import { buildPrompt } from "../src/prompt.ts";
import { add, fmtCost, fmtElapsed, fmtTok, sum, type Tally, worse, zero } from "../src/tally.ts";

const tally = (over: Partial<Tally> = {}): Tally => ({ ...zero(), ...over });
const report = (over: Partial<MarkerPayload> = {}): MarkerPayload => ({
	...zero(),
	v: 1,
	id: "child-a",
	turns: 1,
	depth: 1,
	complete: false,
	tokens: 100,
	cost: 0.1,
	...over,
});

describe("tally", () => {
	it("combines cost modes, worst wins", () => {
		expect(worse("known", "known")).toBe("known");
		expect(worse("known", "estimated")).toBe("estimated");
		expect(worse("estimated", "unknown")).toBe("unknown");
	});

	it("adds every field and the cost mode", () => {
		const t = tally({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4, tokens: 10, cost: 0.5 });
		add(t, tally({ input: 1, output: 1, cacheRead: 1, cacheWrite: 1, tokens: 4, cost: 0.25, costMode: "estimated" }));
		expect(t).toEqual({
			input: 2,
			output: 3,
			cacheRead: 4,
			cacheWrite: 5,
			tokens: 14,
			cost: 0.75,
			costMode: "estimated",
		});
	});

	it("sums an empty list to zero", () => {
		expect(sum([])).toEqual(zero());
	});

	it("formats tokens, cost and time", () => {
		expect([fmtTok(999), fmtTok(1500), fmtTok(2_340_000)]).toEqual(["999", "1.5k", "2.34M"]);
		expect(fmtCost(tally({ cost: 1.234 }))).toBe("$1.23");
		expect(fmtCost(tally({ cost: 1.234, costMode: "estimated" }))).toBe("≈$1.23");
		expect(fmtCost(tally({ costMode: "unknown" }))).toBe("cost n/a");
		expect([fmtElapsed(4_400), fmtElapsed(65_000), fmtElapsed(3_600_000)]).toEqual(["4s", "1m05s", "60m00s"]);
	});
});

describe("config", () => {
	it("parses numbers strictly", () => {
		expect([num(undefined), num(""), num("  "), num("abc"), num("Infinity"), num("2.5")]).toEqual([
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			2.5,
		]);
	});

	it("reads every setting", () => {
		expect(
			readConfig({
				PI_FREEHAND_MAX_DEPTH: "2",
				PI_FREEHAND_BUDGET_USD: "5",
				PI_FREEHAND_BUDGET_TOKENS: "100000",
				PI_FREEHAND_BUDGET_HARD: "1",
				PI_FREEHAND_PRICE_AS: "anthropic/claude-opus-5-5",
				PI_FREEHAND_TOOLS: "bash, mcp__lookout__*",
			}),
		).toEqual({
			tools: ["bash", "mcp__lookout__*"],
			maxDepth: 2,
			budgetUsd: 5,
			budgetTokens: 100000,
			hard: true,
			priceAs: { provider: "anthropic", id: "claude-opus-5-5" },
		});
	});

	it("keeps the default tools when TOOLS is unset or blank, adds +names to it, and otherwise replaces it", () => {
		expect(readConfig({}).tools).toEqual(DEFAULT_TOOLS);
		expect(readConfig({ PI_FREEHAND_TOOLS: " , " }).tools).toEqual(DEFAULT_TOOLS);
		expect(readConfig({ PI_FREEHAND_TOOLS: "+recall, +web_*" }).tools).toEqual([...DEFAULT_TOOLS, "recall", "web_*"]);
		expect(readConfig({ PI_FREEHAND_TOOLS: "bash,+read" }).tools).toEqual(["bash", "read"]);
	});

	it("matches tool names against patterns, whole name only", () => {
		expect(DEFAULT_TOOLS.filter((p) => keeps([p], "bash"))).toEqual(["bash"]);
		for (const name of ["mcp__lookout__query", "codemode", "tool_search", "list_mcp_resources", "read_mcp_resource"])
			expect(keeps(DEFAULT_TOOLS, name)).toBe(true);
		for (const name of ["read", "edit", "write", "grep", "bash2", "subagent"])
			expect(keeps(DEFAULT_TOOLS, name)).toBe(false);
		expect(keeps(["*"], "anything")).toBe(true);
		expect(keeps(["a.c", "x+"], "abc")).toBe(false); // only * is special
		expect(keeps([], "bash")).toBe(false);
	});

	it("ignores a malformed PRICE_AS", () => {
		for (const v of ["noslash", "/id", "prov/"])
			expect(readConfig({ PI_FREEHAND_PRICE_AS: v }).priceAs).toBeUndefined();
	});

	it("keeps everything after the first slash in the model id", () => {
		expect(readConfig({ PI_FREEHAND_PRICE_AS: "openrouter/anthropic/claude" }).priceAs).toEqual({
			provider: "openrouter",
			id: "anthropic/claude",
		});
	});
});

describe("marker", () => {
	it("round-trips through extractMarkers", () => {
		const p = report({ complete: true });
		const out = extractMarkers(`done\n${formatMarker(p)}\n`, "self");
		expect(out).toEqual({ text: "done", reports: [p] });
	});

	it("keeps the newest report per child; complete beats partial", () => {
		const text = [
			formatMarker(report({ turns: 1, tokens: 100 })),
			"working",
			formatMarker(report({ turns: 2, tokens: 200 })),
			formatMarker(report({ turns: 2, tokens: 200, complete: true })),
			formatMarker(report({ turns: 3, tokens: 300 })), // a stray partial after the final one loses
			formatMarker(report({ id: "child-b", tokens: 50 })),
		].join("\n");
		const out = extractMarkers(text, "self");
		expect(out?.text).toBe("working");
		expect(out?.reports.map((r) => [r.id, r.tokens, r.complete])).toEqual([
			["child-a", 200, true],
			["child-b", 50, false],
		]);
	});

	it("leaves its own marker, bad JSON and non-markers alone", () => {
		expect(extractMarkers("no markers here", "self")).toBeUndefined();
		const own = formatMarker(report({ id: "self" }));
		expect(extractMarkers(own, "self")).toBeUndefined();
		expect(extractMarkers("[freehand:usage] {not json}", "self")).toBeUndefined();
		expect(extractMarkers('[freehand:usage] {"v":2,"id":"x"}', "self")).toBeUndefined();
		// Mid-line mentions are not markers.
		expect(extractMarkers(`echo ${formatMarker(report())}`, "self")).toBeUndefined();
	});

	it("orders reports", () => {
		expect(newer(report({ complete: true, turns: 1 }), report({ turns: 9 }))).toBe(true);
		expect(newer(report({ turns: 2 }), report({ turns: 1 }))).toBe(true);
		expect(newer(report({ turns: 1 }), report({ turns: 1 }))).toBe(false);
	});

	it("summarizes a report in one line", () => {
		expect(summaryLine(report({ tokens: 1500, cost: 0.123, turns: 1, complete: true }))).toBe(
			"[child run] 1.5k tokens · $0.12 · 1 turn",
		);
		expect(summaryLine(report({ turns: 4 }))).toBe("[child run (cut short)] 100 tokens · $0.10 · 4 turns");
	});
});

describe("meter", () => {
	const base = {
		turns: 3,
		context: { tokens: 12_000, contextWindow: 200_000 },
		total: tally({ input: 100, cacheRead: 300, tokens: 1500, cost: 0.42 }),
		self: tally({ cost: 0.42 }),
		childRuns: 0,
		remaining: {},
		elapsedMs: 75_000,
		depth: 0,
	};

	it("shows turn, context, tokens, cache share, cost and time", () => {
		expect(meterLine(base)).toBe("[meter] turn 3 · ctx 12.0k/200.0k · tokens 1.5k (75% cached) · $0.42 · 1m15s");
	});

	it("adds children, budgets and depth when present", () => {
		const line = meterLine({
			...base,
			context: undefined,
			self: tally({ cost: 0.3 }),
			childRuns: 2,
			budgetUsd: 1,
			budgetTokens: 1000,
			remaining: { usd: 0.58, tokens: -5 },
			depth: 1,
		});
		expect(line).toBe(
			"[meter] turn 3 · ctx ? · tokens 1.5k (75% cached) · $0.42 (self $0.30, 2 child runs) · budget $0.58 left · budget 0 tok left · 1m15s · depth 1",
		);
	});

	it("says the dollar budget is unknown when cost is", () => {
		expect(meterLine({ ...base, budgetUsd: 1, remaining: {} })).toContain("budget $? left");
	});
});

describe("pricing", () => {
	const usage = (cost: number) => ({
		input: 1_000_000,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 1_000_000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
	});
	const priced = { provider: "p", id: "priced", cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } };
	const free = { provider: "bridge", id: "free", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	// biome-ignore lint/suspicious/noExplicitAny: minimal model objects
	const find = (p: string, id: string): any => [priced, free].find((m) => m.provider === p && m.id === id);

	it("trusts a provider-reported cost", () => {
		expect(tallyMessage({ usage: usage(2), provider: "x", model: "y" }, find)).toMatchObject({
			cost: 2,
			costMode: "known",
		});
	});

	it("prices from the catalog when the provider left cost empty", () => {
		expect(tallyMessage({ usage: usage(0), provider: "p", model: "priced" }, find)).toMatchObject({
			cost: 3,
			costMode: "known",
		});
	});

	it("estimates zero-rate models from PRICE_AS, else reports unknown", () => {
		const msg = { usage: usage(0), provider: "bridge", model: "free" };
		expect(tallyMessage(msg, find, { provider: "p", id: "priced" })).toMatchObject({ cost: 3, costMode: "estimated" });
		expect(tallyMessage(msg, find)).toMatchObject({ cost: 0, costMode: "unknown" });
	});

	it("does not write the estimate into the message (calculateCost mutates its argument)", () => {
		const msg = { usage: usage(0), provider: "bridge", model: "free" };
		tallyMessage(msg, find, { provider: "p", id: "priced" });
		expect(msg.usage.cost.total).toBe(0);
	});
});

describe("prompt", () => {
	it("is a short preamble that names the tools and leaves context files, skills and cwd to pi", () => {
		const p = buildPrompt({ budget: true, tools: ["bash"] });
		expect(p).toContain("Tool: bash.");
		expect(p).toContain("the budget left");
		expect(p).not.toContain("editable context");
		expect(p).not.toContain("Working directory");
		expect(p.split(/\s+/).length).toBeLessThan(150);
	});

	it("lists several tools, and omits the line and the budget when there are none", () => {
		expect(buildPrompt({ budget: false, tools: ["bash", "codemode"] })).toContain("Tools: bash, codemode.");
		const p = buildPrompt({ budget: false, tools: [] });
		expect(p).not.toContain("budget");
		expect(p).not.toContain("Tool");
	});
});

describe("tool usage", () => {
	const u = (tokens: number, cost?: number) =>
		({ input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, cost: { total: cost } }) as never;

	it("keeps a reported cost, and marks tokens with no dollars unknown", () => {
		expect(tallyToolUsage(u(300, 0.45))).toMatchObject({ tokens: 300, cost: 0.45, costMode: "known" });
		expect(tallyToolUsage(u(300, 0))).toMatchObject({ tokens: 300, cost: 0, costMode: "unknown" });
		expect(tallyToolUsage(u(300))).toMatchObject({ costMode: "unknown" });
		expect(tallyToolUsage(u(0, 0))).toMatchObject({ tokens: 0, costMode: "known" });
	});
});
