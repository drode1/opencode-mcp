const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGui } = require("./gui-module.mjs");

const root = join(__dirname, "..");
const pluginDir = join(root, "plugins", "mcp-auth");

const ui = {
	iconButton: (props) => ({kind:"iconButton",props}),
	icon: (name, props) => ({ kind: "icon", name, props }),
	col: (props, children) => ({ kind: "col", props, children }),
	row: (props, children) => ({ kind: "row", props, children }),
	text: (content, props) => ({ kind: "text", content, props }),
	button: (props) => ({ kind: "button", props }),
	spacer: () => ({ kind: "spacer" }),
	loader: (props) => ({ kind: "loader", props }),
	dialogHeader: (props) => ({ kind: "header", props }),
};

function walk(node, out = []) {
	if (!node) return out;
	if (Array.isArray(node)) {
		for (const item of node) walk(item, out);
		return out;
	}
	if (node.children) walk(node.children, out);
	out.push(node);
	return out;
}

const session = { id: "S1", serverId: "local", directory: "/work" };

function create(options = {}) {
	const {
		handler = () => ({ ok: false, status: 500, text: "" }),
		lang = "ru",
		prompt = null,
		confirm = true,
		now = () => 1000,
	} = options;
	const catalog = JSON.parse(
		readFileSync(join(pluginDir, "locales", `${lang}.json`), "utf8"),
	);
	const calls = [];
	const prompts = [];
	const external = [];
	const copied = [];
	const logs = [];
	const timers = new Map();
	const opens = [];
	const sessionChanged = signal();
	const routedChanged = signal();
	const connected = signal();
	const disposing = signal();
	const eventListeners = new Map();
	const sessionsById = new Map([[session.id, session]]);
	if (options.session) sessionsById.set(options.session.id, options.session);
	let sequence = 0;
	let pillSpec;
	let dialogSpec;
	let renderedSessionId = options.session?.id ?? session.id;
	let pillRefreshes = 0;
	let dialogOpens = 0;
	const services = {
		Commands: options.commands ?? { Run: () => false },
		I18n: { T: (key) => catalog[key] ?? key },
		Dialog: {
			Open: () => { dialogOpens++; opens.push(true); },
			Close: options.close ?? (() => {}),
			ConfirmAsync: async (spec) => {
				prompts.push({ confirm: spec });
				return confirm;
			},
			PromptAsync: async (spec) => {
				prompts.push({ prompt: spec });
				return prompt;
			},
		},
		Sessions: {
			Get: (id) => sessionsById.get(id) ?? null,
			Changed: sessionChanged,
			RoutedChanged: routedChanged,
		},
		Server: {
			EncodeUri: encodeURIComponent,
			Connected: connected,
			OnEvent: (prefix) => {
				if (!eventListeners.has(prefix)) eventListeners.set(prefix, []);
				return { Connect: (fn) => eventListeners.get(prefix).push(fn) };
			},
			RequestAsync: async (method, path, body, options) => {
				calls.push({ method, path, body, options });
				return handler(method, path, body, options);
			},
		},
		Composer: {
			Directory: () => options.composerDirectory === undefined ? "/work" : options.composerDirectory,
		},
		System: {
			Now: now,
			OpenExternal: (url) => {
				external.push(url);
				if (options.openExternalThrows) throw options.openExternalThrows;
			},
			CopyText: (text) => copied.push(text),
		},
	};
	const log = (...args) => logs.push(args);
	const setup = loadGui("init", { "@opencode/plugin": { defineWindow: (fn) => fn }, "@opencode/ui": ui }, {
		console: { log, warn: log, error: log, info: log },
		setTimeout: (fn, ms) => {
			const id = ++sequence;
			timers.set(id, { fn, ms });
			return id;
		},
		clearTimeout: (id) => {
			timers.delete(id);
		},
		URL,
	});
	setup({
		Disposing: disposing,
		GetService: (name) => {
			if (!(name in services)) throw new Error(`Unknown service: ${name}`);
			return services[name];
		},
		AddComposerPill: (spec) => {
			pillSpec = spec;
			return {
				Refresh: () => {
					pillRefreshes++;
					pillSpec.show({ sessionId: renderedSessionId });
				},
			};
		},
		AddDialog: (spec) => {
			dialogSpec = spec;
			return { Refresh: () => {} };
		},
	});
	const view = { Handler: (fn) => fn };
	const raw = () => dialogSpec.render(view, { data: { sessionId: renderedSessionId } });
	const render = () => walk(raw());
	return {
		calls,
		prompts,
		external,
		copied,
		logs,
		timers,
		opens,
		get dialogOpens() { return dialogOpens; },
		get pillRefreshes() { return pillRefreshes; },
		pill: (id) => {
			renderedSessionId = id;
			return pillSpec.show({ sessionId: id });
		},
		setSession: (next) => sessionsById.set(next.id, next),
		setComposerDirectory: (directory) => { options.composerDirectory = directory; },
		emitSessionChanged: (id) => sessionChanged.emit(sessionsById.get(id) ?? { id }),
		emitRoutedChanged: (id) => {
			renderedSessionId = id;
			routedChanged.emit(sessionsById.get(id) ?? { id });
		},
		emitConnected: (...args) => connected.emit(...args),
		dispose: (reason) => disposing.emit(reason),
		emitServerEvent: (type, event = {}) => {
			for (const [prefix, listeners] of eventListeners)
				if (type.startsWith(prefix))
					for (const listener of listeners) listener({ ...event, type });
		},
		dialogSpec: () => dialogSpec,
		render,
		raw,
		texts: () =>
			render()
				.filter((node) => node.kind === "text")
				.map((node) => node.content),
		buttons: () =>
			render()
				.filter((node) => node.kind === "button")
				.map((node) => node.props),
		button: (label) =>
			render()
				.filter((node) => node.kind === "button")
				.map((node) => node.props)
				.find((props) => props.text === label),
		ready: async () => {
			pillSpec.show({ sessionId: options.session?.id ?? session.id });
			await flush();
		},
		fire: async () => {
			const pending = [...timers.values()];
			timers.clear();
			for (const timer of pending) timer.fn();
			await flush();
		},
	};
}

function signal() {
	const listeners = [];
	return {
		Connect: (listener) => listeners.push(listener),
		emit: (...args) => { for (const listener of listeners) listener(...args); },
	};
}

