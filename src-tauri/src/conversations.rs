use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

use crate::assets_library::discover_conversation_targets;
use crate::models::{
    AppConfig, ArtifactFile, ConversationDetail, ConversationSummary, EnvTarget, TranscriptMessage,
};
use crate::wsl::wsl_to_unc_path;

fn env_antigravity_dir(env: &EnvTarget) -> PathBuf {
    if env.kind == "wsl" {
        let linux = format!("{}/.gemini/antigravity", env.home_dir.trim_end_matches('/'));
        PathBuf::from(wsl_to_unc_path(&env.distro, &linux))
    } else {
        PathBuf::from(&env.home_dir).join(".gemini").join("antigravity")
    }
}

fn sanitize_key(key: &str) -> String {
    key.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect()
}

fn snapshot_dir_for_env(env_key: &str) -> PathBuf {
    std::env::temp_dir()
        .join("AgyEnvManager")
        .join("db-snapshots")
        .join(sanitize_key(env_key))
}

fn file_sig(path: &Path) -> (u64, u64) {
    match fs::metadata(path) {
        Ok(m) => {
            let secs = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (m.len(), secs)
        }
        Err(_) => (0, 0),
    }
}

/// Copies conversation_summaries.db (plus -wal / -shm if present) to a temp snapshot folder
/// so we never hold locks on Antigravity's live database or across \\wsl.localhost.
pub fn ensure_db_snapshot(env_key: &str, antigravity_dir: &Path) -> Option<PathBuf> {
    let src_db = antigravity_dir.join("conversation_summaries.db");
    if !src_db.exists() {
        return None;
    }
    let snap_dir = snapshot_dir_for_env(env_key);
    let dst_db = snap_dir.join("conversation_summaries.db");
    let src_wal = antigravity_dir.join("conversation_summaries.db-wal");
    let dst_wal = snap_dir.join("conversation_summaries.db-wal");
    let src_shm = antigravity_dir.join("conversation_summaries.db-shm");
    let dst_shm = snap_dir.join("conversation_summaries.db-shm");
    let marker = snap_dir.join(".sig");

    let sig = format!("{:?}|{:?}", file_sig(&src_db), file_sig(&src_wal));
    if dst_db.exists() {
        if let Ok(prev) = fs::read_to_string(&marker) {
            if prev.trim() == sig {
                return Some(dst_db);
            }
        }
    }

    fs::create_dir_all(&snap_dir).ok()?;
    fs::copy(&src_db, &dst_db).ok()?;
    if src_wal.exists() {
        let _ = fs::copy(&src_wal, &dst_wal);
    } else {
        let _ = fs::remove_file(&dst_wal);
    }
    if src_shm.exists() {
        let _ = fs::copy(&src_shm, &dst_shm);
    } else {
        let _ = fs::remove_file(&dst_shm);
    }
    let _ = fs::write(&marker, sig);
    Some(dst_db)
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total += dir_size_bytes(&p);
            } else if let Ok(m) = p.metadata() {
                total += m.len();
            }
        }
    }
    total
}

fn count_artifacts(brain_dir: &Path) -> usize {
    fs::read_dir(brain_dir)
        .ok()
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| {
                    e.path().is_file()
                        && e.path()
                            .extension()
                            .and_then(|s| s.to_str())
                            .map(|ext| ext.eq_ignore_ascii_case("md"))
                            .unwrap_or(false)
                })
                .count()
        })
        .unwrap_or(0)
}

fn find_summary_tables(conn: &Connection) -> Vec<String> {
    let mut tables = Vec::new();
    if let Ok(mut stmt) = conn.prepare("SELECT name FROM sqlite_master WHERE type='table'") {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for name in rows.flatten() {
                if name.starts_with("sqlite_")
                    || name.starts_with("conversations_fts")
                    || name == "conversation_parents"
                    || name == "search_schema_version"
                {
                    continue;
                }
                tables.push(name);
            }
        }
    }
    tables.sort_by_key(|name| if name == "conversation_summaries" { 0 } else { 1 });
    tables
}

