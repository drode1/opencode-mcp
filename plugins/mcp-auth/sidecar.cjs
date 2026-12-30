const { accessSync, constants } = require("node:fs");
const { spawn } = require("node:child_process");
const { dirname, join } = require("node:path");
const { createInterface } = require("node:readline");

const PROTOCOL = "v1";
let selectedSidecar;
let client;

function executableName() {
	return process.platform === "win32"
		? "opencode-mcp-auth-sidecar.exe"
		: "opencode-mcp-auth-sidecar";
}

function packageRoot() {
	return dirname(dirname(dirname(__filename)));
}

function localSidecarPath() {
	const root = packageRoot();
	const executable = executableName();
	const packaged = [
		join(dirname(__filename), "dist", "sidecar", `${process.platform}-${process.arch}`, executable),
		join(root, "dist", "sidecar", `${process.platform}-${process.arch}`, executable),
	];
	for (const candidate of packaged) {
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			// Continue with the next packaged location.
		}
	}
	for (const profile of ["release", "debug"]) {
		const local = join(root, "rust", "mcp-auth-core", "target", profile, executable);
		try {
			accessSync(local, constants.X_OK);
			return local;
		} catch {
			// Try the next local profile.
		}
	}
}

function resolveMcpAuthSidecarPath() {
	if (selectedSidecar) return selectedSidecar;
	const configured = process.env.OPENCODE_MCP_AUTH_SIDECAR?.trim();
	if (configured) {
		selectedSidecar = configured;
		return selectedSidecar;
	}
	selectedSidecar = localSidecarPath();
	if (selectedSidecar) return selectedSidecar;
	throw new Error(
		"OpenCode MCP Auth Rust sidecar is unavailable; build or install a package containing the platform binary",
	);
}

function encode(value) {
	return Buffer.from(String(value ?? ""), "utf8").toString("base64");
}

function decode(value) {
	return Buffer.from(value, "base64").toString("utf8");
}

