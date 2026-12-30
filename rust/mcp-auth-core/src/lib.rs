#![forbid(unsafe_code)]

//! Pure domain policy for the OpenCode Desktop MCP Auth plugin.
//!
//! The host owns OpenCode services, HTTP, timers, secrets and rendering. This
//! crate owns the conservative OAuth policy, safe error categories, URL
//! validation and OAuth state transitions used by the packaged sidecar.

/// The action offered for one MCP row.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum McpAction {
    /// The row has no unambiguous OAuth operation.
    NameOnly,
    /// Start OAuth or reauthentication.
    Auth,
    /// Delete the one confirmed OAuth credential.
    Unauth,
}

/// The integration facts needed to decide whether OAuth is unambiguous.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct OAuthShape {
    pub integration_found: bool,
    pub mcp_count_for_integration: usize,
    pub method_count: usize,
    pub oauth_method_count: usize,
    pub method_id_present: bool,
    pub form_required: bool,
    pub connections_present: bool,
    pub connection_count: usize,
    pub oauth_credential_count: usize,
    pub credential_id_present: bool,
}

/// MCP facts passed from the host adapter to the sidecar.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct McpFacts<'a> {
    pub name: &'a str,
    pub status: &'a str,
    pub detail: &'a str,
    pub integration_id: Option<&'a str>,
}

/// Integration facts passed from the host adapter to the sidecar.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct IntegrationFacts<'a> {
    pub id: &'a str,
    pub method_count: usize,
    pub oauth_method_count: usize,
    pub method_id: Option<&'a str>,
    pub form_required: bool,
    pub connections_present: bool,
    pub connection_count: usize,
    pub oauth_credential_count: usize,
    pub credential_id: Option<&'a str>,
    pub label: Option<&'a str>,
}

/// A safe row projection returned to the host adapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResolvedRow {
    pub name: String,
    pub status: String,
    pub integration_id: Option<String>,
    pub method_id: Option<String>,
    pub credential_id: Option<String>,
    pub label: Option<String>,
    pub action: McpAction,
    pub reason: Option<&'static str>,
}

/// Resolves the same conservative action matrix used by the UI host.
pub fn mcp_action(status: &str, shape: OAuthShape) -> McpAction {
    if !shape.integration_found
        || shape.mcp_count_for_integration > 1
        || shape.method_count != 1
        || shape.oauth_method_count != 1
        || !shape.method_id_present
        || shape.form_required
        || !shape.connections_present
        || shape.oauth_credential_count > 1
        || shape.connection_count < shape.oauth_credential_count
        || status == "disabled"
    {
        return McpAction::NameOnly;
    }
    if shape.oauth_credential_count == 1 && !shape.credential_id_present {
        return McpAction::NameOnly;
    }
    if shape.oauth_credential_count == 1 && status == "connected" {
        McpAction::Unauth
    } else {
        McpAction::Auth
    }
}

/// Resolves one row without exposing untrusted response details.
pub fn resolve_row(
    facts: McpFacts<'_>,
    integration: Option<IntegrationFacts<'_>>,
    mcp_count_for_integration: usize,
) -> ResolvedRow {
    let status = if facts.status.is_empty() {
        "unknown"
    } else {
        facts.status
    };
    let detail = (!facts.detail.is_empty()).then_some(facts.detail);
    let shape = integration.map_or(
        OAuthShape {
            integration_found: false,
            mcp_count_for_integration,
            method_count: 0,
            oauth_method_count: 0,
            method_id_present: false,
            form_required: false,
            connections_present: false,
            connection_count: 0,
            oauth_credential_count: 0,
            credential_id_present: false,
        },
        |integration| OAuthShape {
            integration_found: true,
            mcp_count_for_integration,
            method_count: integration.method_count,
            oauth_method_count: integration.oauth_method_count,
            method_id_present: integration.method_id.is_some_and(|value| !value.is_empty()),
            form_required: integration.form_required,
            connections_present: integration.connections_present,
            connection_count: integration.connection_count,
            oauth_credential_count: integration.oauth_credential_count,
            credential_id_present: integration
                .credential_id
                .is_some_and(|value| !value.is_empty()),
        },
    );
    let action = mcp_action(status, shape);
    let actionable = !matches!(action, McpAction::NameOnly);
    let method_id = actionable
        .then(|| {
            integration
                .and_then(|value| value.method_id)
                .filter(|value| !value.is_empty())
        })
        .flatten()
        .map(str::to_owned);
    let credential_id = actionable
        .then(|| {
            integration
                .and_then(|value| value.credential_id)
                .filter(|value| !value.is_empty())
        })
        .flatten()
        .map(str::to_owned);
    let label = actionable
        .then(|| integration.and_then(|value| value.label))
        .flatten()
        .map(str::to_owned);

    ResolvedRow {
        name: facts.name.to_owned(),
        status: status.to_owned(),
        integration_id: facts.integration_id.map(str::to_owned),
        method_id,
        credential_id,
        label,
        action,
        reason: row_reason(status, detail).map(FailureReason::key),
    }
}

