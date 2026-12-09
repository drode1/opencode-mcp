const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const POLL_MS = 500;
const ATTEMPT_LIMIT_MS = 5 * 60 * 1000;
const STATUS_KEYS = {
	connected: "statusConnected",
	needs_auth: "statusNeedsAuth",
	failed: "statusFailed",
	disabled: "statusDisabled",
};

module.exports = plugin.defineWindow((ctx) => {
	const i18n = ctx.GetService("I18n");
	const dialogs = ctx.GetService("Dialog");
	const sessions = ctx.GetService("Sessions");
	const server = ctx.GetService("Server");
	const system = ctx.GetService("System");
	const composer = ctx.GetService("Composer");
	const states = new Map();
	const attempts = new Map();

	function tr(key, args) {
		const text = i18n.T(key, args);
		const value = typeof text === "string" ? text : key;
		if (!args) return value;
		return value.replace(/\{\{(\w+)\}\}/g, (all, name) =>
			args[name] === undefined || args[name] === null
				? all
				: String(args[name]),
		);
	}

	const scopeKey = (session) => JSON.stringify([session.serverId, session.directory]);
	const scopeOf = (session) => {
		const directory = composer.Directory() || session.directory;
		return {
			...(session.serverId ? { server: session.serverId } : {}),
			...(directory ? { directory } : {}),
		};
	};
	const integrationPath = (integrationID) =>
		`/api/integration/${server.EncodeUri(integrationID)}`;
	const attemptPath = (attempt) =>
		`${integrationPath(attempt.integrationID)}/connect/oauth/${server.EncodeUri(attempt.attemptID)}`;
	const statusText = (status) => tr(STATUS_KEYS[status] ?? "statusUnknown");
	const rowsOf = (session) => stateFor(session).rows || [];

	async function request(session, method, path, body) {
		try {
			return await server.RequestAsync(method, path, body, scopeOf(session));
		} catch {
			return null;
		}
	}

	function ensureState(session) {
		const key = scopeKey(session);
		let state = states.get(key);
		if (!state) {
			state = {
				loading: false,
				error: false,
				rows: null,
				started: false,
				notice: null,
			};
			states.set(key, state);
		}
		return state;
	}

	function stateFor(session) {
		const state = ensureState(session);
		if (!state.started) {
			state.started = true;
			requestLists(session, state);
		}
		return state;
	}

	function requestLists(session, state) {
		state.loading = true;
		return refreshLists(session).finally(() => {
			if (states.get(scopeKey(session)) !== state) return;
			state.loading = false;
			pill.Refresh();
			dialog.Refresh();
		});
	}

	async function refreshLists(session) {
		const key = scopeKey(session);
		const state = stateFor(session);
		try {
			const rows = await readRows(session);
			if (states.get(key) !== state) return null;
			state.rows = rows;
			state.error = false;
			return rows;
		} catch {
			if (states.get(key) === state) state.error = true;
			return null;
		} finally {
			pill.Refresh();
			dialog.Refresh();
		}
	}

	async function readRows(session) {
		const [mcps, integrations] = await Promise.all([
			request(session, "GET", "/api/mcp"),
			request(session, "GET", "/api/integration"),
		]);
		if (!mcps || !mcps.ok || !Array.isArray(mcps.json?.data))
			throw Error("mcp list unavailable");
		if (!integrations || !integrations.ok || !Array.isArray(integrations.json?.data))
			throw Error("integration list unavailable");
		return resolveRows(mcps.json.data, integrations.json.data);
	}

	function resolveRows(mcps, integrations) {
		const byId = new Map();
		for (const integration of integrations)
			if (integration && typeof integration.id === "string")
				byId.set(integration.id, integration);
		const perIntegration = new Map();
		for (const mcp of mcps) {
			const id = mcp && typeof mcp.integrationID === "string" ? mcp.integrationID : null;
			if (id) perIntegration.set(id, (perIntegration.get(id) || 0) + 1);
		}
		return mcps.map((mcp) => {
			const name = mcp && typeof mcp.name === "string" ? mcp.name : "";
			const title = mcp && typeof mcp.title === "string" ? mcp.title : null;
			const status =
				mcp && mcp.status && typeof mcp.status.status === "string"
					? mcp.status.status
					: "unknown";
			const integrationID =
				mcp && typeof mcp.integrationID === "string" ? mcp.integrationID : null;
			const row = {
				name,
				title,
				status,
				integrationID,
				methodID: null,
				credentialID: null,
				oldCredentialID: null,
				label: null,
				action: null,
				reason: null,
			};
			if (!integrationID || !byId.has(integrationID))
				return { ...row, reason: "reasonNoIntegration" };
			if ((perIntegration.get(integrationID) || 0) > 1)
				return { ...row, reason: "reasonShared" };
			const integration = byId.get(integrationID);
			const methods = Array.isArray(integration.methods) ? integration.methods : [];
			const oauth = methods.filter((method) => method && method.type === "oauth");
			if (oauth.length === 0) return { ...row, reason: "reasonNoOAuth" };
			if (methods.length > 1)
				return {
					...row,
					reason:
						oauth.length > 1 ? "reasonManyMethods" : "reasonOtherMethods",
				};
			const method = oauth[0];
			const methodID = method.id ?? method.methodID ?? null;
			if (!methodID) return { ...row, reason: "reasonUnsupported" };
			if (method.form || method.required || method.requiresForm)
				return { ...row, reason: "reasonForm" };
			const connections = Array.isArray(integration.connections)
				? integration.connections
				: [];
			const credentials = connections.filter(
				(connection) =>
					connection &&
					connection.type === "credential" &&
					connection.method === "oauth",
			);
			if (credentials.length > 1)
				return { ...row, reason: "reasonManyAccounts" };
			if (connections.length > credentials.length)
				return { ...row, reason: "reasonUnsupported" };
			if (status === "disabled") return { ...row, reason: "reasonDisabled" };
			if (!STATUS_KEYS[status]) return { ...row, reason: "reasonUnknown" };
			const credential = credentials[0];
			if (credential && typeof credential.id !== "string")
				return { ...row, reason: "reasonUnsupported" };
			if (credential) {
				const needsAuth =
					status === "needs_auth" ||
					credential.status === "needs_auth" ||
					credential.needsAuth === true;
				if (needsAuth)
					return {
						...row,
						methodID,
						action: "auth",
						label: credential.label ?? null,
						oldCredentialID: credential.id,
						reason: "reasonReauth",
					};
				return {
					...row,
					methodID,
					action: "unauth",
					label: credential.label ?? null,
					credentialID: credential.id,
				};
			}
			if (status === "failed") return { ...row, methodID, reason: "reasonFailed" };
			return { ...row, methodID, action: "auth" };
		});
	}

	function targetOf(raw) {
		if (typeof raw !== "string") return null;
		let target;
		try {
			target = new URL(raw);
		} catch {
			return null;
		}
		if (target.protocol !== "https:" || !target.hostname) return null;
		return target;
	}

	function notify(session, key) {
		stateFor(session).notice = key;
	}

	function clearTimer(attempt) {
		if (attempt.timer !== null) {
			clearTimeout(attempt.timer);
			attempt.timer = null;
		}
	}

	async function discard(session, integrationID, attemptID) {
		await request(
			session,
			"DELETE",
			`${integrationPath(integrationID)}/connect/oauth/${server.EncodeUri(attemptID)}`,
		);
	}

	function schedule(key, session, attempt) {
		if (attempt.timer !== null) return;
		attempt.timer = setTimeout(() => {
			attempt.timer = null;
			void poll(key, session, attempt);
		}, POLL_MS);
	}

	async function readStatus(session, attempt) {
		if (!attempt.attemptID) return null;
		const response = await request(session, "GET", attemptPath(attempt));
		const data = response && response.ok ? response.json?.data : undefined;
		return data && typeof data.status === "string" ? data.status : null;
	}

	async function startAuth(session, row) {
		const key = scopeKey(session);
		if (attempts.has(key)) return;
		stateFor(session).notice = null;
		const attempt = {
			session,
			integrationID: row.integrationID,
			methodID: row.methodID,
			label: row.label,
			oldCredentialID: row.oldCredentialID,
			attemptID: null,
			url: "",
			domain: "",
			mode: "auto",
			paste: false,
			startedAt: system.Now(),
			status: "starting",
			inflight: false,
			timer: null,
		};
		attempts.set(key, attempt);
		dialog.Refresh();
		const body = { methodID: row.methodID };
		if (row.label) body.label = row.label;
		const response = await request(
			session,
			"POST",
			`${integrationPath(row.integrationID)}/connect/oauth`,
			body,
		);
		if (attempts.get(key) !== attempt) {
			if (response && response.ok && response.json?.data?.attemptID)
				await discard(
					session,
					row.integrationID,
					response.json.data.attemptID,
				);
			return;
		}
		const data = response && response.ok ? response.json?.data : undefined;
		const target = data ? targetOf(data.url) : null;
		const mode =
			data && (data.mode === "auto" || data.mode === "code") ? data.mode : null;
		if (
			!data ||
			!target ||
			!mode ||
			typeof data.attemptID !== "string" ||
			!data.attemptID
		) {
			attempts.delete(key);
			notify(session, "startFailed");
			dialog.Refresh();
			return;
		}
		attempt.attemptID = data.attemptID;
		attempt.url = target.href;
		attempt.domain = target.hostname;
		attempt.mode = mode;
		attempt.paste = data.paste === true;
		attempt.status = "pending";
		dialog.Refresh();
		if (mode === "auto") schedule(key, session, attempt);
	}

	async function poll(key, session, attempt) {
		if (
			attempts.get(key) !== attempt ||
			attempt.status !== "pending" ||
			attempt.inflight
		)
			return;
		if (system.Now() - attempt.startedAt >= ATTEMPT_LIMIT_MS) {
			await stop(key, session, attempt, "attemptTimeout");
			return;
		}
		attempt.inflight = true;
		let again = false;
		try {
			const response = await request(session, "GET", attemptPath(attempt));
			const data = response && response.ok ? response.json?.data : undefined;
			if (!data) throw Error("attempt status unavailable");
			if (data.paste === true) attempt.paste = true;
			const status = typeof data.status === "string" ? data.status : "pending";
			if (status === "pending") again = true;
			else if (status === "failed" || status === "expired") {
				await stop(
					key,
					session,
					attempt,
					status === "failed" ? "attemptFailed" : "attemptExpired",
				);
				return;
			} else await finish(key, session, attempt);
		} catch {
			if (attempts.get(key) === attempt) {
				attempts.delete(key);
				notify(session, "pollFailed");
			}
		} finally {
			attempt.inflight = false;
			dialog.Refresh();
			if (again && attempts.get(key) === attempt && attempt.status === "pending")
				schedule(key, session, attempt);
		}
	}

	async function stop(key, session, attempt, noticeKey) {
		clearTimer(attempt);
		if (attempts.get(key) === attempt) attempts.delete(key);
		if (attempt.attemptID)
			await discard(session, attempt.integrationID, attempt.attemptID);
		if (noticeKey) notify(session, noticeKey);
		dialog.Refresh();
	}

	async function finish(key, session, attempt) {
		clearTimer(attempt);
		attempt.status = "done";
		if (attempts.get(key) === attempt) attempts.delete(key);
		await refreshLists(session);
		await dropPrevious(session, attempt);
		notify(session, "attemptDone");
		dialog.Refresh();
	}

	async function dropPrevious(session, attempt) {
		const previous = attempt.oldCredentialID;
		if (!previous) return;
		const current = rowsOf(session).find(
			(row) => row.integrationID === attempt.integrationID,
		);
		if (
			!current ||
			current.action !== "unauth" ||
			!current.credentialID ||
			current.credentialID === previous
		)
			return;
		const response = await request(
			session,
			"DELETE",
			`/api/credential/${server.EncodeUri(previous)}`,
		);
		if (response && response.ok) await refreshLists(session);
	}

	async function submit(key, session, attempt, code) {
		if (
			attempts.get(key) !== attempt ||
			!attempt.attemptID ||
			attempt.status !== "pending"
		)
			return;
		attempt.status = "completing";
		dialog.Refresh();
		const response = await request(
			session,
			"POST",
			`${attemptPath(attempt)}/complete`,
			{ code },
		);
		if (attempts.get(key) !== attempt) return;
		if (!response || !response.ok) {
			const status = await readStatus(session, attempt);
			if (
				status &&
				status !== "pending" &&
				status !== "failed" &&
				status !== "expired"
			) {
				await finish(key, session, attempt);
				return;
			}
			attempt.status = "pending";
			notify(session, "completeFailed");
			dialog.Refresh();
			if (attempt.mode === "auto") schedule(key, session, attempt);
			return;
		}
		const status = await readStatus(session, attempt);
		if (status === "failed" || status === "expired") {
			await stop(key, session, attempt, "completeFailed");
			return;
		}
		await finish(key, session, attempt);
	}

	async function pasteCode(session, attempt) {
		const value = await dialogs.PromptAsync({
			title: tr("pasteTitle"),
			body: tr("pasteBody"),
			placeholder: tr("pastePlaceholder"),
			confirmLabel: tr("pasteConfirm"),
			cancelLabel: tr("cancel"),
			secret: true,
		});
		if (value === null || value === undefined) return;
		const code = String(value).trim();
		if (!code) return;
		await submit(scopeKey(session), session, attempt, code);
	}

	function cancelAttempt(session, noticeKey) {
		const key = scopeKey(session);
		const attempt = attempts.get(key);
		if (!attempt) return;
		void stop(key, session, attempt, noticeKey);
	}

	async function signOut(session, row) {
		const confirmed = await dialogs.ConfirmAsync({
			title: tr("unauthTitle"),
			body: tr("unauthBody", { name: row.name }),
			confirmLabel: tr("unauth"),
			cancelLabel: tr("cancel"),
			destructive: true,
		});
		if (!confirmed) return;
		stateFor(session).notice = null;
		await refreshLists(session);
		const current = rowsOf(session).find(
			(candidate) =>
				candidate.integrationID === row.integrationID &&
				candidate.name === row.name,
		);
		if (
			!current ||
			current.action !== "unauth" ||
			current.credentialID !== row.credentialID
		) {
			notify(session, "changed");
			dialog.Refresh();
			return;
		}
		await request(
			session,
			"DELETE",
			`/api/credential/${server.EncodeUri(row.credentialID)}`,
		);
		await refreshLists(session);
		const kept = rowsOf(session).some(
			(candidate) => candidate.credentialID === row.credentialID,
		);
		notify(session, kept ? "unauthFailed" : "unauthDone");
		dialog.Refresh();
	}

	const open = (sessionId) => {
		const session = sessions.Get(sessionId);
		if (session) {
			const state = ensureState(session);
			state.notice = null;
			state.started = true;
			requestLists(session, state);
		}
		dialogs.Open("servers", { sessionId });
	};

	const pill = ctx.AddComposerPill({
		id: "servers",
		show: ({ sessionId }) => {
			const session = sessions.Get(sessionId);
			if (!session) return { label: tr("pill", { count: "?" }), title: tr("title") };
			const state = stateFor(session);
			const count = state.rows ? state.rows.length : "?";
			return { label: tr("pill", { count }), title: tr("title") };
		},
		run: ({ sessionId }) => open(sessionId),
	});

	function rowNode(view, session, row) {
		const name =
			row.title && row.title !== row.name
				? `${row.name} · ${row.title}`
				: row.name;
		const details = [
			ui.text(name, { size: 14.52, weight: "semibold" }),
			ui.text(statusText(row.status), { size: 12 }),
		];
		if (row.reason) details.push(ui.text(tr(row.reason), { size: 12 }));
		const action = row.action === "auth" || row.action === "unauth" ? row.action : null;
		const control = action
			? ui.button({
					text: tr(action),
					onPress: view.Handler(() =>
						action === "auth" ? startAuth(session, row) : signOut(session, row),
					),
				})
			: ui.button({
					text: tr("unavailable"),
					disabled: true,
					help: row.reason ? tr(row.reason) : undefined,
				});
		return ui.row({ w: "full", gap: 8, align: "center", shrink: false }, [
			ui.col({ gap: 2, shrink: true, minW: 0 }, details),
			ui.spacer(),
			control,
		]);
	}

	function attemptNode(view, session, attempt) {
		const nodes = [
			ui.text(tr("attemptDomain", { domain: attempt.domain }), {
				size: 14.52,
				weight: "semibold",
			}),
		];
		if (attempt.status !== "done")
			nodes.push(ui.text(tr("attemptPending"), { size: 12 }));
		const controls = [
			ui.button({
				text: tr("openBrowser"),
				disabled: !attempt.url,
				onPress: view.Handler(() => system.OpenExternal(attempt.url)),
			}),
			ui.button({
				text: tr("copyLink"),
				disabled: !attempt.url,
				onPress: view.Handler(() => system.CopyText(attempt.url)),
			}),
		];
		if (attempt.paste || attempt.mode === "code")
			controls.push(
				ui.button({
					text: tr("paste"),
					onPress: view.Handler(() => pasteCode(session, attempt)),
				}),
			);
		controls.push(
			ui.button({
				text: tr("cancel"),
				onPress: view.Handler(() => cancelAttempt(session, null)),
			}),
		);
		nodes.push(ui.row({ gap: 8, align: "center", shrink: false }, controls));
		return ui.col({ w: "full", gap: 6, shrink: false }, nodes);
	}

	const dialog = ctx.AddDialog({
		id: "servers",
		title: tr("title"),
		size: "normal",
		onDismiss: () => {
			for (const [key, attempt] of [...attempts])
				void stop(key, attempt.session, attempt, null);
		},
		render: (view, props) => {
			const session = sessions.Get(props?.data?.sessionId);
			const header = ui.dialogHeader({ title: tr("title") });
			if (!session)
				return ui.col({ w: "full", gap: 8, px: 16, py: 8 }, [
					header,
					ui.text(tr("missing"), { size: 14.52 }),
				]);
			const state = stateFor(session);
			const attempt = attempts.get(scopeKey(session));
			const body = [];
			if (state.notice) body.push(ui.text(tr(state.notice), { size: 12 }));
			if (!state.rows && state.loading)
				body.push(
					ui.row({ gap: 8, align: "center" }, [
						ui.loader({ w: 16, h: 16 }),
						ui.text(tr("loading"), { size: 14.52 }),
					]),
				);
			else if (!state.rows && state.error)
				body.push(ui.text(tr("error"), { size: 14.52 }));
			else if (state.rows && state.rows.length === 0)
				body.push(
					ui.text(
						tr("empty", {
							dir: composer.Directory() || session.directory || "?",
						}),
						{ size: 14.52 },
					),
				);
			if (state.rows)
				for (const row of state.rows) body.push(rowNode(view, session, row));
			if (attempt) body.push(attemptNode(view, session, attempt));
			const footer = ui.row(
				{ justify: "end", shrink: false, gap: 8, px: 16, py: 8 },
				[
					ui.button({
						text: tr("refresh"),
						onPress: view.Handler(() => {
							const current = stateFor(session);
							current.notice = null;
							requestLists(session, current);
						}),
					}),
				],
			);
			return ui.col({ w: "full" }, [
				header,
				ui.col(
					{
						scrollY: true,
						maxH: 360,
						shrink: true,
						minH: 0,
						px: 16,
						py: 8,
						gap: 6,
					},
					body,
				),
				footer,
			]);
		},
	});

	const redraw = () => {
		pill.Refresh();
		dialog.Refresh();
	};
	sessions.Changed.Connect(redraw);
	sessions.RoutedChanged.Connect(redraw);
});
