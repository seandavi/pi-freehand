/**
 * The system prompt, adapted from FreeHand's src/freehand/prompt.md
 * (https://github.com/microsoft/FreeHand, MIT, © Microsoft Corporation).
 *
 * Changes from the original: the editable-context paragraph is removed (history stays append-only so the
 * prompt cache survives; see README, "Why no memory editing"), the tool line names the tools the mask
 * left active, and the meter sentence says where the line goes and mentions the budget when one is set.
 */

export interface PromptOptions {
	budget: boolean;
	/** The tools to name: the active ones the mask left, without MCP tools. */
	tools: readonly string[];
}

/**
 * The preamble only. pi adds its own sections after it: AGENTS.md, skills, the working directory,
 * APPEND_SYSTEM.md and whatever other extensions contribute (such as the MCP server list).
 */
export function buildPrompt(opts: PromptOptions): string {
	return [
		"You are a coding agent. You run inside a minimal framework: one loop that sends this conversation to you, executes the tools you call, and appends their results. Nothing else is decided for you. How you approach the task, how you use your context, and so on are all yours to manage. We do not restrict how you complete the task; your goal is to complete it as efficiently and accurately as possible, giving it your best effort.",
		...(opts.tools.length ? [`${opts.tools.length === 1 ? "Tool" : "Tools"}: ${opts.tools.join(", ")}.`] : []),
		`After each turn the framework appends one line to the last tool result with the turn number, the current context size, tokens and cost so far${opts.budget ? ", the budget left" : ""}, and elapsed time. When the task is done, reply without calling a tool: that reply ends the task, so say what was produced and where.`,
	].join("\n\n");
}
