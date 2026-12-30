#![forbid(unsafe_code)]

use mcp_auth_core::{
    AttemptState, IntegrationFacts, McpAction, McpFacts, ResolvedRow, attempt_expired,
    https_hostname, resolve_row, transition_attempt,
};
use std::io::{self, BufRead, Write};

const PROTOCOL: &str = "v1";
const MAX_ITEMS: usize = 512;

type Result<T> = std::result::Result<T, String>;

struct RawMcp {
    name: String,
    status: String,
    detail: String,
    integration_id: Option<String>,
}

struct RawIntegration {
    id: String,
    method_count: usize,
    oauth_method_count: usize,
    method_id: Option<String>,
    form_required: bool,
    connections_present: bool,
    connection_count: usize,
    oauth_credential_count: usize,
    credential_id: Option<String>,
    label: Option<String>,
}

struct Service;

impl Service {
    fn handle(&mut self, line: &str) -> (String, bool) {
        let parts: Vec<&str> = line.trim_end_matches('\r').split('\t').collect();
        let stop = parts.get(1).copied() == Some("shutdown");
        let response = match self.dispatch(&parts) {
            Ok(response) => response,
            Err(error) => response_error(&error),
        };
        (response, stop)
    }

    fn dispatch(&mut self, parts: &[&str]) -> Result<String> {
        if parts.first().copied() != Some(PROTOCOL) {
            return Err("Unsupported MCP Auth sidecar protocol".to_string());
        }
        match parts.get(1).copied() {
            Some("ping") => {
                expect_len(parts, 2)?;
                Ok(response_ok("ping", &[]))
            }
            Some("resolve_rows") => self.resolve_rows(parts),
            Some("validate_target") => self.validate_target(parts),
            Some("transition") => self.transition(parts),
            Some("expired") => self.expired(parts),
            Some("shutdown") => {
                expect_len(parts, 2)?;
                Ok(response_ok("shutdown", &[]))
            }
            Some(command) => Err(format!("Unknown MCP Auth sidecar command: {command}")),
            None => Err("Missing MCP Auth sidecar command".to_string()),
        }
    }

    fn resolve_rows(&self, parts: &[&str]) -> Result<String> {
        let mcp_count = parse_count(parts.get(2).copied(), "MCP rows")?;
        let mut cursor = 3;
        let mut mcps = Vec::with_capacity(mcp_count);
        for _ in 0..mcp_count {
            mcps.push(RawMcp {
                name: decode_text(next(parts, &mut cursor, "MCP name")?, "MCP name")?,
                status: decode_text(next(parts, &mut cursor, "MCP status")?, "MCP status")?,
                detail: decode_text(next(parts, &mut cursor, "MCP detail")?, "MCP detail")?,
                integration_id: non_empty(decode_text(
                    next(parts, &mut cursor, "integration id")?,
                    "integration id",
                )?),
            });
        }

        let integration_count = parse_count(parts.get(cursor).copied(), "integration records")?;
        cursor += 1;
        let mut integrations = Vec::with_capacity(integration_count);
        for _ in 0..integration_count {
            integrations.push(RawIntegration {
                id: decode_text(
                    next(parts, &mut cursor, "integration id")?,
                    "integration id",
                )?,
                method_count: parse_usize(
                    next(parts, &mut cursor, "method count")?,
                    "method count",
                )?,
                oauth_method_count: parse_usize(
                    next(parts, &mut cursor, "OAuth method count")?,
                    "OAuth method count",
                )?,
                method_id: non_empty(decode_text(
                    next(parts, &mut cursor, "method id")?,
                    "method id",
                )?),
                form_required: parse_bool(next(parts, &mut cursor, "form flag")?, "form flag")?,
                connections_present: parse_bool(
                    next(parts, &mut cursor, "connections flag")?,
                    "connections flag",
                )?,
                connection_count: parse_usize(
                    next(parts, &mut cursor, "connection count")?,
                    "connection count",
                )?,
                oauth_credential_count: parse_usize(
                    next(parts, &mut cursor, "OAuth credential count")?,
                    "OAuth credential count",
                )?,
                credential_id: non_empty(decode_text(
                    next(parts, &mut cursor, "credential id")?,
                    "credential id",
                )?),
                label: non_empty(decode_text(next(parts, &mut cursor, "label")?, "label")?),
            });
        }
        if cursor != parts.len() {
            return Err("Unexpected fields in resolve_rows request".to_string());
        }

        let mut counts = std::collections::HashMap::new();
        for mcp in &mcps {
            if let Some(integration_id) = &mcp.integration_id {
                *counts.entry(integration_id.as_str()).or_insert(0usize) += 1;
            }
        }
        let mut output = Vec::with_capacity(1 + mcps.len() * 8);
        output.push(mcps.len().to_string());
        for mcp in &mcps {
            let integration = mcp.integration_id.as_deref().and_then(|id| {
                integrations
                    .iter()
                    .find(|integration| integration.id == id)
                    .map(|integration| IntegrationFacts {
                        id: integration.id.as_str(),
                        method_count: integration.method_count,
                        oauth_method_count: integration.oauth_method_count,
                        method_id: integration.method_id.as_deref(),
                        form_required: integration.form_required,
                        connections_present: integration.connections_present,
                        connection_count: integration.connection_count,
                        oauth_credential_count: integration.oauth_credential_count,
                        credential_id: integration.credential_id.as_deref(),
                        label: integration.label.as_deref(),
                    })
            });
            let count = mcp
                .integration_id
                .as_deref()
                .and_then(|id| counts.get(id).copied())
                .unwrap_or(0);
            let row = resolve_row(
                McpFacts {
                    name: &mcp.name,
                    status: &mcp.status,
                    detail: &mcp.detail,
                    integration_id: mcp.integration_id.as_deref(),
                },
                integration,
                count,
            );
            append_row(&mut output, row);
        }
        Ok(response_ok("resolve_rows", &output))
    }

