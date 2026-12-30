const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const pkg = require("../package.json");

test("the npm package ships the whole GUI plugin and no server entry", (t) => {
	const cache = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-auth-npm-"));
	t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
	const [pack] = JSON.parse(
		execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--cache", cache], {
			cwd: root,
			encoding: "utf8",
		}),
	);
	const packed = pack.files.map((file) => file.path);
	const plugin = fs
		.readdirSync(path.join(root, "plugins/mcp-auth"), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name !== ".DS_Store")
		.map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));

	assert.deepEqual(pkg.exports, { "./gui-experimental": "./plugins/mcp-auth/plugin.toml" });
	assert.deepEqual(
		packed.sort(),
		[...plugin, "LICENSE", "README.md", "README_RU.md", "package.json"].sort(),
	);
});

test("install and rollback docs require git+ssh versioned refs without manual clones or file deletion", () => {
	for (const file of ["README.md", "README_RU.md", "docs/spec.md"]) {
		const text = fs.readFileSync(path.join(root, file), "utf8");
		assert.match(text, /git\+ssh:\/\/git@git\.eremezov\.ru\/e\.remezov\/opencode-mcp-auth\.git#v/);
		assert.doesNotMatch(text, /git clone\b/);
		assert.doesNotMatch(text, /--plugin-dir\b/);
		assert.doesNotMatch(text, /\brm\s+-rf\b/);
		assert.doesNotMatch(text, /\bcp -R\b/);
	}
});

test("the package has no runtime dependencies beyond the host modules", () => {
	for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies"])
		assert.equal(pkg[field], undefined);
	const source = fs.readFileSync(path.join(root, "plugins/mcp-auth/init.js"), "utf8");
	const required = [...source.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
	assert.deepEqual(required, ["@opencode/plugin", "@opencode/ui"]);
});