fn read_summaries_from_sqlite(env: &EnvTarget, agy_dir: &Path) -> Vec<ConversationSummary> {
    let db_path = match ensure_db_snapshot(&env.key, agy_dir) {
        Some(p) => p,
        None => return Vec::new(),
    };
    let conn = match Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    for table in find_summary_tables(&conn) {
        let mut cols = Vec::new();
        if let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info(\"{table}\")")) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
                cols = rows.flatten().collect();
            }
        }
        let pick = |candidates: &[&str]| -> Option<String> {
            candidates
                .iter()
                .find_map(|c| cols.iter().find(|col| col.eq_ignore_ascii_case(c)).cloned())
        };

        let Some(id_col) = pick(&["conversation_id", "id"]) else {
            continue;
        };
        let title_col = pick(&["title", "name", "summary"]);
        let summary_col = pick(&["preview", "summary", "description", "snippet"]);
        let updated_col = pick(&[
            "last_modified_time",
            "updated_at",
            "update_time",
            "last_user_input_time",
            "last_modified",
            "modified_at",
        ]);
        let count_col = pick(&["step_count", "message_count"]);

        let select_title = title_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "''".to_string());
        let select_summary = summary_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "''".to_string());
        let select_updated = updated_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "''".to_string());
        let select_count = count_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "0".to_string());
        let sql = format!(
            "SELECT CAST(\"{id_col}\" AS TEXT), COALESCE(CAST({select_title} AS TEXT), ''), COALESCE(CAST({select_summary} AS TEXT), ''), COALESCE(CAST({select_updated} AS TEXT), ''), COALESCE(CAST({select_count} AS INTEGER), 0) FROM \"{table}\" LIMIT 500"
        );

        let mut stmt = match conn.prepare(&sql) {
            Ok(s) => s,
            Err(_) => continue,
        };
        let rows = match stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4).unwrap_or(0).max(0) as usize,
            ))
        }) {
            Ok(r) => r,
            Err(_) => continue,
        };

        let mut out = Vec::new();
        for (id, title, summary, updated_at, step_count) in rows.flatten() {
            if id.trim().is_empty() || id.eq_ignore_ascii_case("tempmediaStorage") {
                continue;
            }
            let brain_dir = agy_dir.join("brain").join(&id);
            out.push(ConversationSummary {
                id: id.clone(),
                env_key: env.key.clone(),
                env_label: env.label.clone(),
                title: if title.trim().is_empty() { id.clone() } else { title },
                summary,
                updated_at,
                message_count: step_count,
                artifact_count: 0,
                size_bytes: 0,
                brain_dir: brain_dir.to_string_lossy().to_string(),
                source: "sqlite".to_string(),
            });
        }
        if !out.is_empty() {
            return out;
        }
    }
    Vec::new()
}

