/**
 * pi-freehand — a FreeHand-style mode for pi.
 *
 * After FreeHand (Microsoft Research, MIT): "give the model a shell, its own memory, and a meter,
 * and let it decide everything else." https://github.com/microsoft/FreeHand
 * This version keeps the shell and the meter. Editable memory is left out on purpose: rewriting earlier turns
 * changes the prompt prefix and throws away the provider's prompt cache from the edit onward (see README).
 *
 * This file is the wiring: it holds per-process state and connects pi's events to the pure modules
 * (tally, marker, meter, prompt, config, pricing). See README.md for behavior and environment.
 */

import { randomUUID } from "node:crypto";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { type Config, DEFAULT_TOOLS, keeps, num, readConfig } from "./config.ts";
import { extractMarkers, formatMarker, type MarkerPayload, newer, summaryLine } from "./marker.ts";
import { meterLine } from "./meter.ts";
import { tallyMessage, tallyToolUsage } from "./pricing.ts";
import { buildPrompt } from "./prompt.ts";
import { add, sum, type Tally, zero } from "./tally.ts";

// Survives /reload, /new and /fork in the same process, which re-run this factory after
// process.env has already been bumped for children.
const G = globalThis as typeof globalThis & { __piFreehandDepth?: number; __piFreehandId?: string };