    fn validate_target(&self, parts: &[&str]) -> Result<String> {
        expect_len(parts, 3)?;
        let raw = decode_text(parts[2], "OAuth target")?;
        match https_hostname(&raw) {
            Some(hostname) => Ok(response_ok("validate_target", &[hostname])),
            None => Ok(response_none("validate_target")),
        }
    }

    fn transition(&self, parts: &[&str]) -> Result<String> {
        expect_len(parts, 4)?;
        let state = decode_text(parts[2], "attempt state")?;
        let event = decode_text(parts[3], "attempt event")?;
        let state = AttemptState::from_name(&state)
            .ok_or_else(|| "Unknown OAuth attempt state".to_string())?;
        let next = transition_attempt(state, &event)
            .ok_or_else(|| "Invalid OAuth attempt transition".to_string())?;
        Ok(response_ok("transition", &[next.name().to_string()]))
    }

    fn expired(&self, parts: &[&str]) -> Result<String> {
        expect_len(parts, 4)?;
        let started = parts[2]
            .parse::<u64>()
            .map_err(|_| "Invalid OAuth attempt start time".to_string())?;
        let now = parts[3]
            .parse::<u64>()
            .map_err(|_| "Invalid OAuth attempt current time".to_string())?;
        Ok(response_ok(
            "expired",
            &[if attempt_expired(started, now) {
                "1".to_string()
            } else {
                "0".to_string()
            }],
        ))
    }
}

fn append_row(output: &mut Vec<String>, row: ResolvedRow) {
    output.push(row.name);
    output.push(row.status);
    output.push(row.integration_id.unwrap_or_default());
    output.push(row.method_id.unwrap_or_default());
    output.push(row.credential_id.unwrap_or_default());
    output.push(row.label.unwrap_or_default());
    output.push(
        match row.action {
            McpAction::NameOnly => "name",
            McpAction::Auth => "auth",
            McpAction::Unauth => "unauth",
        }
        .to_string(),
    );
    output.push(row.reason.unwrap_or_default().to_string());
}

fn next<'a>(parts: &'a [&str], cursor: &mut usize, label: &str) -> Result<&'a str> {
    let value = parts
        .get(*cursor)
        .copied()
        .ok_or_else(|| format!("Missing {label}"))?;
    *cursor += 1;
    Ok(value)
}

fn non_empty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