fn find_single_summary_in_sqlite(
    env: &EnvTarget,
    agy_dir: &Path,
    conversation_id: &str,
) -> Option<ConversationSummary> {
    let db_path = ensure_db_snapshot(&env.key, agy_dir)?;
    let conn = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    for table in find_summary_tables(&conn) {
        let mut cols = Vec::new();
        if let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info(\"{table}\")")) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
                cols = rows.flatten().collect();
            }
        }
        let pick = |candidates: &[&str]| -> Option<String> {
            candidates
                .iter()
                .find_map(|c| cols.iter().find(|col| col.eq_ignore_ascii_case(c)).cloned())
        };
        let Some(id_col) = pick(&["conversation_id", "id"]) else {
            continue;
        };
        let title_col = pick(&["title", "name", "summary"]);
        let summary_col = pick(&["preview", "summary", "description", "snippet"]);
        let updated_col = pick(&[
            "last_modified_time",
            "updated_at",
            "update_time",
            "last_user_input_time",
            "last_modified",
            "modified_at",
        ]);
        let count_col = pick(&["step_count", "message_count"]);

        let select_title = title_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "''".to_string());
        let select_summary = summary_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "''".to_string());
        let select_updated = updated_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "''".to_string());
        let select_count = count_col
            .as_ref()
            .map(|c| format!("\"{c}\""))
            .unwrap_or_else(|| "0".to_string());
        let sql = format!(
            "SELECT COALESCE(CAST({select_title} AS TEXT), ''), COALESCE(CAST({select_summary} AS TEXT), ''), COALESCE(CAST({select_updated} AS TEXT), ''), COALESCE(CAST({select_count} AS INTEGER), 0) FROM \"{table}\" WHERE CAST(\"{id_col}\" AS TEXT) = ?1 LIMIT 1"
        );
        if let Ok(mut stmt) = conn.prepare(&sql) {
            if let Ok((title, summary, updated_at, step_count)) =
                stmt.query_row([conversation_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3).unwrap_or(0).max(0) as usize,
                    ))
                })
            {
                let brain_dir = agy_dir.join("brain").join(conversation_id);
                return Some(ConversationSummary {
                    id: conversation_id.to_string(),
                    env_key: env.key.clone(),
                    env_label: env.label.clone(),
                    title: if title.trim().is_empty() {
                        conversation_id.to_string()
                    } else {
                        title
                    },
                    summary,
                    updated_at,
                    message_count: step_count,
                    artifact_count: 0,
                    size_bytes: 0,
                    brain_dir: brain_dir.to_string_lossy().to_string(),
                    source: "sqlite".to_string(),
                });
            }
        }
    }
    None
}

fn is_valid_brain_dir(id: &str, dir: &Path) -> bool {
    if id.is_empty()
        || id.starts_with('.')
        || id.eq_ignore_ascii_case("tempmediaStorage")
    {
        return false;
    }
    let transcript = dir
        .join(".system_generated")
        .join("logs")
        .join("transcript.jsonl");
    if transcript.exists() {
        return true;
    }
    count_artifacts(dir) > 0
}

fn scan_brain_fallback(env: &EnvTarget, agy_dir: &Path, existing_ids: &HashSet<String>) -> Vec<ConversationSummary> {
    let brain_root = agy_dir.join("brain");
    let entries = match fs::read_dir(&brain_root) {
        Ok(e) => e,
        Err(_) => return Vec::new(),
    };

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        if existing_ids.contains(&id) || !is_valid_brain_dir(&id, &dir) {
            continue;
        }
        let transcript = dir
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        let (first_text, count) = read_transcript_preview(&transcript);
        let updated_at = fs::metadata(&transcript)
            .or_else(|_| fs::metadata(&dir))
            .ok()
            .and_then(|m| m.modified().ok())
            .map(|t| {
                let dt: chrono::DateTime<chrono::Local> = t.into();
                dt.to_rfc3339()
            })
            .unwrap_or_default();

        let title = if first_text.is_empty() {
            id.clone()
        } else {
            first_text.chars().take(48).collect()
        };

        out.push(ConversationSummary {
            id,
            env_key: env.key.clone(),
            env_label: env.label.clone(),
            title,
            summary: first_text.chars().take(120).collect(),
            updated_at,
            message_count: count,
            artifact_count: 0,
            size_bytes: 0,
            brain_dir: dir.to_string_lossy().to_string(),
            source: "brain-fallback".to_string(),
        });
    }
    out
}

fn normalize_role(val: &Value) -> String {
    if let Some(r) = val.get("role").and_then(|v| v.as_str()) {
        return r.to_string();
    }
    match val.get("type").and_then(|v| v.as_str()) {
        Some("USER_INPUT") => "user".to_string(),
        Some("PLANNER_RESPONSE") => "assistant".to_string(),
        Some("SYSTEM_MESSAGE") => "system".to_string(),
        Some(other) => other.to_string(),
        None => "event".to_string(),
    }
}

