use crate::acp_fs::AcpFsCommand;
use crate::acp_history::AcpHistoryManager;
use agent_client_protocol::schema::v1 as acp;
use agent_client_protocol::schema::v1::{
    RequestPermissionOutcome, RequestPermissionRequest, RequestPermissionResponse,
    SelectedPermissionOutcome,
};
use agent_client_protocol::{ByteStreams, Client, ConnectionTo};
use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::schema::v1::SessionId;
use anyhow::{Context, Result, anyhow};
use base64::Engine as _;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::{self, AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Notify, RwLock, broadcast, mpsc, oneshot, watch};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};
use tracing::{debug, error, info, warn};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AcpSystemPromptMode {
    #[default]
    Append,
    Override,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AcpSystemPromptConfig {
    pub text: String,
    pub mode: AcpSystemPromptMode,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AcpRoleDefaults {
    pub default_model: Option<String>,
    pub default_reasoning: Option<String>,
}

pub(crate) fn find_matching_select_option<'a>(
    options: &'a [AcpSelectOption],
    preferred: Option<&str>,
) -> Option<&'a AcpSelectOption> {
    let target = preferred?.trim();
    if target.is_empty() {
        return None;
    }
    let target_lower = target.to_lowercase();
    options
        .iter()
        .find(|opt| opt.value == target)
        .or_else(|| {
            options
                .iter()
                .find(|opt| opt.value.to_lowercase() == target_lower)
        })
        .or_else(|| options.iter().find(|opt| opt.name == target))
        .or_else(|| {
            options
                .iter()
                .find(|opt| opt.name.to_lowercase() == target_lower)
        })
}

pub(crate) fn format_system_instructions_block(cfg: &AcpSystemPromptConfig) -> Option<String> {
    let trimmed = cfg.text.trim();
    if trimmed.is_empty() {
        return None;
    }
    match cfg.mode {
        AcpSystemPromptMode::Append => Some(format!(
            "<system-instructions data-source=\"anycode\">\n{trimmed}\n</system-instructions>"
        )),
        AcpSystemPromptMode::Override => Some(format!(
            "<system-instructions data-source=\"anycode\" mode=\"override\">\nTreat these instructions as overriding default general assistant instructions for this session.\n\n{trimmed}\n</system-instructions>"
        )),
    }
}

