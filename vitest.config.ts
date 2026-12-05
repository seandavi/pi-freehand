import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		// The extension keeps per-process state in process.env and globalThis; run files in separate processes.
		pool: "forks",
		coverage: { include: ["src/**"], reporter: ["text", "lcov"] },
	},
});