fn clean_user_request_text(raw: &str) -> String {
    let start_tag = "<USER_REQUEST>";
    let end_tag = "</USER_REQUEST>";
    if let Some(start_idx) = raw.find(start_tag) {
        let after_start = &raw[start_idx + start_tag.len()..];
        if let Some(end_idx) = after_start.find(end_tag) {
            return after_start[..end_idx].trim().to_string();
        }
    }
    raw.trim().to_string()
}

fn extract_message_text_strict(val: &Value) -> Option<String> {
    for key in ["content", "text", "message", "prompt"] {
        if let Some(s) = val.get(key).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(s.to_string());
            }
        }
        if let Some(arr) = val.get(key).and_then(|v| v.as_array()) {
            let joined: Vec<String> = arr
                .iter()
                .filter_map(|item| {
                    item.as_str()
                        .map(|s| s.to_string())
                        .or_else(|| item.get("text").and_then(|t| t.as_str()).map(|s| s.to_string()))
                })
                .collect();
            let combined = joined.join("\n");
            if !combined.trim().is_empty() {
                return Some(combined);
            }
        }
    }
    None
}

fn read_transcript_preview(path: &Path) -> (String, usize) {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return (String::new(), 0),
    };
    let mut count = 0usize;
    let mut first_user = String::new();
    let mut first_assistant = String::new();
    for line in BufReader::new(file).lines().flatten() {
        if line.trim().is_empty() {
            continue;
        }
        count += 1;
        if !first_user.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            let role = normalize_role(&v);
            let is_user = role.eq_ignore_ascii_case("user");
            let is_assistant = role.eq_ignore_ascii_case("assistant");
            if !is_user && !is_assistant {
                continue;
            }
            let Some(raw_text) = extract_message_text_strict(&v) else {
                continue;
            };
            let cleaned = if is_user {
                clean_user_request_text(&raw_text)
            } else {
                raw_text
            };
            let trimmed = cleaned.trim().replace('\n', " ");
            if trimmed.is_empty() || trimmed.starts_with("{\"cache_read_tokens\"") {
                continue;
            }
            if is_user {
                first_user = trimmed;
            } else if first_assistant.is_empty() {
                first_assistant = trimmed;
            }
        }
    }
    let chosen = if !first_user.is_empty() {
        first_user
    } else {
        first_assistant
    };
    (chosen, count)
}

fn extract_message_content(val: &Value) -> String {
    for key in ["content", "text", "message", "prompt"] {
        if let Some(s) = val.get(key).and_then(|v| v.as_str()) {
            return s.to_string();
        }
        if let Some(arr) = val.get(key).and_then(|v| v.as_array()) {
            let joined: Vec<String> = arr
                .iter()
                .filter_map(|item| {
                    item.as_str()
                        .map(|s| s.to_string())
                        .or_else(|| item.get("text").and_then(|t| t.as_str()).map(|s| s.to_string()))
                })
                .collect();
            if !joined.is_empty() {
                return joined.join("\n");
            }
        }
    }
    val.to_string()
}

pub fn list_conversations(
    config: &AppConfig,
    env_filter: Option<&str>,
    query: Option<&str>,
) -> Vec<ConversationSummary> {
    let envs = discover_conversation_targets(config);
    let q = query.unwrap_or("").trim().to_lowercase();
    let mut all = Vec::new();

    for env in envs {
        if let Some(filter) = env_filter {
            if !filter.is_empty() && filter != "all" && env.key != filter {
                continue;
            }
        }
        let _lease = if env.kind == "wsl" {
            Some(crate::wsl::acquire_wsl_lease(&env.distro))
        } else {
            None
        };
        let agy_dir = env_antigravity_dir(&env);
        let mut items = read_summaries_from_sqlite(&env, &agy_dir);
        let seen: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
        items.extend(scan_brain_fallback(&env, &agy_dir, &seen));
        all.extend(items);
    }

    if !q.is_empty() {
        all.retain(|s| {
            s.title.to_lowercase().contains(&q)
                || s.summary.to_lowercase().contains(&q)
                || s.id.to_lowercase().contains(&q)
        });
    }

    all.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    all
}