async function flush() {
	for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

function lists(mcps, integrations) {
	return (method, path) => {
		if (method === "GET" && path === "/api/mcp")
			return { ok: true, status: 200, json: { location: "/work", data: mcps } };
		if (method === "GET" && path === "/api/integration")
			return { ok: true, status: 200, json: { data: integrations } };
		return { ok: false, status: 404, text: "" };
	};
}

const oauthIntegration = {
	id: "i1",
	name: "GitLab",
	methods: [{ id: "m1", type: "oauth" }],
	connections: [],
};

test("pill counts only connected MCPs and distinguishes unknown, empty and error", async () => {
	const loading = create({ handler: () => new Promise(() => {}) });
	assert.equal(loading.pill("S1").label, "? MCP");
	assert.equal(loading.pill("missing").label, "? MCP");

	const empty = create({ handler: lists([], []) });
	await empty.ready();
	assert.equal(empty.pill("S1").label, "0 MCP");
	assert.ok(empty.texts().includes("В этом каталоге нет MCP: /work"));
	assert.ok(empty.button("Обновить"));

	const three = create({
		handler: lists(
			[
				{ name: "connected", status: { status: "connected" } },
				{ name: "disabled", status: { status: "disabled" } },
				{ name: "failed", status: { status: "failed" } },
				{ name: "pending", status: { status: "pending" } },
				{ name: "needs-auth", status: { status: "needs_auth" } },
			],
			[],
		),
	});
	await three.ready();
	assert.equal(three.pill("S1").label, "1 MCP");
	for (const name of ["connected", "disabled", "failed", "pending", "needs-auth"])
		assert.ok(three.texts().includes(name), `${name} remains visible in the full list`);

	const broken = create({
		handler: () => ({ ok: false, status: 503, text: "" }),
	});
	await broken.ready();
	assert.equal(broken.pill("S1").label, "! MCP");
	assert.equal(broken.pill("S1").title, "Список MCP недоступен");
	assert.ok(broken.texts().includes("Не удалось прочитать список MCP. Нажмите «Обновить»."));
});

test("the counter retries after startup failure when the server connects, without opening the dialog", async () => {
	let connected = false;
	const plugin = create({
		handler: (method, path) => connected
			? lists([
				{ name: "one", status: { status: "connected" } },
				{ name: "two", status: { status: "connected" } },
			], [])(method, path)
			: { ok: false, status: 503, text: "" },
	});
	await plugin.ready();
	assert.equal(plugin.pill("S1").label, "! MCP");
	connected = true;
	plugin.emitConnected();
	await flush();
	assert.equal(plugin.pill("S1").label, "2 MCP");
	assert.equal(plugin.calls.filter((call) => call.path === "/api/mcp").length, 2);
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 2);
	assert.equal(plugin.dialogOpens, 0);
	assert.equal(plugin.calls.some((call) => call.method === "POST"), false);
	assert.equal(plugin.timers.size, 0);
});

test("a late session route starts the counter without opening the dialog", async () => {
	const plugin = create({
		handler: lists([
			{ name: "one", status: { status: "connected" } },
			{ name: "two", status: { status: "connected" } },
		], []),
	});
	assert.equal(plugin.pill("late-session").label, "? MCP");
	plugin.setSession({ id: "late-session", serverId: "local", directory: "/work" });
	plugin.emitRoutedChanged("late-session");
	await flush();
	assert.equal(plugin.pill("late-session").label, "2 MCP");
	assert.equal(plugin.calls.filter((call) => call.path === "/api/mcp").length, 1);
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 1);
	assert.equal(plugin.dialogOpens, 0);
	assert.equal(plugin.calls.some((call) => call.method === "POST"), false);
});

test("session and project changes refresh the new scope without opening the dialog", async () => {
	const plugin = create({
		session: { id: "S1", serverId: "local", directory: "/a" },
		composerDirectory: "/a",
		handler: (method, path, body, scope) => {
			const rows = {
				"/a": [{ name: "a", status: { status: "connected" } }],
				"/b": [
					{ name: "b1", status: { status: "connected" } },
					{ name: "b2", status: { status: "connected" } },
				],
				"/c": [
					{ name: "c1", status: { status: "connected" } },
					{ name: "c2", status: { status: "connected" } },
					{ name: "c3", status: { status: "connected" } },
				],
			};
			return lists(rows[scope.directory] ?? [], [])(method, path);
		},
	});
	await plugin.ready();
	assert.equal(plugin.pill("S1").label, "1 MCP");
	plugin.setComposerDirectory("/b");
	plugin.emitSessionChanged("S1");
	await flush();
	assert.equal(plugin.pill("S1").label, "2 MCP");
	plugin.setSession({ id: "S2", serverId: "remote", directory: "/c" });
	plugin.setComposerDirectory(null);
	plugin.emitRoutedChanged("S2");
	await flush();
	assert.equal(plugin.pill("S2").label, "3 MCP");
	assert.ok(plugin.calls.some((call) => call.options.server === "remote" && call.options.directory === "/c"));
	plugin.setComposerDirectory("/d");
	plugin.emitConnected();
	await flush();
	assert.equal(plugin.pill("S2").label, "0 MCP");
	assert.equal(plugin.calls.filter((call) => call.path === "/api/mcp").length, 4);
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 4);
	assert.equal(plugin.dialogOpens, 0);
	assert.equal(plugin.calls.some((call) => call.method === "POST"), false);
});

test("MCP and credential events refresh once without OAuth POST or dialog open", async () => {
	let mcps = [{ name: "gitlab-mcp", integrationID: "i1", status: { status: "needs_auth" } }];
	let connections = [];
	const integration = { ...oauthIntegration, connections };
	const plugin = create({
		handler: (method, path) => lists(mcps, [integration])(method, path),
	});
	await plugin.ready();
	assert.equal(plugin.pill("S1").label, "0 MCP");
	assert.ok(plugin.button("Auth"));
	plugin.emitServerEvent("mcp.status.changed", { location: { directory: "/other" } });
	await flush();
	assert.equal(plugin.calls.filter((call) => call.path === "/api/mcp").length, 1);

	mcps = [
		{ name: "gitlab-mcp", integrationID: "i1", status: { status: "connected" } },
		{ name: "other-mcp", status: { status: "connected" } },
	];
	connections = [{ type: "credential", method: "oauth", id: "cred1", label: "work" }];
	integration.connections = connections;
	plugin.emitServerEvent("mcp.status.changed", { location: { directory: "/work" } });
	plugin.emitServerEvent("integration.connection.updated", { location: { directory: "/work" } });
	plugin.emitServerEvent("credential.updated", { location: { directory: "/work" } });
	plugin.emitServerEvent("credential.switched", { location: { directory: "/work" } });
	await flush();

	assert.equal(plugin.pill("S1").label, "2 MCP");
	assert.ok(plugin.button("Unauth"));
	assert.ok(plugin.button("Reauth"));
	assert.equal(plugin.calls.filter((call) => call.path === "/api/mcp").length, 2);
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 2);
	assert.equal(plugin.calls.some((call) => call.method === "POST"), false);
	assert.equal(plugin.dialogOpens, 0);
	assert.equal(plugin.timers.size, 0);
});

