import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatMarker, type MarkerPayload } from "../src/marker.ts";
import { zero } from "../src/tally.ts";
import { fakePi, resetProcess } from "./fake-pi.ts";

const child = (over: Partial<MarkerPayload> = {}): string =>
	formatMarker({
		...zero(),
		v: 1,
		id: "kid",
		provider: "test",
		model: "m1",
		turns: 1,
		depth: 1,
		complete: false,
		tokens: 1000,
		input: 600,
		output: 400,
		cost: 0.5,
		...over,
	});

let stderr: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	resetProcess();
	stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
	stderr.mockRestore();
	resetProcess();
});

describe("activation", () => {
	it("does nothing unless enabled", async () => {
		const pi = fakePi();
		await pi.start();
		expect(await pi.beforeAgentStart()).toEqual({ result: undefined, prompt: undefined });
		expect(pi.setActiveToolsCalls).toBe(0);
		expect(process.env.PI_FREEHAND).toBeUndefined();
	});

	it("turns on with --freehand and exports the mode and depth to children", async () => {
		const pi = fakePi({ flag: true });
		await pi.start();
		const { result, prompt } = await pi.beforeAgentStart();
		expect(pi.activeTools).toEqual(["bash"]);
		expect(prompt).toContain("Tool: bash.");
		// Only the preamble is set; returning `systemPrompt` would replace pi's sections and other extensions'.
		expect(result).toBeUndefined();
		expect(process.env.PI_FREEHAND).toBe("1");
		expect(process.env.PI_FREEHAND_DEPTH).toBe("1");
	});

	it("reads its depth from the parent and keeps it across /reload", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_DEPTH: "2" });
		await fakePi().start();
		expect(process.env.PI_FREEHAND_DEPTH).toBe("3");
		await fakePi().start("reload"); // factory re-runs; env already says 3, depth must stay 2
		expect(process.env.PI_FREEHAND_DEPTH).toBe("3");
	});
});

describe("tool mask", () => {
	const everything = [
		"read",
		"bash",
		"edit",
		"write",
		"recall",
		"codemode",
		"mcp__lookout__query",
		"read_mcp_resource",
	];

	it("keeps bash, MCP tools and the tools pi reaches MCP through", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi({ tools: everything });
		await pi.start();
		const { prompt } = await pi.beforeAgentStart();
		expect(pi.activeTools).toEqual(["bash", "codemode", "mcp__lookout__query", "read_mcp_resource"]);
		expect(prompt).toContain("Tools: bash, codemode, read_mcp_resource."); // MCP tools are declared, not listed
	});

	it("adds to the default with +name and replaces it with plain names", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_TOOLS: "+recall" });
		const plus = fakePi({ tools: everything });
		await plus.start();
		await plus.beforeAgentStart();
		expect(plus.activeTools).toEqual(["bash", "recall", "codemode", "mcp__lookout__query", "read_mcp_resource"]);

		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_TOOLS: "bash" });
		const strict = fakePi({ tools: everything });
		await strict.start();
		await strict.beforeAgentStart();
		expect(strict.activeTools).toEqual(["bash"]);
	});

	it("only narrows: a kept name pi has not activated stays off, and * leaves pi's selection alone", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_TOOLS: "bash,grep" });
		const pi = fakePi();
		await pi.start();
		await pi.beforeAgentStart();
		expect(pi.activeTools).toEqual(["bash"]);

		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_TOOLS: "*" });
		const all = fakePi();
		await all.start();
		const { prompt } = await all.beforeAgentStart();
		expect(all.setActiveToolsCalls).toBe(0);
		expect(prompt).toContain("Tools: read, bash, edit, write.");
	});

	it("masks a tool that became active later and refuses a call to it", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_TOOLS: "bash" });
		const pi = fakePi();
		await pi.start();
		await pi.beforeAgentStart();
		pi.activate("mcp__lookout__query"); // the server connected after the mask ran
		const refused = await pi.toolCall("c1", "mcp__lookout__query");
		expect(refused).toMatchObject({ block: true });
		expect(refused?.reason).toContain("mcp__lookout__query is outside PI_FREEHAND_TOOLS (bash)");
		expect(pi.activeTools).toEqual(["bash"]);
		expect(await pi.toolCall("c2")).toBeUndefined();
	});
});

