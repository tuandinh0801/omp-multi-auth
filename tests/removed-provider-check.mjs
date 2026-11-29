import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// omp 19 removed google-antigravity and google-gemini-cli, so this package dropped
// them too. A saved account for a dropped provider must not stop the extension loading.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const agentDir = mkdtempSync(join(tmpdir(), "omp-multi-auth-removed-provider-"));

writeFileSync(
	join(agentDir, "multi-auth.json"),
	JSON.stringify({
		subscriptions: [
			{ provider: "google-antigravity", index: 2 },
			{ provider: "google-gemini-cli", index: 2 },
		],
		presets: [],
	}),
	"utf8",
);

try {
	const result = spawnSync(
		"omp",
		[
			"--mode", "rpc", "--no-extensions", "--no-skills", "--no-rules", "--no-lsp", "--no-session",
			"--extension", join(root, "extensions", "multi-auth.ts"),
			"--model", "opencode-go/glm-5",
		],
		{
			cwd: root,
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, OPENCODE_API_KEY: "dummy" },
			input: `${JSON.stringify({ id: "models", type: "get_available_models" })}\n`,
			encoding: "utf8",
			timeout: 20_000,
		},
	);
	assert.equal(result.error, undefined, result.error?.message);
	const output = result.stdout + result.stderr;
	assert.doesNotMatch(output, /Failed to load extension|"type":"extension_error"/, output);
	assert.match(output, /"command":"get_available_models","success":true/, output);
	console.log("removed provider checks passed");
} finally {
	rmSync(agentDir, { recursive: true, force: true });
}