test("an event during the initial read causes exactly one trailing refresh", async () => {
	let releaseInitial;
	let mcpReads = 0;
	let mcps = [{ name: "one", status: { status: "connected" } }];
	const plugin = create({
		handler: (method, path) => {
			if (method === "GET" && path === "/api/mcp") {
				mcpReads++;
				if (mcpReads === 1)
					return new Promise((resolve) => { releaseInitial = resolve; });
			}
			return lists(mcps, [])(method, path);
		},
	});
	await plugin.ready();
	assert.equal(mcpReads, 1);
	mcps = [
		{ name: "one", status: { status: "connected" } },
		{ name: "two", status: { status: "connected" } },
	];
	plugin.emitServerEvent("mcp.status.changed");
	await flush();
	assert.equal(mcpReads, 1, "the in-flight read is not overlapped");
	releaseInitial({
		ok: true,
		status: 200,
		json: { data: [{ name: "one", status: { status: "connected" } }] },
	});
	await flush();
	assert.equal(plugin.pill("S1").label, "2 MCP");
	assert.equal(mcpReads, 2, "one trailing read applies the event that arrived in flight");
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 2);
	assert.equal(plugin.calls.some((call) => call.method === "POST"), false);
	assert.equal(plugin.dialogOpens, 0);
});

test("Auth waits for the final in-flight refresh and does not start OAuth for a vanished MCP", async () => {
	let releaseBackground;
	let mcpReads = 0;
	let currentRows = [{
		name: "gitlab-mcp",
		integrationID: "i1",
		status: { status: "needs_auth" },
	}];
	const plugin = create({
		handler: (method, path) => {
			if (method === "GET" && path === "/api/mcp") {
				mcpReads++;
				if (mcpReads === 2)
					return new Promise((resolve) => { releaseBackground = resolve; });
				return { ok: true, status: 200, json: { data: currentRows } };
			}
			if (method === "GET" && path === "/api/integration")
				return { ok: true, status: 200, json: { data: [oauthIntegration] } };
			return { ok: false, status: 404, text: "" };
		},
	});
	await plugin.ready();
	assert.ok(plugin.button("Auth"));
	plugin.emitServerEvent("mcp.status.changed", { location: { directory: "/work" } });
	await flush();
	assert.equal(mcpReads, 2);
	currentRows = [];
	const authPress = plugin.button("Auth").onPress();
	await flush();
	releaseBackground({ ok: true, status: 200, json: { data: [{
		name: "gitlab-mcp",
		integrationID: "i1",
		status: { status: "needs_auth" },
	}] } });
	await authPress;
	await flush();
	assert.equal(mcpReads, 3, "Auth waits for exactly one trailing list read");
	assert.equal(plugin.calls.some((call) => call.method === "POST"), false);
	assert.equal(plugin.dialogOpens, 0);
	assert.equal(plugin.pill("S1").label, "0 MCP");
});

test("routing between sessions in the same Location refreshes the count without opening the dialog", async () => {
	let rows = [{ name: "one", status: { status: "connected" } }];
	const plugin = create({
		session: { id: "S1", serverId: "local", directory: "/work" },
		handler: (method, path) => lists(rows, [])(method, path),
	});
	await plugin.ready();
	assert.equal(plugin.pill("S1").label, "1 MCP");
	rows = [
		{ name: "one", status: { status: "connected" } },
		{ name: "two", status: { status: "connected" } },
		{ name: "three", status: { status: "connected" } },
	];
	plugin.setSession({ id: "S2", serverId: "local", directory: "/work" });
	assert.equal(plugin.pill("S2").label, "1 MCP", "pre-render still has the cached count");
	plugin.emitRoutedChanged("S2");
	await flush();
	assert.equal(plugin.pill("S2").label, "3 MCP");
	assert.equal(plugin.calls.filter((call) => call.path === "/api/mcp").length, 2);
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 2);
	assert.equal(plugin.dialogOpens, 0);
});

test("a same-Location route during a GET queues one trailing refresh", async () => {
	let releaseBackground;
	let mcpReads = 0;
	let rows = [{ name: "one", status: { status: "connected" } }];
	const plugin = create({
		session: { id: "S1", serverId: "local", directory: "/work" },
		handler: (method, path) => {
			if (method === "GET" && path === "/api/mcp") {
				mcpReads++;
				if (mcpReads === 2)
					return new Promise((resolve) => { releaseBackground = resolve; });
			}
			return lists(rows, [])(method, path);
		},
	});
	await plugin.ready();
	plugin.emitServerEvent("mcp.status.changed");
	await flush();
	assert.equal(mcpReads, 2);
	rows = [
		{ name: "one", status: { status: "connected" } },
		{ name: "two", status: { status: "connected" } },
		{ name: "three", status: { status: "connected" } },
	];
	plugin.setSession({ id: "S2", serverId: "local", directory: "/work" });
	plugin.pill("S2");
	plugin.emitRoutedChanged("S2");
	await flush();
	assert.equal(mcpReads, 2, "route change does not overlap the background GET");
	releaseBackground({
		ok: true,
		status: 200,
		json: { data: [{ name: "one", status: { status: "connected" } }] },
	});
	await flush();
	assert.equal(plugin.pill("S2").label, "3 MCP");
	assert.equal(mcpReads, 3, "route change causes exactly one trailing GET");
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 3);
	assert.equal(plugin.dialogOpens, 0);
});

test("ordinary pill redraws do not issue redundant list requests", async () => {
	const plugin = create({ handler: lists([{ name: "one" }], []) });
	await plugin.ready();
	for (let index = 0; index < 5; index++) plugin.pill("S1");
	assert.equal(plugin.calls.filter((call) => call.path === "/api/mcp").length, 1);
	assert.equal(plugin.calls.filter((call) => call.path === "/api/integration").length, 1);
	assert.equal(plugin.dialogOpens, 0);
});

test("locale catalogs keep the same keys", () => {
	const ru = Object.keys(JSON.parse(readFileSync(join(pluginDir, "locales", "ru.json"), "utf8"))).sort();
	const en = Object.keys(JSON.parse(readFileSync(join(pluginDir, "locales", "en.json"), "utf8"))).sort();
	assert.deepEqual(ru, en);
});

