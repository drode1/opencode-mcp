const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");

const root = join(__dirname, "..");
const pluginDir = join(root, "plugins", "mcp-auth");
const source = readFileSync(join(pluginDir, "init.js"), "utf8");

const ui = {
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
	const opens = [];
	const external = [];
	const copied = [];
	const logs = [];
	const timers = new Map();
	let sequence = 0;
	let pillSpec;
	let dialogSpec;
	const refreshes = { pill: 0, dialog: 0 };
	const services = {
		I18n: { T: (key) => catalog[key] ?? key },
		Dialog: {
			Open: (id, data) => opens.push([id, data]),
			Close: () => {},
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
			Get: (id) => (id === (options.session ?? session).id ? options.session ?? session : null),
			Changed: { Connect: () => {} },
			RoutedChanged: { Connect: () => {} },
		},
		Server: {
			EncodeUri: encodeURIComponent,
			RequestAsync: async (method, path, body, options) => {
				calls.push({ method, path, body, options });
				return handler(method, path, body);
			},
		},
		Composer: {
			Directory: () => options.composerDirectory ?? "/work",
		},
		System: {
			Now: now,
			OpenExternal: (url) => external.push(url),
			CopyText: (text) => copied.push(text),
		},
	};
	const module = { exports: {} };
	runInNewContext(
		source,
		{
			module,
			console: {
				log: (...args) => logs.push(args),
				warn: (...args) => logs.push(args),
				error: (...args) => logs.push(args),
				info: (...args) => logs.push(args),
			},
			require: (id) => {
				if (id === "@opencode/plugin") return { defineWindow: (fn) => fn };
				if (id === "@opencode/ui") return ui;
				throw new Error(`Unknown module: ${id}`);
			},
			setTimeout: (fn, ms) => {
				const id = ++sequence;
				timers.set(id, { fn, ms });
				return id;
			},
			clearTimeout: (id) => {
				timers.delete(id);
			},
			URL,
		},
		{ filename: join(pluginDir, "init.js") },
	);
	const setup = module.exports;
	setup({
		GetService: (name) => {
			if (!(name in services)) throw new Error(`Unknown service: ${name}`);
			return services[name];
		},
		AddComposerPill: (spec) => {
			pillSpec = spec;
			return {
				Refresh: () => {
					refreshes.pill++;
				},
			};
		},
		AddDialog: (spec) => {
			dialogSpec = spec;
			return {
				Refresh: () => {
					refreshes.dialog++;
				},
			};
		},
		AddCommand: () => {},
	});
	const view = {
		dark: false,
		Handler: (fn) => fn,
		Memo: (key, version, build) => build(),
	};
	const raw = () => dialogSpec.render(view, { data: { sessionId: session.id } });
	const render = () => walk(raw());
	return {
		calls,
		prompts,
		opens,
		external,
		copied,
		logs,
		timers,
		refreshes,
		pill: (id) => pillSpec.show({ sessionId: id }),
		pillSpec: () => pillSpec,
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
			pillSpec.show({ sessionId: session.id });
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

test("pill counts every MCP of the location and shows a question mark before the answer", async () => {
	const loading = create({ handler: () => new Promise(() => {}) });
	assert.equal(loading.pill("S1").label, "? mcp's");
	assert.equal(loading.pill("missing").label, "? mcp's");

	const empty = create({ handler: lists([], []) });
	await empty.ready();
	assert.equal(empty.pill("S1").label, "0 mcp's");
	assert.ok(empty.texts().includes("В этом каталоге нет MCP: /work"));
	assert.ok(empty.button("Обновить"));

	const three = create({
		handler: lists(
			[
				{ name: "a", status: { status: "connected" } },
				{ name: "b", status: { status: "disabled" } },
				{ name: "c", status: { status: "failed" } },
			],
			[],
		),
	});
	await three.ready();
	assert.equal(three.pill("S1").label, "3 mcp's");

	const broken = create({
		handler: () => ({ ok: false, status: 503, text: "" }),
	});
	await broken.ready();
	assert.equal(broken.pill("S1").label, "? mcp's");
	assert.ok(broken.texts().includes("Не удалось прочитать список MCP. Нажмите «Обновить»."));
});

test("falls back to the composer directory when the session has none", async () => {
	const plugin = create({
		session: { id: "S1", serverId: "local" },
		composerDirectory: "/from-composer",
		handler: lists([], []),
	});
	await plugin.ready();
	await plugin.texts();
	const list = plugin.calls.find((call) => call.path === "/api/mcp");
	assert.equal(list.options.directory, "/from-composer");
	assert.ok(plugin.texts().includes("В этом каталоге нет MCP: /from-composer"));
});

test("an English catalog shows the same counter format", async () => {
	const english = create({
		lang: "en",
		handler: lists([{ name: "a", status: { status: "connected" } }], []),
	});
	await english.ready();
	assert.equal(english.pill("S1").label, "1 mcp's");
	assert.ok(english.texts().includes("a"));
	assert.equal(english.texts().includes("The MCP has no integration link."), false);
});

test("a single OAuth method with needs_auth offers Auth and starts the browser attempt", async () => {
	const attemptURL =
		"https://gitlab.example.com/oauth/authorize?client_id=abc&state=SECRET-STATE-777";
	const plugin = create({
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
	assert.equal(plugin.button("Auth").loading, true);
	assert.ok(plugin.buttons().every((button) => button.size === "normal"));
	const texts = plugin.texts();
	assert.ok(texts.includes("Домен: gitlab.example.com"));
	assert.ok(plugin.button("Открыть браузер"));
	plugin.button("Открыть браузер").onPress();
	assert.deepEqual(plugin.external, [attemptURL]);
	assert.equal(plugin.copied.length, 0, "the link is never copied automatically");
	assert.ok(!texts.join(" ").includes("SECRET-STATE-777"));
	assert.equal(plugin.logs.length, 0);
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

test("a schema error keeps OAuth controls and reauth reuses the label without logging out", async () => {
	const mcp = { name: "demo", integrationID: "i1", status: { status: "schema_error" } };
	const connections = [{ id: "old", type: "credential", method: "oauth", label: "work" }];
	const plugin = create({ handler: lists([mcp], [{ ...oauthIntegration, connections }]) });
	await plugin.ready();
	assert.ok(plugin.button("Unauth"));
	assert.equal(plugin.button("Auth"), undefined);
	const reauth = plugin.button("Reauth");
	assert.equal(reauth.size, "normal");
	assert.equal(reauth.fill, "status-success");
	await reauth.onPress();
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
	assert.equal(plugin.button("Auth").fill, "status-success");
});

test("an ambiguous integration link disables the action and shows the reason", async () => {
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
	assert.equal(shared.button("Недоступно"), undefined);
	assert.ok(shared.texts().includes("Интеграция общая для нескольких MCP."));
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
	assert.equal(manyAccounts.button("Недоступно"), undefined);
	assert.ok(manyAccounts.texts().includes("У интеграции несколько аккаунтов."));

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
	assert.equal(noOAuth.button("Недоступно"), undefined);
	assert.ok(noOAuth.texts().includes("У интеграции нет OAuth-метода."));

	const unlinked = create({
		handler: lists([{ name: "context7", status: { status: "connected" } }], []),
	});
	await unlinked.ready();
	assert.equal(unlinked.button("Недоступно"), undefined);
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

test("the catalogs and the manifests agree", () => {
	const ru = JSON.parse(readFileSync(join(pluginDir, "locales", "ru.json"), "utf8"));
	const en = JSON.parse(readFileSync(join(pluginDir, "locales", "en.json"), "utf8"));
	assert.deepEqual(Object.keys(ru).sort(), Object.keys(en).sort());
	assert.equal(ru.auth, "Auth");
	assert.equal(en.auth, "Auth");
	assert.equal(ru.unauth, "Unauth");
	assert.equal(en.unauth, "Unauth");
	assert.equal(ru.pill, en.pill);
	const manifest = readFileSync(join(pluginDir, "plugin.toml"), "utf8");
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	assert.equal(pkg.name, "@eremezov/mcp-auth");
	const version = pkg.version;
	assert.equal(pkg.type, "commonjs");
	assert.match(manifest, new RegExp('version = "' + version.replaceAll(".", "\.") + '"'));
	assert.match(manifest, /contract = "1\.15"/);
	assert.match(manifest, /id = "mcp-auth"/);
	assert.doesNotMatch(manifest, /\[\[stores\]\]/);
});
