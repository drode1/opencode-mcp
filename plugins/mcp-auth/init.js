const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const POLL_MS = 500;
const POLL_FAILURES = 5;
const ATTEMPT_LIMIT_MS = 5 * 60 * 1000;
const KNOWN_STATUSES = new Set(["connected", "pending", "needs_auth", "failed", "disabled"]);

module.exports = plugin.defineWindow((ctx) => {
	const i18n = ctx.GetService("I18n");
	const dialogs = ctx.GetService("Dialog");
	const sessions = ctx.GetService("Sessions");
	const server = ctx.GetService("Server");
	const system = ctx.GetService("System");
	const composer = ctx.GetService("Composer");
	const states = new Map();
	const attempts = new Map();
	let activeSessionId = null;
	let activeScopeKey = null;
	let lastRoutedSessionId = null;
	let lastRoutedScopeKey = null;
	let counterRefreshQueued = false;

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

	const scopeOf = (session) => {
		const directory = composer.Directory() || session.directory;
		return {
			...(session.serverId ? { server: session.serverId } : {}),
			...(directory ? { directory } : {}),
		};
	};
	const scopeKey = (session) => JSON.stringify(scopeOf(session));
	const integrationPath = (integrationID) =>
		`/api/integration/${server.EncodeUri(integrationID)}`;
	const attemptPath = ({ integrationID, attemptID }) =>
		`${integrationPath(integrationID)}/connect/oauth/${server.EncodeUri(attemptID)}`;
	const button = (props) => ui.button({ size: "normal", h: 31, ...props });

	async function request(session, method, path, body, scope = scopeOf(session)) {
		try {
			return await server.RequestAsync(method, path, body, scope);
		} catch {
			return null;
		}
	}

	function ensureState(session) {
		const key = scopeKey(session);
		let state = states.get(key);
		if (!state) {
			state = {
				key,
				scope: scopeOf(session),
				loading: false,
				error: false,
				rows: null,
				started: false,
				refreshAgain: false,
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

	function requestLists(session, state, force = false) {
		if (state.loading) {
			if (force) state.refreshAgain = true;
			return state.pending;
		}
		state.loading = true;
		const pending = readRows(session, state.scope).then((rows) => {
			state.rows = rows;
			state.error = false;
			return rows;
		}).catch(() => {
			state.rows = null;
			state.error = true;
			return null;
		});
		state.pending = pending.then((rows) => {
			state.loading = false;
			if (state.refreshAgain) {
				state.refreshAgain = false;
				return requestLists(session, state);
			}
			pill.Refresh();
			dialog.Refresh();
			return rows;
		});
		return state.pending;
	}

	function refreshLists(session) {
		return requestLists(session, ensureState(session), true);
	}

	async function readRows(session, scope) {
		const [mcps, integrations] = await Promise.all([
			request(session, "GET", "/api/mcp", undefined, scope),
			request(session, "GET", "/api/integration", undefined, scope),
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
			const status =
				mcp && mcp.status && typeof mcp.status.status === "string"
					? mcp.status.status
					: "unknown";
			const integrationID =
				mcp && typeof mcp.integrationID === "string" ? mcp.integrationID : null;
			const row = {
				name,
				status,
				integrationID,
				methodID: null,
				credentialID: null,
				label: null,
				action: null,
				reason: null,
			};
			if (!integrationID || !byId.has(integrationID))
				return row;
			if ((perIntegration.get(integrationID) || 0) > 1)
				return row;
			const integration = byId.get(integrationID);
			const methods = Array.isArray(integration.methods) ? integration.methods : [];
			const oauth = methods.filter((method) => method && method.type === "oauth");
			if (oauth.length !== 1 || methods.length !== 1) return row;
			const method = oauth[0];
			const methodID = typeof method.id === "string" && method.id ? method.id : null;
			if (!methodID) return row;
			if (method.form) return row;
			if (!Array.isArray(integration.connections)) return row;
			const connections = integration.connections;
			const credentials = connections.filter(
				(connection) =>
					connection &&
					connection.type === "credential" &&
					connection.method === "oauth",
			);
			if (credentials.length > 1)
				return row;
			if (connections.length > credentials.length)
				return row;
			if (status === "disabled") return row;
			if (!KNOWN_STATUSES.has(status)) row.reason = "reasonUnknown";
			if (status === "failed") row.reason = failureReason(mcp.status);
			if (status === "schema_error") row.reason = "schema";
			if (status === "needs_auth" && (mcp.status.error || mcp.status.message)) {
				const reason = failureReason(mcp.status);
				if (reason !== "reasonFailed") row.reason = reason;
			}
			const credential = credentials[0];
			if (credential && typeof credential.id !== "string")
				return row;
			if (credential) {
				return {
					...row,
					methodID,
					action: status === "connected" ? "unauth" : "auth",
					label: credential.label ?? null,
					credentialID: credential.id,
				};
			}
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

	async function discard(session, attempt) {
		await request(session, "DELETE", attemptPath(attempt), undefined, attempt.scope);
	}

	function notifyAttempt(key, noticeKey) {
		states.get(key).notice = noticeKey;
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
		const response = await request(session, "GET", attemptPath(attempt), undefined, attempt.scope);
		const data = response && response.ok ? response.json?.data : undefined;
		return data && typeof data.status === "string" ? data.status : null;
	}

	function openBrowser(attempt) {
		try {
			system.OpenExternal(attempt.url);
		} catch {
			// The attempt remains available for a manual retry.
		}
	}

	async function startAuth(session, row) {
		const scope = scopeOf(session);
		const key = JSON.stringify(scope);
		if (attempts.has(key)) return;
		const state = stateFor(session);
		state.notice = null;
		const attempt = {
			key,
			scope,
			session,
			integrationID: row.integrationID,
			methodID: row.methodID,
			label: row.label,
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
		const rows = await requestLists(session, state, true);
		if (attempts.get(key) !== attempt) return;
		const current = rows?.find(
			(candidate) =>
				candidate.integrationID === row.integrationID &&
				candidate.name === row.name,
		);
		if (
			!current ||
			current.action !== row.action ||
			current.methodID !== row.methodID
		) {
			attempts.delete(key);
			notifyAttempt(key, rows ? "changed" : "startFailed");
			dialog.Refresh();
			return;
		}
		attempt.integrationID = current.integrationID;
		attempt.methodID = current.methodID;
		attempt.label = current.label;
		const body = { methodID: current.methodID };
		if (current.label) body.label = current.label;
		const response = await request(
			session,
			"POST",
			`${integrationPath(row.integrationID)}/connect/oauth`,
			body,
			scope,
		);
		if (attempts.get(key) !== attempt) {
			const attemptID = response && response.ok ? response.json?.data?.attemptID : null;
			if (attemptID)
				await discard(session, { scope, integrationID: row.integrationID, attemptID });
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
			notifyAttempt(key, "startFailed");
			dialog.Refresh();
			return;
		}
		attempt.attemptID = data.attemptID;
		attempt.url = target.href;
		attempt.domain = target.hostname;
		attempt.mode = mode;
		attempt.paste = data.paste === true;
		attempt.status = "pending";
		openBrowser(attempt);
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
			const response = await request(session, "GET", attemptPath(attempt), undefined, attempt.scope);
			const data = response && response.ok ? response.json?.data : undefined;
			if (!data) throw Error("attempt status unavailable");
			attempt.failedPolls = 0;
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
			// One lost answer is no reason to drop a login that the user is finishing in the browser.
			attempt.failedPolls = (attempt.failedPolls || 0) + 1;
			if (attempt.status === "pending" && attempt.failedPolls < POLL_FAILURES) again = true;
			else if (attempts.get(key) === attempt) {
				attempts.delete(key);
				notifyAttempt(key, "pollFailed");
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
		if (attempt.attemptID) await discard(session, attempt);
		if (noticeKey) notifyAttempt(key, noticeKey);
		dialog.Refresh();
	}

	async function finish(key, session, attempt) {
		clearTimer(attempt);
		attempt.status = "done";
		await requestLists(session, states.get(key), true);
		if (attempts.get(key) !== attempt) return;
		attempts.delete(key);
		notifyAttempt(key, "attemptDone");
		dialog.Refresh();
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
			attempt.scope,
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
			notifyAttempt(key, "completeFailed");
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
		await submit(attempt.key, session, attempt, code);
	}

	function cancelAttempt(attempt) {
		if (attempts.get(attempt.key) === attempt)
			void stop(attempt.key, attempt.session, attempt, null);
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
		const rows = await refreshLists(session);
		const current = rows?.find(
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
		const updated = await refreshLists(session);
		const kept = !updated || updated.some(
			(candidate) => candidate.credentialID === row.credentialID,
		);
		notify(session, kept ? "unauthFailed" : "unauthDone");
		dialog.Refresh();
	}

	const open = (sessionId) => {
		activeSessionId = sessionId;
		const session = sessions.Get(sessionId);
		if (session) {
			const state = ensureState(session);
			activeScopeKey = state.key;
			state.notice = null;
			state.started = true;
			requestLists(session, state);
		}
		dialogs.Open("servers", { sessionId });
	};

	const pill = ctx.AddComposerPill({
		id: "servers",
		show: ({ sessionId }) => {
			activeSessionId = sessionId ?? null;
			if (lastRoutedSessionId === null && activeSessionId !== null)
				lastRoutedSessionId = activeSessionId;
			const session = sessions.Get(sessionId);
			if (!session) {
				activeScopeKey = null;
				return { icon: "mcp-plug", label: tr("pill", { count: "?" }), title: tr("title") };
			}
			const key = scopeKey(session);
			if (lastRoutedScopeKey === null) lastRoutedScopeKey = key;
			if (activeSessionId === lastRoutedSessionId) lastRoutedScopeKey = key;
			const scopeChanged = activeScopeKey !== null && activeScopeKey !== key;
			activeScopeKey = key;
			const state = ensureState(session);
			if (!state.started) {
				state.started = true;
				void requestLists(session, state);
			} else if (scopeChanged && !state.loading) {
				void requestLists(session, state, true);
			}
			const count = state.error
				? "!"
				: state.rows === null
					? "?"
					: state.rows.filter((row) => row.status === "connected").length;
			return {
				icon: "mcp-plug",
				label: tr("pill", { count }),
				title: state.error ? tr("pillError") : tr("title"),
			};
		},
		run: ({ sessionId }) => open(sessionId),
	});

	function rowNode(view, session, row, index) {
		const controls = [];
		const attempt = attempts.get(scopeKey(session));
		const ready = row.action === "unauth";
		const error = row.reason;
		const hint = tr(error ? row.reason : ready ? "authorized" : "required");
		const busy = !!attempt && attempt.integrationID === row.integrationID;
		if (ready && !busy)
			controls.push(button({
				text: tr("unauth"),
				variant: "danger",
				disabled: !!attempt,
				onPress: view.Handler(() => signOut(session, row)),
			}));
		if (row.action && !busy)
			controls.push(ui.row({ radius: 7, fill: "accent-subtle", border: "border-weak" }, [
				button({
					text: tr(ready ? "reauth" : "auth"),
					variant: "ghost",
					disabled: !!attempt,
					onPress: view.Handler(() => startAuth(session, row)),
				}),
			]));
		return ui.row({
			w: "full", gap: 7, align: "center", shrink: false, px: 9, py: 8,
			radius: 8, border: "border-weak", fill: index % 2 ? "surface-2" : "surface-1",
		}, [
			ui.text(row.name, { size: 14, weight: "medium", color: "text-strong", wrap: true, shrink: true, minW: 0 }),
			row.action && ui.row({
				focusable: true, label: hint, help: hint, shrink: false,
				w: 21, h: 21, radius: 6, align: "center", justify: "center",
				fill: error ? "status-danger-bg" : ready ? "status-success-bg" : "status-warning-bg",
			}, [
				ui.icon(error ? "mcp-status-error" : ready ? "mcp-status-ready" : "mcp-status-out", {
					size: 14, color: error ? "status-danger" : ready ? "status-success" : "status-warning",
				}),
			]),
			ui.spacer(),
			...controls,
		]);
	}

	function failureReason(status) {
		const detail = String(status.error?.message ?? status.error ?? status.message ?? "");
		if (/expired|invalid_grant/i.test(detail)) return "expired";
		if (/timeout|timed out/i.test(detail)) return "timeout";
		if (/enotfound|eai_again/i.test(detail)) return "dns";
		if (/401|unauthorized/i.test(detail)) return "unauthorized";
		if (/403|forbidden/i.test(detail)) return "forbidden";
		if (/certificate|tls/i.test(detail)) return "certificate";
		return "reasonFailed";
	}
	function attemptNode(view, session, attempt) {
		const nodes = [];
		const controls = [];
		if (attempt.url) {
			nodes.push(
				ui.text(tr("attemptDomain", { domain: attempt.domain }), {
					size: 14.52,
					weight: "semibold",
				}),
			);
			if (attempt.status !== "done")
				nodes.push(ui.text(tr("attemptPending"), { size: 12 }));
			controls.push(
				button({
					text: tr("openBrowser"),
					onPress: view.Handler(() => openBrowser(attempt)),
				}),
				button({
					text: tr("copyLink"),
					onPress: view.Handler(() => system.CopyText(attempt.url)),
				}),
			);
			if (attempt.paste || attempt.mode === "code")
				controls.push(
					button({
						text: tr("paste"),
						onPress: view.Handler(() => pasteCode(session, attempt)),
					}),
				);
		} else nodes.push(ui.text(tr("attemptStarting"), { size: 12 }));
		controls.push(
			button({
				text: tr("cancel"),
				onPress: view.Handler(() => cancelAttempt(attempt)),
			}),
		);
		nodes.push(ui.row({ gap: 8, align: "center", wrap: true, shrink: false }, controls));
		return ui.col({ w: "full", gap: 6, shrink: false }, nodes);
	}

	function cancelAll() {
		for (const [key, attempt] of [...attempts])
			void stop(key, attempt.session, attempt, null);
	}

	const dialog = ctx.AddDialog({
		id: "servers",
		title: tr("title"),
		size: "normal",
		radius: 11,
		onDismiss: cancelAll,
		render: (view, props) => {
			const session = sessions.Get(props?.data?.sessionId);
			const header = ui.row({ align: "center", gap: 7, px: 12, py: 10, shrink: false }, [
				ui.icon("mcp-plug", { size: 17, color: "icon-strong" }),
				ui.text(tr("title"), { size: 17, weight: "semibold", color: "text-strong", grow: 1, role: "heading" }),
				ui.iconButton({ icon: "close", label: tr("close"), size: "small", variant: "ghost", color: "icon-strong",
					onPress: view.Handler(() => {
						cancelAll();
						dialogs.Close();
					}),
				}),
			]);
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
						{ size: 14.52, wrap: true },
					),
				);
			if (state.rows)
				state.rows.forEach((row, index) => body.push(rowNode(view, session, row, index)));
			if (attempt) body.push(attemptNode(view, session, attempt));
			const footer = ui.row(
				{ justify: "end", shrink: false, gap: 8, px: 12, py: 10 },
				[
					button({
						text: tr("refresh"),
						loading: state.loading,
						onPress: view.Handler(() => {
							const current = stateFor(session);
							current.notice = null;
							const pending = requestLists(session, current, true);
							dialog.Refresh();
							return pending;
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
						px: 12,
						py: 8,
						gap: 6,
					},
					body,
				),
				footer,
			]);
		},
	});

	function redraw() {
		pill.Refresh();
		dialog.Refresh();
	}

	function sessionIDFrom(value) {
		if (typeof value === "string") return value;
		if (typeof value?.sessionId === "string") return value.sessionId;
		if (typeof value?.id === "string") return value.id;
		if (typeof value?.session?.id === "string") return value.session.id;
		return null;
	}

	function eventDirectory(event) {
		const candidates = [
			event?.location?.directory,
			event?.properties?.location?.directory,
			event?.properties?.directory,
			event?.directory,
			typeof event?.location === "string" ? event.location : null,
		];
		return candidates.find((value) => typeof value === "string") ?? null;
	}

	function refreshActiveCounter() {
		const session = sessions.Get(activeSessionId);
		if (!session) {
			redraw();
			return;
		}
		const state = ensureState(session);
		activeScopeKey = state.key;
		if (activeSessionId === lastRoutedSessionId) lastRoutedScopeKey = state.key;
		state.started = true;
		void requestLists(session, state, true);
	}

	function queueCounterRefresh(event) {
		const session = sessions.Get(activeSessionId);
		const directory = eventDirectory(event);
		if (
			directory !== null &&
			session &&
			scopeOf(session).directory !== directory
		)
			return;
		if (counterRefreshQueued) return;
		counterRefreshQueued = true;
		Promise.resolve().then(() => {
			counterRefreshQueued = false;
			refreshActiveCounter();
		});
	}

	function onSessionChanged(value) {
		const changedSessionID = sessionIDFrom(value);
		if (changedSessionID && changedSessionID !== activeSessionId) {
			redraw();
			return;
		}
		redraw();
		const session = sessions.Get(activeSessionId);
		if (!session) return;
		const state = ensureState(session);
		if (state.error && !state.loading) queueCounterRefresh();
	}

	function onRoutedChanged(value) {
		const routedSessionID = sessionIDFrom(value) ?? activeSessionId;
		const sessionChanged =
			routedSessionID !== null &&
			lastRoutedSessionId !== null &&
			routedSessionID !== lastRoutedSessionId;
		const previousRoutedScopeKey = lastRoutedScopeKey;
		if (routedSessionID) activeSessionId = routedSessionID;
		if (routedSessionID) lastRoutedSessionId = routedSessionID;
		redraw();
		const session = sessions.Get(activeSessionId);
		if (!session) return;
		const state = ensureState(session);
		const currentScopeKey = scopeKey(session);
		const sameLocation = previousRoutedScopeKey === currentScopeKey;
		lastRoutedScopeKey = currentScopeKey;
		if (sessionChanged && sameLocation) {
			state.started = true;
			void requestLists(session, state, true);
		} else if (state.error && !state.loading) queueCounterRefresh();
	}

	sessions.Changed.Connect(onSessionChanged);
	sessions.RoutedChanged.Connect(onRoutedChanged);
	server.Connected.Connect(() => queueCounterRefresh());
	for (const prefix of ["mcp.", "integration.", "credential."])
		server.OnEvent(prefix).Connect((event) => queueCounterRefresh(event));
});