test("falls back to the composer directory when the session has none", async () => {
	const plugin = create({
		session: { id: "S1", serverId: "local" },
		composerDirectory: "/from-composer",
		handler: lists([], []),
	});
	await plugin.ready();
	const list = plugin.calls.find((call) => call.path === "/api/mcp");
	assert.equal(list.options.directory, "/from-composer");
	assert.ok(plugin.texts().includes("В этом каталоге нет MCP: /from-composer"));
});

test("switching the composer location reads the lists of the new location", async () => {
	const options = {
		composerDirectory: "/a",
		handler: (method, path, body, scope) =>
			lists(scope.directory === "/a"
				? [{ name: "a", status: { status: "connected" } }]
				: [
					{ name: "b1", status: { status: "connected" } },
					{ name: "b2", status: { status: "connected" } },
				], [])(method, path),
	};
	const plugin = create(options);
	await plugin.ready();
	assert.equal(plugin.pill("S1").label, "1 MCP");
	options.composerDirectory = "/b";
	assert.equal(plugin.pill("S1").label, "? MCP");
	await flush();
	assert.equal(plugin.pill("S1").label, "2 MCP");
	assert.ok(plugin.texts().includes("b2"));
});

test("an English catalog shows the same counter format", async () => {
	const english = create({
		lang: "en",
		handler: lists([{ name: "a", status: { status: "connected" } }], []),
	});
	await english.ready();
	assert.equal(english.pill("S1").label, "1 MCP");
	assert.ok(english.texts().includes("a"));
	assert.equal(english.texts().includes("The MCP has no integration link."), false);
});

test("Auth starts OAuth for the selected MCP and opens the browser in one click", async () => {
	const attemptURL =
		"https://gitlab.example.com/oauth/authorize?client_id=abc&state=SECRET-STATE-777";
	const commands = [];
	const closes = [];
	const plugin = create({
		commands: { Run: (...args) => { commands.push(args); return true; } },
		close: () => closes.push(true),
		handler: (method, path, body) => {
			if (method === "POST" && path === "/api/integration/i1/connect/oauth")
				return {
					ok: true,
					status: 200,
					json: {
						data: {
							attemptID: "att1",
							url: attemptURL,
							mode: "auto",
							paste: false,
						},
					},
				};
			return lists(
				[
					{
						name: "gitlab-mcp",
						title: "GitLab",
						status: { status: "needs_auth" },
						integrationID: "i1",
					},
				],
				[oauthIntegration],
			)(method, path, body);
		},
	});
	await plugin.ready();
	const auth = plugin.button("Auth");
	assert.ok(auth, "Auth button is present");
	assert.notEqual(auth.disabled, true);
	await auth.onPress();
	await flush();
	const post = plugin.calls.find(
		(call) => call.method === "POST" && call.path.endsWith("/connect/oauth"),
	);
	assert.equal(JSON.stringify(post.body), JSON.stringify({ methodID: "m1" }));
	assert.equal(
		JSON.stringify(post.options),
		JSON.stringify({ server: "local", directory: "/work" }),
	);
	assert.equal(plugin.button("Auth"), undefined, "the waiting row has no spinning Auth");
	assert.ok(plugin.buttons().every((button) => button.size === "normal"));
	const texts = plugin.texts();
	assert.ok(texts.includes("Домен: gitlab.example.com"));
	assert.ok(plugin.button("Открыть браузер"));
	assert.deepEqual(plugin.external, [attemptURL], "the first click opens the selected MCP's OAuth URL");
	assert.deepEqual(commands, [], "the generic MCP picker is not opened");
	assert.deepEqual(closes, [], "the dialog remains available for OAuth completion");
	plugin.button("Открыть браузер").onPress();
	assert.deepEqual(plugin.external, [attemptURL, attemptURL], "the browser button retries the open");
	assert.equal(plugin.copied.length, 0, "the link is never copied automatically");
	assert.ok(!texts.join(" ").includes("SECRET-STATE-777"));
	assert.equal(plugin.logs.length, 0);
});

test("while OAuth start has no URL the dialog shows only starting text and Cancel", async () => {
	let release;
	const hold = new Promise((resolve) => { release = resolve; });
	const plugin = create({
		handler: (method, path) => {
			if (method === "POST" && path === "/api/integration/i1/connect/oauth")
				return hold.then(() => ({
					ok: true,
					status: 200,
					json: {
						data: {
							attemptID: "att-mm",
							url: "https://auth.example.com/mm?state=SECRET-STATE-MM",
							mode: "auto",
						},
					},
				}));
			return lists(
				[{ name: "mm-mcp", integrationID: "i1", status: { status: "needs_auth" } }],
				[oauthIntegration],
			)(method, path);
		},
	});
	await plugin.ready();
	const pending = plugin.button("Auth").onPress();
	await flush();
	const starting = plugin.texts();
	assert.ok(starting.includes("Запуск входа…"));
	assert.equal(starting.some((text) => text.startsWith("Домен:")), false);
	assert.equal(plugin.button("Открыть браузер"), undefined);
	assert.equal(plugin.button("Копировать ссылку"), undefined);
	assert.ok(plugin.button("Отмена"));
	assert.equal(plugin.button("Auth"), undefined);
	assert.equal(plugin.external.length, 0);
	release();
	await pending;
	await flush();
	assert.ok(plugin.texts().includes("Домен: auth.example.com"));
	assert.ok(plugin.button("Открыть браузер"));
	assert.ok(plugin.button("Копировать ссылку"));
	assert.ok(!plugin.texts().join(" ").includes("SECRET-STATE-MM"));
	assert.equal(plugin.logs.length, 0);
});

test("Auth does not start OAuth if the selected MCP changed before the click", async () => {
	let mcpReads = 0;
	const plugin = create({
		handler: (method, path) => {
			if (method === "GET" && path === "/api/mcp") {
				mcpReads++;
				return {
					ok: true,
					status: 200,
					json: {
						data: [{
							name: "gitlab-mcp",
							status: { status: "needs_auth" },
							integrationID: mcpReads === 1 ? "i1" : "i2",
						}],
					},
				};
			}
			if (method === "GET" && path === "/api/integration")
				return { ok: true, status: 200, json: { data: [oauthIntegration] } };
			return { ok: false, status: 404, text: "" };
		},
	});
	await plugin.ready();
	await plugin.button("Auth").onPress();
	await flush();
	assert.equal(mcpReads, 2, "the selected MCP is reread before OAuth starts");
	assert.equal(plugin.calls.some((call) => call.method === "POST"), false);
	assert.ok(plugin.texts().some((text) => text.includes("Список изменился")));
});

