const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { resolveMcpAuthSidecarPath } = require("../plugins/mcp-auth/sidecar.cjs");

function encode(value) {
	return Buffer.from(value, "utf8").toString("base64");
}

function decode(value) {
	return Buffer.from(value, "base64").toString("utf8");
}

function request(command, fields = []) {
	return ["v1", command, ...fields].join("\t");
}

test("packaged Rust sidecar handles policy, target validation and state transitions", () => {
	const rows = [
		"1",
		encode("gitlab-mcp"),
		encode("failed"),
		encode("token expired SECRET-123"),
		encode("i1"),
		"1",
		encode("i1"),
		"1",
		"1",
		encode("m1"),
		"0",
		"1",
		"1",
		"1",
		encode("cred1"),
		encode("work"),
	];
	const input = [
		request("ping"),
		request("resolve_rows", rows),
		request("validate_target", [encode("https://GitLab.Example.com/oauth?state=SECRET-STATE")]),
		request("transition", [encode("pending"), encode("begin_complete")]),
		request("expired", ["1000", "301000"]),
		request("unknown"),
	].join("\n") + "\n";
	const result = spawnSync(resolveMcpAuthSidecarPath(), { input, encoding: "utf8" });
	assert.equal(result.status, 0);
	const lines = result.stdout.trim().split("\n");
	assert.equal(lines[0], "v1\tok\tping");
	const resolved = lines[1].split("\t").slice(3).map(decode);
	assert.deepEqual(resolved, [
		"1",
		"gitlab-mcp",
		"failed",
		"i1",
		"m1",
		"cred1",
		"work",
		"auth",
		"expired",
	]);
	assert.deepEqual(lines[2].split("\t").slice(3).map(decode), ["gitlab.example.com"]);
	assert.deepEqual(lines[3].split("\t").slice(3).map(decode), ["completing"]);
	assert.deepEqual(lines[4].split("\t").slice(3).map(decode), ["1"]);
	assert.match(lines[5], /^v1\terror\t/);
	assert.equal(lines.join(" ").includes("SECRET-123"), false);
	assert.equal(lines.join(" ").includes("SECRET-STATE"), false);
});