/// Transport statuses that the host renders as known MCP states.
pub fn is_known_status(status: &str) -> bool {
    matches!(
        status,
        "connected" | "pending" | "needs_auth" | "failed" | "disabled"
    )
}

/// A safe localized error category. Raw response text never belongs here.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FailureReason {
    Expired,
    Timeout,
    Dns,
    Unauthorized,
    Forbidden,
    Certificate,
    Schema,
    Failed,
}

impl FailureReason {
    /// Stable locale key used by the JavaScript host.
    pub const fn key(self) -> &'static str {
        match self {
            Self::Expired => "expired",
            Self::Timeout => "timeout",
            Self::Dns => "dns",
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::Certificate => "certificate",
            Self::Schema => "schema",
            Self::Failed => "reasonFailed",
        }
    }
}

/// Classifies an untrusted error detail without returning the detail itself.
pub fn failure_reason(detail: &str) -> FailureReason {
    let detail = detail.to_ascii_lowercase();
    if detail.contains("expired") || detail.contains("invalid_grant") {
        FailureReason::Expired
    } else if detail.contains("timeout")
        || detail.contains("timed out")
        || detail.contains("etimedout")
    {
        FailureReason::Timeout
    } else if detail.contains("enotfound") || detail.contains("eai_again") {
        FailureReason::Dns
    } else if detail.contains("401") || detail.contains("unauthorized") {
        FailureReason::Unauthorized
    } else if detail.contains("403") || detail.contains("forbidden") {
        FailureReason::Forbidden
    } else if detail.contains("certificate") || detail.contains("tls") {
        FailureReason::Certificate
    } else {
        FailureReason::Failed
    }
}

/// Classifies the row reason without exposing an error or response body.
pub fn row_reason(status: &str, detail: Option<&str>) -> Option<FailureReason> {
    if status == "schema_error" {
        return Some(FailureReason::Schema);
    }
    if !is_known_status(status) {
        return Some(FailureReason::Failed);
    }
    if status == "failed" {
        return Some(failure_reason(detail.unwrap_or("")));
    }
    if status == "needs_auth" {
        let detail = detail?;
        let reason = failure_reason(detail);
        return (reason != FailureReason::Failed).then_some(reason);
    }
    None
}