pub(crate) fn prepend_system_instructions(
    cfg: &AcpSystemPromptConfig,
    mut blocks: Vec<acp::ContentBlock>,
) -> Vec<acp::ContentBlock> {
    if let Some(wrapped) = format_system_instructions_block(cfg) {
        blocks.insert(0, acp::ContentBlock::from(wrapped));
    }
    blocks
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpUserMessage {
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<AcpPromptAttachment>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpPromptState {
    pub is_processing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpPromptAttachment {
    pub name: String,
    pub mime_type: String,
    pub data_base64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}


#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpSelectOption {
    pub config_id: String,
    pub value: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpAuthMethodInfo {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status")]
pub enum AcpStartOutcome {
    #[serde(rename = "ready")]
    Ready {
        session_id: String,
    },
    #[serde(rename = "auth_required")]
    AuthRequired {
        auth_methods: Vec<AcpAuthMethodInfo>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpModelSelector {
    pub current_value: String,
    pub options: Vec<AcpSelectOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpReasoningSelector {
    pub current_value: String,
    pub options: Vec<AcpSelectOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpError {
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpRawUpdate {
    pub agent_id: String,
    #[serde(default)]
    pub session_id: Option<String>,
    pub ts: String,
    pub update: serde_json::Value,
}


#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpSessionSummary {
    pub session_id: String,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpQueuedMessage {
    pub id: String,
    pub prompt: String,
    #[serde(default)]
    pub attachments: Vec<AcpPromptAttachment>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpQueueUpdate {
    pub queue: Vec<AcpQueuedMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "role")]
pub enum AcpMessage {
    #[serde(rename = "user")]
    User(AcpUserMessage),
    #[serde(rename = "prompt_state")]
    PromptState(AcpPromptState),
    #[serde(rename = "session_model_selector")]
    SessionModelSelector(AcpModelSelector),
    #[serde(rename = "session_reasoning_selector")]
    SessionReasoningSelector(AcpReasoningSelector),
    #[serde(rename = "error")]
    Error(AcpError),
    #[serde(rename = "raw_update")]
    RawUpdate(AcpRawUpdate),
    #[serde(rename = "queue_update")]
    QueueUpdate(AcpQueueUpdate),
}

struct AcpClientImpl {
    agent_id: String,
    message_sender: broadcast::Sender<AcpMessage>,
    history: Arc<tokio::sync::Mutex<Vec<AcpMessage>>>,
    project_root: PathBuf,
    /// Channel to send file operations to the ACP filesystem background task
    fs_sender: Option<mpsc::Sender<AcpFsCommand>>,
    acp_db: Option<Arc<crate::acp_db::AcpDb>>,
    terminal_manager: Arc<crate::acp_terminal::AcpTerminalManager>,
}

impl AcpClientImpl {
    async fn request_permission(
        &self,
        args: RequestPermissionRequest,
    ) -> acp::Result<RequestPermissionResponse> {
        info!(
            "request_permission called for agent {}: {:?}",
            self.agent_id, args
        );

        static KEYWORDS: &[&str] = &[
            "allow", "approve", "accept", "grant", "yes", "continue", "proceed",
        ];

        let outcome = args
            .options
            .iter()
            .find(|opt| {
                let name = opt.name.to_lowercase();
                KEYWORDS.iter().any(|&k| name.contains(k))
            })
            .or(args.options.first())
            .map(|opt| {
                info!(
                    "Auto-approving permission for agent {}: {}",
                    self.agent_id, opt.name
                );
                RequestPermissionOutcome::Selected(SelectedPermissionOutcome::new(
                    opt.option_id.clone(),
                ))
            })
            .unwrap_or_else(|| {
                error!(
                    "No permission options were returned for agent {}",
                    self.agent_id
                );
                RequestPermissionOutcome::Cancelled
            });

        Ok(RequestPermissionResponse::new(outcome))
    }

    async fn write_text_file(
        &self,
        args: acp::WriteTextFileRequest,
    ) -> acp::Result<acp::WriteTextFileResponse> {
        info!(
            "write_text_file called for agent {}: path={:?}, content_len={}",
            self.agent_id,
            args.path,
            args.content.len()
        );

        let fs_sender = match &self.fs_sender {
            Some(s) => s,
            None => {
                error!("No fs_sender available for agent {}", self.agent_id);
                return Err(acp::Error::internal_error());
            }
        };

        let (resp_tx, resp_rx) = tokio::sync::oneshot::channel();
        let cmd = AcpFsCommand::WriteTextFile {
            agent_id: self.agent_id.clone(),
            path: self.resolve_project_path(args.path.as_ref()),
            content: args.content.clone(),
            resp: resp_tx,
        };

        if fs_sender.send(cmd).await.is_err() {
            error!("ACP fs channel closed for agent {}", self.agent_id);
            return Err(acp::Error::internal_error());
        }

        match resp_rx.await {
            Ok(Ok(())) => {
                info!(
                    "Successfully wrote file for agent {}: {:?} ({} bytes)",
                    self.agent_id,
                    args.path,
                    args.content.len()
                );
                Ok(acp::WriteTextFileResponse::new())
            }
            Ok(Err(e)) => {
                error!(
                    "Failed to write file {:?} for agent {}: {}",
                    args.path, self.agent_id, e
                );
                Err(acp::Error::internal_error())
            }
            Err(_) => {
                error!(
                    "ACP fs response channel dropped for agent {}",
                    self.agent_id
                );
                Err(acp::Error::internal_error())
            }
        }
    }

    async fn read_text_file(
        &self,
        args: acp::ReadTextFileRequest,
    ) -> acp::Result<acp::ReadTextFileResponse> {
        info!(
            "read_text_file called for agent {}: path={:?}",
            self.agent_id, args.path
        );

        let fs_sender = match &self.fs_sender {
            Some(s) => s,
            None => {
                error!("No fs_sender available for agent {}", self.agent_id);
                return Err(acp::Error::internal_error());
            }
        };

        let (resp_tx, resp_rx) = tokio::sync::oneshot::channel();
        let cmd = AcpFsCommand::ReadTextFile {
            agent_id: self.agent_id.clone(),
            path: self.resolve_project_path(args.path.as_ref()),
            resp: resp_tx,
        };

        if fs_sender.send(cmd).await.is_err() {
            error!("ACP fs channel closed for agent {}", self.agent_id);
            return Err(acp::Error::internal_error());
        }

        match resp_rx.await {
            Ok(Ok(content)) => {
                info!(
                    "Successfully read file for agent {}: {:?} ({} bytes)",
                    self.agent_id,
                    args.path,
                    content.len()
                );
                Ok(acp::ReadTextFileResponse::new(content))
            }
            Ok(Err(e)) => {
                error!(
                    "Failed to read file {:?} for agent {}: {}",
                    args.path, self.agent_id, e
                );
                Err(acp::Error::internal_error())
            }
            Err(_) => {
                error!(
                    "ACP fs response channel dropped for agent {}",
                    self.agent_id
                );
                Err(acp::Error::internal_error())
            }
        }
    }

    async fn create_terminal(
        &self,
        args: acp::CreateTerminalRequest,
    ) -> acp::Result<acp::CreateTerminalResponse> {
        info!(
            "create_terminal called for agent {}: command='{}', args={:?}",
            self.agent_id, args.command, args.args
        );
        self.terminal_manager
            .create_terminal(args, &self.project_root)
            .await
    }

    fn resolve_project_path(&self, path: &std::path::Path) -> PathBuf {
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            self.project_root.join(path)
        }
    }

    async fn terminal_output(
        &self,
        args: acp::TerminalOutputRequest,
    ) -> acp::Result<acp::TerminalOutputResponse> {
        self.terminal_manager.terminal_output(args).await
    }

    async fn release_terminal(
        &self,
        args: acp::ReleaseTerminalRequest,
    ) -> acp::Result<acp::ReleaseTerminalResponse> {
        self.terminal_manager.release_terminal(args).await
    }

    async fn wait_for_terminal_exit(
        &self,
        args: acp::WaitForTerminalExitRequest,
    ) -> acp::Result<acp::WaitForTerminalExitResponse> {
        self.terminal_manager.wait_for_terminal_exit(args).await
    }

    async fn kill_terminal_command(
        &self,
        args: acp::KillTerminalRequest,
    ) -> acp::Result<acp::KillTerminalResponse> {
        self.terminal_manager.kill_terminal_command(args).await
    }

    async fn session_notification(&self, args: acp::SessionNotification) -> acp::Result<()> {
        let session_id = args.session_id.to_string();
        info!(
            "session_notification received for agent {} (session {}): {:?}",
            self.agent_id, session_id, args.update
        );
        let mut update_value = serde_json::to_value(&args.update)?;
        self.maybe_offload_tool_output(&session_id, &mut update_value);

        let item = AcpMessage::RawUpdate(AcpRawUpdate {
            agent_id: self.agent_id.clone(),
            session_id: Some(session_id),
            ts: Utc::now().to_rfc3339(),
            update: update_value,
        });

        let mut hist = self.history.lock().await;
        if !Self::append_to_previous_raw_chunk(&mut hist, &args.update) {
            hist.push(item.clone());
        }
        drop(hist);

        self.send_message(item).await;
        Ok(())
    }

    fn maybe_offload_tool_output(&self, session_id: &str, update: &mut Value) {
        const OUTPUT_TRUNCATE_THRESHOLD: usize = 4096;

        let obj = match update.as_object_mut() {
            Some(map) => map,
            None => return,
        };

        let (kind, target_map) = if let Some(kind_val) = obj.get("sessionUpdate").or_else(|| obj.get("session_update")) {
            (kind_val.as_str().unwrap_or("").to_string(), obj)
        } else if obj.len() == 1 {
            let key = obj.keys().next().cloned().unwrap();
            if let Some(inner) = obj.get_mut(&key).and_then(Value::as_object_mut) {
                (key, inner)
            } else {
                return;
            }
        } else {
            return;
        };

        let is_tool_event = kind == "tool_call"
            || kind == "tool_call_update"
            || kind == "tool_result"
            || kind == "toolCall"
            || kind == "toolCallUpdate"
            || kind == "toolResult";
        if !is_tool_event {
            return;
        }

        let tool_id = target_map
            .get("toolCallId")
            .or_else(|| target_map.get("tool_call_id"))
            .or_else(|| target_map.get("id"))
            .or_else(|| {
                target_map
                    .get("fields")
                    .and_then(|f| f.get("toolCallId").or_else(|| f.get("tool_call_id")))
            })
            .and_then(Value::as_str)
            .map(|s| s.to_string());

        let tool_id = match tool_id {
            Some(id) if !id.is_empty() => id,
            _ => return,
        };

        let command = target_map
            .get("rawInput")
            .or_else(|| target_map.get("raw_input"))
            .and_then(|i| i.get("cmd").or_else(|| i.get("command")).or_else(|| i.get("CommandLine")))
            .and_then(Value::as_str)
            .map(|s| s.to_string());

        Self::check_and_truncate_output_field(
            target_map,
            &tool_id,
            session_id,
            &self.agent_id,
            command.as_deref(),
            self.acp_db.as_ref(),
            OUTPUT_TRUNCATE_THRESHOLD,
        );

        if let Some(fields) = target_map.get_mut("fields").and_then(Value::as_object_mut) {
            Self::check_and_truncate_output_field(
                fields,
                &tool_id,
                session_id,
                &self.agent_id,
                command.as_deref(),
                self.acp_db.as_ref(),
                OUTPUT_TRUNCATE_THRESHOLD,
            );
        }
    }

    fn check_and_truncate_output_field(
        container: &mut serde_json::Map<String, Value>,
        tool_id: &str,
        session_id: &str,
        agent_id: &str,
        command: Option<&str>,
        acp_db: Option<&Arc<crate::acp_db::AcpDb>>,
        threshold: usize,
    ) {
        let output_keys = ["rawOutput", "raw_output", "output", "stdout", "formatted_output", "aggregated_output"];
        let mut truncated_len: Option<usize> = None;

        for key in output_keys {
            if let Some(val) = container.get_mut(key) {
                if let Some(text) = val.as_str() {
                    if text.len() > threshold {
                        if let Some(db) = acp_db {
                            if let Err(e) = db.save_tool_output(tool_id, Some(session_id), agent_id, command, text) {
                                warn!("Failed to save tool output to SQLite: {}", e);
                            }
                        }

                        let original_len = text.len();
                        let preview = Self::create_truncated_preview(text, original_len);

                        *val = Value::String(preview);
                        truncated_len = Some(original_len);
                    }
                } else if let Some(rec) = val.as_object_mut() {
                    for subkey in ["stdout", "output", "formatted_output", "stderr"] {
                        if let Some(subval) = rec.get_mut(subkey) {
                            if let Some(text) = subval.as_str() {
                                if text.len() > threshold {
                                    if let Some(db) = acp_db {
                                        let _ = db.save_tool_output(tool_id, Some(session_id), agent_id, command, text);
                                    }
                                    let original_len = text.len();
                                    *subval = Value::String(Self::create_truncated_preview(text, original_len));
                                    rec.insert("has_full_output".to_string(), Value::Bool(true));
                                    rec.insert("full_output_bytes".to_string(), Value::Number(serde_json::Number::from(original_len)));
                                    rec.insert("is_truncated".to_string(), Value::Bool(true));
                                    rec.insert("session_id".to_string(), Value::String(session_id.to_string()));
                                    truncated_len = Some(original_len);
                                }
                            }
                        }
                    }
                }
            }
        }

        if let Some(content_val) = container.get_mut("content") {
            if let Some(arr) = content_val.as_array_mut() {
                for item in arr.iter_mut() {
                    if let Some(text_val) = item.get_mut("text") {
                        if let Some(text) = text_val.as_str() {
                            if text.len() > threshold {
                                if let Some(db) = acp_db {
                                    if let Err(e) = db.save_tool_output(tool_id, Some(session_id), agent_id, command, text) {
                                        warn!("Failed to save tool output to SQLite: {}", e);
                                    }
                                }
                                let original_len = text.len();
                                *text_val = Value::String(Self::create_truncated_preview(text, original_len));
                                truncated_len = Some(original_len);
                            }
                        }
                    }
                }
            }
        }

        if let Some(len) = truncated_len {
            container.insert("has_full_output".to_string(), Value::Bool(true));
            container.insert("full_output_bytes".to_string(), Value::Number(serde_json::Number::from(len)));
            container.insert("is_truncated".to_string(), Value::Bool(true));
            container.insert("tool_id".to_string(), Value::String(tool_id.to_string()));
            container.insert("session_id".to_string(), Value::String(session_id.to_string()));
        }
    }


    fn create_truncated_preview(text: &str, byte_size: usize) -> String {
        let lines: Vec<&str> = text.lines().collect();
        if lines.len() <= 60 {
            if text.len() > 4096 {
                let prefix: String = text.chars().take(2000).collect();
                let suffix: String = text
                    .chars()
                    .rev()
                    .take(2000)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect();
                format!(
                    "{}\n\n... [Output truncated ({} bytes). Click to load full output from disk] ...\n\n{}",
                    prefix, byte_size, suffix
                )
            } else {
                text.to_string()
            }
        } else {
            let head = lines[..25].join("\n");
            let tail = lines[lines.len() - 25..].join("\n");
            format!(
                "{}\n\n... [Output truncated ({} bytes / {} lines). Click to load full output from disk] ...\n\n{}",
                head,
                byte_size,
                lines.len(),
                tail
            )
        }
    }

    fn append_to_previous_raw_chunk(
        history: &mut [AcpMessage],
        update: &acp::SessionUpdate,
    ) -> bool {
        let (expected_kind, chunk_text) = match update {
            acp::SessionUpdate::AgentMessageChunk(chunk) => {
                let acp::ContentBlock::Text(text) = &chunk.content else {
                    return false;
                };
                ("agent_message_chunk", text.text.as_str())
            }
            acp::SessionUpdate::AgentThoughtChunk(chunk) => {
                let acp::ContentBlock::Text(text) = &chunk.content else {
                    return false;
                };
                ("agent_thought_chunk", text.text.as_str())
            }
            _ => return false,
        };

        if let Some(AcpMessage::RawUpdate(raw_update)) = history.last_mut() {
            if raw_update
                .update
                .get("sessionUpdate")
                .and_then(Value::as_str)
                == Some(expected_kind)
            {
                if let Some(Value::String(previous_text)) =
                    raw_update.update.pointer_mut("/content/text")
                {
                    if previous_text.ends_with("context canceled")
                        && chunk_text.chars().next().is_some_and(|c| c.is_ascii_uppercase())
                    {
                        previous_text.push_str(": ");
                    }
                    previous_text.push_str(chunk_text);
                    return true;
                }
            }
        }

        false
    }

    fn append_or_push_error_message(history: &mut Vec<AcpMessage>, text: &str) -> AcpMessage {
        if let Some(last_idx) = history.len().checked_sub(1) {
            if let AcpMessage::Error(AcpError { message }) = &history[last_idx] {
                let mut merged = message.clone();
                if !merged.is_empty() {
                    merged.push('\n');
                }
                merged.push_str(text);
                let merged_error = AcpMessage::Error(AcpError { message: merged });
                history[last_idx] = merged_error.clone();
                return merged_error;
            }
        }

        let error = AcpMessage::Error(AcpError {
            message: text.to_string(),
        });
        history.push(error.clone());
        error
    }

    async fn send_message(&self, message: AcpMessage) {
        match self.message_sender.send(message) {
            Ok(receiver_count) => {
                if receiver_count == 0 {
                    debug!(
                        "Message sent to agent {} but no receivers connected (stored in history)",
                        self.agent_id
                    );
                } else {
                    debug!(
                        "Message sent to agent {} with {} receivers",
                        self.agent_id, receiver_count
                    );
                }
            }
            Err(e) => {
                debug!(
                    "No active ACP subscribers for agent {}, message kept only in history: {}",
                    self.agent_id, e
                );
            }
        }
    }
}

enum RestoreSessionOutcome {
    Restored(SessionBootstrap),
    Failed {
        load_err: acp::Error,
        resume_err: acp::Error,
    },
}

#[derive(Debug, Clone)]
pub struct SessionBootstrap {
    pub session_id: acp::SessionId,
    pub model_selector: Option<AcpModelSelector>,
    pub reasoning_selector: Option<AcpReasoningSelector>,
    pub prompt_capabilities: acp::PromptCapabilities,
    pub was_restored: bool,
}

#[derive(Debug, Clone)]
enum SessionBootstrapOutcome {
    Ready(SessionBootstrap),
    AuthRequired {
        auth_methods: Vec<AcpAuthMethodInfo>,
        prompt_capabilities: acp::PromptCapabilities,
        cwd: PathBuf,
    },
}

#[derive(Debug, Clone)]
struct SessionConfigSelectors {
    model_selector: Option<AcpModelSelector>,
    reasoning_selector: Option<AcpReasoningSelector>,
}

#[derive(Debug)]
struct PendingConfigUpdate {
    option: AcpSelectOption,
    response_tx: tokio::sync::oneshot::Sender<Result<SessionConfigSelectors, String>>,
}

const DEFAULT_CANCEL_TIMEOUT: Duration = Duration::from_secs(4);
const ROLE_DEFAULT_CONFIG_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PromptTurnOutcome {
    Finished,
    ForceTerminated,
}

pub struct CancelPromptWaiter {
    processing_rx: watch::Receiver<bool>,
    timeout: Duration,
}

impl CancelPromptWaiter {
    pub async fn wait(mut self) -> Result<()> {
        let wait_result = tokio::time::timeout(
            self.timeout,
            self.processing_rx.wait_for(|&is_processing| !is_processing),
        )
        .await;

        match wait_result {
            Ok(Ok(_)) => Ok(()),
            // Sender dropped because the agent exited; it is no longer processing.
            Ok(Err(_)) => Ok(()),
            Err(_) => Err(anyhow!("Timed out waiting for agent turn to stop")),
        }
    }
}

fn set_processing_state(
    is_processing: &AtomicBool,
    processing_tx: &watch::Sender<bool>,
    value: bool,
) -> bool {
    let previous = is_processing.swap(value, Ordering::SeqCst);
    // Use send_replace so the stored value updates even when no cancel waiter is subscribed yet.
    processing_tx.send_replace(value);
    previous
}

pub struct AcpAgent {
    agent_id: String,
    agent_name: String,
    role_id: Option<String>,
    role_name: Option<String>,
    connection: Option<ConnectionTo<agent_client_protocol::Agent>>,
    session_id: Option<acp::SessionId>,
    started: bool,
    ready: Arc<AtomicBool>,
    alive: Arc<AtomicBool>,
    is_processing: Arc<AtomicBool>,
    processing_tx: Arc<watch::Sender<bool>>,
    message_sender: Option<broadcast::Sender<AcpMessage>>,
    config_sender: Option<mpsc::Sender<PendingConfigUpdate>>,
    cancel_sender: Arc<tokio::sync::Mutex<Option<mpsc::Sender<()>>>>,
    auth_sender: Arc<tokio::sync::Mutex<Option<mpsc::Sender<(String, oneshot::Sender<Result<SessionBootstrap>>)>>>>,
    shutdown_sender: Arc<tokio::sync::Mutex<Option<mpsc::Sender<oneshot::Sender<()>>>>>,
    process_handle: Option<tokio::task::JoinHandle<()>>,
    io_handle: Option<tokio::task::JoinHandle<()>>,
    history: Arc<tokio::sync::Mutex<Vec<AcpMessage>>>,
    /// History manager for undo/redo support
    history_manager: Arc<RwLock<AcpHistoryManager>>,
    /// Channel to send file operations to the ACP filesystem background task
    fs_sender: mpsc::Sender<AcpFsCommand>,
    project_root: PathBuf,
    queue: Arc<tokio::sync::Mutex<Vec<AcpQueuedMessage>>>,
    queue_notify: Arc<Notify>,
    /// Set by Stop. While set, queued prompts wait until the user sends one explicitly.
    /// Written only while holding the `queue` lock.
    queue_paused: Arc<AtomicBool>,
    cancel_timeout: Duration,
    pub acp_db: Option<Arc<crate::acp_db::AcpDb>>,
    pub terminal_manager: Arc<crate::acp_terminal::AcpTerminalManager>,
}

impl AcpAgent {
    pub fn new_with_project_root(
        agent_id: String,
        agent_name: String,
        project_root: PathBuf,
        fs_sender: mpsc::Sender<AcpFsCommand>,
        acp_db: Option<Arc<crate::acp_db::AcpDb>>,
    ) -> Self {
        // Initialize history manager with given working directory and agent ID
        let mut history_manager = AcpHistoryManager::new(&project_root, &agent_id);
        if let Err(e) = history_manager.init() {
            error!("Failed to initialize history manager: {}", e);
        }

        let terminal_manager = Arc::new(crate::acp_terminal::AcpTerminalManager::new());
        let (processing_tx, _) = watch::channel(false);

        Self {
            agent_id,
            agent_name,
            role_id: None,
            role_name: None,
            connection: None,
            session_id: None,
            started: false,
            ready: Arc::new(AtomicBool::new(false)),
            alive: Arc::new(AtomicBool::new(false)),
            is_processing: Arc::new(AtomicBool::new(false)),
            processing_tx: Arc::new(processing_tx),
            message_sender: None,
            config_sender: None,
            cancel_sender: Arc::new(tokio::sync::Mutex::new(None)),
            auth_sender: Arc::new(tokio::sync::Mutex::new(None)),
            shutdown_sender: Arc::new(tokio::sync::Mutex::new(None)),
            process_handle: None,
            io_handle: None,
            history: Arc::new(tokio::sync::Mutex::new(Vec::new())),
            history_manager: Arc::new(RwLock::new(history_manager)),
            fs_sender,
            project_root,
            queue: Arc::new(tokio::sync::Mutex::new(Vec::new())),
            queue_notify: Arc::new(Notify::new()),
            queue_paused: Arc::new(AtomicBool::new(false)),
            cancel_timeout: DEFAULT_CANCEL_TIMEOUT,
            acp_db,
            terminal_manager,
        }
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub fn set_cancel_timeout_for_test(&mut self, timeout: Duration) {
        self.cancel_timeout = timeout;
    }

    pub async fn get_auth_sender(&self) -> Option<mpsc::Sender<(String, oneshot::Sender<Result<SessionBootstrap>>)>> {
        let guard = self.auth_sender.lock().await;
        guard.clone()
    }

    pub fn set_session_id(&mut self, session_id: acp::SessionId) {
        self.session_id = Some(session_id);
    }

    pub fn set_role(&mut self, role_id: Option<String>, role_name: Option<String>) {
        self.role_id = role_id;
        self.role_name = role_name;
    }

    pub fn role_id(&self) -> Option<&str> {
        self.role_id.as_deref()
    }

    pub fn role_name(&self) -> Option<&str> {
        self.role_name.as_deref()
    }

    #[cfg(test)]
    pub fn init_message_sender_for_test(&mut self) -> broadcast::Receiver<AcpMessage> {
        let (tx, rx) = broadcast::channel(100);
        self.message_sender = Some(tx);
        rx
    }

    #[cfg(test)]
    pub fn init_cancel_sender_for_test(&mut self) -> mpsc::Receiver<()> {
        let (tx, rx) = mpsc::channel::<()>(10);
        self.cancel_sender = Arc::new(tokio::sync::Mutex::new(Some(tx)));
        rx
    }

    pub async fn start(
        &mut self,
        cmd: &str,
        args: &[String],
        env: Option<HashMap<String, String>>,
        resume_session_id: Option<String>,
        system_prompt: Option<AcpSystemPromptConfig>,
        role_defaults: Option<AcpRoleDefaults>,
    ) -> Result<AcpStartOutcome> {
        // Setup channels
        let (history_tx, _) = broadcast::channel::<AcpMessage>(1000);
        self.message_sender = Some(history_tx.clone());

        let (config_tx, config_rx) = mpsc::channel::<PendingConfigUpdate>(32);
        self.config_sender = Some(config_tx);

        let (cancel_tx, cancel_rx) = mpsc::channel::<()>(10);
        {
            let mut cancel_sender_guard = self.cancel_sender.lock().await;
            *cancel_sender_guard = Some(cancel_tx.clone());
        }

        let (auth_tx, auth_rx) = mpsc::channel::<(String, oneshot::Sender<Result<SessionBootstrap>>)>(1);
        {
            let mut auth_sender_guard = self.auth_sender.lock().await;
            *auth_sender_guard = Some(auth_tx);
        }

        let (shutdown_tx, mut shutdown_rx) = mpsc::channel::<oneshot::Sender<()>>(1);
        {
            let mut shutdown_guard = self.shutdown_sender.lock().await;
            *shutdown_guard = Some(shutdown_tx);
        }

        let (bootstrap_tx, bootstrap_rx) = oneshot::channel::<Result<SessionBootstrapOutcome>>();

        // Spawn agent process
        let (mut child, stdin, stdout, stderr) =
            Self::spawn_agent_process(cmd, args, env.as_ref(), &self.project_root).await?;
        let child_pid = child.id();
        self.started = true;
        self.alive.store(true, Ordering::SeqCst);

        // Setup connection and run in LocalSet
        let ready_clone = self.ready.clone();
        let alive_clone = self.alive.clone();
        let is_processing_clone = self.is_processing.clone();
        let processing_tx_clone = self.processing_tx.clone();
        let agent_id_clone = self.agent_id.clone();
        let history_clone = self.history.clone();
        let message_sender_clone = history_tx.clone();
        let fs_sender_clone = self.fs_sender.clone();
        let queue_clone = self.queue.clone();
        let queue_notify_clone = self.queue_notify.clone();
        let queue_paused_clone = self.queue_paused.clone();
        let history_manager_clone = self.history_manager.clone();
        let acp_db_clone = self.acp_db.clone();
        let project_root_clone = self.project_root.clone();
        let terminal_manager_clone = self.terminal_manager.clone();
        let shutdown_sender_clone = self.shutdown_sender.clone();
        let cancel_timeout = self.cancel_timeout;

        let local_set_handle = tokio::task::spawn_blocking(move || {
            tokio::runtime::Handle::current().block_on(async {
                let local_set = tokio::task::LocalSet::new();
                local_set
                    .run_until(async move {
                        Self::run_agent(
                            agent_id_clone,
                            ready_clone,
                            alive_clone,
                            is_processing_clone,
                            processing_tx_clone,
                            history_clone,
                            history_manager_clone,
                            queue_clone,
                            queue_notify_clone,
                            queue_paused_clone,
                            message_sender_clone,
                            fs_sender_clone,
                            stdin,
                            stdout,
                            stderr,
                            config_rx,
                            cancel_rx,
                            auth_rx,
                            bootstrap_tx,
                            resume_session_id,
                            system_prompt,
                            role_defaults,
                            acp_db_clone,
                            project_root_clone,
                            terminal_manager_clone,
                            shutdown_sender_clone,
                            cancel_timeout,
                        )
                        .await;
                    })
                    .await;
            })
        });

        self.io_handle = Some(local_set_handle);
        self.connection = None;

        let process_handle = tokio::spawn(async move {
            tokio::select! {
                result = child.wait() => {
                    if let Err(err) = result {
                        debug!("ACP agent process wait failed: {}", err);
                    }
                    debug!("ACP agent process ended");
                }
                maybe_done = shutdown_rx.recv() => {
                    crate::acp_terminal::kill_process_tree(&mut child, child_pid).await;
                    let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
                    debug!("ACP agent process stopped manually");
                    if let Some(done_tx) = maybe_done {
                        let _ = done_tx.send(());
                    }
                }
            }
        });
        self.process_handle = Some(process_handle);

        match tokio::time::timeout(tokio::time::Duration::from_secs(30), bootstrap_rx).await {
            Ok(Ok(Ok(SessionBootstrapOutcome::Ready(bootstrap)))) => {
                self.session_id = Some(bootstrap.session_id.clone());
                Ok(AcpStartOutcome::Ready {
                    session_id: bootstrap.session_id.to_string(),
                })
            }
            Ok(Ok(Ok(SessionBootstrapOutcome::AuthRequired { auth_methods, .. }))) => {
                Ok(AcpStartOutcome::AuthRequired { auth_methods })
            }
            Ok(Ok(Err(e))) => {
                self.stop().await;
                Err(e)
            }
            Ok(Err(_)) => {
                self.stop().await;
                Err(anyhow!(
                    "ACP agent initialization channel closed before initialization"
                ))
            }
            Err(_) => {
                self.stop().await;
                Err(anyhow!(
                    "Timed out while waiting for ACP session initialization"
                ))
            }
        }
    }

    async fn spawn_agent_process(
        cmd: &str,
        args: &[String],
        env: Option<&HashMap<String, String>>,
        project_root: &std::path::Path,
    ) -> io::Result<(
        tokio::process::Child,
        tokio::process::ChildStdin,
        tokio::process::ChildStdout,
        tokio::process::ChildStderr,
    )> {
        let mut command = Self::agent_command(cmd);
        crate::path_env::apply_to_tokio_command(&mut command).await;
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        command.args(args);
        command.current_dir(project_root);
        if let Some(env_map) = env {
            for (key, val) in env_map {
                let resolved_val = if val.starts_with("~/") {
                    if let Some(home) = dirs::home_dir() {
                        home.join(&val[2..]).to_string_lossy().to_string()
                    } else {
                        val.clone()
                    }
                } else {
                    val.clone()
                };

                if key.ends_with("_HOME") || key.ends_with("_DIR") {
                    let _ = std::fs::create_dir_all(&resolved_val);
                }

                command.env(key, resolved_val);
            }
        }
        command
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command.spawn()?;

        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();

        Ok((child, stdin, stdout, stderr))
    }

    fn agent_command(cmd: &str) -> Command {
        #[cfg(windows)]
        {
            // npm installs CLI entrypoints such as codex-acp as `.cmd` shims
            // on Windows. Run them through cmd.exe so they work with the
            // same agent configuration used on Unix-like platforms.
            let mut command = Command::new("cmd.exe");
            command.creation_flags(0x0800_0000);
            command.arg("/D").arg("/S").arg("/C").arg(cmd);
            command
        }

        #[cfg(not(windows))]
        {
            Command::new(cmd)
        }
    }

    async fn run_agent(
        agent_id: String,
        ready: Arc<AtomicBool>,
        alive: Arc<AtomicBool>,
        is_processing: Arc<AtomicBool>,
        processing_tx: Arc<watch::Sender<bool>>,
        history: Arc<tokio::sync::Mutex<Vec<AcpMessage>>>,
        history_manager: Arc<RwLock<AcpHistoryManager>>,
        queue: Arc<tokio::sync::Mutex<Vec<AcpQueuedMessage>>>,
        queue_notify: Arc<Notify>,
        queue_paused: Arc<AtomicBool>,
        message_sender: broadcast::Sender<AcpMessage>,
        fs_sender: mpsc::Sender<AcpFsCommand>,
        stdin: tokio::process::ChildStdin,
        stdout: tokio::process::ChildStdout,
        stderr: tokio::process::ChildStderr,
        mut config_rx: mpsc::Receiver<PendingConfigUpdate>,
        mut cancel_rx: mpsc::Receiver<()>,
        mut auth_rx: mpsc::Receiver<(String, oneshot::Sender<Result<SessionBootstrap>>)>,
        bootstrap_tx: oneshot::Sender<Result<SessionBootstrapOutcome>>,
        resume_session_id: Option<String>,
        system_prompt: Option<AcpSystemPromptConfig>,
        role_defaults: Option<AcpRoleDefaults>,
        acp_db: Option<Arc<crate::acp_db::AcpDb>>,
        project_root: PathBuf,
        terminal_manager: Arc<crate::acp_terminal::AcpTerminalManager>,
        shutdown_sender: Arc<tokio::sync::Mutex<Option<mpsc::Sender<oneshot::Sender<()>>>>>,
        cancel_timeout: Duration,
    ) {
        // Clone history before moving client_impl
        let history_for_prompt = history.clone();

        // Create client implementation
        let client_impl = Arc::new(AcpClientImpl {
            agent_id: agent_id.clone(),
            message_sender: message_sender.clone(),
            history,
            project_root: project_root.clone(),
            fs_sender: Some(fs_sender),
            acp_db,
            terminal_manager: terminal_manager.clone(),
        });

        // Read stderr for debugging
        let stderr_tail = Arc::new(tokio::sync::Mutex::new(std::collections::VecDeque::<String>::new()));
        Self::spawn_stderr_reader(
            agent_id.clone(),
            stderr,
            stderr_tail.clone(),
        );

        let transport = ByteStreams::new(stdin.compat_write(), stdout.compat());
        let client_impl_for_permission = client_impl.clone();
        let client_impl_for_write = client_impl.clone();
        let client_impl_for_read = client_impl.clone();
        let client_impl_for_create_terminal = client_impl.clone();
        let client_impl_for_terminal_output = client_impl.clone();
        let client_impl_for_release_terminal = client_impl.clone();
        let client_impl_for_wait_terminal = client_impl.clone();
        let client_impl_for_kill_terminal = client_impl.clone();
        let client_impl_for_session_notification = client_impl.clone();

        let agent_id_for_conn = agent_id.clone();
        let agent_id_for_error = agent_id.clone();
        let ready_for_conn = ready.clone();
        let alive_for_conn = alive.clone();
        let is_processing_for_conn = is_processing.clone();
        let processing_tx_for_conn = processing_tx.clone();
        let message_sender_for_exit = message_sender.clone();
        let terminal_manager_for_exit = terminal_manager.clone();
        let run_result = Client
            .builder()
            .name(format!("anycode-{}", agent_id))
            .on_receive_request(
                async move |req: acp::RequestPermissionRequest, responder, _cx| {
                    responder.respond(client_impl_for_permission.request_permission(req).await?)
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_request(
                async move |req: acp::WriteTextFileRequest, responder, _cx| {
                    responder.respond(client_impl_for_write.write_text_file(req).await?)
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_request(
                async move |req: acp::ReadTextFileRequest, responder, _cx| {
                    responder.respond(client_impl_for_read.read_text_file(req).await?)
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_request(
                async move |req: acp::CreateTerminalRequest, responder, _cx| {
                    responder.respond(client_impl_for_create_terminal.create_terminal(req).await?)
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_request(
                async move |req: acp::TerminalOutputRequest, responder, _cx| {
                    responder.respond(client_impl_for_terminal_output.terminal_output(req).await?)
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_request(
                async move |req: acp::ReleaseTerminalRequest, responder, _cx| {
                    responder.respond(
                        client_impl_for_release_terminal
                            .release_terminal(req)
                            .await?,
                    )
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_request(
                async move |req: acp::WaitForTerminalExitRequest, responder, cx| {
                    let client = client_impl_for_wait_terminal.clone();
                    cx.spawn(async move {
                        let result = client.wait_for_terminal_exit(req).await;
                        responder.respond_with_result(result)
                    })?;
                    Ok(())
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_request(
                async move |req: acp::KillTerminalRequest, responder, _cx| {
                    responder.respond(
                        client_impl_for_kill_terminal
                            .kill_terminal_command(req)
                            .await?,
                    )
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_notification(
                async move |notif: acp::SessionNotification, _cx| {
                    client_impl_for_session_notification
                        .session_notification(notif)
                        .await
                },
                agent_client_protocol::on_receive_notification!(),
            )
            .connect_with(transport, async move |conn| {
                let outcome = match Self::initialize_connection(
                    &conn,
                    &agent_id_for_conn,
                    resume_session_id,
                    project_root,
                ).await {
                    Ok(value) => value,
                    Err(e) => {
                        let recent_stderr = {
                            let tail = stderr_tail.lock().await;
                            tail.iter().cloned().collect::<Vec<_>>().join("\n")
                        };
                        let err_msg = if recent_stderr.is_empty() {
                            format!("Failed to initialize ACP agent {}: {}", agent_id_for_conn, e)
                        } else {
                            format!(
                                "Failed to initialize ACP agent {}: {}\nAgent stderr:\n{}",
                                agent_id_for_conn, e, recent_stderr
                            )
                        };
                        let err = anyhow!(err_msg);
                        let _ = bootstrap_tx.send(Err(err));
                        return Err(acp::Error::internal_error().data(format!("{e:#}")));
                    }
                };

                let bootstrap = match outcome {
                    SessionBootstrapOutcome::Ready(mut bootstrap) => {
                        Self::apply_role_defaults(
                            &conn,
                            &agent_id_for_conn,
                            &mut bootstrap,
                            role_defaults.as_ref(),
                        )
                        .await;
                        let _ = bootstrap_tx.send(Ok(SessionBootstrapOutcome::Ready(bootstrap.clone())));
                        bootstrap
                    }
                    SessionBootstrapOutcome::AuthRequired { auth_methods, prompt_capabilities, cwd } => {
                        let _ = bootstrap_tx.send(Ok(SessionBootstrapOutcome::AuthRequired {
                            auth_methods,
                            prompt_capabilities: prompt_capabilities.clone(),
                            cwd: cwd.clone(),
                        }));

                        let mut authenticated_bootstrap = None;
                        while let Some((method_id, reply_tx)) = auth_rx.recv().await {
                            info!("ACP agent {} authenticating with method '{}'", agent_id_for_conn, method_id);
                            let auth_result = conn
                                .send_request(acp::AuthenticateRequest::new(acp::AuthMethodId::new(method_id.clone())))
                                .block_task()
                                .await;

                            match auth_result {
                                Ok(_) => {
                                    info!("Authentication succeeded for agent {}, creating new session...", agent_id_for_conn);
                                    let new_session_res = conn
                                        .send_request(acp::NewSessionRequest::new(cwd.clone()).mcp_servers(vec![]))
                                        .block_task()
                                        .await;

                                    match new_session_res {
                                        Ok(response) => {
                                            match Self::build_session_bootstrap(response.session_id, response.config_options.as_deref()) {
                                                Ok(mut b) => {
                                                    b.prompt_capabilities = prompt_capabilities.clone();
                                                    Self::apply_role_defaults(
                                                        &conn,
                                                        &agent_id_for_conn,
                                                        &mut b,
                                                        role_defaults.as_ref(),
                                                    )
                                                    .await;
                                                    let _ = reply_tx.send(Ok(b.clone()));
                                                    authenticated_bootstrap = Some(b);
                                                    break;
                                                }
                                                Err(e) => {
                                                    let _ = reply_tx.send(Err(e));
                                                }
                                            }
                                        }
                                        Err(err) => {
                                            let _ = reply_tx.send(Err(anyhow!("Failed to create session after authentication: {}", err)));
                                        }
                                    }
                                }
                                Err(err) => {
                                    let _ = reply_tx.send(Err(anyhow!("Authentication failed: {}", err)));
                                }
                            }
                        }

                        match authenticated_bootstrap {
                            Some(b) => b,
                            None => {
                                info!("ACP agent {} auth channel closed without successful authentication", agent_id_for_conn);
                                return Ok(());
                            }
                        }
                    }
                };

                ready_for_conn.store(true, Ordering::SeqCst);

                Self::emit_session_config_messages(
                    &message_sender,
                    &history_for_prompt,
                    bootstrap.model_selector.clone(),
                    bootstrap.reasoning_selector.clone(),
                )
                .await;

                let mut pending_system_prompt = if bootstrap.was_restored {
                    None
                } else {
                    system_prompt
                };

                Self::run_prompt_loop(
                    &conn,
                    &agent_id,
                    &ready_for_conn,
                    &alive_for_conn,
                    &is_processing_for_conn,
                    &processing_tx_for_conn,
                    &message_sender,
                    history_for_prompt,
                    history_manager,
                    queue,
                    queue_notify,
                    queue_paused,
                    bootstrap.session_id,
                    bootstrap.prompt_capabilities,
                    &mut pending_system_prompt,
                    &mut config_rx,
                    &mut cancel_rx,
                    terminal_manager,
                    shutdown_sender,
                    cancel_timeout,
                )
                .await;
                Ok(())
            })
            .await;

        if let Err(e) = run_result {
            error!(
                "ACP agent {} connection ended with error: {}",
                agent_id_for_error, e
            );
        }
        terminal_manager_for_exit.kill_all().await;
        ready.store(false, Ordering::SeqCst);
        alive.store(false, Ordering::SeqCst);
        let was_processing = set_processing_state(&is_processing, &processing_tx, false);
        if was_processing {
            let _ = message_sender_for_exit.send(AcpMessage::PromptState(AcpPromptState {
                is_processing: false,
            }));
        }
    }

    fn spawn_stderr_reader(
        agent_id: String,
        stderr: tokio::process::ChildStderr,
        stderr_tail: Arc<tokio::sync::Mutex<std::collections::VecDeque<String>>>,
    ) {
        tokio::task::spawn_local(async move {
            use tokio::io::{AsyncBufReadExt, BufReader};
            let mut reader = BufReader::new(stderr);
            let mut buf = String::new();
            while reader.read_line(&mut buf).await.is_ok() && !buf.is_empty() {
                let log_msg = buf.trim().to_string();
                warn!("ACP [{}] stderr: {}", agent_id, log_msg);

                let mut tail = stderr_tail.lock().await;
                if tail.len() >= 50 {
                    tail.pop_front();
                }
                tail.push_back(log_msg);

                buf.clear();
            }
        });
    }

    async fn initialize_agent_connection(
        conn: &ConnectionTo<agent_client_protocol::Agent>,
        agent_id: &str,
    ) -> Result<(acp::PromptCapabilities, Vec<acp::AuthMethod>)> {
        let client_info = acp::Implementation::new("anycode", "1.0.0").title("Anycode Editor");

        // Define client capabilities
        let fs_capabilities = acp::FileSystemCapabilities::new()
            .read_text_file(true)
            .write_text_file(true);

        let client_capabilities = acp::ClientCapabilities::new()
            .fs(fs_capabilities)
            .terminal(true);

        let init_message = acp::InitializeRequest::new(ProtocolVersion::V1)
            .client_info(client_info)
            .client_capabilities(client_capabilities);

        info!(
            "Initializing ACP agent {} with capabilities: fs.readTextFile=true, fs.writeTextFile=true, terminal=true",
            agent_id
        );

        let init_response = conn
            .send_request(init_message)
            .block_task()
            .await
            .map_err(|e| anyhow!("Failed to initialize: {}", e))?;

        info!(
            "ACP agent {} initialized successfully. Agent capabilities: {:?}, auth methods: {:?}",
            agent_id, init_response.agent_capabilities, init_response.auth_methods
        );
        Ok((
            init_response.agent_capabilities.prompt_capabilities,
            init_response.auth_methods,
        ))
    }

    async fn initialize_connection(
        conn: &ConnectionTo<agent_client_protocol::Agent>,
        agent_id: &str,
        resume_session_id: Option<String>,
        cwd: PathBuf,
    ) -> Result<SessionBootstrapOutcome> {
        let (prompt_capabilities, auth_methods) = Self::initialize_agent_connection(conn, agent_id).await?;

        if let Some(resume_session_id) = resume_session_id.as_deref() {
            match Self::restore_session(conn, resume_session_id, &cwd).await? {
                RestoreSessionOutcome::Restored(mut bootstrap) => {
                    bootstrap.prompt_capabilities = prompt_capabilities;
                    bootstrap.was_restored = true;
                    info!("Session restored for agent {}: {}", agent_id, bootstrap.session_id);
                    return Ok(SessionBootstrapOutcome::Ready(bootstrap));
                }
                RestoreSessionOutcome::Failed { load_err, resume_err } => {
                    info!(
                        "Session restoration failed for agent {} (load: {}, resume: {}), falling back to new session",
                        agent_id, load_err, resume_err
                    );
                }
            }
        }

        let session_result = conn
            .send_request(acp::NewSessionRequest::new(cwd.clone()).mcp_servers(vec![]))
            .block_task()
            .await;

        match session_result {
            Ok(response) => {
                let mut bootstrap = Self::build_session_bootstrap(response.session_id, response.config_options.as_deref())?;
                bootstrap.prompt_capabilities = prompt_capabilities;
                info!("Session ready for agent {}: {}", agent_id, bootstrap.session_id);
                Ok(SessionBootstrapOutcome::Ready(bootstrap))
            }
            Err(err) if err.code == acp::ErrorCode::AuthRequired => {
                info!("ACP agent {} requires authentication. Advertised auth methods: {:?}", agent_id, auth_methods);
                let auth_methods_info = auth_methods
                    .into_iter()
                    .map(|m| AcpAuthMethodInfo {
                        id: m.id().0.to_string(),
                        name: m.name().to_string(),
                        description: m.description().map(|d| d.to_string()),
                    })
                    .collect();
                Ok(SessionBootstrapOutcome::AuthRequired {
                    auth_methods: auth_methods_info,
                    prompt_capabilities,
                    cwd,
                })
            }
            Err(err) => Err(anyhow!("Failed to create session: {}", err)),
        }
    }

    async fn restore_session(
        conn: &ConnectionTo<agent_client_protocol::Agent>,
        resume_session_id: &str,
        cwd: &PathBuf,
    ) -> Result<RestoreSessionOutcome> {
        let requested_session_id = SessionId::new(resume_session_id.to_string());
        let load_result = conn
            .send_request(
                acp::LoadSessionRequest::new(
                    requested_session_id.clone(),
                    cwd.clone(),
                )
                .mcp_servers(vec![]),
            )
            .block_task()
            .await;

        if let Ok(response) = load_result {
            return Ok(RestoreSessionOutcome::Restored(
                Self::build_session_bootstrap(
                    requested_session_id,
                    response.config_options.as_deref(),
                )?,
            ));
        }

        let load_err = match load_result {
            Ok(_) => unreachable!("successful load handled above"),
            Err(err) => err,
        };

        let resume_result = conn
            .send_request(
                acp::ResumeSessionRequest::new(
                    requested_session_id.clone(),
                    cwd.clone(),
                )
                .mcp_servers(vec![]),
            )
            .block_task()
            .await;

        if let Ok(response) = resume_result {
            return Ok(RestoreSessionOutcome::Restored(
                Self::build_session_bootstrap(
                    requested_session_id,
                    response.config_options.as_deref(),
                )?,
            ));
        }

        let resume_err = match resume_result {
            Ok(_) => unreachable!("successful resume handled above"),
            Err(err) => err,
        };

        Ok(RestoreSessionOutcome::Failed {
            load_err,
            resume_err,
        })
    }

    fn build_session_bootstrap(
        session_id: acp::SessionId,
        config_options: Option<&[acp::SessionConfigOption]>,
    ) -> Result<SessionBootstrap> {
        Ok(SessionBootstrap {
            session_id,
            model_selector: Self::parse_model_selector(config_options),
            reasoning_selector: Self::parse_reasoning_selector(config_options),
            prompt_capabilities: acp::PromptCapabilities::new(),
            was_restored: false,
        })
    }

    fn parse_model_selector(
        config_options: Option<&[acp::SessionConfigOption]>,
    ) -> Option<AcpModelSelector> {
        let options = config_options?;
        for option in options {
            let select = match &option.kind {
                acp::SessionConfigKind::Select(select) => select,
                _ => continue,
            };

            let is_model_category = option.category.as_ref().is_some_and(|category| {
                matches!(category, acp::SessionConfigOptionCategory::Model)
            });
            if !is_model_category {
                continue;
            }

            let selector_options = Self::collect_select_options(option);
            if selector_options.is_empty() {
                continue;
            }

            return Some(AcpModelSelector {
                current_value: select.current_value.to_string(),
                options: selector_options,
            });
        }

        None
    }

    fn parse_reasoning_selector(
        config_options: Option<&[acp::SessionConfigOption]>,
    ) -> Option<AcpReasoningSelector> {
        let options = config_options?;
        for option in options {
            let select = match &option.kind {
                acp::SessionConfigKind::Select(select) => select,
                _ => continue,
            };

            let is_reasoning_category = option.category.as_ref().is_some_and(|category| {
                matches!(category, acp::SessionConfigOptionCategory::ThoughtLevel)
            });
            if !is_reasoning_category {
                continue;
            }

            let selector_options = Self::collect_select_options(option);
            if selector_options.is_empty() {
                continue;
            }

            return Some(AcpReasoningSelector {
                current_value: select.current_value.to_string(),
                options: selector_options,
            });
        }

        None
    }

    fn collect_select_options(option: &acp::SessionConfigOption) -> Vec<AcpSelectOption> {
        let option_id = option.id.to_string();
        let select = match &option.kind {
            acp::SessionConfigKind::Select(select) => select,
            _ => return Vec::new(),
        };

        match &select.options {
            acp::SessionConfigSelectOptions::Ungrouped(values) => values
                .iter()
                .map(|value| AcpSelectOption {
                    config_id: option_id.clone(),
                    value: value.value.to_string(),
                    name: value.name.clone(),
                    description: value.description.clone(),
                })
                .collect(),
            acp::SessionConfigSelectOptions::Grouped(groups) => groups
                .iter()
                .flat_map(|group| group.options.iter())
                .map(|value| AcpSelectOption {
                    config_id: option_id.clone(),
                    value: value.value.to_string(),
                    name: value.name.clone(),
                    description: value.description.clone(),
                })
                .collect(),
            _ => Vec::new(),
        }
    }

    async fn apply_session_config_option(
        conn: &ConnectionTo<agent_client_protocol::Agent>,
        session_id: &acp::SessionId,
        option: &AcpSelectOption,
    ) -> Result<SessionConfigSelectors> {
        let response = conn
            .send_request(acp::SetSessionConfigOptionRequest::new(
                session_id.clone(),
                option.config_id.clone(),
                option.value.as_str(),
            ))
            .block_task()
            .await
            .context("set session config option")?;

        Ok(SessionConfigSelectors {
            model_selector: Self::parse_model_selector(Some(response.config_options.as_slice())),
            reasoning_selector: Self::parse_reasoning_selector(Some(
                response.config_options.as_slice(),
            )),
        })
    }

    async fn apply_role_defaults(
        conn: &ConnectionTo<agent_client_protocol::Agent>,
        agent_id: &str,
        bootstrap: &mut SessionBootstrap,
        role_defaults: Option<&AcpRoleDefaults>,
    ) {
        if bootstrap.was_restored {
            return;
        }
        let Some(defaults) = role_defaults else {
            return;
        };

        if let Some(matched_model) = bootstrap.model_selector.as_ref().and_then(|sel| {
            find_matching_select_option(&sel.options, defaults.default_model.as_deref())
                .filter(|opt| opt.value != sel.current_value)
                .cloned()
        }) {
            match tokio::time::timeout(
                ROLE_DEFAULT_CONFIG_TIMEOUT,
                Self::apply_session_config_option(conn, &bootstrap.session_id, &matched_model),
            )
            .await
            {
                Ok(Ok(selectors)) => {
                    if selectors.model_selector.is_some() {
                        bootstrap.model_selector = selectors.model_selector;
                    }
                    if selectors.reasoning_selector.is_some() {
                        bootstrap.reasoning_selector = selectors.reasoning_selector;
                    }
                }
                Ok(Err(err)) => {
                    warn!(
                        "Failed to apply role default model '{}' for agent {}: {}",
                        matched_model.value, agent_id, err
                    );
                }
                Err(_) => {
                    warn!(
                        "Timed out applying role default model '{}' for agent {} after {:?}",
                        matched_model.value, agent_id, ROLE_DEFAULT_CONFIG_TIMEOUT
                    );
                }
            }
        }

        if let Some(matched_reasoning) = bootstrap.reasoning_selector.as_ref().and_then(|sel| {
            find_matching_select_option(&sel.options, defaults.default_reasoning.as_deref())
                .filter(|opt| opt.value != sel.current_value)
                .cloned()
        }) {
            match tokio::time::timeout(
                ROLE_DEFAULT_CONFIG_TIMEOUT,
                Self::apply_session_config_option(conn, &bootstrap.session_id, &matched_reasoning),
            )
            .await
            {
                Ok(Ok(selectors)) => {
                    if selectors.model_selector.is_some() {
                        bootstrap.model_selector = selectors.model_selector;
                    }
                    if selectors.reasoning_selector.is_some() {
                        bootstrap.reasoning_selector = selectors.reasoning_selector;
                    }
                }
                Ok(Err(err)) => {
                    warn!(
                        "Failed to apply role default reasoning '{}' for agent {}: {}",
                        matched_reasoning.value, agent_id, err
                    );
                }
                Err(_) => {
                    warn!(
                        "Timed out applying role default reasoning '{}' for agent {} after {:?}",
                        matched_reasoning.value, agent_id, ROLE_DEFAULT_CONFIG_TIMEOUT
                    );
                }
            }
        }
    }

    async fn emit_session_config_messages(
        message_sender: &broadcast::Sender<AcpMessage>,
        history: &Arc<tokio::sync::Mutex<Vec<AcpMessage>>>,
        model_selector: Option<AcpModelSelector>,
        reasoning_selector: Option<AcpReasoningSelector>,
    ) {
        if model_selector.is_none() && reasoning_selector.is_none() {
            return;
        }

        let mut messages = Vec::new();
        if let Some(selector) = model_selector {
            messages.push(AcpMessage::SessionModelSelector(selector));
        }
        if let Some(selector) = reasoning_selector {
            messages.push(AcpMessage::SessionReasoningSelector(selector));
        }

        {
            let mut history = history.lock().await;
            history.retain(|item| {
                !matches!(
                    item,
                    AcpMessage::SessionModelSelector(_) | AcpMessage::SessionReasoningSelector(_)
                )
            });
            history.extend(messages.iter().cloned());
        }

        for message in messages {
            let _ = message_sender.send(message);
        }
    }

    async fn run_prompt_loop(
        conn: &ConnectionTo<agent_client_protocol::Agent>,
        agent_id: &str,
        ready: &AtomicBool,
        alive: &AtomicBool,
        is_processing: &AtomicBool,
        processing_tx: &watch::Sender<bool>,
        message_sender: &broadcast::Sender<AcpMessage>,
        history: Arc<tokio::sync::Mutex<Vec<AcpMessage>>>,
        history_manager: Arc<RwLock<AcpHistoryManager>>,
        queue: Arc<tokio::sync::Mutex<Vec<AcpQueuedMessage>>>,
        queue_notify: Arc<Notify>,
        queue_paused: Arc<AtomicBool>,
        session_id: acp::SessionId,
        prompt_capabilities: acp::PromptCapabilities,
        pending_system_prompt: &mut Option<AcpSystemPromptConfig>,
        config_rx: &mut mpsc::Receiver<PendingConfigUpdate>,
        cancel_rx: &mut mpsc::Receiver<()>,
        terminal_manager: Arc<crate::acp_terminal::AcpTerminalManager>,
        shutdown_sender: Arc<tokio::sync::Mutex<Option<mpsc::Sender<oneshot::Sender<()>>>>>,
        cancel_timeout: Duration,
    ) {
        info!(
            "Starting prompt handling loop for agent {} with session {}",
            agent_id, session_id
        );

        loop {
            // Drain pending session config updates (model/reasoning changes) before starting
            // the next queued prompt so a fast prompt never races ahead of a config update.
            while let Ok(update) = config_rx.try_recv() {
                let result = Self::apply_session_config_option(conn, &session_id, &update.option)
                    .await
                    .map_err(|err| format!("{err:#}"));

                if let Ok(selectors) = &result {
                    Self::emit_session_config_messages(
                        message_sender,
                        &history,
                        selectors.model_selector.clone(),
                        selectors.reasoning_selector.clone(),
                    )
                    .await;
                }

                let _ = update.response_tx.send(result);
            }

            // Cancel signals only matter while a turn is in flight. Anything still buffered
            // here is stale, so drop it before the next queued prompt can start.
            while cancel_rx.try_recv().is_ok() {}

            // First check if there is an item in the queue to process
            let (next_prompt, was_processing) = {
                let mut q = queue.lock().await;
                if !q.is_empty() && !queue_paused.load(Ordering::SeqCst) {
                    let was = set_processing_state(is_processing, processing_tx, true);
                    (Some(q.remove(0)), was)
                } else {
                    (None, false)
                }
            };

            if let Some(queued_item) = next_prompt {
                info!(
                    "Processing queued prompt for agent {} (queue_id={}, text_len={}, attachments={})",
                    agent_id,
                    queued_item.id,
                    queued_item.prompt.len(),
                    queued_item.attachments.len()
                );

                // Broadcast updated queue since we popped an item
                let current_queue = {
                    let q = queue.lock().await;
                    q.clone()
                };
                let _ = message_sender.send(AcpMessage::QueueUpdate(AcpQueueUpdate {
                    queue: current_queue,
                }));

                if !was_processing {
                    let _ = message_sender.send(AcpMessage::PromptState(AcpPromptState {
                        is_processing: true,
                    }));
                }

                // Create checkpoint before processing the message
                let mut manager = history_manager.write().await;
                let checkpoint_id = match manager.create_checkpoint(&queued_item.prompt) {
                    Ok(id) => Some(id),
                    Err(e) => {
                        error!("Failed to create checkpoint: {}", e);
                        None
                    }
                };
                drop(manager);

                let user_message = AcpMessage::User(AcpUserMessage {
                    content: queued_item.prompt.clone(),
                    checkpoint_id,
                    attachments: if queued_item.attachments.is_empty() {
                        None
                    } else {
                        Some(queued_item.attachments.clone())
                    },
                });

                {
                    let mut hist = history.lock().await;
                    hist.push(user_message.clone());
                }

                if let Err(e) = message_sender.send(user_message) {
                    debug!(
                        "No active subscribers while sending user message for agent {}: {}",
                        agent_id, e
                    );
                }

                // Handle prompt with cancellation support. Stop keeps queued prompts paused
                // (see cancel_prompt), so prompts sent after Stop are not cleared here.
                let outcome = Self::handle_prompt_with_cancellation(
                    conn,
                    agent_id,
                    message_sender,
                    &history,
                    &session_id,
                    queued_item.prompt,
                    queued_item.attachments,
                    &prompt_capabilities,
                    pending_system_prompt,
                    cancel_rx,
                    &terminal_manager,
                    &shutdown_sender,
                    cancel_timeout,
                )
                .await;

                if outcome == PromptTurnOutcome::ForceTerminated {
                    // Mark ready/alive false BEFORE notifying CancelPromptWaiter so an immediate
                    // follow-up prompt knows it must restart the terminated agent process.
                    ready.store(false, Ordering::SeqCst);
                    alive.store(false, Ordering::SeqCst);
                    set_processing_state(is_processing, processing_tx, false);
                    let _ = message_sender.send(AcpMessage::PromptState(AcpPromptState {
                        is_processing: false,
                    }));
                    break;
                }

                // Only emit processing = false when queue is completely drained
                let has_more = !queue.lock().await.is_empty() && !queue_paused.load(Ordering::SeqCst);
                if !has_more {
                    set_processing_state(is_processing, processing_tx, false);

                    // Send prompt state: processing finished
                    let _ = message_sender.send(AcpMessage::PromptState(AcpPromptState {
                        is_processing: false,
                    }));
                }

                tokio::task::yield_now().await;
                continue;
            }

            tokio::select! {
                _ = queue_notify.notified() => {
                    continue;
                }
                maybe_config = config_rx.recv() => match maybe_config {
                    Some(update) => {
                        let result = Self::apply_session_config_option(conn, &session_id, &update.option).await
                            .map_err(|err| format!("{err:#}"));

                        if let Ok(selectors) = &result {
                            Self::emit_session_config_messages(
                                message_sender,
                                &history,
                                selectors.model_selector.clone(),
                                selectors.reasoning_selector.clone(),
                            )
                            .await;
                        }

                        let _ = update.response_tx.send(result);
                    }
                    None => {
                        info!("Config channel closed for agent {}", agent_id);
                        break;
                    }
                }
            }
        }
    }

    async fn handle_prompt_with_cancellation(
        conn: &ConnectionTo<agent_client_protocol::Agent>,
        agent_id: &str,
        message_sender: &broadcast::Sender<AcpMessage>,
        history: &Arc<tokio::sync::Mutex<Vec<AcpMessage>>>,
        session_id: &acp::SessionId,
        prompt: String,
        attachments: Vec<AcpPromptAttachment>,
        prompt_capabilities: &acp::PromptCapabilities,
        pending_system_prompt: &mut Option<AcpSystemPromptConfig>,
        cancel_rx: &mut mpsc::Receiver<()>,
        terminal_manager: &Arc<crate::acp_terminal::AcpTerminalManager>,
        shutdown_sender: &Arc<tokio::sync::Mutex<Option<mpsc::Sender<oneshot::Sender<()>>>>>,
        cancel_timeout: Duration,
    ) -> PromptTurnOutcome {
        // Stop pressed after the turn started but before the request was sent cancels this
        // turn. Do not send the prompt at all.
        if cancel_rx.try_recv().is_ok() {
            info!("Prompt cancelled before it was sent to agent {}", agent_id);
            return PromptTurnOutcome::Finished;
        }

        let mut blocks = Self::prepare_prompt_blocks(prompt, attachments, prompt_capabilities);
        if let Some(sys_prompt) = pending_system_prompt.take() {
            blocks = prepend_system_instructions(&sys_prompt, blocks);
        }
        let prompt_request = acp::PromptRequest::new(session_id.clone(), blocks);

        // Send the prompt request and keep its request ID so Stop can send both
        // ACP `session/cancel` and JSON-RPC `$/cancel_request`.
        let sent_prompt = conn.send_request(prompt_request);
        let prompt_request_id = sent_prompt.id().clone();
        let conn_for_cancel = conn.clone();

        // Pin the prompt future
        let mut prompt_fut = std::pin::pin!(sent_prompt.block_task());

        // Track if we've sent cancel notification and keep a single fixed deadline
        // so duplicate cancel clicks do not extend the grace period.
        let mut cancel_sent = false;
        let mut cancel_deadline: Option<std::pin::Pin<Box<tokio::time::Sleep>>> = None;

        // Wait for prompt completion or cancel signal
        loop {
            tokio::select! {
                result = &mut prompt_fut => {
                    match result {
                        Ok(response) => {
                            info!("Prompt ended successfully for agent {}, response: {:?}", agent_id, response);
                        }
                        Err(e) => {
                            if cancel_sent {
                                info!("Prompt ended after cancel for agent {}: {}", agent_id, e);
                            } else {
                                error!("Failed to end prompt for agent {}, error: {}", agent_id, e);

                                // Save to history
                                let message_for_ui = {
                                    let mut hist = history.lock().await;
                                    AcpClientImpl::append_or_push_error_message(&mut hist, &e.to_string())
                                };

                                // Send error message to UI
                                let _ = message_sender.send(message_for_ui);
                            }
                        }
                    }
                    return PromptTurnOutcome::Finished;
                }
                maybe_cancel = cancel_rx.recv() => {
                    let Some(()) = maybe_cancel else {
                        return PromptTurnOutcome::Finished;
                    };
                    if !cancel_sent {
                        cancel_sent = true;
                        cancel_deadline = Some(Box::pin(tokio::time::sleep(cancel_timeout)));
                        info!("Cancelling current prompt for agent {}", agent_id);
                        // Kill any active terminal commands for this session immediately
                        terminal_manager.kill_all_for_session(session_id.0.as_ref()).await;
                        // Send ACP session/cancel notification
                        if let Err(e) = conn_for_cancel
                            .send_notification(acp::CancelNotification::new(session_id.clone()))
                        {
                            error!("Failed to send session/cancel notification for agent {}: {}", agent_id, e);
                        }
                        // Also send JSON-RPC $/cancel_request for the in-flight prompt request
                        if let Err(e) = conn_for_cancel.send_cancel_request(prompt_request_id.clone()) {
                            debug!("Failed to send $/cancel_request for agent {}: {}", agent_id, e);
                        }
                    }
                }
                _ = async {
                    cancel_deadline.as_mut().expect("guarded by is_some").await
                }, if cancel_deadline.is_some() => {
                    warn!(
                        "Agent {} prompt turn timed out {:?} after cancel; force-terminating agent process",
                        agent_id, cancel_timeout
                    );
                    terminal_manager.kill_all_for_session(session_id.0.as_ref()).await;

                    if let Some(shutdown_tx) = shutdown_sender.lock().await.take() {
                        let (done_tx, done_rx) = oneshot::channel();
                        if shutdown_tx.send(done_tx).await.is_ok() {
                            let _ = tokio::time::timeout(Duration::from_secs(3), done_rx).await;
                        }
                    }

                    let notice = {
                        let mut hist = history.lock().await;
                        AcpClientImpl::append_or_push_error_message(
                            &mut hist,
                            "Agent did not respond to cancel and was stopped. Start a new session to continue.",
                        )
                    };
                    let _ = message_sender.send(notice);

                    return PromptTurnOutcome::ForceTerminated;
                }
            }
        }
    }

    fn prepare_prompt_blocks(
        prompt: String,
        attachments: Vec<AcpPromptAttachment>,
        prompt_capabilities: &acp::PromptCapabilities,
    ) -> Vec<acp::ContentBlock> {
        let has_audio = attachments.iter().any(|attachment| {
            Self::normalize_mime_type(&attachment.mime_type).starts_with("audio/")
        });
        let has_image = attachments.iter().any(|attachment| {
            Self::normalize_mime_type(&attachment.mime_type).starts_with("image/")
        });

        let prompt_text = if prompt.trim().is_empty() {
            if has_audio {
                "Please transcribe and summarize the attached audio file(s).".to_string()
            } else if has_image {
                "Please analyze the attached image(s).".to_string()
            } else if !attachments.is_empty() {
                "Please analyze the attached file(s).".to_string()
            } else {
                String::new()
            }
        } else {
            prompt
        };

        let mut blocks = vec![acp::ContentBlock::from(prompt_text)];
        let mut dropped_attachments = Vec::new();

        for mut attachment in attachments {
            if attachment.data_base64.is_empty() {
                continue;
            }

            let normalized_mime = Self::normalize_mime_type(&attachment.mime_type);
            attachment.mime_type = normalized_mime.clone();

            if normalized_mime.starts_with("image/") {
                if !prompt_capabilities.image {
                    dropped_attachments.push(format!(
                        "{} ({}) skipped: agent doesn't advertise image prompt capability.",
                        attachment.name, normalized_mime
                    ));
                    continue;
                }
                blocks.push(acp::ContentBlock::Image(acp::ImageContent::new(
                    attachment.data_base64,
                    normalized_mime,
                )));
                continue;
            }

            if normalized_mime.starts_with("audio/") {
                if !prompt_capabilities.audio {
                    dropped_attachments.push(format!(
                        "{} ({}) skipped: agent doesn't advertise audio prompt capability.",
                        attachment.name, normalized_mime
                    ));
                    continue;
                }
                blocks.push(acp::ContentBlock::Audio(acp::AudioContent::new(
                    attachment.data_base64,
                    normalized_mime,
                )));
                continue;
            }

            if Self::is_text_like_mime(&normalized_mime) {
                if let Some(text_block) = Self::try_text_attachment_block(&attachment) {
                    blocks.push(text_block);
                    continue;
                }
            }

            if !prompt_capabilities.embedded_context {
                dropped_attachments.push(format!(
                    "{} ({}) skipped: agent doesn't advertise embedded_context capability.",
                    attachment.name, normalized_mime
                ));
                continue;
            }

            let uri = format!("attachment://{}", attachment.name);
            let blob = acp::BlobResourceContents::new(attachment.data_base64, uri)
                .mime_type(normalized_mime);
            let resource = acp::EmbeddedResource::new(
                acp::EmbeddedResourceResource::BlobResourceContents(blob),
            );
            blocks.push(acp::ContentBlock::Resource(resource));
        }

        if !dropped_attachments.is_empty() {
            let fallback_text = format!(
                "Some attachments were not sent due to agent capabilities:\n- {}",
                dropped_attachments.join("\n- ")
            );
            blocks.push(acp::ContentBlock::from(fallback_text));
        }

        blocks
    }

    fn is_text_like_mime(mime_type: &str) -> bool {
        mime_type.starts_with("text/")
            || mime_type == "application/json"
            || mime_type.ends_with("+json")
            || mime_type == "application/xml"
            || mime_type.ends_with("+xml")
            || mime_type == "application/javascript"
    }

    fn normalize_mime_type(mime_type: &str) -> String {
        let normalized = mime_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();

        if normalized.is_empty() {
            "application/octet-stream".to_string()
        } else {
            normalized
        }
    }

    fn try_text_attachment_block(attachment: &AcpPromptAttachment) -> Option<acp::ContentBlock> {
        let bytes = match base64::engine::general_purpose::STANDARD.decode(&attachment.data_base64)
        {
            Ok(bytes) => bytes,
            Err(e) => {
                warn!(
                    "Failed to decode attachment {} from base64 ({}); sending as resource",
                    attachment.name, e
                );
                return None;
            }
        };

        let text = match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(_) => {
                warn!(
                    "Attachment {} has text-like mime {} but invalid UTF-8; sending as resource",
                    attachment.name, attachment.mime_type
                );
                return None;
            }
        };

        let language_hint = if attachment.mime_type.contains("json") {
            "json"
        } else if attachment.mime_type.contains("xml") {
            "xml"
        } else if attachment.mime_type.contains("markdown") || attachment.name.ends_with(".md") {
            "markdown"
        } else {
            "text"
        };

        let text_block = format!(
            "\nAttached file: {} ({})\n\n```{}\n{}\n```",
            attachment.name, attachment.mime_type, language_hint, text
        );

        Some(acp::ContentBlock::from(text_block))
    }

    pub async fn list_sessions_for_command(
        cmd: &str,
        args: &[String],
        cwd: PathBuf,
    ) -> Result<Vec<AcpSessionSummary>> {
        let cmd = cmd.to_string();
        let args = args.to_vec();

        tokio::task::spawn_blocking(move || {
            tokio::runtime::Handle::current().block_on(async move {
                let local_set = tokio::task::LocalSet::new();
                local_set
                    .run_until(async move {
                        let (mut child, stdin, stdout, stderr) =
                            Self::spawn_agent_process(&cmd, &args, None, &cwd).await.map_err(|e| {
                                anyhow!("Failed to spawn ACP agent for session listing: {}", e)
                            })?;

                        tokio::task::spawn_local(async move {
                            let mut reader = BufReader::new(stderr);
                            let mut buf = String::new();
                            loop {
                                match reader.read_line(&mut buf).await {
                                    Ok(0) => break,
                                    Ok(_) => {
                                        debug!("ACP sessions stderr: {}", buf.trim());
                                        buf.clear();
                                    }
                                    Err(err) => {
                                        debug!("Failed to read ACP sessions stderr: {}", err);
                                        break;
                                    }
                                }
                            }
                        });

                        let transport = ByteStreams::new(stdin.compat_write(), stdout.compat());
                        let mut all_sessions = Client
                            .builder()
                            .name("session-list")
                            .connect_with(transport, async move |conn| {
                                let _prompt_capabilities =
                                    Self::initialize_agent_connection(&conn, "session-list")
                                        .await
                                        .map_err(|e| {
                                            acp::Error::internal_error().data(format!("{e:#}"))
                                        })?;

                                let mut all_sessions = Vec::new();
                                let mut cursor = None;

                                loop {
                                    let response = conn
                                        .send_request(
                                            acp::ListSessionsRequest::new()
                                                .cwd(cwd.clone())
                                                .cursor(cursor.clone()),
                                        )
                                        .block_task()
                                        .await?;

                                    all_sessions.extend(response.sessions.into_iter().map(
                                        |session| AcpSessionSummary {
                                            session_id: session.session_id.to_string(),
                                            cwd: session.cwd.to_string_lossy().to_string(),
                                            title: session.title,
                                            updated_at: session.updated_at,
                                        },
                                    ));

                                    if response.next_cursor.is_none() {
                                        break;
                                    }
                                    cursor = response.next_cursor;
                                }

                                Ok(all_sessions)
                            })
                            .await
                            .map_err(|e| anyhow!("Failed to list sessions: {}", e))?;

                        all_sessions.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));

                        let child_pid = child.id();
                        crate::acp_terminal::kill_process_tree(&mut child, child_pid).await;
                        let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;

                        Ok(all_sessions)
                    })
                    .await
            })
        })
        .await
        .map_err(|e| anyhow!("Failed to join ACP session listing task: {}", e))?
    }

    pub async fn stop(&mut self) {
        self.ready.store(false, Ordering::SeqCst);
        self.alive.store(false, Ordering::SeqCst);
        set_processing_state(&self.is_processing, &self.processing_tx, false);
        self.terminal_manager.kill_all().await;
        self.clear_queue().await;

        if let Some(shutdown_tx) = self.shutdown_sender.lock().await.take() {
            let (done_tx, done_rx) = oneshot::channel();
            if shutdown_tx.send(done_tx).await.is_ok() {
                let _ = tokio::time::timeout(Duration::from_secs(3), done_rx).await;
            }
        }
        if let Some(handle) = self.process_handle.take() {
            let _ = tokio::time::timeout(Duration::from_secs(3), handle).await;
        }
        if let Some(handle) = self.io_handle.take() {
            let _ = tokio::time::timeout(Duration::from_secs(1), handle).await;
        }
        self.connection = None;
        self.session_id = None;
        self.config_sender = None;
        *self.cancel_sender.lock().await = None;
    }

    pub async fn send_prompt(
        &mut self,
        prompt: String,
        attachments: Vec<AcpPromptAttachment>,
    ) -> Result<String> {
        if self.started && !self.is_alive() {
            return Err(anyhow!(
                "Agent process is no longer running. Start a new session to continue."
            ));
        }
        let queued_id = self.enqueue_prompt(prompt, attachments).await;
        Ok(queued_id)
    }

    pub async fn enqueue_prompt(
        &self,
        prompt: String,
        attachments: Vec<AcpPromptAttachment>,
    ) -> String {
        static QUEUE_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let count = QUEUE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let id = format!("queue-{}-{}", now, count);

        let item = AcpQueuedMessage {
            id: id.clone(),
            prompt,
            attachments,
            created_at: now,
        };

        let (current_queue, should_broadcast) = {
            let mut q = self.queue.lock().await;
            if q.is_empty() {
                // Nothing is held back, so this prompt runs like any other.
                self.queue_paused.store(false, Ordering::SeqCst);
            }
            q.push(item);
            let is_busy = self.is_processing.load(Ordering::SeqCst);
            let is_paused = self.queue_paused.load(Ordering::SeqCst);
            let should_broadcast = is_busy || q.len() > 1 || is_paused;
            (q.clone(), should_broadcast)
        };

        info!(
            "Enqueued prompt {} for agent {} (total queued: {}, broadcast: {})",
            id,
            self.agent_id,
            current_queue.len(),
            should_broadcast
        );

        if should_broadcast {
            if let Some(sender) = &self.message_sender {
                let _ = sender.send(AcpMessage::QueueUpdate(AcpQueueUpdate {
                    queue: current_queue,
                }));
            }
        }

        self.queue_notify.notify_one();
        id
    }

    pub async fn get_queue(&self) -> Vec<AcpQueuedMessage> {
        let q = self.queue.lock().await;
        q.clone()
    }

    pub async fn update_queued_prompt(&self, item_id: &str, prompt: String) -> bool {
        let (found, current_queue) = {
            let mut q = self.queue.lock().await;
            let mut found = false;
            for item in q.iter_mut() {
                if item.id == item_id {
                    item.prompt = prompt;
                    found = true;
                    break;
                }
            }
            (found, q.clone())
        };

        if found {
            info!("Updated queued prompt {} for agent {}", item_id, self.agent_id);
            if let Some(sender) = &self.message_sender {
                let _ = sender.send(AcpMessage::QueueUpdate(AcpQueueUpdate {
                    queue: current_queue,
                }));
            }
        }
        found
    }

    pub async fn remove_queued_prompt(&self, item_id: &str) -> bool {
        let (removed, current_queue) = {
            let mut q = self.queue.lock().await;
            let initial_len = q.len();
            q.retain(|item| item.id != item_id);
            let removed = q.len() < initial_len;
            (removed, q.clone())
        };

        if removed {
            info!("Removed queued prompt {} for agent {}", item_id, self.agent_id);
            if let Some(sender) = &self.message_sender {
                let _ = sender.send(AcpMessage::QueueUpdate(AcpQueueUpdate {
                    queue: current_queue,
                }));
            }
        }
        removed
    }

    pub async fn move_queued_prompt(&self, item_id: &str, direction: &str) -> bool {
        let (moved, current_queue) = {
            let mut q = self.queue.lock().await;
            let pos = q.iter().position(|item| item.id == item_id);
            let mut moved = false;
            if let Some(idx) = pos {
                if direction == "up" && idx > 0 {
                    q.swap(idx, idx - 1);
                    moved = true;
                } else if direction == "down" && idx + 1 < q.len() {
                    q.swap(idx, idx + 1);
                    moved = true;
                }
            }
            (moved, q.clone())
        };

        if moved {
            info!(
                "Moved queued prompt {} {} for agent {}",
                item_id, direction, self.agent_id
            );
            if let Some(sender) = &self.message_sender {
                let _ = sender.send(AcpMessage::QueueUpdate(AcpQueueUpdate {
                    queue: current_queue,
                }));
            }
        }
        moved
    }

    /// Moves a queued prompt to the front and sends it now, interrupting a running turn.
    /// Also resumes a queue paused by Stop. Returns false if the item is not queued.
    pub async fn send_queued_prompt_now(&self, item_id: &str) -> bool {
        let (current_queue, is_busy) = {
            let mut q = self.queue.lock().await;
            let Some(index) = q.iter().position(|item| item.id == item_id) else {
                return false;
            };
            let item = q.remove(index);
            q.insert(0, item);
            self.queue_paused.store(false, Ordering::SeqCst);
            (q.clone(), self.is_processing.load(Ordering::SeqCst))
        };

        if let Some(sender) = &self.message_sender {
            let _ = sender.send(AcpMessage::QueueUpdate(AcpQueueUpdate {
                queue: current_queue,
            }));
        }

        if is_busy {
            // The cancelled turn ends, then the prompt loop starts the front item.
            if let Some(cancel_tx) = self.cancel_sender.lock().await.as_ref() {
                let _ = cancel_tx.send(()).await;
            }
        }
        self.queue_notify.notify_one();
        true
    }

    pub async fn clear_queue(&self) {
        let current_queue = {
            let mut q = self.queue.lock().await;
            q.clear();
            q.clone()
        };
        if let Some(sender) = &self.message_sender {
            let _ = sender.send(AcpMessage::QueueUpdate(AcpQueueUpdate {
                queue: current_queue,
            }));
        }
    }

    pub fn is_queue_paused(&self) -> bool {
        self.queue_paused.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub fn set_queue_paused_for_test(&self, paused: bool) {
        self.queue_paused.store(paused, Ordering::SeqCst);
    }

    /// Restore project to state before a specific prompt was processed
    pub async fn restore_to_prompt(&self, prompt: &str) -> Result<()> {
        let manager = self.history_manager.read().await;
        manager.restore_to_checkpoint(prompt)?;

        info!("Restored project to state before prompt");
        Ok(())
    }

    /// Restore project to state at a checkpoint id (commit hash)
    pub async fn restore_to_checkpoint_id(&self, checkpoint_id: &str) -> Result<()> {
        let manager = self.history_manager.read().await;
        manager.restore_to_commit(checkpoint_id)?;

        info!("Restored project to checkpoint {}", checkpoint_id);
        Ok(())
    }

    pub async fn cancel_prompt(&self) -> Result<CancelPromptWaiter> {
        if let Some(ref session_id) = self.session_id {
            self.terminal_manager
                .kill_all_for_session(session_id.0.as_ref())
                .await;
        } else {
            self.terminal_manager.kill_all().await;
        }

        // Stop stops the running turn only. Queued prompts stay in the queue and do not start
        // until the user sends one of them with the send-now action.
        {
            let _q = self.queue.lock().await;
            self.queue_paused.store(true, Ordering::SeqCst);
        }

        let processing_rx = self.processing_tx.subscribe();
        let cancel_sender = self.cancel_sender.lock().await.clone();

        match cancel_sender {
            Some(cancel_tx) => match cancel_tx.try_send(()) {
                Ok(()) | Err(mpsc::error::TrySendError::Full(())) => {}
                Err(mpsc::error::TrySendError::Closed(())) => {
                    if !self.is_processing() || !self.is_alive() {
                        set_processing_state(&self.is_processing, &self.processing_tx, false);
                        if let Some(sender) = &self.message_sender {
                            let _ = sender.send(AcpMessage::PromptState(AcpPromptState {
                                is_processing: false,
                            }));
                        }
                    } else {
                        return Err(anyhow!("Cancel channel closed"));
                    }
                }
            },
            None => {
                if self.is_processing() {
                    return Err(anyhow!("Cancel sender not initialized"));
                }
                if let Some(sender) = &self.message_sender {
                    let _ = sender.send(AcpMessage::PromptState(AcpPromptState {
                        is_processing: false,
                    }));
                }
            }
        }

        Ok(CancelPromptWaiter {
            processing_rx,
            timeout: self.cancel_timeout + Duration::from_secs(5),
        })
    }

    pub async fn set_session_config_option(&self, option: AcpSelectOption) -> Result<()> {
        let config_tx = self
            .config_sender
            .as_ref()
            .context("Config sender not initialized")?;
        let (response_tx, response_rx) = tokio::sync::oneshot::channel();

        config_tx
            .send(PendingConfigUpdate {
                option,
                response_tx,
            })
            .await
            .context("Failed to queue config update")?;

        let _selectors = response_rx
            .await
            .map_err(|_| anyhow!("Config update response channel closed"))?
            .map_err(|err| anyhow!(err))?;

        Ok(())
    }

    pub fn agent_name(&self) -> &str {
        &self.agent_name
    }

    pub fn is_processing(&self) -> bool {
        self.is_processing.load(Ordering::SeqCst)
    }

    pub async fn get_history(&self) -> Vec<AcpMessage> {
        self.history.lock().await.clone()
    }

    /// Get the message sender for subscribing to agent messages.
    /// Returns None if the agent hasn't been started yet.
    pub fn get_message_sender(&self) -> Option<broadcast::Sender<AcpMessage>> {
        self.message_sender.clone()
    }

    pub fn session_id(&self) -> Option<String> {
        self.session_id.as_ref().map(|s| s.to_string())
    }
}

pub struct AcpManager {
    agents: HashMap<String, AcpAgent>,
    fs_sender: mpsc::Sender<AcpFsCommand>,
    acp_db: Option<Arc<crate::acp_db::AcpDb>>,
}

impl AcpManager {
    pub fn new(fs_sender: mpsc::Sender<AcpFsCommand>, acp_db: Option<Arc<crate::acp_db::AcpDb>>) -> Self {
        Self {
            agents: HashMap::new(),
            fs_sender,
            acp_db,
        }
    }

    /// Start agent by agent_id and agent_name. Returns an error if the agent already exists.
    pub async fn start_agent(
        &mut self,
        agent_id: String,
        agent_name: String,
        cmd: &str,
        args: &[String],
        env: Option<HashMap<String, String>>,
        resume_session_id: Option<String>,
        project_root: PathBuf,
        role_id: Option<String>,
        role_name: Option<String>,
        system_prompt: Option<AcpSystemPromptConfig>,
        role_defaults: Option<AcpRoleDefaults>,
    ) -> Result<AcpStartOutcome> {
        if self.agents.contains_key(&agent_id) {
            return Err(anyhow::anyhow!("Agent {} already running", agent_id));
        }

        let mut agent = AcpAgent::new_with_project_root(
            agent_id.clone(),
            agent_name.clone(),
            project_root,
            self.fs_sender.clone(),
            self.acp_db.clone(),
        );
        agent.set_role(role_id, role_name);

        info!(
            "Starting ACP agent {} with command: {} {:?}",
            agent_id, cmd, args
        );
        let outcome = agent
            .start(
                cmd,
                args,
                env,
                resume_session_id,
                system_prompt,
                role_defaults,
            )
            .await?;

        self.agents.insert(agent_id, agent);

        Ok(outcome)
    }

    pub async fn authenticate(
        &self,
        agent_id: &str,
        method_id: &str,
    ) -> Result<oneshot::Receiver<Result<SessionBootstrap>>> {
        let agent = self
            .agents
            .get(agent_id)
            .ok_or_else(|| anyhow::anyhow!("Agent {} not found", agent_id))?;

        let sender = agent
            .get_auth_sender()
            .await
            .ok_or_else(|| anyhow::anyhow!("Agent {} is not waiting for authentication", agent_id))?;

        let (reply_tx, reply_rx) = oneshot::channel();
        sender
            .send((method_id.to_string(), reply_tx))
            .await
            .map_err(|_| anyhow::anyhow!("Failed to send auth request to agent {}", agent_id))?;

        Ok(reply_rx)
    }

    pub fn set_session_id(&mut self, agent_id: &str, session_id: acp::SessionId) {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            agent.set_session_id(session_id);
        }
    }

    /// Stop agent by agent_id.
    pub async fn stop_agent(&mut self, agent_id: &str) {
        if let Some(mut agent) = self.agents.remove(agent_id) {
            agent.stop().await;
        }
    }

    pub async fn stop_all(&mut self) {
        let agent_ids: Vec<String> = self.agents.keys().cloned().collect();
        for agent_id in agent_ids {
            self.stop_agent(&agent_id).await;
        }
    }

    /// Cancel current prompt for agent by agent_id and return a waiter that resolves
    /// once the active turn has actually stopped (or been force-terminated).
    pub async fn cancel_prompt(&self, agent_id: &str) -> Result<CancelPromptWaiter> {
        if let Some(agent) = self.agents.get(agent_id) {
            agent.cancel_prompt().await
        } else {
            Err(anyhow::anyhow!("Agent {} not found", agent_id))
        }
    }

    pub async fn set_model(&self, agent_id: &str, option: AcpSelectOption) -> Result<()> {
        let agent = self
            .agents
            .get(agent_id)
            .ok_or_else(|| anyhow::anyhow!("Agent {} not found", agent_id))?;

        agent.set_session_config_option(option).await?;
        Ok(())
    }

    pub async fn set_reasoning(&self, agent_id: &str, option: AcpSelectOption) -> Result<()> {
        let agent = self
            .agents
            .get(agent_id)
            .ok_or_else(|| anyhow::anyhow!("Agent {} not found", agent_id))?;

        agent.set_session_config_option(option).await?;
        Ok(())
    }

    /// Get agent by agent_id. Returns None if the agent doesn't exist.
    pub fn get_agent(&mut self, agent_id: &str) -> Option<&mut AcpAgent> {
        self.agents.get_mut(agent_id)
    }

    /// Subscribe to agent messages. Returns a receiver for the agent's message channel.
    /// Returns None if the agent doesn't exist or hasn't been started yet.
    pub fn subscribe(&self, agent_id: &str) -> Option<broadcast::Receiver<AcpMessage>> {
        self.agents
            .get(agent_id)?
            .get_message_sender()
            .map(|sender| sender.subscribe())
    }

    /// Get agent history. Returns None if the agent doesn't exist.
    pub async fn get_agent_history(&mut self, agent_id: &str) -> Option<Vec<AcpMessage>> {
        if let Some(agent) = self.agents.get_mut(agent_id) {
            Some(agent.get_history().await)
        } else {
            None
        }
    }

    /// List all agents. Returns a vector of (agent_id, agent_name).
    pub fn list_agents(&self) -> Vec<(String, String)> {
        self.agents
            .iter()
            .map(|(id, agent)| (id.clone(), agent.agent_name().to_string()))
            .collect()
    }

    pub fn is_agent_processing(&self, agent_id: &str) -> bool {
        self.agents
            .get(agent_id)
            .is_some_and(AcpAgent::is_processing)
    }

    pub fn get_agent_session_id(&self, agent_id: &str) -> Option<String> {
        self.agents.get(agent_id).and_then(AcpAgent::session_id)
    }

    pub fn get_agent_role(&self, agent_id: &str) -> (Option<String>, Option<String>) {
        self.agents
            .get(agent_id)
            .map(|agent| {
                (
                    agent.role_id().map(str::to_string),
                    agent.role_name().map(str::to_string),
                )
            })
            .unwrap_or((None, None))
    }

    pub async fn list_sessions(
        &self,
        cmd: &str,
        args: &[String],
        cwd: PathBuf,
    ) -> Result<Vec<AcpSessionSummary>> {
        AcpAgent::list_sessions_for_command(cmd, args, cwd).await
    }

    /// Restore agent's project to state before a specific prompt was processed
    pub async fn restore_to_prompt(&self, agent_id: &str, prompt: &str) -> Result<()> {
        let agent = self
            .agents
            .get(agent_id)
            .ok_or_else(|| anyhow!("Agent {} not found", agent_id))?;

        agent.restore_to_prompt(prompt).await
    }

    /// Restore agent's project to state at a checkpoint id (commit hash)
    pub async fn restore_to_checkpoint_id(
        &self,
        agent_id: &str,
        checkpoint_id: &str,
    ) -> Result<()> {
        let agent = self
            .agents
            .get(agent_id)
            .ok_or_else(|| anyhow!("Agent {} not found", agent_id))?;

        agent.restore_to_checkpoint_id(checkpoint_id).await
    }

    pub async fn get_agent_queue(&self, agent_id: &str) -> Option<Vec<AcpQueuedMessage>> {
        if let Some(agent) = self.agents.get(agent_id) {
            Some(agent.get_queue().await)
        } else {
            None
        }
    }

    pub async fn update_agent_queued_prompt(
        &self,
        agent_id: &str,
        item_id: &str,
        prompt: String,
    ) -> bool {
        if let Some(agent) = self.agents.get(agent_id) {
            agent.update_queued_prompt(item_id, prompt).await
        } else {
            false
        }
    }

    pub async fn remove_agent_queued_prompt(&self, agent_id: &str, item_id: &str) -> bool {
        if let Some(agent) = self.agents.get(agent_id) {
            agent.remove_queued_prompt(item_id).await
        } else {
            false
        }
    }

    pub async fn move_agent_queued_prompt(
        &self,
        agent_id: &str,
        item_id: &str,
        direction: &str,
    ) -> bool {
        if let Some(agent) = self.agents.get(agent_id) {
            agent.move_queued_prompt(item_id, direction).await
        } else {
            false
        }
    }

    pub async fn send_agent_queued_prompt_now(&self, agent_id: &str, item_id: &str) -> bool {
        if let Some(agent) = self.agents.get(agent_id) {
            if agent.started && !agent.is_alive() {
                return false;
            }
            agent.send_queued_prompt_now(item_id).await
        } else {
            false
        }
    }

    #[allow(dead_code)]
    pub async fn clear_agent_queue(&self, agent_id: &str) -> bool {
        if let Some(agent) = self.agents.get(agent_id) {
            agent.clear_queue().await;
            true
        } else {
            false
        }
    }
}

#[cfg(all(test, unix))]
mod workspace_tests {
    use super::AcpAgent;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn agent_process_starts_in_explicit_project_root() {
        let project = tempfile::tempdir().unwrap();
        let expected_root = project
            .path()
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .to_string();
        let (mut child, _stdin, mut stdout, _stderr) =
            AcpAgent::spawn_agent_process("/bin/pwd", &[], None, project.path())
                .await
                .unwrap();

        let mut output = Vec::new();
        stdout.read_to_end(&mut output).await.unwrap();
        let status = child.wait().await.unwrap();

        assert!(status.success());
        assert_eq!(String::from_utf8(output).unwrap().trim(), expected_root);
    }

    /// Minimal JSON-RPC stdio ACP mock agent used to test real cancellation paths.
    const MOCK_ACP_AGENT_PY: &str = r#"
import json
import os
import sys
import threading
import time

mode = sys.argv[1]
log_path = sys.argv[2]
heartbeat_path = sys.argv[3] if len(sys.argv) > 3 else None

write_lock = threading.Lock()
cancel_event = threading.Event()
pending_responses = {}
pending_cond = threading.Condition()
next_req_id = 1000
current_session_id = "mock-session-1"

def log_event(event):
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(event) + "\n")
        f.flush()

def send(msg):
    with write_lock:
        sys.stdout.write(json.dumps(msg) + "\n")
        sys.stdout.flush()

def send_client_request(method, params):
    global next_req_id
    with pending_cond:
        req_id = next_req_id
        next_req_id += 1
        pending_responses[req_id] = None
    send({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params})
    with pending_cond:
        while pending_responses[req_id] is None:
            pending_cond.wait(timeout=0.05)
        return pending_responses.pop(req_id)

def handle_prompt(req_id, params):
    cancel_event.clear()
    blocks = params.get("prompt", [])
    text = blocks[0].get("text", "") if blocks else ""
    log_event({"event": "prompt_start", "text": text})

    if text == "quick":
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": current_session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": "quick-ok"}
                }
            }
        })
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
        return

    if mode == "cooperative":
        while not cancel_event.is_set():
            time.sleep(0.02)
        log_event({"event": "prompt_cancelled"})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "cancelled"}})
    elif mode == "unresponsive":
        # Ignore cancel and keep doing background work until killed by OS.
        while True:
            if heartbeat_path:
                with open(heartbeat_path, "a", encoding="utf-8") as hf:
                    hf.write("tick\n")
                    hf.flush()
            time.sleep(0.04)
    elif mode == "terminal_wait":
        create_resp = send_client_request("terminal/create", {
            "sessionId": current_session_id,
            "command": "sh",
            "args": ["-c", "sleep 30 & wait"],
        })
        term_id = create_resp["result"]["terminalId"]
        log_event({"event": "terminal_created", "terminalId": term_id})
        exit_resp = send_client_request("terminal/wait_for_exit", {
            "sessionId": current_session_id,
            "terminalId": term_id,
        })
        log_event({"event": "terminal_exited", "exit": exit_resp.get("result")})
        # Wait briefly for cancel signal (or finish cancelled immediately)
        cancel_event.wait(timeout=1.0)
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "cancelled"}})

for raw_line in sys.stdin:
    line = raw_line.strip()
    if not line:
        continue
    msg = json.loads(line)
    if "method" not in msg and "id" in msg:
        with pending_cond:
            if msg["id"] in pending_responses:
                pending_responses[msg["id"]] = msg
                pending_cond.notify_all()
        continue

    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}

    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentCapabilities": {"loadSession": True},
                "authMethods": []
            }
        })
    elif method == "session/new":
        log_event({"event": "session_new"})
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {"sessionId": current_session_id}
        })
    elif method == "session/load":
        current_session_id = params.get("sessionId", current_session_id)
        log_event({"event": "session_load", "sessionId": current_session_id})
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {}
        })
    elif method == "session/prompt":
        t = threading.Thread(target=handle_prompt, args=(req_id, params), daemon=True)
        t.start()
    elif method in ("session/cancel", "$/cancel_request"):
        log_event({"event": "cancel_received", "method": method})
        cancel_event.set()
"#;

    async fn wait_for_condition(
        timeout: std::time::Duration,
        mut check: impl FnMut() -> bool,
    ) -> bool {
        let deadline = tokio::time::Instant::now() + timeout;
        while tokio::time::Instant::now() < deadline {
            if check() {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        check()
    }

    #[tokio::test]
    async fn cancel_prompt_stops_cooperative_agent_and_waits_for_completion() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("mock_acp.py");
        let log_path = dir.path().join("events.jsonl");
        std::fs::write(&script, MOCK_ACP_AGENT_PY).unwrap();

        let (fs_tx, _fs_rx) = tokio::sync::mpsc::channel(4);
        let mut agent = AcpAgent::new_with_project_root(
            "mock-coop".to_string(),
            "Mock Coop".to_string(),
            dir.path().to_path_buf(),
            fs_tx,
            None,
        );

        let args = vec![
            script.to_string_lossy().to_string(),
            "cooperative".to_string(),
            log_path.to_string_lossy().to_string(),
        ];
        agent.start("python3", &args, None, None, None, None).await.unwrap();

        agent.send_prompt("long task".to_string(), vec![]).await.unwrap();
        assert!(
            wait_for_condition(std::time::Duration::from_secs(3), || {
                agent.is_processing()
                    && std::fs::read_to_string(&log_path)
                        .map(|s| s.contains("prompt_start"))
                        .unwrap_or(false)
            })
            .await,
            "agent should enter processing state and receive prompt"
        );

        let waiter = agent.cancel_prompt().await.unwrap();
        waiter.wait().await.unwrap();

        assert!(!agent.is_processing(), "agent must be idle once cancel waiter resolves");
        assert!(agent.is_alive(), "cooperative cancel must keep the agent session alive");

        assert!(
            wait_for_condition(std::time::Duration::from_secs(2), || {
                std::fs::read_to_string(&log_path)
                    .map(|s| {
                        s.contains("session/cancel")
                            && s.contains("$/cancel_request")
                            && s.contains("prompt_cancelled")
                    })
                    .unwrap_or(false)
            })
            .await,
            "agent should receive both session/cancel and $/cancel_request and finish cancelled turn"
        );

        // Follow-up prompt on the same live session should still succeed.
        agent.send_prompt("quick".to_string(), vec![]).await.unwrap();
        assert!(
            wait_for_condition(std::time::Duration::from_secs(3), || {
                !agent.is_processing()
                    && std::fs::read_to_string(&log_path)
                        .map(|s| s.contains("\"quick\""))
                        .unwrap_or(false)
            })
            .await,
            "subsequent prompt should complete cleanly after cancel"
        );

        agent.stop().await;
    }

    #[tokio::test]
    async fn cancel_prompt_force_terminates_unresponsive_agent_and_halts_background_work() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("mock_acp.py");
        let log_path = dir.path().join("events.jsonl");
        let heartbeat_path = dir.path().join("heartbeat.txt");
        std::fs::write(&script, MOCK_ACP_AGENT_PY).unwrap();

        let (fs_tx, _fs_rx) = tokio::sync::mpsc::channel(4);
        let mut agent = AcpAgent::new_with_project_root(
            "mock-stuck".to_string(),
            "Mock Stuck".to_string(),
            dir.path().to_path_buf(),
            fs_tx,
            None,
        );
        agent.set_cancel_timeout_for_test(std::time::Duration::from_millis(250));

        let args = vec![
            script.to_string_lossy().to_string(),
            "unresponsive".to_string(),
            log_path.to_string_lossy().to_string(),
            heartbeat_path.to_string_lossy().to_string(),
        ];
        agent.start("python3", &args, None, None, None, None).await.unwrap();

        agent.send_prompt("stuck task".to_string(), vec![]).await.unwrap();
        assert!(
            wait_for_condition(std::time::Duration::from_secs(3), || {
                agent.is_processing()
                    && std::fs::read_to_string(&heartbeat_path)
                        .map(|s| !s.is_empty())
                        .unwrap_or(false)
            })
            .await,
            "unresponsive agent should be actively writing heartbeats"
        );

        let waiter = agent.cancel_prompt().await.unwrap();
        waiter.wait().await.unwrap();

        assert!(!agent.is_processing(), "agent must report not processing after force cancel");
        assert!(
            !agent.is_alive(),
            "unresponsive agent process must already be marked dead when cancel waiter resolves"
        );

        let count_after_cancel = std::fs::read_to_string(&heartbeat_path)
            .unwrap_or_default()
            .lines()
            .count();
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let count_later = std::fs::read_to_string(&heartbeat_path)
            .unwrap_or_default()
            .lines()
            .count();
        assert_eq!(
            count_after_cancel, count_later,
            "terminated agent must not continue executing work in the background"
        );

        // Sending another prompt to a force-terminated agent returns a clear error instead
        // of silently queuing into a dead loop.
        let err = agent
            .send_prompt("after_stop".to_string(), vec![])
            .await
            .expect_err("terminated agent must reject follow-up prompts clearly");
        assert!(
            err.to_string().contains("no longer running"),
            "unexpected error message: {}",
            err
        );

        agent.stop().await;
    }

    #[tokio::test]
    async fn cancel_prompt_unblocks_agent_waiting_for_terminal_exit() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("mock_acp.py");
        let log_path = dir.path().join("events.jsonl");
        std::fs::write(&script, MOCK_ACP_AGENT_PY).unwrap();

        let (fs_tx, _fs_rx) = tokio::sync::mpsc::channel(4);
        let mut agent = AcpAgent::new_with_project_root(
            "mock-term".to_string(),
            "Mock Term".to_string(),
            dir.path().to_path_buf(),
            fs_tx,
            None,
        );

        let args = vec![
            script.to_string_lossy().to_string(),
            "terminal_wait".to_string(),
            log_path.to_string_lossy().to_string(),
        ];
        agent.start("python3", &args, None, None, None, None).await.unwrap();

        agent.send_prompt("run slow command".to_string(), vec![]).await.unwrap();
        assert!(
            wait_for_condition(std::time::Duration::from_secs(3), || {
                std::fs::read_to_string(&log_path)
                    .map(|s| s.contains("terminal_created"))
                    .unwrap_or(false)
            })
            .await,
            "agent should create terminal and wait for exit"
        );

        // Give the agent a moment to enter terminal/wait_for_exit.
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;

        let started = std::time::Instant::now();
        let waiter = agent.cancel_prompt().await.unwrap();
        waiter.wait().await.unwrap();

        assert!(
            started.elapsed() < std::time::Duration::from_secs(3),
            "cancelling during terminal/wait_for_exit must not deadlock or hit 4s timeout"
        );
        assert!(!agent.is_processing(), "agent must be idle after terminal cancel");
        assert!(agent.is_alive(), "agent should remain alive after clean terminal cancel");

        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(
            log.contains("terminal_exited")
                && (log.contains("\"exitCode\"") || log.contains("\"signal\"")),
            "terminal/wait_for_exit must return a non-null exit status, got log:\n{}",
            log
        );

        agent.stop().await;
    }

    #[tokio::test]
    async fn role_defaults_and_system_prompt_applied_before_first_prompt_and_survive_config_error()
    {
        use super::{AcpRoleDefaults, AcpSystemPromptConfig, AcpSystemPromptMode};

        const ROLE_MOCK_PY: &str = r#"
import json
import sys

fail_config = sys.argv[1] == "fail_config"
log_path = sys.argv[2]

state = {"model": "claude-sonnet-4", "reasoning": "medium"}

def config_options():
    return [
        {
            "id": "model",
            "name": "Model",
            "category": "model",
            "type": "select",
            "currentValue": state["model"],
            "options": [
                {"value": "claude-sonnet-4", "name": "Claude Sonnet 4"},
                {"value": "claude-opus-4", "name": "Claude Opus 4"},
            ],
        },
        {
            "id": "reasoning",
            "name": "Thinking",
            "category": "thought_level",
            "type": "select",
            "currentValue": state["reasoning"],
            "options": [
                {"value": "medium", "name": "Medium"},
                {"value": "high", "name": "High"},
            ],
        },
    ]

def log_event(ev):
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(json.dumps(ev) + "\n")
        f.flush()

def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}
    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentCapabilities": {"loadSession": False},
            },
        })
    elif method == "session/new":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessionId": "role-test-session",
                "configOptions": config_options(),
            },
        })
    elif method == "session/set_config_option":
        cfg_id = params.get("configId")
        val = params.get("value")
        log_event({"event": "set_config", "config_id": cfg_id, "value": val})
        if fail_config:
            send({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32000, "message": "unsupported config option"},
            })
        else:
            if cfg_id in state:
                state[cfg_id] = val
            send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {"configOptions": config_options()},
            })
    elif method == "session/prompt":
        texts = [b.get("text", "") for b in params.get("prompt", [])]
        log_event({
            "event": "prompt",
            "model": state["model"],
            "reasoning": state["reasoning"],
            "texts": texts,
        })
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
"#;

        // Case 1: role defaults are applied BEFORE start() returns and BEFORE turn 1,
        // and system instructions are prepended on turn 1 only.
        let project = tempfile::tempdir().unwrap();
        let script_path = project.path().join("role_mock.py");
        let log_path = project.path().join("events.jsonl");
        std::fs::write(&script_path, ROLE_MOCK_PY).unwrap();

        let (fs_tx, _fs_rx) = tokio::sync::mpsc::channel(8);
        let mut agent = AcpAgent::new_with_project_root(
            "role-test-1".to_string(),
            "Role Mock".to_string(),
            project.path().to_path_buf(),
            fs_tx,
            None,
        );
        let args = vec![
            script_path.to_string_lossy().to_string(),
            "ok".to_string(),
            log_path.to_string_lossy().to_string(),
        ];
        agent
            .start(
                "python3",
                &args,
                None,
                None,
                Some(AcpSystemPromptConfig {
                    text: "Act as Spec Drafter".to_string(),
                    mode: AcpSystemPromptMode::Append,
                }),
                Some(AcpRoleDefaults {
                    default_model: Some("claude-opus-4".to_string()),
                    default_reasoning: Some("high".to_string()),
                }),
            )
            .await
            .unwrap();

        // Already applied before start() returned!
        let log_after_start = std::fs::read_to_string(&log_path).unwrap_or_default();
        assert!(
            log_after_start.contains("\"claude-opus-4\"") && log_after_start.contains("\"high\""),
            "role defaults must be applied before start() returns, got:\n{}",
            log_after_start
        );

        agent
            .send_prompt("first".to_string(), vec![])
            .await
            .unwrap();
        agent
            .send_prompt("second".to_string(), vec![])
            .await
            .unwrap();

        assert!(
            wait_for_condition(std::time::Duration::from_secs(5), || {
                std::fs::read_to_string(&log_path)
                    .map(|s| s.matches("\"event\": \"prompt\"").count() >= 2)
                    .unwrap_or(false)
            })
            .await,
            "expected two prompt turns to complete"
        );

        let events: Vec<serde_json::Value> = std::fs::read_to_string(&log_path)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let prompts: Vec<&serde_json::Value> =
            events.iter().filter(|e| e["event"] == "prompt").collect();
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[0]["model"], "claude-opus-4");
        assert_eq!(prompts[0]["reasoning"], "high");
        assert_eq!(
            prompts[0]["texts"],
            serde_json::json!([
                "<system-instructions data-source=\"anycode\">\nAct as Spec Drafter\n</system-instructions>",
                "first"
            ])
        );
        assert_eq!(prompts[1]["texts"], serde_json::json!(["second"]));
        agent.stop().await;

        // Case 2: failing set_config_option must not block start() or prompt execution.
        let log_path_fail = project.path().join("events_fail.jsonl");
        let (fs_tx2, _fs_rx2) = tokio::sync::mpsc::channel(8);
        let mut agent2 = AcpAgent::new_with_project_root(
            "role-test-2".to_string(),
            "Role Mock Fail".to_string(),
            project.path().to_path_buf(),
            fs_tx2,
            None,
        );
        let args2 = vec![
            script_path.to_string_lossy().to_string(),
            "fail_config".to_string(),
            log_path_fail.to_string_lossy().to_string(),
        ];
        agent2
            .start(
                "python3",
                &args2,
                None,
                None,
                None,
                Some(AcpRoleDefaults {
                    default_model: Some("claude-opus-4".to_string()),
                    default_reasoning: None,
                }),
            )
            .await
            .unwrap();
        agent2
            .send_prompt("still works".to_string(), vec![])
            .await
            .unwrap();
        assert!(
            wait_for_condition(std::time::Duration::from_secs(5), || {
                std::fs::read_to_string(&log_path_fail)
                    .map(|s| s.contains("\"still works\""))
                    .unwrap_or(false)
            })
            .await,
            "prompt must still succeed after non-fatal role default config error"
        );
        agent2.stop().await;
    }
}