test("manual browser and copy controls remain when automatic browser opening fails", async () => {
	const plugin = create({
		openExternalThrows: new Error("SECRET-OPEN-ERROR"),
		handler: (method, path) => {
			if (method === "POST" && path === "/api/integration/i1/connect/oauth")
				return {
					ok: true,
					status: 200,
					json: {
						data: {
							attemptID: "att-open-error",
							url: "https://gitlab.example.com/start?state=SECRET-STATE",
							mode: "auto",
						},
					},
				};
			return lists(
				[{ name: "gitlab-mcp", integrationID: "i1", status: { status: "needs_auth" } }],
				[oauthIntegration],
			)(method, path);
		},
	});
	await plugin.ready();
	await plugin.button("Auth").onPress();
	await flush();
	assert.ok(plugin.button("Открыть браузер"));
	assert.ok(plugin.button("Копировать ссылку"));
	assert.equal(plugin.logs.length, 0);
	assert.ok(!plugin.texts().join(" ").includes("SECRET-OPEN-ERROR"));
	assert.ok(!plugin.texts().join(" ").includes("SECRET-STATE"));
});

test("pasting a redirect URL completes the attempt without leaking the code", async () => {
	const redirect =
		"https://gitlab.example.com/callback?code=SECRET-CODE-42&state=SECRET-STATE-9";
	const connections = [];
	const plugin = create({
		prompt: redirect,
		handler: (method, path, body) => {
			if (method === "POST" && path === "/api/integration/i1/connect/oauth")
				return {
					ok: true,
					status: 200,
					json: {
						data: {
							attemptID: "att1",
							url: "https://gitlab.example.com/start?state=SECRET-STATE-9",
							mode: "auto",
							paste: true,
						},
					},
				};
			if (method === "POST" && path.endsWith("/complete")) {
				connections.push({
					type: "credential",
					method: "oauth",
					id: "cred1",
					label: "work",
				});
				return { ok: true, status: 204, text: "" };
			}
			if (method === "GET" && path.includes("/connect/oauth/att1"))
				return { ok: true, status: 200, json: { data: { status: "connected" } } };
			if (method === "GET" && path === "/api/mcp")
				return {
					ok: true,
					status: 200,
					json: {
						location: "/work",
						data: [
							{
								name: "gitlab-mcp",
								status: { status: "connected" },
								integrationID: "i1",
							},
						],
					},
				};
			if (method === "GET" && path === "/api/integration")
				return {
					ok: true,
					status: 200,
					json: {
						data: [
							{
								id: "i1",
								name: "GitLab",
								methods: [{ id: "m1", type: "oauth" }],
								connections,
							},
						],
					},
				};
			return { ok: false, status: 404, text: "" };
		},
	});
	await plugin.ready();
	await plugin.button("Auth").onPress();
	await flush();
	const paste = plugin.button("Вставить redirect URL");
	assert.ok(paste, "paste button is offered");
	await paste.onPress();
	await flush();
	const prompt = plugin.prompts.find((entry) => entry.prompt).prompt;
	assert.equal(prompt.secret, true);
	const complete = plugin.calls.find((call) => call.path.endsWith("/complete"));
	assert.equal(JSON.stringify(complete.body), JSON.stringify({ code: redirect }));
	assert.ok(plugin.texts().includes("Вход выполнен."));
	assert.ok(plugin.button("Unauth"));
	assert.ok(plugin.button("Unauth").onPress);
	assert.equal(plugin.copied.length, 0);
	assert.equal(plugin.logs.length, 0);
	for (const call of plugin.calls)
		assert.ok(!JSON.stringify(call.options || {}).includes("SECRET"));
	const rendered = plugin.texts().join(" ");
	assert.ok(!rendered.includes("SECRET-CODE-42"));
	assert.ok(!rendered.includes("SECRET-STATE-9"));
	assert.ok(!rendered.includes("/callback"));
});

test("a pasted redirect counts as a login only once the attempt says so", async () => {
	for (const [result, notice] of [["complete", "Вход выполнен."], ["failed", "Провайдер отклонил вход."]]) {
		let status = "pending";
		const plugin = create({
			prompt: "https://gitlab.example.com/callback?code=x",
			handler: (method, path) => {
				if (method === "POST" && path === "/api/integration/i1/connect/oauth")
					return { ok: true, status: 200, json: { data: { attemptID: "att1", url: "https://gitlab.example.com/start", mode: "auto", paste: true } } };
				if (method === "POST" && path.endsWith("/complete")) return { ok: true, status: 204, text: "" };
				if (method === "GET" && path.endsWith("/connect/oauth/att1")) return { ok: true, status: 200, json: { data: { status } } };
				return lists([{ name: "gitlab-mcp", status: { status: "needs_auth" }, integrationID: "i1" }], [oauthIntegration])(method, path);
			},
		});
		await plugin.ready();
		await plugin.button("Auth").onPress();
		await plugin.button("Вставить redirect URL").onPress();
		await flush();
		assert.ok(!plugin.texts().includes("Вход выполнен."));
		assert.equal(plugin.timers.size, 1);
		status = result;
		await plugin.fire();
		assert.ok(plugin.texts().includes(notice));
		assert.equal(plugin.timers.size, 0);
	}
});

test("a sole OAuth credential offers Unauth and deletes it after confirmation", async () => {
	let connections = [
		{ type: "credential", method: "oauth", id: "cred1", label: "work" },
	];
	const plugin = create({
		handler: (method, path, body) => {
			if (method === "DELETE" && path === "/api/credential/cred1") {
				connections = [];
				return { ok: true, status: 204, text: "" };
			}
			return lists(
				[
					{
						name: "gitlab-mcp",
						status: { status: "connected" },
						integrationID: "i1",
					},
				],
				[
					{
						id: "i1",
						name: "GitLab",
						methods: [{ id: "m1", type: "oauth" }],
						connections,
					},
				],
			)(method, path, body);
		},
	});
	await plugin.ready();
	assert.equal(plugin.button("Reauth").variant, "ghost");
	assert.equal(plugin.button("Reauth").h, 31);
	assert.equal(plugin.dialogSpec().radius, 11);
	assert.ok(plugin.render().some(n => n.props?.role === "heading" && n.props.weight === "semibold"));
	assert.ok(plugin.render().some(n=>n.props?.fill==="accent-subtle"));
	assert.ok(plugin.render().some(n=>n.name==="mcp-status-ready"));
	assert.ok(plugin.render().some(n=>n.props?.help==="Авторизован"));
	const unauth = plugin.button("Unauth");
	assert.ok(unauth);
	await unauth.onPress();
	await flush();
	const confirmation = plugin.prompts.find((entry) => entry.confirm).confirm;
	assert.equal(confirmation.destructive, true);
	assert.ok(confirmation.body.includes("gitlab-mcp"));
	assert.ok(confirmation.body.includes("других чатов"));
	assert.ok(
		plugin.calls.some(
			(call) => call.method === "DELETE" && call.path === "/api/credential/cred1",
		),
	);
	assert.ok(plugin.texts().includes("Выход выполнен."));
	assert.ok(plugin.button("Auth"), "the row offers Auth after the logout");
});

