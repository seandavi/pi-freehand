import { execFileSync } from "node:child_process";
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

	it("turns on with --freehand", async () => {
		const pi = fakePi({ flag: true });
		await pi.start();
		const { result, prompt } = await pi.beforeAgentStart();
		expect(pi.activeTools).toEqual(["bash"]);
		expect(prompt).toContain("Tool: bash.");
		// Only the preamble is set; returning `systemPrompt` would replace pi's sections and other extensions'.
		expect(result).toBeUndefined();
	});

	it("reads its depth from the parent and keeps it across /reload", async () => {
		resetProcess({ PI_FREEHAND: "1", PI_FREEHAND_DEPTH: "2" });
		await fakePi().start();
		expect(process.env.PI_FREEHAND_DEPTH).toBe("3");
		await fakePi().start("reload"); // factory re-runs; env already says 3, depth must stay 2
		expect(process.env.PI_FREEHAND_DEPTH).toBe("3");
	});
});

describe("handing the mode to children (#6)", () => {
	/** PI_FREEHAND and PI_FREEHAND_DEPTH as a process spawned with this command and the current environment sees them. */
	const spawned = (command = "") =>
		execFileSync("bash", ["-c", `${command}\necho "$PI_FREEHAND/$PI_FREEHAND_DEPTH"`], { encoding: "utf8" }).trim();

	/** Run a bash tool call through the extension; returns the command pi would execute. */
	async function bashCommand(pi: ReturnType<typeof fakePi>, command: string): Promise<string> {
		const event = { type: "tool_call", toolCallId: "c1", toolName: "bash", input: { command } };
		expect(await pi.fire("tool_call", event)).toBeUndefined();
		return event.input.command;
	}

	it.each([
		["--freehand", { flag: true }, {}, "1"],
		["PI_FREEHAND=1", {}, { PI_FREEHAND: "1" }, "1"],
		["a parent's bash tool", {}, { PI_FREEHAND: "1", PI_FREEHAND_DEPTH: "1" }, "2"],
	])("turned on by %s, reaches bash commands and no other child process", async (_name, opts, env, depth) => {
		resetProcess(env);
		const pi = fakePi(opts);
		await pi.start();
		expect(spawned()).toBe(`/${depth}`); // what another extension's spawn() inherits: no mode
		expect(spawned(await bashCommand(pi, "true"))).toBe(`1/${depth}`);
		expect(spawned()).toBe(`/${depth}`); // and the bash call did not leak it either
	});

	it("leaves the command itself intact, and other tools' input alone", async () => {
		const pi = fakePi({ flag: true });
		await pi.start();
		const command = await bashCommand(pi, "# comment\ncat <<'EOF'\nhi $HOME\nEOF\nexit 3");
		expect(() => execFileSync("bash", ["-c", command])).toThrow(
			expect.objectContaining({ status: 3, stdout: Buffer.from("hi $HOME\n") }),
		);
		const event = { type: "tool_call", toolCallId: "c2", toolName: "mcp__x__run", input: { command: "true" } };
		await pi.fire("tool_call", event);
		expect(event.input).toEqual({ command: "true" });
	});

	it.each(["reload", "new", "resume", "fork"])("PI_FREEHAND=1 stays on across %s", async (reason) => {
		resetProcess({ PI_FREEHAND: "1" });
		await fakePi().start();
		const pi = fakePi(); // the factory re-runs in the same process
		await pi.start(reason);
		expect((await pi.beforeAgentStart()).prompt).toContain("Tool: bash.");
	});

	it("does not turn on in a second session another extension starts in this process", async () => {
		resetProcess({ PI_FREEHAND: "1" });
		await fakePi().start();
		const subagent = fakePi();
		await subagent.start("startup");
		expect((await subagent.beforeAgentStart()).prompt).toBeUndefined();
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