export default function freehand(pi: ExtensionAPI): void {
	pi.registerFlag("freehand", {
		description: "FreeHand mode: bash and MCP tools only, a minimal prompt, a meter",
		type: "boolean",
		default: false,
	});

	let active = false;
	let depth = 0;
	let cfg: Config = { tools: DEFAULT_TOOLS, hard: false };

	const self = zero();
	const children = new Map<string, MarkerPayload>(); // child id -> latest report from that child
	let turns = 0;
	let started = Date.now();
	let lastToolCallId: string | undefined;
	let markerWritten = false;
	let lastProvider: string | undefined;
	let lastModel: string | undefined;

	const total = (): Tally => sum([self, ...children.values()]);

	function remaining(t = total()): { usd?: number; tokens?: number } {
		return {
			usd: cfg.budgetUsd === undefined || t.costMode === "unknown" ? undefined : cfg.budgetUsd - t.cost,
			tokens: cfg.budgetTokens === undefined ? undefined : cfg.budgetTokens - t.tokens,
		};
	}

	function spent(): string | undefined {
		const r = remaining();
		if (r.usd !== undefined && r.usd <= 0) return "dollar budget";
		if (r.tokens !== undefined && r.tokens <= 0) return "token budget";
		return undefined;
	}

	function marker(complete: boolean): string {
		return formatMarker({
			v: 1,
			id: G.__piFreehandId ?? "",
			provider: lastProvider,
			model: lastModel,
			turns,
			depth,
			complete,
			...total(),
		});
	}

	/** Count a child's report once: only what it adds over the last report from the same child. */
	function record(p: MarkerPayload): void {
		const prev = children.get(p.id);
		if (prev && !newer(p, prev)) return;
		children.set(p.id, p);
		const d = (k: "input" | "output" | "cacheRead" | "cacheWrite" | "tokens" | "cost") =>
			Math.max(0, p[k] - (prev?.[k] ?? 0));
		const usage: Usage = {
			input: d("input"),
			output: d("output"),
			cacheRead: d("cacheRead"),
			cacheWrite: d("cacheWrite"),
			totalTokens: d("tokens"),
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: d("cost"), totalFromProvider: false },
		};
		// Let pi's own footer and /session totals see the child's usage too.
		pi.appendUsage({
			kind: "freehand-child",
			provider: p.provider ?? "unknown",
			model: p.model ?? "unknown",
			usage,
			note: `depth ${p.depth}`,
		});
	}

	/** Pass what is left of the budget down to children: the bash tool copies process.env at spawn. */
	function updateChildEnv(): void {
		const r = remaining();
		if (r.usd !== undefined) process.env.PI_FREEHAND_BUDGET_USD = Math.max(0, r.usd).toFixed(4);
		else if (cfg.budgetUsd !== undefined) delete process.env.PI_FREEHAND_BUDGET_USD; // cost unknown: can't say
		if (r.tokens !== undefined) process.env.PI_FREEHAND_BUDGET_TOKENS = String(Math.max(0, Math.floor(r.tokens)));
	}

	pi.on("session_start", async (event) => {
		active = process.env.PI_FREEHAND === "1" || pi.getFlag("freehand") === true;
		if (!active) return;
		process.env.PI_FREEHAND = "1"; // children inherit the mode

		G.__piFreehandDepth ??= num(process.env.PI_FREEHAND_DEPTH) ?? 0;
		G.__piFreehandId ??= randomUUID();
		depth = G.__piFreehandDepth;
		process.env.PI_FREEHAND_DEPTH = String(depth + 1);

		cfg = readConfig(process.env);
		if (event.reason === "startup" || event.reason === "new") started = Date.now();
	});

	/** Deactivate every active tool the mask does not keep; returns the ones left. It never activates a tool. */
	function mask(): string[] {
		const before = pi.getActiveTools();
		const kept = before.filter((name) => keeps(cfg.tools, name));
		if (kept.length !== before.length) pi.setActiveTools(kept);
		return kept;
	}

	// Narrow pi's tool selection and swap the prompt's preamble. Both leave the rest to pi: the mask only
	// deactivates tools, so `--tools`, `defaultTools` and MCP exposure still decide what there is to keep, and
	// setting `customPrompt` (rather than returning `systemPrompt`) keeps pi's own sections and other extensions'.
	pi.on("before_agent_start", async (event) => {
		if (!active) return;
		event.systemPromptOptions.customPrompt = buildPrompt({
			budget: cfg.budgetUsd !== undefined || cfg.budgetTokens !== undefined,
			// MCP tools are left out of the line: pi's MCP extension runs after this handler and may still be
			// registering them, and their declarations and its `mcp_servers` section already name them.
			tools: mask().filter((name) => !name.startsWith("mcp__")),
		});
	});

	// Count usage, note which tool call closes the turn, and in print mode end the final answer
	// with the usage marker. Print mode writes the final assistant text to stdout, so the marker
	// lands on stdout after the answer.
	pi.on("message_end", async (event, ctx) => {
		if (!active || event.message.role !== "assistant") return;
		const msg = event.message as AssistantMessage;
		add(
			self,
			tallyMessage(msg, (p, id) => ctx.modelRegistry.find(p, id), cfg.priceAs),
		);
		turns++;
		lastProvider = msg.provider;
		lastModel = msg.model;
		const calls = msg.content.filter((c) => c.type === "toolCall");
		lastToolCallId = calls.length ? (calls[calls.length - 1] as { id: string }).id : undefined;
		updateChildEnv();

		const final = calls.length === 0 && (msg.stopReason === "stop" || msg.stopReason === "length");
		if (final && ctx.mode === "print") {
			markerWritten = true;
			return { message: { ...msg, content: [...msg.content, { type: "text" as const, text: marker(true) }] } };
		}
		// A child also reports after every turn, on stderr. pi's bash tool kills a timed-out command's
		// process group with SIGKILL, so no exit hook runs; the last of these lines is what the parent keeps.
		if (ctx.mode === "print" && depth > 0) process.stderr.write(`\n${marker(false)}\n`);
	});

	pi.on("tool_call", async (event) => {
		if (!active) return;
		if (cfg.maxDepth !== undefined && depth > cfg.maxDepth) {
			return {
				block: true,
				reason: `Depth ${depth} exceeds PI_FREEHAND_MAX_DEPTH=${cfg.maxDepth}; no tools at this depth.`,
			};
		}
		const s = cfg.hard ? spent() : undefined;
		if (s) return { block: true, reason: `The ${s} is spent (PI_FREEHAND_BUDGET_HARD=1).` };
		// Tools can become active after the mask ran: an MCP server that connects later registers its tools, and
		// pi's MCP extension then turns on codemode. Mask again so they are gone from the next turn, and refuse
		// a call to one that was declared in the meantime.
		mask();
		if (!keeps(cfg.tools, event.toolName)) {
			return { block: true, reason: `${event.toolName} is outside PI_FREEHAND_TOOLS (${cfg.tools.join(",")}).` };
		}
		if (isToolCallEventType("bash", event)) updateChildEnv();
	});

	// Read child markers out of bash output, roll them up, and put the meter on the turn's last result.
	pi.on("tool_result", async (event, ctx) => {
		if (!active) return;
		let changed = false;

		// The tool's own usage, such as codemode's `models.*` calls. pi reports nested calls' usage on their own
		// events and merges it into the caller's result later, so counting every event counts each call once.
		if (event.usage) add(self, tallyToolUsage(event.usage));

		// A child writes a partial marker per turn and a complete one at the end: keep the newest
		// report per child, drop every marker line, and show one summary line per child instead.
		const rewrite = (text: string): string | undefined => {
			const found = extractMarkers(text, G.__piFreehandId);
			if (!found) return undefined;
			for (const p of found.reports) record(p);
			changed = true;
			const summaries = found.reports.map(summaryLine).join("\n");
			return found.text ? `${found.text}\n${summaries}` : summaries;
		};

		let content = event.content.map((part) => {
			if (part.type !== "text") return part;
			const text = rewrite(part.text);
			return text === undefined ? part : { ...part, text };
		});

		// Codemode scripts read bash's structured `output`, not `content`: rewrite it too, or the raw marker
		// reaches the script and, through whatever it prints, the model and this process's own stdout.
		let structuredContent = event.structuredContent;
		const sc = structuredContent as { output?: unknown } | undefined;
		if (sc && typeof sc === "object" && typeof sc.output === "string") {
			const output = rewrite(sc.output);
			if (output !== undefined) structuredContent = { ...sc, output } as typeof structuredContent;
		}

		if (event.toolCallId === lastToolCallId) {
			const t = total();
			const line = meterLine({
				turns,
				context: ctx.getContextUsage() ?? undefined,
				total: t,
				self,
				childRuns: children.size,
				budgetUsd: cfg.budgetUsd,
				budgetTokens: cfg.budgetTokens,
				remaining: remaining(t),
				elapsedMs: Date.now() - started,
				depth,
			});
			content = [...content, { type: "text" as const, text: line }];
			changed = true;
		}
		if (changed) return { content, structuredContent };
	});

	// Killed, timed out (SIGTERM) or errored before a final answer: still report what was spent.
	// stdout is reserved in print mode, so this goes to stderr, which the parent's bash tool also captures.
	pi.on("session_shutdown", async (_event, ctx) => {
		if (!active || markerWritten || ctx.mode !== "print") return;
		if (turns === 0 && children.size === 0) return;
		markerWritten = true;
		process.stderr.write(`\n${marker(false)}\n`);
	});
}