test("a schema error offers only Auth and reuses the label without logging out", async () => {
	const mcp = { name: "demo", integrationID: "i1", status: { status: "schema_error" } };
	const connections = [{ id: "old", type: "credential", method: "oauth", label: "work" }];
	const plugin = create({ handler: lists([mcp], [{ ...oauthIntegration, connections }]) });
	await plugin.ready();
	assert.equal(plugin.button("Unauth"), undefined);
	assert.equal(plugin.button("Reauth"), undefined);
	assert.ok(plugin.render().some(n=>n.props?.focusable && n.props.help==="Ошибка схемы сервера"));
	const auth = plugin.button("Auth");
	assert.equal(auth.size, "normal");
	assert.equal(auth.variant, "ghost");
	await auth.onPress();
	const post = plugin.calls.find((call) => call.method === "POST");
	assert.equal(post.body.label, "work");
	assert.equal(plugin.calls.some((call) => call.method === "DELETE"), false);
	connections.pop();
	await plugin.button("Обновить").onPress();
	assert.ok(plugin.button("Auth"));
	assert.equal(plugin.button("Reauth"), undefined);
});

test("refresh shows loading, reports malformed lists and recovers on retry", async () => {
	let hold;
	let phase = "ok";
	const plugin = create({ handler: (method, path) => {
		if (path === "/api/integration" && phase === "broken")
			return new Promise((resolve) => { hold = resolve; });
		return lists([{ name: "demo", integrationID: "i1", status: { status: "failed" } }], [oauthIntegration])(method, path);
	}});
	await plugin.ready();
	phase = "broken";
	const pending = plugin.button("Обновить").onPress();
	assert.equal(plugin.button("Обновить").loading, true);
	hold({ ok: true, json: { data: {} } });
	await pending;
	assert.equal(plugin.button("Обновить").loading, false);
	assert.equal(plugin.button("Auth"), undefined);
	assert.ok(plugin.texts().some((text) => text.includes("Не удалось прочитать")));
	phase = "ok";
	await plugin.button("Обновить").onPress();
	assert.ok(plugin.button("Auth"));
	assert.equal(plugin.button("Auth").variant, "ghost");
});

test("non-actionable integrations show names alone", async () => {
	const shared = create({
		handler: lists(
			[
				{ name: "one", status: { status: "connected" }, integrationID: "i1" },
				{ name: "two", status: { status: "connected" }, integrationID: "i1" },
			],
			[oauthIntegration],
		),
	});
	await shared.ready();
	assert.deepEqual(shared.texts().slice(1), ["one","two"]);
	assert.ok(shared.render().filter(n=>n.kind==="icon").length===1);
	assert.equal(shared.button("Auth"), undefined);
	assert.equal(shared.button("Unauth"), undefined);
	assert.equal(
		shared.calls.filter((call) => call.method !== "GET").length,
		0,
	);

	const manyAccounts = create({
		handler: lists(
			[
				{
					name: "gitlab-mcp",
					status: { status: "connected" },
					integrationID: "i1",
				},
			],
			[
				{
					id: "i1",
					name: "GitLab",
					methods: [{ id: "m1", type: "oauth" }],
					connections: [
						{ type: "credential", method: "oauth", id: "cred1" },
						{ type: "credential", method: "oauth", id: "cred2" },
					],
				},
			],
		),
	});
	await manyAccounts.ready();
	assert.deepEqual(manyAccounts.texts().slice(1), ["gitlab-mcp"]);
	assert.ok(manyAccounts.render().filter(n=>n.kind==="icon").length===1);

	const noOAuth = create({
		handler: lists(
			[
				{ name: "plain", status: { status: "connected" }, integrationID: "i1" },
			],
			[
				{
					id: "i1",
					name: "Plain",
					methods: [{ id: "k1", type: "key" }],
					connections: [],
				},
			],
		),
	});
	await noOAuth.ready();
	assert.deepEqual(noOAuth.texts().slice(1), ["plain"]);
	assert.ok(noOAuth.render().filter(n=>n.kind==="icon").length===1);

	const unlinked = create({
		handler: lists([{ name: "context7", status: { status: "connected" } }], []),
	});
	await unlinked.ready();
	assert.equal(unlinked.texts().includes("У MCP нет связи с интеграцией."), false);
});

test("closing the dialog cancels its attempt and deletes only that attempt", async () => {
	const plugin = create({
		handler: (method, path) => {
			if (method === "POST" && path === "/api/integration/i1/connect/oauth")
				return {
					ok: true,
					status: 200,
					json: {
						data: {
							attemptID: "att1",
							url: "https://auth.example.com/start",
							mode: "auto",
							paste: false,
						},
					},
				};
			if (method === "DELETE" && path.endsWith("/connect/oauth/att1"))
				return { ok: true, status: 204, text: "" };
			if (method === "GET" && path.includes("/connect/oauth/att1"))
				return { ok: true, status: 200, json: { data: { status: "pending" } } };
			return lists(
				[
					{
						name: "gitlab-mcp",
						status: { status: "needs_auth" },
						integrationID: "i1",
					},
				],
				[oauthIntegration],
			)(method, path);
		},
	});
	await plugin.ready();
	await plugin.button("Auth").onPress();
	await flush();
	assert.equal(plugin.timers.size, 1, "one poll is scheduled");
	plugin.dialogSpec().onDismiss();
	await flush();
	assert.ok(
		plugin.calls.some(
			(call) =>
				call.method === "DELETE" &&
				call.path === "/api/integration/i1/connect/oauth/att1",
		),
	);
	assert.equal(plugin.timers.size, 0);
	assert.equal(plugin.logs.length, 0);
});

test("closing the window drops a login that waits for the browser or is still starting", async () => {
	for (const starting of [false, true]) {
		let answer;
		const started = new Promise((resolve) => { answer = resolve; });
		const plugin = create({
			handler: async (method, path) => {
				if (method === "POST" && path === "/api/integration/i1/connect/oauth") {
					if (starting) await started;
					return { ok: true, status: 200, json: { data: { attemptID: "att1", url: "https://auth.example.com/start", mode: "auto" } } };
				}
				return lists([{ name: "gitlab-mcp", status: { status: "needs_auth" }, integrationID: "i1" }], [oauthIntegration])(method, path);
			},
		});
		await plugin.ready();
		void plugin.button("Auth").onPress();
		await flush();
		plugin.dispose("window-close");
		answer();
		await flush();
		assert.equal(plugin.timers.size, 0);
		assert.deepEqual(
			plugin.calls.filter((call) => call.method === "DELETE").map((call) => call.path),
			["/api/integration/i1/connect/oauth/att1"],
		);
		assert.equal(plugin.external.length, starting ? 0 : 1);
	}
});