describe("meter", () => {
	it("goes on the last tool result of the turn only", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi({ context: { tokens: 5000, contextWindow: 100_000 } });
		await pi.start();
		await pi.assistant({ toolCalls: ["a", "b"], tokens: 2000, cost: 0.25 });
		expect(await pi.toolResult("a", "out a")).toEqual(["out a"]);
		const b = await pi.toolResult("b", "out b");
		expect(b[0]).toBe("out b");
		expect(b[1]).toMatch(/^\[meter\] turn 1 · ctx 5\.0k\/100\.0k · tokens 2\.0k \(0% cached\) · \$0\.25 · \d+s$/);
	});
});

describe("child roll-up", () => {
	it("replaces markers with one summary line and records the usage once", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["c1"], cost: 0.1 });
		const out = await pi.toolResult(
			"c1",
			`child says hi\n${child({ turns: 1 })}\n${child({ turns: 2, tokens: 1500, cost: 0.75, complete: true })}\n`,
		);
		expect(out[0]).toBe("child says hi\n[child run] 1.5k tokens · $0.75 · 2 turns");
		expect(out[1]).toContain("$0.85 (self $0.10, 1 child run)");
		expect(pi.usage).toHaveLength(1);
		expect(pi.usage[0]).toMatchObject({ kind: "freehand-child", note: "depth 1", usage: { totalTokens: 1500 } });
		expect(pi.usage[0]?.usage.cost.total).toBeCloseTo(0.75);
	});

	it("records only the increase when the same child reports again", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["c1"] });
		await pi.toolResult("c1", child({ turns: 1, tokens: 1000, cost: 0.5 }));
		await pi.assistant({ toolCalls: ["c2"] });
		await pi.toolResult("c2", child({ turns: 3, tokens: 1600, cost: 0.8, complete: true }));
		await pi.assistant({ toolCalls: ["c3"] });
		await pi.toolResult("c3", child({ turns: 3, tokens: 1600, cost: 0.8, complete: true })); // re-read: ignored
		expect(pi.usage.map((u) => u.usage.totalTokens)).toEqual([1000, 600]);
		expect(pi.usage[1]?.usage.cost.total).toBeCloseTo(0.3);
	});

	it("labels a child that was cut short", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["c1"] });
		const out = await pi.toolResult("c1", `Command timed out\n${child({ turns: 4 })}`);
		expect(out[0]).toBe("Command timed out\n[child run (cut short)] 1.0k tokens · $0.50 · 4 turns");
	});
});

describe("codemode", () => {
	const nestedBash = (output: string) => ({
		type: "tool_result",
		toolName: "bash",
		toolCallId: "cm1/1",
		parentToolCallId: "cm1",
		content: [{ type: "text", text: output }],
		structuredContent: { output, truncated: false, exit_code: 0, wall_time_seconds: 0 },
	});

	it("rewrites the marker in bash's structured output, which scripts read, and counts the child once", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["cm1"], cost: 0.1 });
		const out = (await pi.fire("tool_result", nestedBash(`ok\n${child({ complete: true })}\n`))) as {
			content: { text: string }[];
			structuredContent: { output: string; exit_code: number };
		};
		expect(out.structuredContent).toMatchObject({
			output: "ok\n[child run] 1.0k tokens · $0.50 · 1 turn",
			exit_code: 0,
		});
		expect(out.content[0]?.text).toBe("ok\n[child run] 1.0k tokens · $0.50 · 1 turn");
		expect(pi.usage).toHaveLength(1); // content and structured output carry the same report

		// The script's result goes to the model: the meter there includes the child.
		const meter = await pi.toolResult("cm1", "Script completed");
		expect(meter[1]).toContain("$0.60 (self $0.10, 1 child run)");
	});

	it("counts usage a tool reports itself, such as codemode's models.* calls, in the meter and budget", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_BUDGET_USD: "0.5", PI_FREEHAND_BUDGET_HARD: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["cm1"], tokens: 1000, cost: 0.1 });
		const usage = {
			input: 300,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 300,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.45 },
		};
		const out = (await pi.fire("tool_result", {
			type: "tool_result",
			toolName: "codemode",
			toolCallId: "cm1",
			content: [{ type: "text", text: "Script completed" }],
			usage,
		})) as { content: { text: string }[] };
		expect(out.content[1]?.text).toContain("tokens 1.3k");
		expect(out.content[1]?.text).toContain("$0.55");
		expect(await pi.toolCall("c2")).toMatchObject({ block: true, reason: expect.stringContaining("dollar budget") });
	});

	it("makes the cost unknown when a tool reports tokens but no dollars", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["cm1"], cost: 0.1 });
		const usage = { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { total: 0 } };
		const out = (await pi.fire("tool_result", {
			type: "tool_result",
			toolName: "codemode",
			toolCallId: "cm1",
			content: [{ type: "text", text: "x" }],
			usage,
		})) as { content: { text: string }[] };
		expect(out.content[1]?.text).toContain("tokens 110 (0% cached) · cost n/a");
	});
});

