/**
 * The system prompt, adapted from FreeHand's src/freehand/prompt.md
 * (https://github.com/microsoft/FreeHand, MIT, © Microsoft Corporation).
 *
 * Changes from the original: the editable-context paragraph is removed (history stays append-only so the
 * prompt cache survives; see README, "Why no memory editing"), and
 * the meter sentence says where the line goes and mentions the budget when one is set.
 */

export interface PromptOptions {
	budget: boolean;
	cwd: string;
	contextFiles: { path: string; content: string }[];
	skills: { name: string; description: string; filePath: string }[];
}

export function buildPrompt(opts: PromptOptions): string {
	const parts = [
		"You are a coding agent. You run inside a minimal framework: one loop that sends this conversation to you, executes the tools you call, and appends their results. Nothing else is decided for you. How you approach the task, how you use your context, and so on are all yours to manage. We do not restrict how you complete the task; your goal is to complete it as efficiently and accurately as possible, giving it your best effort.",
		"Tool: bash.",
		`After each turn the framework appends one line to the last tool result with the turn number, the current context size, tokens and cost so far${opts.budget ? ", the budget left" : ""}, and elapsed time. When the task is done, reply without calling a tool: that reply ends the task, so say what was produced and where.`,
		`Working directory: ${opts.cwd}`,
	];
	// FreeHand puts AGENTS.md and one line per skill in front of the model; keep that.
	for (const f of opts.contextFiles) parts.push(`<context_file path="${f.path}">\n${f.content}\n</context_file>`);
	if (opts.skills.length) {
		parts.push(
			`Skills (read the file when one applies):\n${opts.skills.map((s) => `- ${s.name}: ${s.description} (${s.filePath})`).join("\n")}`,
		);
	}
	return parts.join("\n\n");
}