test("the five minute limit stops polling and discards the attempt", async () => {
	let clock = 1000;
	const plugin = create({
		now: () => clock,
		handler: (method, path) => {
			if (method === "POST" && path === "/api/integration/i1/connect/oauth")
				return {
					ok: true,
					status: 200,
					json: {
						data: {
							attemptID: "att1",
							url: "https://auth.example.com/start",
							mode: "auto",
							paste: false,
						},
					},
				};
			if (method === "GET" && path.includes("/connect/oauth/att1"))
				return { ok: true, status: 200, json: { data: { status: "pending" } } };
			if (method === "DELETE" && path.includes("/connect/oauth/att1"))
				return { ok: true, status: 204, text: "" };
			return lists(
				[
					{
						name: "gitlab-mcp",
						status: { status: "needs_auth" },
						integrationID: "i1",
					},
				],
				[oauthIntegration],
			)(method, path);
		},
	});
	await plugin.ready();
	await plugin.button("Auth").onPress();
	await flush();
	clock += 5 * 60 * 1000 + 1;
	await plugin.fire();
	await flush();
	assert.ok(plugin.texts().includes("Пять минут истекли. Попытка отменена."));
	assert.ok(
		plugin.calls.some(
			(call) =>
				call.method === "DELETE" &&
				call.path === "/api/integration/i1/connect/oauth/att1",
		),
	);
	assert.equal(plugin.timers.size, 0);
});

function movable(options = {}) {
	const server = { status: "pending", complete: true, attempts: 0, hold: null, listHold: null };
	const rows = lists(
		[{ name: "gitlab-mcp", status: { status: "needs_auth" }, integrationID: "i1" }],
		[oauthIntegration],
	);
	const plugin = create({
		composerDirectory: "/a",
		prompt: "https://callback.example.com/?code=SECRET-CODE",
		...options,
		handler: (method, path) => {
			if (method === "POST" && path.endsWith("/connect/oauth")) {
				const attemptID = `att${++server.attempts}`;
				const response = {
					ok: true,
					status: 200,
					json: { data: { attemptID, url: "https://gitlab.example.com/oauth", mode: "auto", paste: true } },
				};
				return server.hold ? server.hold.then(() => response) : response;
			}
			if (method === "POST" && path.endsWith("/complete"))
				return { ok: server.complete, status: server.complete ? 204 : 500, text: "" };
			if (method === "DELETE") return { ok: true, status: 204, text: "" };
			if (path.includes("/connect/oauth/"))
				return server.down
					? { ok: false, status: 503, text: "" }
					: { ok: true, status: 200, json: { data: { status: server.status } } };
			if (path === "/api/mcp" && server.listHold)
				return server.listHold.then(() => rows(method, path));
			return rows(method, path);
		},
	});
	const directories = (matches = () => true) =>
		plugin.calls.filter(matches).map((call) => call.options.directory);
	const attemptCalls = (method) =>
		directories((call) => call.method === method && call.path.includes("/connect/oauth/"));
	const press = async (label) => {
		await plugin.button(label).onPress();
		await flush();
	};
	const login = async () => {
		await plugin.ready();
		await press("Auth");
	};
	return { plugin, server, directories, attemptCalls, press, login };
}

test("polling keeps the starting scope after the location changes", async () => {
	const { plugin, server, directories, attemptCalls, login } = movable();
	await login();
	plugin.setComposerDirectory("/b");
	await plugin.fire();
	assert.deepEqual(attemptCalls("GET"), ["/a"]);
	const before = plugin.calls.length;
	server.status = "complete";
	await plugin.fire();
	const after = plugin.calls.slice(before);
	assert.deepEqual(attemptCalls("GET"), ["/a", "/a"]);
	assert.ok(after.filter((call) => call.options.directory === "/a").length > 1);
	plugin.setComposerDirectory("/a");
	assert.ok(plugin.texts().includes("Вход выполнен."));
});

test("a login survives a few lost status answers and gives up after five in a row", async () => {
	const { plugin, server, attemptCalls, login } = movable();
	await login();
	server.down = true;
	for (let i = 0; i < 4; i++) await plugin.fire();
	server.down = false;
	server.status = "complete";
	await plugin.fire();
	assert.equal(attemptCalls("GET").length, 5);
	assert.ok(plugin.texts().includes("Вход выполнен."));

	const lost = movable();
	await lost.login();
	lost.server.down = true;
	for (let i = 0; i < 5; i++) await lost.plugin.fire();
	assert.equal(lost.plugin.timers.size, 0);
});

test("a redirect pasted after a session change completes the original attempt", async () => {
	const { plugin, attemptCalls, login } = movable({
		session: { id: "S1", serverId: "local", directory: "/a" },
	});
	await login();
	const paste = plugin.button("Вставить redirect URL");
	plugin.setSession({ id: "S2", serverId: "remote", directory: "/b" });
	plugin.setComposerDirectory("/b");
	plugin.emitRoutedChanged("S2");
	await flush();
	const before = plugin.calls.length;
	await paste.onPress();
	await flush();
	assert.deepEqual(attemptCalls("POST"), ["/a"]);
	const after = plugin.calls.slice(before);
	assert.ok(after.length > 0);
	assert.ok(after.every((call) => call.options.server === "local" && call.options.directory === "/a"));
});

test("a failed redirect completion after a location change reads status in the starting scope", async () => {
	const { plugin, server, attemptCalls, login } = movable();
	await login();
	const paste = plugin.button("Вставить redirect URL");
	server.complete = false;
	plugin.setComposerDirectory("/b");
	await paste.onPress();
	await flush();
	assert.deepEqual(attemptCalls("POST"), ["/a"]);
	assert.deepEqual(attemptCalls("GET"), ["/a"]);
	assert.ok(!plugin.texts().join(" ").includes("SECRET-CODE"));
	plugin.setComposerDirectory("/a");
	assert.ok(plugin.button("Вставить redirect URL"));
});

test("cancel after a location change deletes the attempt in its starting scope", async () => {
	const { plugin, attemptCalls, login } = movable();
	await login();
	const cancel = plugin.button("Отмена");
	plugin.setComposerDirectory("/b");
	cancel.onPress();
	await flush();
	assert.deepEqual(attemptCalls("DELETE"), ["/a"]);
	assert.equal(plugin.timers.size, 0);
});