/// Returns a normalized hostname only for an HTTPS URL.
pub fn https_hostname(raw: &str) -> Option<String> {
    let value = raw.trim();
    let scheme_end = value.find("://")?;
    if !value[..scheme_end].eq_ignore_ascii_case("https") {
        return None;
    }
    let rest = &value[scheme_end + 3..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let host_port = authority
        .rsplit_once('@')
        .map_or(authority, |(_, value)| value);
    if host_port.is_empty() {
        return None;
    }

    let host = if let Some(end) = host_port.find(']') {
        if !host_port.starts_with('[') {
            return None;
        }
        let host = &host_port[1..end];
        let suffix = &host_port[end + 1..];
        if !suffix.is_empty() {
            let port = suffix.strip_prefix(':')?;
            validate_port(port)?;
        }
        host
    } else {
        if host_port.matches(':').count() > 1 {
            return None;
        }
        if let Some((host, port)) = host_port.split_once(':') {
            validate_port(port)?;
            host
        } else {
            host_port
        }
    };

    if host.is_empty()
        || host
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

fn validate_port(port: &str) -> Option<()> {
    if port.is_empty() || !port.chars().all(|character| character.is_ascii_digit()) {
        return None;
    }
    (port.parse::<u16>().ok()).map(|_| ())
}

/// OAuth completion modes accepted from the Integration API.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OAuthMode {
    Auto,
    Code,
}

impl OAuthMode {
    /// Parses a mode returned by the server.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "auto" => Some(Self::Auto),
            "code" => Some(Self::Code),
            _ => None,
        }
    }
}

/// Result of polling one OAuth attempt.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PollResult {
    Pending,
    Failed,
    Expired,
    Complete,
}

/// Maps a server status to the next attempt transition.
pub fn poll_result(status: &str) -> PollResult {
    match status {
        "pending" => PollResult::Pending,
        "failed" => PollResult::Failed,
        "expired" => PollResult::Expired,
        _ => PollResult::Complete,
    }
}

/// Poll interval required by the Desktop OAuth interaction.
pub const POLL_INTERVAL_MS: u64 = 500;

/// Maximum age of one OAuth attempt.
pub const ATTEMPT_LIMIT_MS: u64 = 5 * 60 * 1000;

/// Whether a monotonic clock reading has reached the attempt limit.
pub fn attempt_expired(started_at_ms: u64, now_ms: u64) -> bool {
    now_ms.saturating_sub(started_at_ms) >= ATTEMPT_LIMIT_MS
}

/// Lifecycle states visible to the host while an OAuth attempt is active.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AttemptState {
    Starting,
    Pending,
    Completing,
    Done,
    Cancelled,
}

impl AttemptState {
    /// Whether a poll or completion may still act on this attempt.
    pub const fn active(self) -> bool {
        matches!(self, Self::Starting | Self::Pending | Self::Completing)
    }

    /// Stable protocol name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Pending => "pending",
            Self::Completing => "completing",
            Self::Done => "done",
            Self::Cancelled => "cancelled",
        }
    }

    /// Parses a protocol state name.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "starting" => Some(Self::Starting),
            "pending" => Some(Self::Pending),
            "completing" => Some(Self::Completing),
            "done" => Some(Self::Done),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }
}