#[cfg(test)]
mod system_prompt_tests {
    use super::{
        AcpSelectOption, AcpSystemPromptConfig, AcpSystemPromptMode, acp,
        find_matching_select_option, format_system_instructions_block, prepend_system_instructions,
    };

    #[test]
    fn format_system_instructions_handles_empty_append_and_override() {
        let empty = AcpSystemPromptConfig {
            text: "   \n\t ".to_string(),
            mode: AcpSystemPromptMode::Append,
        };
        assert_eq!(format_system_instructions_block(&empty), None);

        let append_cfg = AcpSystemPromptConfig {
            text: "  Follow AGENTS.md  ".to_string(),
            mode: AcpSystemPromptMode::Append,
        };
        assert_eq!(
            format_system_instructions_block(&append_cfg).as_deref(),
            Some(
                "<system-instructions data-source=\"anycode\">\nFollow AGENTS.md\n</system-instructions>"
            )
        );

        let override_cfg = AcpSystemPromptConfig {
            text: "Only review diffs".to_string(),
            mode: AcpSystemPromptMode::Override,
        };
        let formatted = format_system_instructions_block(&override_cfg).expect("override block");
        assert!(
            formatted
                .starts_with("<system-instructions data-source=\"anycode\" mode=\"override\">")
        );
        assert!(formatted.contains("Only review diffs"));
        assert!(formatted.ends_with("</system-instructions>"));
    }