describe("print mode", () => {
	it("ends the final answer with a complete marker that a parent can read", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_DEPTH: "1" });
		const kid = fakePi({ mode: "print" });
		await kid.start();
		await kid.assistant({ toolCalls: ["c1"], tokens: 300, cost: 0.03 });
		expect(stderr).toHaveBeenCalledWith(expect.stringContaining('"complete":false'));
		const final = (await kid.assistant({
			content: [{ type: "text", text: "All done." }],
			tokens: 200,
			cost: 0.02,
		})) as {
			message: { content: { type: string; text: string }[] };
		};
		const texts = final.message.content.map((c) => c.text);
		expect(texts[0]).toBe("All done.");
		const marker = texts[1] ?? "";
		const payload = JSON.parse(marker.replace("[freehand:usage] ", ""));
		expect(payload).toMatchObject({ v: 1, complete: true, turns: 2, depth: 1, tokens: 500 });
		expect(payload.cost).toBeCloseTo(0.05);

		// Now a parent in a fresh process reads that stdout.
		resetProcess({ PI_FREEHAND: "1" });
		const parent = fakePi();
		await parent.start();
		await parent.assistant({ toolCalls: ["p1"] });
		const out = await parent.toolResult("p1", `All done.\n${marker}\n`);
		expect(out[0]).toBe("All done.\n[child run] 500 tokens · $0.05 · 2 turns");
	});

	it("writes a partial marker on shutdown when there was no final answer", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi({ mode: "print" });
		await pi.start();
		await pi.assistant({ toolCalls: ["c1"] });
		stderr.mockClear();
		await pi.fire("session_shutdown", { reason: "quit" });
		expect(stderr).toHaveBeenCalledTimes(1);
		expect(String(stderr.mock.calls[0]?.[0])).toContain('"complete":false');
	});

	it("stays quiet on shutdown in interactive mode", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["c1"] });
		await pi.fire("session_shutdown", { reason: "quit" });
		expect(stderr).not.toHaveBeenCalled();
	});
});

describe("limits", () => {
	it("refuses tools below the maximum depth", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_DEPTH: "3", PI_FREEHAND_MAX_DEPTH: "2" });
		const pi = fakePi();
		await pi.start();
		expect(await pi.toolCall()).toMatchObject({ block: true, reason: expect.stringContaining("MAX_DEPTH=2") });
	});

	it("passes the remaining budget to children", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_BUDGET_USD: "1", PI_FREEHAND_BUDGET_TOKENS: "10000" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["c1"], tokens: 2500, cost: 0.4 });
		expect(process.env.PI_FREEHAND_BUDGET_USD).toBe("0.6000");
		expect(process.env.PI_FREEHAND_BUDGET_TOKENS).toBe("7500");
	});

	it("only reports a spent budget unless BUDGET_HARD=1", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_BUDGET_USD: "0.1" });
		const soft = fakePi();
		await soft.start();
		await soft.assistant({ toolCalls: ["c1"], cost: 0.2 });
		expect(await soft.toolCall()).toBeUndefined();

		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_BUDGET_USD: "0.1", PI_FREEHAND_BUDGET_HARD: "1" });
		const hard = fakePi();
		await hard.start();
		await hard.assistant({ toolCalls: ["c1"], cost: 0.2 });
		expect(await hard.toolCall()).toMatchObject({ block: true, reason: expect.stringContaining("dollar budget") });
	});

	it("drops the dollar budget for children when cost is unknown", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_BUDGET_USD: "1" });
		const pi = fakePi();
		await pi.start();
		await pi.assistant({ toolCalls: ["c1"], cost: 0 }); // no cost, no catalog rates, no PRICE_AS
		expect(process.env.PI_FREEHAND_BUDGET_USD).toBeUndefined();
	});
});