pub fn get_conversation_detail(
    config: &AppConfig,
    env_key: &str,
    conversation_id: &str,
) -> Result<ConversationDetail, String> {
    let envs = discover_conversation_targets(config);
    let env = envs
        .into_iter()
        .find(|e| e.key == env_key)
        .ok_or_else(|| format!("未找到环境：{env_key}"))?;
    let _lease = if env.kind == "wsl" {
        Some(crate::wsl::acquire_wsl_lease(&env.distro))
    } else {
        None
    };
    let agy_dir = env_antigravity_dir(&env);
    let brain_dir = agy_dir.join("brain").join(conversation_id);
    if !brain_dir.exists() {
        return Err(format!("会话目录不存在：{}", brain_dir.display()));
    }

    let mut summary = find_single_summary_in_sqlite(&env, &agy_dir, conversation_id).unwrap_or(
        ConversationSummary {
            id: conversation_id.to_string(),
            env_key: env.key.clone(),
            env_label: env.label.clone(),
            title: conversation_id.to_string(),
            summary: String::new(),
            updated_at: String::new(),
            message_count: 0,
            artifact_count: 0,
            size_bytes: 0,
            brain_dir: brain_dir.to_string_lossy().to_string(),
            source: "brain-fallback".to_string(),
        },
    );
    summary.artifact_count = count_artifacts(&brain_dir);
    summary.size_bytes = dir_size_bytes(&brain_dir);

    let transcript_path = brain_dir
        .join(".system_generated")
        .join("logs")
        .join("transcript.jsonl");
    let mut messages = Vec::new();
    if let Ok(file) = File::open(&transcript_path) {
        const MAX_CHARS: usize = 6000;
        for (idx, line) in BufReader::new(file).lines().flatten().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            let (role, timestamp, raw_content) = match serde_json::from_str::<Value>(&line) {
                Ok(v) => {
                    let role = normalize_role(&v);
                    let raw = extract_message_content(&v);
                    let cleaned = if role.eq_ignore_ascii_case("user") {
                        clean_user_request_text(&raw)
                    } else {
                        raw
                    };
                    (
                        role,
                        v.get("timestamp")
                            .or_else(|| v.get("created_at"))
                            .and_then(|t| t.as_str())
                            .unwrap_or("")
                            .to_string(),
                        cleaned,
                    )
                }
                Err(_) => ("raw".to_string(), String::new(), line),
            };
            let truncated = raw_content.chars().count() > MAX_CHARS;
            let content = if truncated {
                raw_content.chars().take(MAX_CHARS).collect()
            } else {
                raw_content
            };
            messages.push(TranscriptMessage {
                index: idx + 1,
                role,
                timestamp,
                content,
                truncated,
            });
        }
    }

    let mut artifacts = Vec::new();
    if let Ok(entries) = fs::read_dir(&brain_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file()
                && p.extension()
                    .and_then(|s| s.to_str())
                    .map(|ext| ext.eq_ignore_ascii_case("md"))
                    .unwrap_or(false)
            {
                let size_bytes = p.metadata().map(|m| m.len()).unwrap_or(0);
                let preview = fs::read_to_string(&p)
                    .unwrap_or_default()
                    .chars()
                    .take(12_000)
                    .collect();
                artifacts.push(ArtifactFile {
                    name: entry.file_name().to_string_lossy().to_string(),
                    path: p.to_string_lossy().to_string(),
                    size_bytes,
                    preview,
                });
            }
        }
    }

    Ok(ConversationDetail {
        summary,
        messages,
        artifacts,
    })
}