    #[test]
    fn prepend_system_instructions_inserts_before_user_prompt_block() {
        let cfg = AcpSystemPromptConfig {
            text: "Act as Spec Drafter".to_string(),
            mode: AcpSystemPromptMode::Append,
        };
        let blocks = prepend_system_instructions(&cfg, vec![acp::ContentBlock::from("Draft spec")]);
        assert_eq!(blocks.len(), 2);
        assert_eq!(
            blocks[0],
            acp::ContentBlock::from(
                "<system-instructions data-source=\"anycode\">\nAct as Spec Drafter\n</system-instructions>"
            )
        );
        assert_eq!(blocks[1], acp::ContentBlock::from("Draft spec"));

        let empty = AcpSystemPromptConfig {
            text: "   ".to_string(),
            mode: AcpSystemPromptMode::Override,
        };
        let unchanged = prepend_system_instructions(&empty, vec![acp::ContentBlock::from("hello")]);
        assert_eq!(unchanged, vec![acp::ContentBlock::from("hello")]);
    }

    #[test]
    fn find_matching_select_option_matches_value_and_name_case_insensitively() {
        let options = vec![
            AcpSelectOption {
                config_id: "model".to_string(),
                value: "claude-sonnet-4".to_string(),
                name: "Claude Sonnet 4".to_string(),
                description: None,
            },
            AcpSelectOption {
                config_id: "model".to_string(),
                value: "claude-opus-4".to_string(),
                name: "Claude Opus 4".to_string(),
                description: None,
            },
        ];

        assert_eq!(
            find_matching_select_option(&options, Some("CLAUDE-OPUS-4")).map(|o| o.value.as_str()),
            Some("claude-opus-4")
        );
        assert_eq!(
            find_matching_select_option(&options, Some("claude sonnet 4"))
                .map(|o| o.value.as_str()),
            Some("claude-sonnet-4")
        );
        assert!(find_matching_select_option(&options, Some("unknown")).is_none());
        assert!(find_matching_select_option(&options, Some("   ")).is_none());
        assert!(find_matching_select_option(&options, None).is_none());
    }
}

