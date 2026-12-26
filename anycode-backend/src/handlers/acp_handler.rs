use crate::acp::AcpMessage;
use crate::acp::AcpPromptAttachment;
use crate::acp::AcpSelectOption;
use crate::app_state::AppState;
use crate::error_ack;
use serde::{Deserialize, Serialize};
use serde_json::{self, json};
use socketioxide::extract::{AckSender, Data, SocketRef, State};
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;
use tracing::{error, info};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpStartRequest {
    pub agent_id: String,
    pub agent_name: String,
    pub command: String,
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::HashMap<String, String>,
    pub resume_session_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub role_name: Option<String>,
    #[serde(default)]
    pub system_prompt: Option<crate::acp::AcpSystemPromptConfig>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub default_reasoning: Option<String>,
}

pub async fn handle_acp_start(
    socket: SocketRef,
    Data(request): Data<AcpStartRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    let AcpStartRequest {
        agent_id,
        agent_name,
        command,
        args,
        env,
        resume_session_id,
        project_id,
        role_id,
        role_name,
        system_prompt,
        default_model,
        default_reasoning,
    } = request;
    info!(
        agent_id = %agent_id,
        agent_name = %agent_name,
        command = %command,
        role_id = ?role_id,
        role_name = ?role_name,
        has_system_prompt = system_prompt.as_ref().is_some_and(|p| !p.text.trim().is_empty()),
        default_model = ?default_model,
        default_reasoning = ?default_reasoning,
        "handle_acp_start"
    );
    let project_id = match project_id {
        Some(project_id) => project_id,
        None => match state.active_project_id(socket.id.as_str()).await {
            Some(project_id) => project_id,
            None => error_ack!(ack, &agent_id, "Choose a project before starting an agent"),
        },
    };
    let project = match state.workspace.lock().await.get(&project_id) {
        Some(project) => project,
        None => error_ack!(ack, &agent_id, "Project is no longer part of this workspace"),
    };
    let project_root = PathBuf::from(&project.info.root);
    let (start_result, msg_rx) = {
        let mut acp_manager = state.acp_manager.lock().await;

        // Check if agent already exists
        if acp_manager.get_agent(&agent_id).is_some() {
            error_ack!(ack, &agent_id, "Agent {} already running", agent_id);
        }

        let role_defaults = if default_model.is_some() || default_reasoning.is_some() {
            Some(crate::acp::AcpRoleDefaults {
                default_model,
                default_reasoning,
            })
        } else {
            None
        };

        let start_result = acp_manager
            .start_agent(
                agent_id.clone(),
                agent_name,
                &command,
                &args,
                Some(env),
                resume_session_id,
                project_root,
                role_id,
                role_name,
                system_prompt,
                role_defaults,
            )
            .await;

        let msg_rx = if start_result.is_ok() {
            acp_manager.subscribe(&agent_id)
        } else {
            None
        };

        (start_result, msg_rx)
    };

    match start_result {
        Ok(crate::acp::AcpStartOutcome::Ready { session_id }) => {
            info!("ACP agent {} started successfully", agent_id);
            state
                .agent_project_ids
                .lock()
                .await
                .insert(agent_id.clone(), project_id.clone());

            send_agent_history(&socket, &state, &agent_id).await;

            // Set up message forwarding
            if let Some(msg_rx) = msg_rx {
                setup_agent_message_forwarding(&socket, &state, &agent_id, msg_rx).await;
            }

            ack.send(&json!({
                "success": true,
                "agent_id": agent_id,
                "project_id": project_id,
                "session_id": session_id,
                "auth_required": false
            }))
            .ok();
        }
        Ok(crate::acp::AcpStartOutcome::AuthRequired { auth_methods }) => {
            info!("ACP agent {} requires authentication: {:?}", agent_id, auth_methods);
            state
                .agent_project_ids
                .lock()
                .await
                .insert(agent_id.clone(), project_id.clone());

            send_agent_history(&socket, &state, &agent_id).await;

            // Set up message forwarding so notifications/updates flow
            if let Some(msg_rx) = msg_rx {
                setup_agent_message_forwarding(&socket, &state, &agent_id, msg_rx).await;
            }

            ack.send(&json!({
                "success": true,
                "agent_id": agent_id,
                "project_id": project_id,
                "auth_required": true,
                "auth_methods": auth_methods
            }))
            .ok();
        }
        Err(e) => {
            error!("Failed to start ACP agent {}: {}", agent_id, e);
            let _ = socket.emit(
                "acp:message",
                &json!({
                    "agent_id": agent_id,
                    "item": {
                        "role": "error",
                        "message": format!("Failed to start agent: {}", e),
                    }
                }),
            );
            error_ack!(ack, &agent_id, "Failed to start agent: {}", e);
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpAuthenticateRequest {
    pub agent_id: String,
    pub method_id: String,
}

pub async fn handle_acp_authenticate(
    _socket: SocketRef,
    Data(request): Data<AcpAuthenticateRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_authenticate {:?}", request);
    let AcpAuthenticateRequest { agent_id, method_id } = request;

    let rx_res = {
        let acp_manager = state.acp_manager.lock().await;
        acp_manager.authenticate(&agent_id, &method_id).await
    };

    let reply_rx = match rx_res {
        Ok(rx) => rx,
        Err(e) => {
            error!("Failed to initiate authentication for {}: {}", agent_id, e);
            error_ack!(ack, &agent_id, "{}", e);
        }
    };

    // Await authentication result without holding acp_manager lock
    match reply_rx.await {
        Ok(Ok(bootstrap)) => {
            info!("Authentication succeeded for {}. Session id: {}", agent_id, bootstrap.session_id);
            {
                let mut acp_manager = state.acp_manager.lock().await;
                acp_manager.set_session_id(&agent_id, bootstrap.session_id.clone());
            }

            ack.send(&json!({
                "success": true,
                "agent_id": agent_id,
                "session_id": bootstrap.session_id.to_string()
            })).ok();
        }
        Ok(Err(e)) => {
            error!("Authentication failed for {}: {}", agent_id, e);
            error_ack!(ack, &agent_id, "{}", e);
        }
        Err(_) => {
            error!("Authentication channel dropped for {}", agent_id);
            error_ack!(ack, &agent_id, "Authentication channel dropped");
        }
    }
}

/// Set up or replace message forwarding for a socket and agent, ensuring only one task forwards at a time.
pub(crate) async fn setup_agent_message_forwarding(
    socket: &SocketRef,
    state: &State<AppState>,
    agent_id: &str,
    msg_rx: broadcast::Receiver<AcpMessage>,
) {
    let cancel_token = CancellationToken::new();
    let socket_id = socket.id.as_str().to_string();

    {
        let mut sockets_data = state.socket2data.lock().await;
        let socket_data = sockets_data.entry(socket_id).or_default();
        if let Some(old_token) = socket_data
            .acp_subscribers
            .insert(agent_id.to_string(), cancel_token.clone())
        {
            old_token.cancel();
        }
    }

    let socket_clone = socket.clone();
    let state_clone = state.0.clone();
    let agent_id_clone = agent_id.to_string();

    tokio::spawn(async move {
        forward_agent_messages(socket_clone, state_clone, agent_id_clone, msg_rx, cancel_token).await;
    });
}

/// Forward new agent messages to the socket
pub(crate) async fn forward_agent_messages(
    socket: SocketRef,
    state: AppState,
    agent_id: String,
    mut msg_rx: broadcast::Receiver<AcpMessage>,
    cancel_token: CancellationToken,
) {
    let socket_id = socket.id.as_str().to_string();
    loop {
        tokio::select! {
            _ = cancel_token.cancelled() => {
                info!(
                    "Cancelled forward_agent_messages for agent {} on socket {}",
                    agent_id, socket.id
                );
                break;
            }
            msg = msg_rx.recv() => {
                match msg {
                    Ok(item) => {
                        let data = json!({ "agent_id": agent_id, "item": item });
                        let result = socket.emit("acp:message", &data);
                        if result.is_err() {
                            error!(
                                "Failed to forward agent message for agent {}: {} to socket {}",
                                agent_id,
                                result.err().unwrap(),
                                socket.id
                            );
                            break; // Socket disconnected
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        error!("Channel closed for agent {}: {}", agent_id, socket.id);
                        break; // Channel closed
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        error!(
                            "Lagged behind for agent {}: {} (skipped {} messages), sending full history resync",
                            agent_id, socket.id, skipped
                        );
                        send_agent_history(&socket, &State(state.clone()), &agent_id).await;
                        continue; // Lagged behind, continue
                    }
                }
            }
        }
    }

    let mut sockets_data = state.socket2data.lock().await;
    if let Some(socket_data) = sockets_data.get_mut(&socket_id) {
        if let Some(current_token) = socket_data.acp_subscribers.get(&agent_id) {
            if current_token.is_cancelled() {
                socket_data.acp_subscribers.remove(&agent_id);
            }
        }
    }
}

async fn send_agent_history(socket: &SocketRef, state: &State<AppState>, agent_id: &str) {
    let mut acp_manager = state.acp_manager.lock().await;
    if let Some(history) = acp_manager.get_agent_history(agent_id).await {
        let data = json!({ "agent_id": agent_id, "history": history });
        if let Err(err) = socket.emit("acp:history", &data) {
            error!(
                "Failed to send ACP history for agent {} to socket {}: {}",
                agent_id, socket.id, err
            );
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpPromptRequest {
    pub agent_id: String,
    pub prompt: String,
    #[serde(default)]
    pub attachments: Vec<AcpPromptAttachment>,
}

use std::path::{Path, PathBuf};

fn get_mime_type(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "webm" => "audio/webm",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "txt" => "text/plain",
        "md" => "text/markdown",
        "json" => "application/json",
        "rs" => "text/x-rust",
        "js" => "text/javascript",
        "ts" => "text/typescript",
        "tsx" => "text/tsx",
        _ => "application/octet-stream",
    }
}

fn find_local_paths(text: &str, project_root: &std::path::Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let extensions = [
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".webm", ".wav", ".mp3", ".m4a", ".txt", ".md",
        ".json", ".rs", ".js", ".ts", ".tsx", ".toml", ".yml", ".yaml",
    ];

    for ext in extensions {
        let mut start_idx = 0;
        while start_idx + ext.len() <= text.len() {
            if text.as_bytes()[start_idx] != b'.' {
                start_idx += 1;
                continue;
            }

            let match_found = if let Some(sub) = text.get(start_idx..start_idx + ext.len()) {
                sub.eq_ignore_ascii_case(ext)
            } else {
                false
            };

            if match_found {
                let abs_idx = start_idx;
                let end_idx = abs_idx + ext.len();
                start_idx = end_idx;

                let mut best_path: Option<PathBuf> = None;
                let min_back = if abs_idx > 512 { abs_idx - 512 } else { 0 };

                for back_len in 4..=(abs_idx - min_back) {
                    let start = abs_idx - back_len;
                    if text.is_char_boundary(start) {
                        if let Some(candidate) = text.get(start..end_idx) {
                            let candidate_clean = candidate.strip_prefix("file://").unwrap_or(candidate);
                            let candidate_clean = candidate_clean.strip_prefix('@').unwrap_or(candidate_clean);
                            let candidate_bytes = candidate_clean.as_bytes();
                            let is_absolute = candidate_clean.starts_with('/')
                                || (candidate_bytes.len() >= 3
                                    && candidate_bytes[0].is_ascii_alphabetic()
                                    && candidate_bytes[1] == b':'
                                    && (candidate_bytes[2] == b'\\' || candidate_bytes[2] == b'/'));

                            if is_absolute {
                                let path = Path::new(candidate_clean);
                                if path.is_file() {
                                    best_path = Some(path.to_path_buf());
                                }
                            } else {
                                let rel = project_root.join(candidate_clean);
                                if rel.is_file() {
                                    best_path = Some(rel);
                                }
                            }
                        }
                    }
                }

                if let Some(p) = best_path {
                    if !paths.contains(&p) {
                        paths.push(p);
                    }
                }
            } else {
                start_idx += 1;
            }
        }
    }
    paths
}

pub async fn handle_acp_prompt(
    Data(request): Data<AcpPromptRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_prompt {:?}", request);
    let AcpPromptRequest {
        agent_id,
        prompt,
        mut attachments,
    } = request;

    let project_root = {
        let project_id = state.agent_project_ids.lock().await.get(&agent_id).cloned();
        let Some(project_id) = project_id else {
            error_ack!(ack, &agent_id, "Agent {} not found", agent_id);
        };
        let project = state.workspace.lock().await.get(&project_id);
        let Some(project) = project else {
            error_ack!(ack, &agent_id, "Agent project is no longer available");
        };
        PathBuf::from(project.info.root)
    };

    // Resolve relative paths against the agent's immutable project root.
    let detected_paths = find_local_paths(&prompt, &project_root);
    for path in detected_paths {
        info!("Detected local file path in prompt: {:?}", path);
        if let Ok(bytes) = std::fs::read(&path) {
            use base64::Engine;
            let data_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "file".to_string());
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_string())
                .unwrap_or_default();
            let mime_type = get_mime_type(&ext).to_string();
            let size = Some(bytes.len() as u64);

            if !attachments.iter().any(|att| att.name == name) {
                attachments.push(AcpPromptAttachment {
                    name,
                    mime_type,
                    data_base64,
                    size,
                });
            }
        }
    }

    let mut acp_manager = state.acp_manager.lock().await;

    let agent = match acp_manager.get_agent(&agent_id) {
        Some(agent) => agent,
        None => {
            error_ack!(ack, &agent_id, "Agent {} not found", agent_id);
        }
    };

    match agent.send_prompt(prompt, attachments).await {
        Ok(queued_id) => {
            info!("ACP prompt sent for agent {}", agent_id);
            ack.send(&json!({ "success": true, "id": queued_id })).ok();
        }
        Err(e) => {
            error!("ACP prompt failed for agent {}: {}", agent_id, e);
            error_ack!(ack, &agent_id, "Prompt failed: {}", e);
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpStopRequest {
    pub agent_id: String,
}

pub async fn handle_acp_stop(
    Data(request): Data<AcpStopRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_stop {:?}", request);
    let AcpStopRequest { agent_id } = request;

    {
        let mut sockets_data = state.socket2data.lock().await;
        for socket_data in sockets_data.values_mut() {
            if let Some(token) = socket_data.acp_subscribers.remove(&agent_id) {
                token.cancel();
            }
        }
    }

    let mut acp_manager = state.acp_manager.lock().await;
    acp_manager.stop_agent(&agent_id).await;
    state.agent_project_ids.lock().await.remove(&agent_id);

    ack.send(&json!({ "success": true })).ok();
}

pub async fn handle_acp_stop_all(ack: AckSender, state: State<AppState>) {
    info!("handle_acp_stop_all: stopping all active agents");

    {
        let mut sockets_data = state.socket2data.lock().await;
        for socket_data in sockets_data.values_mut() {
            for (_, token) in socket_data.acp_subscribers.drain() {
                token.cancel();
            }
        }
    }

    let mut acp_manager = state.acp_manager.lock().await;
    acp_manager.stop_all().await;
    ack.send(&json!({ "success": true })).ok();
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpGetToolOutputRequest {
    pub tool_id: String,
    #[serde(default)]
    pub session_id: Option<String>,
}

pub async fn handle_acp_get_tool_output(
    _socket: SocketRef,
    Data(request): Data<AcpGetToolOutputRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_get_tool_output {:?}", request);
    let AcpGetToolOutputRequest { tool_id, session_id } = request;

    let acp_db = state.acp_db.clone();
    let query_tool_id = tool_id.clone();
    let fetch_result = tokio::task::spawn_blocking(move || {
        acp_db.get_tool_output(&query_tool_id)
    })
    .await;

    match fetch_result {
        Ok(Ok(Some(output))) => {
            ack.send(&json!({
                "success": true,
                "tool_id": tool_id,
                "session_id": session_id,
                "output": output
            }))
            .ok();
        }
        Ok(Ok(None)) => {
            ack.send(&json!({
                "success": false,
                "error": "Tool output not found in database",
                "tool_id": tool_id
            }))
            .ok();
        }
        Ok(Err(e)) => {
            error!("Failed to fetch tool output: {}", e);
            ack.send(&json!({
                "success": false,
                "error": e.to_string(),
                "tool_id": tool_id
            }))
            .ok();
        }
        Err(join_err) => {
            error!("spawn_blocking failed for get_tool_output: {}", join_err);
            ack.send(&json!({
                "success": false,
                "error": join_err.to_string(),
                "tool_id": tool_id
            }))
            .ok();
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpCancelRequest {
    pub agent_id: String,
}

pub async fn handle_acp_cancel(
    Data(request): Data<AcpCancelRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_cancel {:?}", request);
    let AcpCancelRequest { agent_id } = request;

    let cancel_waiter = {
        let acp_manager = state.acp_manager.lock().await;
        acp_manager.cancel_prompt(&agent_id).await
    };

    match cancel_waiter {
        Ok(waiter) => match waiter.wait().await {
            Ok(()) => {
                info!("ACP prompt cancelled for agent {}", agent_id);
                ack.send(&json!({ "success": true })).ok();
            }
            Err(e) => {
                error!("ACP cancel wait failed for agent {}: {}", agent_id, e);
                error_ack!(ack, &agent_id, "Cancel failed: {}", e);
            }
        },
        Err(e) => {
            error!("ACP cancel failed for agent {}: {}", agent_id, e);
            error_ack!(ack, &agent_id, "Cancel failed: {}", e);
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpSetConfigRequest {
    pub agent_id: String,
    pub option: AcpSelectOption,
}

pub async fn handle_acp_set_model(
    Data(request): Data<AcpSetConfigRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_set_model {:?}", request);
    let AcpSetConfigRequest { agent_id, option } = request;

    let acp_manager = state.acp_manager.lock().await;
    match acp_manager.set_model(&agent_id, option).await {
        Ok(_) => ack.send(&json!({ "success": true })).ok(),
        Err(err) => {
            error!("Failed to set ACP model for {}: {}", agent_id, err);
            error_ack!(ack, &agent_id, "Failed to set model: {}", err);
        }
    };
}

pub async fn handle_acp_set_reasoning(
    Data(request): Data<AcpSetConfigRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_set_reasoning {:?}", request);
    let AcpSetConfigRequest { agent_id, option } = request;

    let acp_manager = state.acp_manager.lock().await;
    match acp_manager.set_reasoning(&agent_id, option).await {
        Ok(_) => ack.send(&json!({ "success": true })).ok(),
        Err(err) => {
            error!("Failed to set ACP reasoning for {}: {}", agent_id, err);
            error_ack!(ack, &agent_id, "Failed to set thinking: {}", err);
        }
    };
}

pub async fn handle_acp_list(ack: AckSender, state: State<AppState>) {
    info!("handle_acp_list");

    let project_ids = state.agent_project_ids.lock().await.clone();
    let acp_manager = state.acp_manager.lock().await;
    let agents = acp_manager.list_agents();

    let mut agents_json: Vec<serde_json::Value> = Vec::new();
    for (id, name) in &agents {
        let queue = acp_manager.get_agent_queue(id).await.unwrap_or_default();
        let (role_id, role_name) = acp_manager.get_agent_role(id);
        agents_json.push(json!({
            "id": id,
            "project_id": project_ids.get(id),
            "name": name,
            "role_id": role_id,
            "role_name": role_name,
            "is_processing": acp_manager.is_agent_processing(id),
            "queue": queue,
        }));
    }

    ack.send(&json!({ "success": true, "agents": agents_json }))
        .ok();
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpSessionsListRequest {
    pub command: String,
    pub args: Vec<String>,
    #[serde(default)]
    pub project_id: Option<String>,
}

pub async fn handle_acp_sessions_list(
    socket: SocketRef,
    Data(request): Data<AcpSessionsListRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_sessions_list {:?}", request);
    let AcpSessionsListRequest { command, args, project_id } = request;
    let project_id = match project_id {
        Some(project_id) => project_id,
        None => match state.active_project_id(socket.id.as_str()).await {
            Some(project_id) => project_id,
            None => error_ack!(ack, &command, "Choose a project before listing sessions"),
        },
    };
    let project = match state.workspace.lock().await.get(&project_id) {
        Some(project) => project,
        None => error_ack!(ack, &command, "Project is no longer part of this workspace"),
    };
    let cwd = PathBuf::from(project.info.root);

    let acp_manager = state.acp_manager.lock().await;
    match acp_manager.list_sessions(&command, &args, cwd).await {
        Ok(sessions) => {
            ack.send(&json!({ "success": true, "sessions": sessions }))
                .ok();
        }
        Err(err) => {
            error!("Failed to list ACP sessions: {}", err);
            error_ack!(ack, &command, "Failed to list ACP sessions: {}", err);
        }
    }
}

pub async fn handle_acp_reconnect(socket: SocketRef, ack: AckSender, state: State<AppState>) {
    info!("handle_acp_reconnect for socket {}", socket.id);

    let project_ids = state.agent_project_ids.lock().await.clone();
    let mut acp_manager = state.acp_manager.lock().await;
    let agents = acp_manager.list_agents();

    // Re-subscribe to all running agents
    for (agent_id, _) in &agents {
        // Get history and send it if not empty
        if let Some(history) = acp_manager.get_agent_history(agent_id).await {
            if !history.is_empty() {
                // Send agent history to the socket
                let data = json!({ "agent_id": agent_id, "history": history });
                let result = socket.emit("acp:history", &data);
                if result.is_err() {
                    continue; // Socket disconnected, skip this agent
                }
            }
        }

        // Get queue and send it if not empty
        if let Some(queue) = acp_manager.get_agent_queue(agent_id).await {
            if !queue.is_empty() {
                let data = json!({ "agent_id": agent_id, "queue": queue });
                let _ = socket.emit("acp:queue", &data);
            }
        }

        // Subscribe to new messages in a separate task
        if let Some(msg_rx) = acp_manager.subscribe(agent_id) {
            setup_agent_message_forwarding(&socket, &state, agent_id, msg_rx).await;
        }
    }

    let mut agents_json: Vec<serde_json::Value> = Vec::new();
    for (id, name) in &agents {
        let queue = acp_manager.get_agent_queue(id).await.unwrap_or_default();
        let session_id = acp_manager.get_agent_session_id(id);
        let (role_id, role_name) = acp_manager.get_agent_role(id);
        agents_json.push(json!({
            "id": id,
            "project_id": project_ids.get(id),
            "name": name,
            "role_id": role_id,
            "role_name": role_name,
            "session_id": session_id,
            "is_processing": acp_manager.is_agent_processing(id),
            "queue": queue,
        }));
    }

    ack.send(&json!({ "success": true, "agents": agents_json }))
        .ok();
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpUndoRequest {
    pub agent_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
}

pub async fn handle_acp_undo(
    Data(request): Data<AcpUndoRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_undo {:?}", request);
    let AcpUndoRequest {
        agent_id,
        checkpoint_id,
        prompt,
    } = request;

    let acp_manager = state.acp_manager.lock().await;

    let result = if let Some(checkpoint_id) = checkpoint_id {
        acp_manager
            .restore_to_checkpoint_id(&agent_id, &checkpoint_id)
            .await
    } else if let Some(prompt) = prompt {
        acp_manager.restore_to_prompt(&agent_id, &prompt).await
    } else {
        Err(anyhow::anyhow!("Missing checkpoint_id or prompt"))
    };

    match result {
        Ok(_) => {
            info!("Restored agent {} to checkpoint", agent_id);
            ack.send(&json!({ "success": true })).ok();
        }
        Err(e) => {
            error!("Undo failed for agent {}: {}", agent_id, e);
            error_ack!(ack, &agent_id, "Undo failed: {}", e);
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpQueueUpdateRequest {
    pub agent_id: String,
    pub item_id: String,
    pub prompt: String,
}

pub async fn handle_acp_queue_update(
    Data(request): Data<AcpQueueUpdateRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_queue_update {:?}", request);
    let AcpQueueUpdateRequest {
        agent_id,
        item_id,
        prompt,
    } = request;
    let acp_manager = state.acp_manager.lock().await;
    let success = acp_manager
        .update_agent_queued_prompt(&agent_id, &item_id, prompt)
        .await;
    ack.send(&json!({ "success": success })).ok();
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpQueueRemoveRequest {
    pub agent_id: String,
    pub item_id: String,
}

pub async fn handle_acp_queue_remove(
    Data(request): Data<AcpQueueRemoveRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_queue_remove {:?}", request);
    let AcpQueueRemoveRequest { agent_id, item_id } = request;
    let acp_manager = state.acp_manager.lock().await;
    let success = acp_manager
        .remove_agent_queued_prompt(&agent_id, &item_id)
        .await;
    ack.send(&json!({ "success": success })).ok();
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpQueueMoveRequest {
    pub agent_id: String,
    pub item_id: String,
    pub direction: String,
}

pub async fn handle_acp_queue_move(
    Data(request): Data<AcpQueueMoveRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_queue_move {:?}", request);
    let AcpQueueMoveRequest {
        agent_id,
        item_id,
        direction,
    } = request;
    let acp_manager = state.acp_manager.lock().await;
    let success = acp_manager
        .move_agent_queued_prompt(&agent_id, &item_id, &direction)
        .await;
    ack.send(&json!({ "success": success })).ok();
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpQueueSendNowRequest {
    pub agent_id: String,
    pub item_id: String,
}

pub async fn handle_acp_queue_send_now(
    Data(request): Data<AcpQueueSendNowRequest>,
    ack: AckSender,
    state: State<AppState>,
) {
    info!("handle_acp_queue_send_now {:?}", request);
    let AcpQueueSendNowRequest { agent_id, item_id } = request;
    let acp_manager = state.acp_manager.lock().await;
    let success = acp_manager
        .send_agent_queued_prompt_now(&agent_id, &item_id)
        .await;
    ack.send(&json!({ "success": success })).ok();
}

pub fn agents_config_path() -> std::path::PathBuf {
    dirs::data_dir()
        .or_else(dirs::home_dir)
        .map(|h| h.join(".anycode").join("agents.json"))
        .unwrap_or_else(|| std::path::PathBuf::from(".anycode/agents.json"))
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpAgentsConfigFile {
    #[serde(default)]
    pub agents: Vec<serde_json::Value>,
    #[serde(default)]
    pub default_agent_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AcpAgentsSaveRequest {
    #[serde(default)]
    pub agents: Vec<serde_json::Value>,
    #[serde(default)]
    pub default_agent_id: Option<String>,
}

pub async fn handle_acp_agents_get(_socket: SocketRef, ack: AckSender) {
    let path = agents_config_path();
    if !path.exists() {
        let _ = ack.send(&json!({
            "success": true,
            "exists": false,
            "agents": [],
            "default_agent_id": null
        }));
        return;
    }

    match std::fs::read_to_string(&path) {
        Ok(content) => {
            match serde_json::from_str::<AcpAgentsConfigFile>(&content) {
                Ok(config) => {
                    let _ = ack.send(&json!({
                        "success": true,
                        "exists": true,
                        "agents": config.agents,
                        "default_agent_id": config.default_agent_id
                    }));
                }
                Err(e) => {
                    error!("Failed to parse agents.json: {}", e);
                    let _ = ack.send(&json!({
                        "success": false,
                        "error": format!("Failed to parse agents config: {}", e)
                    }));
                }
            }
        }
        Err(e) => {
            error!("Failed to read agents.json: {}", e);
            let _ = ack.send(&json!({
                "success": false,
                "error": format!("Failed to read agents config: {}", e)
            }));
        }
    }
}

pub async fn handle_acp_agents_save(
    socket: SocketRef,
    Data(request): Data<AcpAgentsSaveRequest>,
    ack: AckSender,
) {
    let path = agents_config_path();
    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            error!("Failed to create directory for agents.json: {}", e);
            let _ = ack.send(&json!({
                "success": false,
                "error": format!("Failed to create directory: {}", e)
            }));
            return;
        }
    }

    let config = AcpAgentsConfigFile {
        agents: request.agents.clone(),
        default_agent_id: request.default_agent_id.clone(),
    };

    match serde_json::to_string_pretty(&config) {
        Ok(json_str) => {
            if let Err(e) = std::fs::write(&path, json_str) {
                error!("Failed to write agents.json: {}", e);
                let _ = ack.send(&json!({
                    "success": false,
                    "error": format!("Failed to save agents config: {}", e)
                }));
                return;
            }

            info!("Saved {} agents to {:?}", config.agents.len(), path);
            let _ = ack.send(&json!({ "success": true }));

            let _ = socket.broadcast().emit("acp:agents:changed", &json!({
                "agents": config.agents,
                "default_agent_id": config.default_agent_id
            }));
        }
        Err(e) => {
            error!("Failed to serialize agents config: {}", e);
            let _ = ack.send(&json!({
                "success": false,
                "error": format!("Failed to serialize agents config: {}", e)
            }));
        }
    }
}

#[cfg(test)]
#[path = "../tests/acp_handler.rs"]
mod tests;
