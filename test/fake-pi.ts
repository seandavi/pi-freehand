/**
 * A stand-in for pi's ExtensionAPI: records what the extension registers and lets a test fire events
 * at it the way pi would. Only the surface this extension uses is implemented.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import freehand from "../src/index.ts";

// biome-ignore lint/suspicious/noExplicitAny: event payloads are built loosely in tests
type Handler = (event: any, ctx: any) => unknown;

export interface FakeModel {
	provider: string;
	id: string;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface FakeOptions {
	flag?: boolean;
	/** The tools pi has active before the extension runs. Default: pi's own default selection. */
	tools?: string[];
	mode?: "interactive" | "print";
	models?: FakeModel[];
	context?: { tokens: number | null; contextWindow: number };
}

const ENV_KEYS = [
	"PI_FREEHAND",
	"PI_FREEHAND_DEPTH",
	"PI_FREEHAND_MAX_DEPTH",
	"PI_FREEHAND_BUDGET_USD",
	"PI_FREEHAND_BUDGET_TOKENS",
	"PI_FREEHAND_BUDGET_HARD",
	"PI_FREEHAND_PRICE_AS",
	"PI_FREEHAND_TOOLS",
];

/** Clear the extension's environment and its per-process globals between tests. */
export function resetProcess(env: Record<string, string> = {}): void {
	for (const k of ENV_KEYS) delete process.env[k];
	Object.assign(process.env, env);
	const g = globalThis as { __piFreehandOn?: boolean; __piFreehandDepth?: number; __piFreehandId?: string };
	delete g.__piFreehandOn;
	delete g.__piFreehandDepth;
	delete g.__piFreehandId;
}

export function fakePi(opts: FakeOptions = {}) {
	const handlers = new Map<string, Handler[]>();
	const usage: Parameters<ExtensionAPI["appendUsage"]>[0][] = [];
	let activeTools = opts.tools ?? ["read", "bash", "edit", "write"];
	let setActiveToolsCalls = 0;
	const flags = new Map<string, unknown>();

	const api = {
		registerFlag: (name: string) => flags.set(name, opts.flag ?? false),
		getFlag: (name: string) => flags.get(name),
		on: (name: string, h: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
		getActiveTools: () => [...activeTools],
		setActiveTools: (t: string[]) => {
			activeTools = t;
			setActiveToolsCalls++;
		},
		appendUsage: (r: Parameters<ExtensionAPI["appendUsage"]>[0]) => usage.push(r),
	} as unknown as ExtensionAPI;

	const ctx = {
		mode: opts.mode ?? "interactive",
		modelRegistry: {
			find: (provider: string, id: string) => opts.models?.find((m) => m.provider === provider && m.id === id),
		},
		getContextUsage: () => opts.context,
	};

	freehand(api);

	async function fire(name: string, event: unknown): Promise<unknown> {
		let out: unknown;
		for (const h of handlers.get(name) ?? []) out = (await h(event, ctx)) ?? out;
		return out;
	}

	return {
		fire,
		usage,
		get activeTools() {
			return activeTools;
		},
		get setActiveToolsCalls() {
			return setActiveToolsCalls;
		},
		/** A tool pi activates later, as when an MCP server connects after the prompt started. */
		activate: (name: string) => {
			activeTools = [...activeTools, name];
		},
		/** Fire before_agent_start; returns the handler's result and the prompt preamble it set. */
		beforeAgentStart: async () => {
			const systemPromptOptions: { customPrompt?: string } = {};
			const result = await fire("before_agent_start", { type: "before_agent_start", systemPromptOptions });
			return { result, prompt: systemPromptOptions.customPrompt };
		},
		start: (reason = "startup") => fire("session_start", { type: "session_start", reason }),
		/** Fire message_end for an assistant message; returns the handler's result. */
		assistant: (msg: Partial<AssistantMessage> & { toolCalls?: string[]; tokens?: number; cost?: number }) => {
			const tokens = msg.tokens ?? 100;
			const m = {
				role: "assistant",
				provider: "test",
				model: "m1",
				stopReason: msg.toolCalls?.length ? "toolUse" : "stop",
				content: (msg.toolCalls ?? []).map((id) => ({ type: "toolCall", id, name: "bash", arguments: {} })),
				usage: {
					input: tokens / 2,
					output: tokens / 2,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: tokens,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: msg.cost ?? 0.01 },
				},
				...msg,
			};
			return fire("message_end", { type: "message_end", message: m });
		},
		/** Fire tool_result with one text part; returns the (possibly rewritten) text parts. */
		toolResult: async (toolCallId: string, text: string): Promise<string[]> => {
			const content = [{ type: "text", text }];
			const out = (await fire("tool_result", { type: "tool_result", toolCallId, toolName: "bash", content })) as
				| { content: { type: string; text: string }[] }
				| undefined;
			return (out?.content ?? content).map((c) => c.text);
		},
		toolCall: (toolCallId = "c1", toolName = "bash") =>
			fire("tool_call", { type: "tool_call", toolCallId, toolName, input: { command: "true" } }) as Promise<
				{ block?: boolean; reason?: string } | undefined
			>,
	};
}