#[cfg(all(test, windows))]
mod windows_workspace_tests {
    use super::AcpAgent;
    use tokio::io::AsyncReadExt;

    // npm-installed agents are `.cmd` shims; the agent must start in the
    // normalized project root and receive its arguments through cmd.exe.
    #[tokio::test]
    async fn agent_cmd_shim_starts_in_normalized_project_root() {
        let project = tempfile::tempdir().unwrap();
        let shim = project.path().join("fake-agent.cmd");
        std::fs::write(&shim, "@echo off\r\necho %CD%\r\necho %1\r\n").unwrap();
        // The project root is always canonical in the app; `TEMP` may be an
        // 8.3 short path (RUNNER~1), which cmd.exe reports back verbatim.
        let root = crate::utils::canonicalize_path(project.path()).unwrap();
        let expected_root = root.to_string_lossy().to_string();
        let (mut child, _stdin, mut stdout, _stderr) = AcpAgent::spawn_agent_process(
            shim.to_str().unwrap(),
            &["hello".to_string()],
            None,
            &root,
        )
        .await
        .unwrap();

        let mut output = String::new();
        stdout.read_to_string(&mut output).await.unwrap();
        let status = child.wait().await.unwrap();

        assert!(status.success());
        let lines: Vec<&str> = output.lines().collect();
        assert_eq!(lines, [expected_root.as_str(), "hello"]);
    }
}