test("the attempt timeout after a location change deletes in the starting scope", async () => {
	let now = 1000;
	const { plugin, attemptCalls, login } = movable({ now: () => now });
	await login();
	plugin.setComposerDirectory("/b");
	now += 5 * 60 * 1000;
	await plugin.fire();
	assert.deepEqual(attemptCalls("DELETE"), ["/a"]);
});

test("a location change while OAuth starts keeps the POST and late DELETE in the starting scope", async () => {
	const { plugin, server, directories, attemptCalls } = movable();
	let release;
	server.hold = new Promise((resolve) => {
		release = resolve;
	});
	await plugin.ready();
	const auth = plugin.button("Auth").onPress();
	plugin.setComposerDirectory("/b");
	await flush();
	assert.deepEqual(directories((call) => call.method === "POST"), ["/a"]);
	plugin.dialogSpec().onDismiss();
	release();
	await auth;
	await flush();
	assert.deepEqual(attemptCalls("DELETE"), ["/a"]);
});

test("a list refresh queued before a location change is repeated in the starting scope", async () => {
	const { plugin, server, directories } = movable();
	await plugin.ready();
	let release;
	server.listHold = new Promise((resolve) => {
		release = resolve;
	});
	const refresh = plugin.button("Обновить").onPress();
	const auth = plugin.button("Auth").onPress();
	const before = plugin.calls.length;
	plugin.setComposerDirectory("/b");
	release();
	await refresh;
	await auth;
	await flush();
	const reads = plugin.calls.slice(before).filter((call) => call.path === "/api/mcp");
	assert.ok(reads.some((call) => call.options.directory === "/a"));
	assert.deepEqual(directories((call) => call.method === "POST"), ["/a"]);
	plugin.setComposerDirectory("/a");
	assert.ok(plugin.button("Отмена"));
});

test("a repeated login captures the scope of its own start", async () => {
	const { plugin, directories, attemptCalls, press, login } = movable();
	await login();
	plugin.setComposerDirectory("/b");
	plugin.pill("S1");
	await flush();
	await press("Auth");
	assert.deepEqual(directories((call) => call.method === "POST"), ["/a", "/b"]);
	await plugin.fire();
	assert.deepEqual(attemptCalls("GET").sort(), ["/a", "/b"]);
	await press("Отмена");
	plugin.setComposerDirectory("/a");
	await press("Отмена");
	assert.deepEqual(attemptCalls("DELETE"), ["/b", "/a"]);
	await press("Auth");
	await plugin.fire();
	assert.deepEqual(attemptCalls("GET").slice(2), ["/a"]);
});

test("many MCPs live in a scrollable list", async () => {
	const rows = Array.from({ length: 30 }, (_, index) => ({
		name: "mcp-" + index,
		status: { status: "connected" },
	}));
	const plugin = create({ handler: lists(rows, []) });
	await plugin.ready();
	const nodes = walk(plugin.raw());
	const scroller = nodes.find(
		(node) => node.kind === "col" && node.props?.scrollY === true,
	);
	assert.ok(scroller, "scroll container exists");
	assert.equal(scroller.props.maxH, 360);
	assert.equal(scroller.props.shrink, true);
	assert.equal(scroller.props.minH, 0);
	const texts = plugin.texts();
	for (const row of rows) assert.ok(texts.includes(row.name));
});

test("does not repeat a title that only changes case", async () => {
	const plugin = create({
		handler: lists(
			[{ name: "context7", title: "Context7", status: { status: "connected" } }],
			[],
		),
	});
	await plugin.ready();
	const texts = plugin.texts();
	assert.ok(texts.includes("context7"));
	assert.equal(texts.some((text) => text.includes("·")), false);
});

test("errors with saved credentials offer Auth and expose only a safe reason", async () => {
	for (const [status, message] of [["failed", "Срок действия токена истёк"], ["needs_auth", "Требуется авторизация"]]) {
		const h=create({handler:lists([{name:"demo",integrationID:"i1",status:{status,error:status==="failed"?"token expired SECRET-123":undefined}}],
			[{...oauthIntegration,connections:[{id:"old",type:"credential",method:"oauth"}]}])});
		await h.ready();
		assert.ok(h.button("Auth"));
		assert.ok(!h.button("Reauth") && !h.button("Unauth"));
		assert.ok(h.render().some(n=>n.props?.help===message && n.props.focusable));
		assert.ok(!JSON.stringify(h.raw()).includes("SECRET-123"));
	}
});

test("Auth starts a direct selected-MCP attempt even when the host picker is available", async () => {
	for (const status of ["needs_auth", "failed"]) {
		const commands = [];
		const attemptURL = `https://auth.example.com/${status}`;
		const plugin = create({
			commands: { Run: (...args) => { commands.push(args); return true; } },
			handler: (method, path, body) => {
				if (method === "POST" && path === "/api/integration/i1/connect/oauth")
					return {
						ok: true,
						status: 200,
						json: { data: { attemptID: `att-${status}`, url: attemptURL, mode: "auto" } },
					};
				return lists(
					[{ name: "mm-mcp", integrationID: "i1", status: { status } }],
					[oauthIntegration],
				)(method, path, body);
			},
		});
		await plugin.ready();
		await plugin.button("Auth").onPress();
		assert.deepEqual(commands, []);
		assert.equal(
			plugin.calls.filter((call) => call.method === "POST").length,
			1,
		);
		assert.deepEqual(plugin.external, [attemptURL]);
	}
});

test("Reauth stays on the selected credential even when the host picker is available", async () => {
	const commands = [];
	const connections = [{ id: "saved", type: "credential", method: "oauth", label: "work" }];
	const attemptURL = "https://auth.example.com/reauth";
	const plugin = create({
		commands: { Run: id => { commands.push(id); return true; } },
		handler: (method, path, body) => {
			if (method === "POST" && path === "/api/integration/i1/connect/oauth")
				return {
					ok: true,
					status: 200,
					json: { data: { attemptID: "att-reauth", url: attemptURL, mode: "auto" } },
				};
			return lists(
				[{ name: "mm-mcp", integrationID: "i1", status: { status: "connected" } }],
				[{ ...oauthIntegration, connections }],
			)(method, path, body);
		},
	});
	await plugin.ready();
	await plugin.button("Reauth").onPress();
	assert.deepEqual(commands, []);
	assert.equal(plugin.calls.find(call => call.method === "POST").body.label, "work");
	assert.ok(!plugin.calls.some(call => call.method === "DELETE"));
	assert.deepEqual(plugin.external, [attemptURL]);
});