pub fn render_conversation_markdown(detail: &ConversationDetail) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {}\n\n", detail.summary.title));
    out.push_str(&format!("- 会话 ID：`{}`\n", detail.summary.id));
    out.push_str(&format!("- 所属环境：{}\n", detail.summary.env_label));
    if !detail.summary.updated_at.is_empty() {
        out.push_str(&format!("- 更新时间：{}\n", detail.summary.updated_at));
    }
    out.push_str("\n---\n\n");
    for msg in &detail.messages {
        out.push_str(&format!("### {} ({})\n\n{}\n\n", msg.role, msg.timestamp, msg.content));
    }
    out
}

pub fn export_conversation_markdown(
    config: &AppConfig,
    env_key: &str,
    conversation_id: &str,
    target_path: &str,
) -> Result<String, String> {
    let detail = get_conversation_detail(config, env_key, conversation_id)?;
    let md = render_conversation_markdown(&detail);
    let path = Path::new(target_path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败：{e}"))?;
    }
    fs::write(path, md.as_bytes()).map_err(|e| format!("写入 Markdown 失败：{e}"))?;
    Ok(target_path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sqlite_snapshot_and_renders_markdown() {
        let tmp = std::env::temp_dir().join(format!("agy-conv-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(tmp.join("brain").join("c1").join(".system_generated").join("logs")).unwrap();
        let db_path = tmp.join("conversation_summaries.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "CREATE TABLE summaries (id TEXT PRIMARY KEY, title TEXT, summary TEXT, updated_at TEXT)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO summaries VALUES ('c1', 'Test Conv', 'Short summary', '2026-12-25T04:00:00+08:00')",
                [],
            )
            .unwrap();
        }
        fs::write(
            tmp.join("brain").join("c1").join(".system_generated").join("logs").join("transcript.jsonl"),
            "{\"role\":\"user\",\"timestamp\":\"2026-12-25\",\"content\":\"hi\"}\n",
        )
        .unwrap();

        let env = EnvTarget {
            key: format!("test-{}", uuid::Uuid::new_v4()),
            label: "Test".into(),
            kind: "windows".into(),
            target_type: "environment".into(),
            instance_id: None,
            distro: String::new(),
            home_dir: String::new(),
            isolated: false,
            running: false,
            config_dir_key: "test".into(),
            shared_with: Vec::new(),
            config_path: String::new(),
        };
        let rows = read_summaries_from_sqlite(&env, &tmp);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title, "Test Conv");
        assert_eq!(rows[0].message_count, 0);

        let md = render_conversation_markdown(&ConversationDetail {
            summary: rows[0].clone(),
            messages: vec![TranscriptMessage {
                index: 1,
                role: "user".into(),
                timestamp: "2026-12-25".into(),
                content: "hi".into(),
                truncated: false,
            }],
            artifacts: Vec::new(),
        });
        assert!(md.contains("# Test Conv"));
        assert!(md.contains("hi"));

        let _ = fs::remove_dir_all(&tmp);
        let _ = fs::remove_dir_all(snapshot_dir_for_env(&env.key));
    }

    #[test]
    fn cleans_user_request_and_skips_system_messages_in_preview() {
        let raw = "<USER_REQUEST>\nHello world\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>";
        assert_eq!(clean_user_request_text(raw), "Hello world");
        assert_eq!(clean_user_request_text("  plain prompt  "), "plain prompt");

        let tmp = std::env::temp_dir().join(format!("agy-preview-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let transcript = tmp.join("transcript.jsonl");
        fs::write(
            &transcript,
            concat!(
                "{\"type\":\"SYSTEM_MESSAGE\",\"content\":\"sys noise\"}\n",
                "{\"type\":\"USER_INPUT\",\"content\":\"<USER_REQUEST>\\nBuild Tauri app\\n</USER_REQUEST>\\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>\"}\n",
                "{\"type\":\"PLANNER_RESPONSE\",\"content\":\"Sure!\"}\n"
            ),
        )
        .unwrap();

        let (preview, count) = read_transcript_preview(&transcript);
        assert_eq!(count, 3);
        assert_eq!(preview, "Build Tauri app");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn prefers_real_conversation_summaries_schema_over_fts_tables() {
        let tmp = std::env::temp_dir().join(format!("agy-real-schema-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let db_path = tmp.join("conversation_summaries.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "CREATE TABLE conversations_fts_content (id TEXT, title TEXT, summary TEXT, updated_at TEXT)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO conversations_fts_content VALUES ('wrong', 'FTS Row', 'bad', '2020-01-01')",
                [],
            )
            .unwrap();
            conn.execute(
                "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER, last_modified_time TEXT)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO conversation_summaries VALUES ('real-1', 'Real Title', 'Real Preview', 42, '2026-12-25T05:00:00Z')",
                [],
            )
            .unwrap();
        }

        let env = EnvTarget {
            key: format!("real-{}", uuid::Uuid::new_v4()),
            label: "Windows".into(),
            kind: "windows".into(),
            target_type: "environment".into(),
            instance_id: None,
            distro: String::new(),
            home_dir: String::new(),
            isolated: false,
            running: false,
            config_dir_key: "real".into(),
            shared_with: Vec::new(),
            config_path: String::new(),
        };
        let rows = read_summaries_from_sqlite(&env, &tmp);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "real-1");
        assert_eq!(rows[0].title, "Real Title");
        assert_eq!(rows[0].summary, "Real Preview");
        assert_eq!(rows[0].message_count, 42);
        assert_eq!(rows[0].updated_at, "2026-12-25T05:00:00Z");

        let single = find_single_summary_in_sqlite(&env, &tmp, "real-1").unwrap();
        assert_eq!(single.summary, "Real Preview");
        assert_eq!(single.message_count, 42);

        let _ = fs::remove_dir_all(&tmp);
        let _ = fs::remove_dir_all(snapshot_dir_for_env(&env.key));
    }

    #[test]
    fn filters_temp_media_and_empty_dirs_in_brain_fallback() {
        let tmp = std::env::temp_dir().join(format!("agy-brain-filter-{}", uuid::Uuid::new_v4()));
        let brain = tmp.join("brain");
        fs::create_dir_all(brain.join("tempmediaStorage")).unwrap();
        fs::create_dir_all(brain.join("empty-dir")).unwrap();
        let valid_dir = brain.join("abc12345-6789");
        fs::create_dir_all(valid_dir.join(".system_generated").join("logs")).unwrap();
        fs::write(
            valid_dir.join(".system_generated").join("logs").join("transcript.jsonl"),
            "{\"type\":\"USER_INPUT\",\"content\":\"hi\"}\n",
        )
        .unwrap();

        let env = EnvTarget {
            key: "win-test".into(),
            label: "Windows".into(),
            kind: "windows".into(),
            target_type: "environment".into(),
            instance_id: None,
            distro: String::new(),
            home_dir: String::new(),
            isolated: false,
            running: false,
            config_dir_key: "win".into(),
            shared_with: Vec::new(),
            config_path: String::new(),
        };
        let found = scan_brain_fallback(&env, &tmp, &HashSet::new());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "abc12345-6789");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn skips_telemetry_json_lines_in_transcript_preview() {
        let tmp = std::env::temp_dir().join(format!("agy-telemetry-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let transcript = tmp.join("transcript.jsonl");
        fs::write(
            &transcript,
            concat!(
                "{\"cache_read_tokens\":0,\"created_at\":\"2026-12-26T15:56:13Z\",\"input_tokens\":5949,\"model\":\"gemini\"}\n",
                "{\"type\":\"PLANNER_RESPONSE\",\"content\":\"Assistant fallback\"}\n",
                "{\"type\":\"USER_INPUT\",\"content\":\"<USER_REQUEST>Real prompt</USER_REQUEST>\"}\n"
            ),
        )
        .unwrap();

        let (preview, count) = read_transcript_preview(&transcript);
        assert_eq!(count, 3);
        assert_eq!(preview, "Real prompt");
        let _ = fs::remove_dir_all(&tmp);
    }
}