/// Applies one explicit lifecycle event.
pub fn transition_attempt(state: AttemptState, event: &str) -> Option<AttemptState> {
    match (state, event) {
        (AttemptState::Starting, "create") => Some(AttemptState::Starting),
        (AttemptState::Starting, "started") => Some(AttemptState::Pending),
        (AttemptState::Starting, "cancel") => Some(AttemptState::Cancelled),
        (AttemptState::Pending, "poll_pending") => Some(AttemptState::Pending),
        (AttemptState::Pending, "begin_complete") => Some(AttemptState::Completing),
        (AttemptState::Pending, "complete_success") => Some(AttemptState::Done),
        (AttemptState::Pending, "poll_failed" | "poll_expired" | "timeout" | "cancel") => {
            Some(AttemptState::Cancelled)
        }
        (AttemptState::Completing, "complete_success") => Some(AttemptState::Done),
        (AttemptState::Completing, "complete_retry") => Some(AttemptState::Pending),
        (AttemptState::Completing, "complete_failed" | "cancel") => Some(AttemptState::Cancelled),
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    const OAUTH: OAuthShape = OAuthShape {
        integration_found: true,
        mcp_count_for_integration: 1,
        method_count: 1,
        oauth_method_count: 1,
        method_id_present: true,
        form_required: false,
        connections_present: true,
        connection_count: 0,
        oauth_credential_count: 0,
        credential_id_present: false,
    };

    #[test]
    fn keeps_the_conservative_oauth_action_matrix() {
        assert_eq!(mcp_action("needs_auth", OAUTH), McpAction::Auth);
        assert_eq!(
            mcp_action(
                "connected",
                OAuthShape {
                    connection_count: 1,
                    oauth_credential_count: 1,
                    credential_id_present: true,
                    ..OAUTH
                }
            ),
            McpAction::Unauth
        );
        assert_eq!(
            mcp_action(
                "connected",
                OAuthShape {
                    mcp_count_for_integration: 2,
                    ..OAUTH
                }
            ),
            McpAction::NameOnly
        );
        assert_eq!(mcp_action("disabled", OAUTH), McpAction::NameOnly);
    }

    #[test]
    fn resolves_rows_and_keeps_sensitive_details_out() {
        let row = resolve_row(
            McpFacts {
                name: "gitlab",
                status: "failed",
                detail: "token expired SECRET-123",
                integration_id: Some("i1"),
            },
            Some(IntegrationFacts {
                id: "i1",
                method_count: 1,
                oauth_method_count: 1,
                method_id: Some("m1"),
                form_required: false,
                connections_present: true,
                connection_count: 1,
                oauth_credential_count: 1,
                credential_id: Some("cred1"),
                label: Some("work"),
            }),
            1,
        );
        assert_eq!(row.action, McpAction::Auth);
        assert_eq!(row.reason, Some("expired"));
        assert_eq!(row.credential_id.as_deref(), Some("cred1"));
        assert!(!row.reason.unwrap_or_default().contains("SECRET"));
    }

    #[test]
    fn classifies_error_categories_without_returning_secrets() {
        assert_eq!(failure_reason("token expired SECRET-123").key(), "expired");
        assert_eq!(failure_reason("ETIMEDOUT").key(), "timeout");
        assert_eq!(failure_reason("EAI_AGAIN").key(), "dns");
        assert_eq!(failure_reason("HTTP 401").key(), "unauthorized");
        assert_eq!(
            failure_reason("certificate verify failed").key(),
            "certificate"
        );
        assert_eq!(failure_reason("SECRET-123"), FailureReason::Failed);
        assert_eq!(
            row_reason("failed", Some("HTTP 403 SECRET-123")),
            Some(FailureReason::Forbidden)
        );
        assert_eq!(
            row_reason("schema_error", Some("SECRET-123")),
            Some(FailureReason::Schema)
        );
        assert_eq!(row_reason("needs_auth", Some("unknown SECRET-123")), None);
    }

    #[test]
    fn validates_only_https_targets() {
        assert_eq!(
            https_hostname("https://GitLab.Example.com/oauth?state=SECRET"),
            Some("gitlab.example.com".to_string())
        );
        assert_eq!(https_hostname("http://example.com"), None);
        assert_eq!(https_hostname("https://"), None);
        assert_eq!(https_hostname("https://example.com:bad"), None);
    }

    #[test]
    fn maps_polling_statuses_to_safe_transitions() {
        assert_eq!(poll_result("pending"), PollResult::Pending);
        assert_eq!(poll_result("failed"), PollResult::Failed);
        assert_eq!(poll_result("expired"), PollResult::Expired);
        assert_eq!(poll_result("complete"), PollResult::Complete);
        assert_eq!(
            transition_attempt(AttemptState::Pending, "begin_complete"),
            Some(AttemptState::Completing)
        );
        assert_eq!(
            transition_attempt(AttemptState::Completing, "complete_retry"),
            Some(AttemptState::Pending)
        );
        assert_eq!(
            transition_attempt(AttemptState::Pending, "poll_failed"),
            Some(AttemptState::Cancelled)
        );
    }

    #[test]
    fn enforces_the_five_minute_limit() {
        assert!(!attempt_expired(1_000, 300_999));
        assert!(attempt_expired(1_000, 301_000));
        assert!(!attempt_expired(301_000, 1_000));
        assert!(AttemptState::Pending.active());
        assert!(!AttemptState::Cancelled.active());
    }
}