class SidecarClient {
	constructor(executable) {
		this.child = spawn(executable, [], {
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		this.lines = createInterface({ input: this.child.stdout });
		this.pending = undefined;
		this.queue = Promise.resolve();
		this.errorText = "";
		this.dead = false;
		this.lines.on("line", (line) => this.onLine(line));
		this.child.stderr.setEncoding("utf8").on("data", (text) => {
			this.errorText = (this.errorText + text).slice(-2048);
		});
		this.child.on("error", (error) => this.fail(error));
		this.child.on("exit", (code, signal) => {
			this.dead = true;
			this.fail(
				new Error(
					this.errorText ||
						`MCP Auth sidecar exited (${code ?? signal ?? "unknown"})`,
				),
			);
		});
	}

	onLine(line) {
		const pending = this.pending;
		if (!pending) return;
		this.pending = undefined;
		try {
			const parts = line.split("\t");
			if (parts[0] !== PROTOCOL)
				throw new Error("OpenCode MCP Auth Rust sidecar returned an unsupported protocol");
			if (parts[1] === "error")
				throw new Error(
					decode(parts[2] ?? "") ||
						"OpenCode MCP Auth Rust sidecar rejected the request",
				);
			if (parts[1] === "none") {
				if (parts[2] !== pending.command || parts.length !== 3)
					throw new Error("OpenCode MCP Auth Rust sidecar returned an invalid empty response");
				pending.resolve(null);
				return;
			}
			if (
				parts[1] !== "ok" ||
				parts[2] !== pending.command
			) {
				throw new Error("OpenCode MCP Auth Rust sidecar returned an invalid response status");
			}
			pending.resolve(parts.slice(3).map(decode));
		} catch (error) {
			pending.reject(error);
		}
	}

	fail(error) {
		const pending = this.pending;
		this.pending = undefined;
		if (pending) pending.reject(error);
	}

	call(command, fields) {
		const run = () => this.perform(command, fields);
		const result = this.queue.then(run, run);
		this.queue = result.catch(() => {});
		return result;
	}

	perform(command, fields) {
		if (this.dead) throw new Error("OpenCode MCP Auth sidecar is closed");
		const request = [PROTOCOL, command, ...fields].join("\t") + "\n";
		return new Promise((resolve, reject) => {
			this.pending = { command, resolve, reject };
			try {
				this.child.stdin.write(request);
			} catch (error) {
				this.pending = undefined;
				reject(error);
			}
		});
	}

	close() {
		if (this.dead) return;
		this.dead = true;
		this.fail(new Error("OpenCode MCP Auth sidecar closed"));
		this.lines.close();
		this.child.kill();
	}
}

function ensureClient() {
	if (!client) client = new SidecarClient(resolveMcpAuthSidecarPath());
	return client;
}

function call(command, fields) {
	return ensureClient().call(command, fields);
}

function integrationFields(integration) {
	const methods = Array.isArray(integration?.methods) ? integration.methods : [];
	const oauth = methods.filter((method) => method && method.type === "oauth");
	const method = oauth.length === 1 ? oauth[0] : null;
	const connections = Array.isArray(integration?.connections)
		? integration.connections
		: [];
	const credentials = connections.filter(
		(connection) =>
			connection &&
			connection.type === "credential" &&
			connection.method === "oauth",
	);
	return [
		encode(integration?.id),
		String(methods.length),
		String(oauth.length),
		encode(typeof method?.id === "string" ? method.id : ""),
		method?.form ? "1" : "0",
		Array.isArray(integration?.connections) ? "1" : "0",
		String(connections.length),
		String(credentials.length),
		encode(
			credentials.length === 1 && typeof credentials[0]?.id === "string"
				? credentials[0].id
				: "",
		),
		encode(
			credentials.length === 1 && credentials[0]?.label != null
				? String(credentials[0].label)
				: "",
		),
	];
}

function mcpFields(mcp) {
	const status = mcp?.status;
	const detail =
		typeof status?.error === "object" && status.error
			? status.error.message
			: status?.error ?? status?.message ?? "";
	return [
		encode(mcp?.name),
		encode(typeof status?.status === "string" ? status.status : ""),
		encode(typeof detail === "string" ? detail : String(detail ?? "")),
		encode(typeof mcp?.integrationID === "string" ? mcp.integrationID : ""),
	];
}

async function resolveRows(mcps, integrations) {
	const fields = [
		String(Array.isArray(mcps) ? mcps.length : 0),
		...(Array.isArray(mcps) ? mcps.flatMap(mcp => mcpFields(mcp)) : []),
		String(Array.isArray(integrations) ? integrations.length : 0),
		...(Array.isArray(integrations)
			? integrations.flatMap(integration => integrationFields(integration))
			: []),
	];
	const values = await call("resolve_rows", fields);
	const count = Number(values.shift() ?? -1);
	if (!Number.isSafeInteger(count) || count < 0 || count !== (mcps?.length ?? 0))
		throw new Error("OpenCode MCP Auth sidecar returned an invalid row count");
	if (values.length !== count * 8)
		throw new Error("OpenCode MCP Auth sidecar returned invalid rows");
	const rows = [];
	for (let index = 0; index < count; index++) {
		const offset = index * 8;
		const [
			name,
			status,
			integrationID,
			methodID,
			credentialID,
			label,
			action,
			reason,
		] = values.slice(offset, offset + 8);
		rows.push({
			name,
			status,
			integrationID: integrationID || null,
			methodID: methodID || null,
			credentialID: credentialID || null,
			label: label || null,
			action: action === "auth" || action === "unauth" ? action : null,
			reason: reason || null,
		});
	}
	return rows;
}

async function validateTarget(raw) {
	const values = await call("validate_target", [encode(raw)]);
	return values?.[0] || null;
}

async function transition(state, event) {
	const values = await call("transition", [encode(state), encode(event)]);
	if (values.length !== 1 || !values[0]) throw new Error("Invalid OAuth transition response");
	return values[0];
}

async function attemptExpired(startedAt, now) {
	const values = await call("expired", [String(startedAt), String(now)]);
	if (values.length !== 1 || (values[0] !== "0" && values[0] !== "1"))
		throw new Error("Invalid OAuth expiration response");
	return values[0] === "1";
}

async function shutdownMcpAuthSidecar() {
	const current = client;
	client = undefined;
	if (!current) return;
	try {
		if (!current.dead) await current.call("shutdown", []);
	} finally {
		current.close();
	}
}

process.once("exit", () => {
	if (client && !client.dead) client.close();
});

module.exports = {
	resolveMcpAuthSidecarPath,
	resolveRows,
	validateTarget,
	transition,
	attemptExpired,
	shutdownMcpAuthSidecar,
};
