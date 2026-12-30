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
	const sidecar = fs
		.readdirSync(path.join(root, "dist/sidecar"), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name !== ".DS_Store")
		.map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));

	assert.deepEqual(pkg.exports, { "./gui-experimental": "./plugins/mcp-auth/plugin.toml" });
	assert.deepEqual(
		packed.sort(),
		[...plugin, ...sidecar, "LICENSE", "README.md", "README_RU.md", "package.json"].sort(),
	);
});

test("the package has no runtime dependencies beyond the host modules", () => {
	for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies"])
		assert.equal(pkg[field], undefined);
	const source = fs.readFileSync(path.join(root, "plugins/mcp-auth/init.js"), "utf8");
	const required = [...source.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
	assert.deepEqual(required, ["@opencode/plugin", "@opencode/ui", "./sidecar.cjs"]);
});


test("the packed package runtime invokes the packaged Rust sidecar", async (t) => {
	const cache = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-auth-packed-"));
	t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
	const [pack] = JSON.parse(
		execFileSync(
			"npm",
			["pack", "--json", "--ignore-scripts", "--pack-destination", cache],
			{ cwd: root, encoding: "utf8" },
		),
	);
	const archive = path.join(cache, pack.filename);
	execFileSync("tar", ["-xzf", archive, "-C", cache]);
	const bridge = require(path.join(cache, "package", "plugins", "mcp-auth", "sidecar.cjs"));
	try {
		const rows = await bridge.resolveRows(
			[{ name: "packed", integrationID: "i1", status: { status: "needs_auth" } }],
			[],
		);
		assert.deepEqual(rows, [{
			name: "packed",
			status: "needs_auth",
			integrationID: "i1",
			methodID: null,
			credentialID: null,
			label: null,
			action: null,
			reason: null,
		}]);
		assert.equal(await bridge.transition("starting", "started"), "pending");
	} finally {
		await bridge.shutdownMcpAuthSidecar();
	}
});

test("the installed plugin directory runtime invokes its local Rust sidecar", async (t) => {
	const cache = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-auth-plugin-"));
	t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
	const installed = path.join(cache, "mcp-auth");
	fs.cpSync(path.join(root, "plugins/mcp-auth"), installed, { recursive: true });
	fs.cpSync(
		path.join(root, "dist/sidecar"),
		path.join(installed, "dist/sidecar"),
		{ recursive: true },
	);
	const bridge = require(path.join(installed, "sidecar.cjs"));
	assert.equal(
		fs.realpathSync(bridge.resolveMcpAuthSidecarPath()),
		fs.realpathSync(
			path.join(
				installed,
				"dist",
				"sidecar",
				`${process.platform}-${process.arch}`,
				process.platform === "win32"
					? "opencode-mcp-auth-sidecar.exe"
					: "opencode-mcp-auth-sidecar",
			),
		),
	);
	try {
		assert.equal(await bridge.attemptExpired(1000, 301000), true);
	} finally {
		await bridge.shutdownMcpAuthSidecar();
	}
});