fn parse_count(field: Option<&str>, label: &str) -> Result<usize> {
    let count = parse_usize(
        field.ok_or_else(|| format!("Missing {label} count"))?,
        label,
    )?;
    if count > MAX_ITEMS {
        return Err(format!("Too many {label}"));
    }
    Ok(count)
}

fn parse_usize(field: &str, label: &str) -> Result<usize> {
    field
        .parse::<usize>()
        .map_err(|_| format!("Invalid {label}"))
}

fn parse_bool(field: &str, label: &str) -> Result<bool> {
    match field {
        "0" => Ok(false),
        "1" => Ok(true),
        _ => Err(format!("Invalid {label}")),
    }
}

fn expect_len(parts: &[&str], expected: usize) -> Result<()> {
    if parts.len() == expected {
        Ok(())
    } else {
        Err("Invalid MCP Auth sidecar request fields".to_string())
    }
}

fn response_ok(command: &str, fields: &[String]) -> String {
    let mut response = format!("{PROTOCOL}\tok\t{command}");
    for field in fields {
        response.push('\t');
        response.push_str(&base64_encode(field.as_bytes()));
    }
    response
}

fn response_none(command: &str) -> String {
    format!("{PROTOCOL}\tnone\t{command}")
}

fn response_error(error: &str) -> String {
    format!("{PROTOCOL}\terror\t{}", base64_encode(error.as_bytes()))
}

fn decode_text(field: &str, label: &str) -> Result<String> {
    let bytes = base64_decode(field).map_err(|error| format!("Invalid {label}: {error}"))?;
    String::from_utf8(bytes).map_err(|_| format!("{label} must be UTF-8"))
}

fn main() {
    let stdin = io::stdin();
    let mut service = Service;
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(error) => {
                eprintln!("MCP Auth sidecar stdin error: {error}");
                break;
            }
        };
        let (response, stop) = service.handle(&line);
        println!("{response}");
        if let Err(error) = io::stdout().flush() {
            eprintln!("MCP Auth sidecar stdout error: {error}");
            break;
        }
        if stop {
            break;
        }
    }
}

fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied();
        let third = chunk.get(2).copied();
        output.push(ALPHABET[(first >> 2) as usize] as char);
        output.push(ALPHABET[((first & 0x03) << 4 | second.unwrap_or(0) >> 4) as usize] as char);
        output.push(second.map_or('=', |value| {
            ALPHABET[((value & 0x0f) << 2 | third.unwrap_or(0) >> 6) as usize] as char
        }));
        output.push(third.map_or('=', |value| ALPHABET[(value & 0x3f) as usize] as char));
    }
    output
}

fn base64_decode(value: &str) -> Result<Vec<u8>> {
    let bytes = value.as_bytes();
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if !bytes.len().is_multiple_of(4) {
        return Err("base64 length is not a multiple of four".to_string());
    }
    let mut output = Vec::with_capacity(bytes.len() / 4 * 3);
    for (index, chunk) in bytes.chunks(4).enumerate() {
        let last = index + 1 == bytes.len().div_ceil(4);
        let first = base64_value(chunk[0]).ok_or_else(|| "invalid base64 character".to_string())?;
        let second =
            base64_value(chunk[1]).ok_or_else(|| "invalid base64 character".to_string())?;
        let third = if chunk[2] == b'=' {
            None
        } else {
            Some(base64_value(chunk[2]).ok_or_else(|| "invalid base64 character".to_string())?)
        };
        let fourth = if chunk[3] == b'=' {
            None
        } else {
            Some(base64_value(chunk[3]).ok_or_else(|| "invalid base64 character".to_string())?)
        };
        if (!last && (third.is_none() || fourth.is_none())) || (third.is_none() && fourth.is_some())
        {
            return Err("invalid base64 padding".to_string());
        }
        output.push((first << 2) | (second >> 4));
        if let Some(third) = third {
            output.push((second << 4) | (third >> 2));
            if let Some(fourth) = fourth {
                output.push((third << 6) | fourth);
            }
        }
    }
    Ok(output)
}

fn base64_value(value: u8) -> Option<u8> {
    match value {
        b'A'..=b'Z' => Some(value - b'A'),
        b'a'..=b'z' => Some(value - b'a' + 26),
        b'0'..=b'9' => Some(value - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}
