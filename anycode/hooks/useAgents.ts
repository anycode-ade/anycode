import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import {
    type AcpAgent,
    type AcpAssistantMessage,
    type AcpAvailableCommand,
    type AcpAvailableCommandsMessage,
    type AcpContextUsageMessage,
    type AcpMediaMessage,
    type AcpMessage,
    type AcpModelSelectorMessage,
    type AcpPromptStateMessage,
    type AcpPromptAttachment,
    type AcpQueuedMessage,
    type AcpQueueUpdateMessage,
    type AcpRawUpdateMessage,
    type AcpReasoningSelectorMessage,
    type AcpSelectOption,
    type AcpSession,
    type AcpSessionSummary,
    type AcpThoughtMessage,
    type AcpToolCallMessage,
    type AcpToolResultMessage,
    type AcpToolUpdateMessage,
    type AcpUserMessage,
    type AgentRole,
} from '../types';
import {
    onAgentsUpdated,
    setRemoteAgents,
    getAllAgents,
    getDefaultAgentId,
} from '../agents';
import { loadReadMessageCounts, saveReadMessageCounts } from '../storage';
import { toolOutputCache } from '../features/agents/toolOutputCache';
import {
    agentRolesStore,
    composeSystemPrompt,
    findMatchingSelectOption,
    globalInstructionsStore,
    stripInjectedSystemInstructions,
} from '../features/agents/agentRolesStore';
import { generateUUID } from '../utils';

const MESSAGE_FLUSH_MS = 25;

type UseAgentsParams = {
    wsRef: React.RefObject<Socket | null>;
    isConnected: boolean;
    projectId?: string | null;
    onAgentStarted?: () => void;
};
type PendingAcpEvent = { agent_id: string; item: AcpMessage };

const asRecord = (value: unknown): Record<string, unknown> | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
};

const asString = (value: unknown): string | undefined => {
    return typeof value === 'string' ? value : undefined;
};

const getAnyField = (record: Record<string, unknown> | null, ...keys: string[]): unknown => {
    if (!record) return undefined;
    for (const key of keys) {
        if (key in record) return record[key];
    }
    return undefined;
};

const getVariant = (update: unknown): { kind: string; payload: unknown } | null => {
    const record = asRecord(update);
    if (!record) return null;

    const taggedKind = asString(record.sessionUpdate) ?? asString(record.session_update);
    if (taggedKind) {
        return { kind: taggedKind, payload: record };
    }

    const entries = Object.entries(record);
    if (entries.length !== 1) return null;
    const [kind, payload] = entries[0];
    return { kind, payload };
};

const normalizeToolStatus = (status: unknown): string | undefined => {
    const s = asString(status);
    return s ? s.toLowerCase() : undefined;
};

const normalizeVariantKind = (kind: string): string => {
    const k = kind.trim();
    if (!k) return k;
    if (k.includes('_')) return k.toLowerCase();
    return k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
};

const normalizeMessageContent = (text: string): string => {
    return text.replace(/context canceled([A-Z])/gi, 'Context canceled: $1');
};

const contentBlockToMessages = (
    content: unknown,
    textRole: 'user' | 'assistant' | 'thought',
): AcpMessage[] => {
    const contentRecord = asRecord(content);
    if (!contentRecord) return [];

    const contentType = asString(contentRecord.type)?.toLowerCase();
    if (contentType === 'text') {
        const rawText = asString(contentRecord.text);
        if (!rawText) return [];
        const text = normalizeMessageContent(rawText);
        if (textRole === 'user') {
            return [{ role: 'user', content: text, is_chunk: true } satisfies AcpUserMessage];
        }
        if (textRole === 'thought') {
            return [{ role: 'thought', content: text, is_chunk: true } satisfies AcpThoughtMessage];
        }
        return [{ role: 'assistant', content: text, is_chunk: true } satisfies AcpAssistantMessage];
    }
    if (contentType === 'image') {
        const message: AcpMediaMessage = {
            role: 'media',
            media_type: 'image',
            mime_type: asString(contentRecord.mime_type) ?? asString(contentRecord.mimeType),
            data: asString(contentRecord.data) ?? asString(contentRecord.base64),
            uri: asString(contentRecord.uri),
            title: asString(contentRecord.title),
        };
        return [message];
    }
    if (contentType === 'audio') {
        const message: AcpMediaMessage = {
            role: 'media',
            media_type: 'audio',
            mime_type: asString(contentRecord.mime_type) ?? asString(contentRecord.mimeType),
            data: asString(contentRecord.data) ?? asString(contentRecord.base64),
            uri: asString(contentRecord.uri),
            title: asString(contentRecord.title),
        };
        return [message];
    }

    if ('Text' in contentRecord) {
        const rawText = asString(asRecord(contentRecord.Text)?.text);
        if (!rawText) return [];
        const text = normalizeMessageContent(rawText);
        if (textRole === 'user') {
            return [{ role: 'user', content: text, is_chunk: true } satisfies AcpUserMessage];
        }
        if (textRole === 'thought') {
            return [{ role: 'thought', content: text, is_chunk: true } satisfies AcpThoughtMessage];
        }
        return [{ role: 'assistant', content: text, is_chunk: true } satisfies AcpAssistantMessage];
    }

    if ('Image' in contentRecord) {
        const image = asRecord(contentRecord.Image);
        if (!image) return [];
        const message: AcpMediaMessage = {
            role: 'media',
            media_type: 'image',
            mime_type: asString(image.mime_type) ?? asString(image.mimeType),
            data: asString(image.data) ?? asString(image.base64),
            uri: asString(image.uri),
            title: asString(image.title),
        };
        return [message];
    }

    if ('Audio' in contentRecord) {
        const audio = asRecord(contentRecord.Audio);
        if (!audio) return [];
        const message: AcpMediaMessage = {
            role: 'media',
            media_type: 'audio',
            mime_type: asString(audio.mime_type) ?? asString(audio.mimeType),
            data: asString(audio.data) ?? asString(audio.base64),
            uri: asString(audio.uri),
            title: asString(audio.title),
        };
        return [message];
    }

    if ('ResourceLink' in contentRecord) {
        const link = asRecord(contentRecord.ResourceLink);
        const uri = asString(link?.uri);
        if (!uri) return [];
        return [{ role: 'assistant', content: uri } satisfies AcpAssistantMessage];
    }

    return [];
};

const projectRawUpdate = (rawMessage: AcpRawUpdateMessage): AcpMessage[] => {
    const variant = getVariant(rawMessage.update);
    if (!variant) return [];
    const kind = normalizeVariantKind(variant.kind);

    const payload = asRecord(variant.payload);
    const sessionId = asString(getAnyField(payload, 'session_id', 'sessionId')) ?? rawMessage.session_id;

    if ((kind === 'agent_message_chunk') && payload) {
        return contentBlockToMessages(payload.content, 'assistant');
    }

    if ((kind === 'user_message_chunk') && payload) {
        // User chunks are emitted by ACP while replaying a loaded/resumed session
        // or echoing a live prompt. System instruction stripping runs after consecutive
        // user chunks are merged so multi-chunk <system-instructions> blocks are removed cleanly.
        return contentBlockToMessages(payload.content, 'user');
    }

    if ((kind === 'agent_thought_chunk') && payload) {
        return contentBlockToMessages(payload.content, 'thought');
    }

    if ((kind === 'tool_call') && payload) {
        const id = asString(getAnyField(payload, 'tool_call_id', 'toolCallId', 'id')) ?? generateUUID();
        const title = asString(getAnyField(payload, 'title', 'name')) ?? 'tool';
        const rawInput = asRecord(getAnyField(payload, 'raw_input', 'rawInput', 'input', 'arguments'));
        const content = getAnyField(payload, 'content');
        const locations = getAnyField(payload, 'locations');
        const hasFullOutput = Boolean(getAnyField(payload, 'has_full_output', 'hasFullOutput'));
        const fullOutputBytes = typeof getAnyField(payload, 'full_output_bytes', 'fullOutputBytes') === 'number'
            ? getAnyField(payload, 'full_output_bytes', 'fullOutputBytes') as number
            : undefined;
        const isTruncated = Boolean(getAnyField(payload, 'is_truncated', 'isTruncated'));
        const call: AcpToolCallMessage = {
            role: 'tool_call',
            id,
            session_id: sessionId,
            name: title,
            title,
            command: asString(rawInput?.cmd)
                ?? asString(rawInput?.command)
                ?? asString(rawInput?.CommandLine)
                ?? asString(getAnyField(payload, "command")),
            arguments: payload,
            kind: asString(getAnyField(payload, 'kind', 'tool_kind')),
            status: normalizeToolStatus(getAnyField(payload, 'status')),
            content: Array.isArray(content) ? content as any : undefined,
            raw_input: rawInput ?? undefined,
            raw_output: getAnyField(payload, 'raw_output', 'rawOutput', 'output'),
            locations: Array.isArray(locations) ? locations as any : undefined,
            has_full_output: hasFullOutput || undefined,
            full_output_bytes: fullOutputBytes,
            is_truncated: isTruncated || undefined,
        };
        return [call];
    }

    if ((kind === 'tool_call_update' || kind === 'tool_result' || kind === 'tool_call_result') && payload) {
        const fields = asRecord(getAnyField(payload, 'fields'));
        const id = asString(getAnyField(payload, 'tool_call_id', 'toolCallId', 'id'))
            ?? asString(getAnyField(fields, 'tool_call_id', 'toolCallId', 'id'))
            ?? '';
        if (!id) return [];
        const status = normalizeToolStatus(getAnyField(fields, 'status') ?? getAnyField(payload, 'status'));
        const mergedPayload = fields ? { ...payload, ...fields } : payload;
        const withId = { ...mergedPayload, tool_call_id: id, session_id: sessionId };

        if (status === 'completed' || kind === 'tool_result' || kind === 'tool_call_result') {
            const result: AcpToolResultMessage = {
                role: 'tool_result',
                id,
                result: withId,
            };
            return [result];
        }

        const update: AcpToolUpdateMessage = {
            role: 'tool_update',
            id,
            update: withId,
        };
        return [update];
    }

    if ((kind === 'usage_update') && payload) {
        const usage: AcpContextUsageMessage = {
            role: 'context_usage',
            used: Number(payload.used ?? 0),
            size: Number(payload.size ?? 0),
        };
        return [usage];
    }

    if ((kind === 'available_commands_update') && payload) {
        const rawCommands = payload.available_commands ?? payload.availableCommands;
        if (Array.isArray(rawCommands)) {
            const commands: AcpAvailableCommand[] = rawCommands.map((cmd: any) => ({
                name: asString(cmd.name) ?? '',
                description: asString(cmd.description) ?? '',
                input: cmd.input ? { hint: asString(cmd.input.hint) } : undefined,
            })).filter((cmd) => Boolean(cmd.name));
            return [{
                role: 'available_commands',
                commands,
            } satisfies AcpAvailableCommandsMessage];
        }
    }

    return [];
};

export const mergeServerAndOptimisticQueue = (
    existingQueue: AcpQueuedMessage[] | undefined,
    incomingQueue: AcpQueuedMessage[],
): AcpQueuedMessage[] => {
    if (!existingQueue || existingQueue.length === 0) {
        return incomingQueue;
    }

    const pendingOptimistic = existingQueue.filter((item) =>
        item.id.startsWith('queued-optimistic-')
    );
    if (pendingOptimistic.length === 0) {
        return incomingQueue;
    }

    const prevServerCount = existingQueue.filter((item) =>
        !item.id.startsWith('queued-optimistic-')
    ).length;
    const addedOnServer = Math.max(0, incomingQueue.length - prevServerCount);
    const remainingOptimistic = pendingOptimistic.slice(addedOnServer);

    return [...incomingQueue, ...remainingOptimistic];
};

export const mergeChunkMessages = (messages: AcpMessage[]): AcpMessage[] => {
    const merged: AcpMessage[] = [];

    for (const item of messages) {
        if (item.role === 'user' || item.role === 'assistant' || item.role === 'thought') {
            const isChunk = Boolean(item.is_chunk);
            const last = merged[merged.length - 1];
            const lastIsFinalizedUserPrompt = Boolean(
                last && last.role === 'user' && (last.checkpoint_id || last.client_id),
            );

            if (
                isChunk
                && last
                && last.role === item.role
                && !lastIsFinalizedUserPrompt
                && (last.role === 'user' || last.role === 'assistant' || last.role === 'thought')
            ) {
                let nextContent = item.content;
                if (last.content.endsWith('context canceled') && /^[A-Z]/.test(nextContent)) {
                    nextContent = ': ' + nextContent;
                }
                merged[merged.length - 1] = {
                    ...last,
                    content: normalizeMessageContent(last.content + nextContent),
                };
                continue;
            }

            if (isChunk) {
                merged.push({ ...item, is_chunk: undefined });
                continue;
            }
        }

        merged.push(item);
    }

    const sanitized: AcpMessage[] = [];
    for (const item of merged) {
        if (item.role !== 'user') {
            sanitized.push(item);
            continue;
        }
        const cleaned = stripInjectedSystemInstructions(item.content);
        if (!cleaned.trim() && (!item.attachments || item.attachments.length === 0)) {
            continue;
        }
        const normalizedItem: AcpUserMessage = cleaned === item.content
            ? item
            : { ...item, content: cleaned };

        const prev = sanitized[sanitized.length - 1];
        if (
            prev
            && prev.role === 'user'
            && prev.content === normalizedItem.content
            && !normalizedItem.checkpoint_id
            && !normalizedItem.client_id
        ) {
            // Drop duplicate echoed user prompt that followed a finalized user message.
            if (prev.client_id) {
                sanitized[sanitized.length - 1] = { ...prev, client_id: undefined };
            }
            continue;
        }
        sanitized.push(normalizedItem);
    }

    return sanitized;
};

export const markUnfinishedToolCallsCanceled = (messages: AcpMessage[]): AcpMessage[] => {
    // A finished call gets a tool_result; its tool_call status stays in_progress/pending.
    // Only calls without a result were actually cut off when the turn ended.
    const completedToolIds = new Set(
        messages.flatMap((msg) => (msg.role === 'tool_result' ? [msg.id] : [])),
    );
    return messages.map((msg) => {
        if (msg.role === 'tool_call' && !completedToolIds.has(msg.id)) {
            const tc = msg as AcpToolCallMessage;
            if (!tc.status || tc.status === 'in_progress' || tc.status === 'pending') {
                return { ...tc, status: 'canceled' as const };
            }
        }
        return msg;
    });
};

export const useAgents = ({
    wsRef,
    isConnected,
    projectId,
    onAgentStarted,
}: UseAgentsParams) => {
    const [acpSessions, setAcpSessions] = useState<Map<string, AcpSession>>(new Map());
    const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
    const [isAgentSettingsOpen, setIsAgentSettingsOpen] = useState<boolean>(false);
    const [isRegistryOpen, setIsRegistryOpen] = useState<boolean>(false);
    const [agentsVersion, setAgentsVersion] = useState<number>(0);

    const agentCounterRef = useRef<Map<string, number>>(new Map());
    const acpSessionsRef = useRef<Map<string, AcpSession>>(new Map());
    const closedAgentIdsRef = useRef<Set<string>>(new Set());
    const cancellingAgentIdsRef = useRef<Set<string>>(new Set());
    const pendingRoleDefaultsRef = useRef<Map<string, {
        model?: string;
        reasoning?: string;
        appliedModel: boolean;
        appliedReasoning: boolean;
    }>>(new Map());
    const pendingEventsRef = useRef<PendingAcpEvent[]>([]);
    const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => { acpSessionsRef.current = acpSessions; }, [acpSessions]);

    useEffect(() => {
        if (!isConnected) {
            cancellingAgentIdsRef.current.clear();
        }
    }, [isConnected]);

    // Synchronize agents with backend on connect and listen for remote updates
    useEffect(() => {
        const socket = wsRef.current;
        if (!socket || !isConnected) return;

        socket.emit('acp:agents:get', {}, (response: any) => {
            if (response && response.success) {
                if (response.exists) {
                    setRemoteAgents(response.agents || [], response.default_agent_id ?? null);
                    setAgentsVersion((v) => v + 1);
                } else {
                    const localAgents = getAllAgents();
                    if (localAgents.length > 0) {
                        socket.emit('acp:agents:save', {
                            agents: localAgents,
                            default_agent_id: getDefaultAgentId(),
                        });
                    }
                }
            }
        });

        const handleRemoteAgentsChanged = (data: { agents: AcpAgent[]; default_agent_id: string | null }) => {
            if (data && Array.isArray(data.agents)) {
                setRemoteAgents(data.agents, data.default_agent_id ?? null);
                setAgentsVersion((v) => v + 1);
            }
        };

        socket.on('acp:agents:changed', handleRemoteAgentsChanged);
        return () => {
            socket.off('acp:agents:changed', handleRemoteAgentsChanged);
        };
    }, [wsRef, isConnected]);

    // Send local agent changes to backend
    useEffect(() => {
        const handleSync = (agents: AcpAgent[], defaultAgentId: string | null) => {
            const socket = wsRef.current;
            if (socket && isConnected) {
                socket.emit('acp:agents:save', {
                    agents,
                    default_agent_id: defaultAgentId,
                });
            }
        };

        onAgentsUpdated(handleSync);
        return () => {
            onAgentsUpdated(null);
        };
    }, [wsRef, isConnected]);

    const updateSession = useCallback((agentId: string, updater: (session: AcpSession | undefined) => AcpSession | undefined) => {
        setAcpSessions((prev) => {
            if (closedAgentIdsRef.current.has(agentId)) return prev;
            const existing = prev.get(agentId);
            const updated = updater(existing);
            if (updated === existing) return prev;
            const newSessions = new Map(prev);
            if (updated === undefined) {
                newSessions.delete(agentId);
            } else {
                newSessions.set(agentId, updated);
            }
            return newSessions;
        });
    }, []);

    const markSessionAsRead = useCallback((agentId: string) => {
        updateSession(agentId, (existing) => {
            if (!existing || existing.lastReadMessageCount === existing.messages.length) return existing;
            const nextCount = existing.messages.length;
            const currentCounts = loadReadMessageCounts();
            currentCounts[agentId] = nextCount;
            saveReadMessageCounts(currentCounts);
            return {
                ...existing,
                lastReadMessageCount: nextCount,
            };
        });
    }, [updateSession]);

    const generateAgentId = useCallback((baseAgentId: string): string => {
        const existingSessions = acpSessionsRef.current;
        let uniqueId = baseAgentId;
        let counter = agentCounterRef.current.get(baseAgentId) || 0;

        if (existingSessions.has(baseAgentId)) {
            counter++;
            uniqueId = `${baseAgentId}-${counter}`;
            while (existingSessions.has(uniqueId)) {
                counter++;
                uniqueId = `${baseAgentId}-${counter}`;
            }
        }

        agentCounterRef.current.set(baseAgentId, counter);
        return uniqueId;
    }, []);

    const removeAgentFromSessions = useCallback((agentId: string, wasSelected: boolean) => {
        cancellingAgentIdsRef.current.delete(agentId);
        pendingRoleDefaultsRef.current.delete(agentId);
        setAcpSessions((prev) => {
            const newSessions = new Map(prev);
            const sessionToRemove = newSessions.get(agentId);
            newSessions.delete(agentId);

            if (sessionToRemove) {
                const baseAgentId = agentId.split('-')[0];
                const currentCounter = agentCounterRef.current.get(baseAgentId) || 0;
                if (currentCounter > 0) {
                    agentCounterRef.current.set(baseAgentId, currentCounter - 1);
                }
            }

            if (wasSelected) {
                setSelectedAgentId(null);
            }

            return newSessions;
        });
    }, []);

    const removeProjectSessions = useCallback((projectId: string) => {
        setAcpSessions((prev) => {
            const next = new Map(prev);
            for (const [agentId, session] of next) {
                if (session.projectId === projectId) {
                    closedAgentIdsRef.current.add(agentId);
                    cancellingAgentIdsRef.current.delete(agentId);
                    pendingRoleDefaultsRef.current.delete(agentId);
                    next.delete(agentId);
                }
            }
            if (selectedAgentId && !next.has(selectedAgentId)) {
                setSelectedAgentId(null);
            }
            return next;
        });
    }, [selectedAgentId]);
    
    const mergeConsecutiveErrors = (messages: AcpMessage[]): AcpMessage[] => {
        const merged: AcpMessage[] = [];
        for (const message of messages) {
            const last = merged[merged.length - 1];
            if (message.role === 'error' && last?.role === 'error') {
                merged[merged.length - 1] = {
                    ...last,
                    message: `${last.message}\n${message.message}`,
                };
                continue;
            }
            merged.push(message);
        }
        return merged;
    };
    
    const applyPendingRoleDefaults = useCallback((
        agentId: string,
        modelSelector?: Omit<AcpModelSelectorMessage, 'role'>,
        reasoningSelector?: Omit<AcpReasoningSelectorMessage, 'role'>,
    ) => {
        const pending = pendingRoleDefaultsRef.current.get(agentId);
        if (!pending || !wsRef.current || !isConnected) return;

        if (modelSelector && !pending.appliedModel) {
            pending.appliedModel = true;
            const matched = findMatchingSelectOption(modelSelector.options, pending.model);
            if (matched && matched.value !== modelSelector.current_value) {
                wsRef.current.emit('acp:set_model', {
                    agent_id: agentId,
                    option: matched,
                }, (response: any) => {
                    if (!response?.success) {
                        console.warn('Failed to apply role default model:', response?.error);
                    }
                });
            }
        }

        if (reasoningSelector && !pending.appliedReasoning) {
            pending.appliedReasoning = true;
            const matched = findMatchingSelectOption(reasoningSelector.options, pending.reasoning);
            if (matched && matched.value !== reasoningSelector.current_value) {
                wsRef.current.emit('acp:set_reasoning', {
                    agent_id: agentId,
                    option: matched,
                }, (response: any) => {
                    if (!response?.success) {
                        console.warn('Failed to apply role default reasoning:', response?.error);
                    }
                });
            }
        }

        if (
            (pending.appliedModel || !pending.model)
            && (pending.appliedReasoning || !pending.reasoning)
        ) {
            pendingRoleDefaultsRef.current.delete(agentId);
        }
    }, [wsRef, isConnected]);

    const handleAcpMessageImmediate = useCallback((data: { agent_id: string; item: AcpMessage }) => {
        if (data.item.role === 'prompt_state') {
            const promptState = data.item as AcpPromptStateMessage;
            updateSession(data.agent_id, (existing) => {
                if (!existing) {
                    return {
                        agentId: data.agent_id,
                        agentName: '',
                        messages: [],
                        isActive: true,
                        isProcessing: promptState.is_processing,
                    };
                }
                const isProcessing = promptState.is_processing;
                const messages = !isProcessing
                    ? markUnfinishedToolCallsCanceled(existing.messages)
                    : existing.messages;

                return {
                    ...existing,
                    messages,
                    isProcessing,
                };
            });
            return;
        }

        if (data.item.role === 'queue_update') {
            const queueUpdate = data.item as AcpQueueUpdateMessage;
            updateSession(data.agent_id, (existing) => existing ? {
                ...existing,
                queue: mergeServerAndOptimisticQueue(existing.queue, queueUpdate.queue),
            } : {
                agentId: data.agent_id,
                agentName: '',
                messages: [],
                isActive: true,
                queue: queueUpdate.queue,
            });
            return;
        }

        if (data.item.role === 'session_model_selector') {
            const selector = data.item as AcpModelSelectorMessage;
            const selectorState = {
                current_value: selector.current_value,
                options: selector.options,
            };
            updateSession(data.agent_id, (existing) => existing ? {
                ...existing,
                modelSelector: selectorState,
            } : {
                agentId: data.agent_id,
                agentName: '',
                messages: [],
                isActive: true,
                modelSelector: selectorState,
            });
            applyPendingRoleDefaults(data.agent_id, selectorState, undefined);
            return;
        }

        if (data.item.role === 'session_reasoning_selector') {
            const selector = data.item as AcpReasoningSelectorMessage;
            const selectorState = {
                current_value: selector.current_value,
                options: selector.options,
            };
            updateSession(data.agent_id, (existing) => existing ? {
                ...existing,
                reasoningSelector: selectorState,
            } : {
                agentId: data.agent_id,
                agentName: '',
                messages: [],
                isActive: true,
                reasoningSelector: selectorState,
            });
            applyPendingRoleDefaults(data.agent_id, undefined, selectorState);
            return;
        }

        if (data.item.role === 'context_usage') {
            const usage = data.item as AcpContextUsageMessage;
            updateSession(data.agent_id, (existing) => existing ? {
                ...existing,
                contextUsage: {
                    used: usage.used,
                    size: usage.size,
                },
            } : {
                agentId: data.agent_id,
                agentName: '',
                messages: [],
                isActive: true,
                contextUsage: {
                    used: usage.used,
                    size: usage.size,
                },
            });
            return;
        }

        if (data.item.role === 'available_commands') {
            const cmds = data.item as AcpAvailableCommandsMessage;
            updateSession(data.agent_id, (existing) => existing ? {
                ...existing,
                availableCommands: cmds.commands,
            } : {
                agentId: data.agent_id,
                agentName: '',
                messages: [],
                isActive: true,
                availableCommands: cmds.commands,
            });
            return;
        }

        if (data.item.role === 'error') {
            updateSession(data.agent_id, (existing) => existing ? {
                ...existing,
                messages: mergeConsecutiveErrors([...existing.messages, data.item]),
            } : {
                agentId: data.agent_id,
                agentName: '',
                messages: [data.item],
                isActive: true,
            });
            return;
        }

        if (data.item.role === 'raw_update') {
            const projected = projectRawUpdate(data.item);
            if (projected.length === 0) {
                return;
            }

            updateSession(data.agent_id, (existing) => {
                if (!existing) return existing;
                let messages = [...existing.messages];
                let contextUsage = existing?.contextUsage;
                let availableCommands = existing?.availableCommands;

                for (const projectedItem of projected) {
                    if (projectedItem.role === 'available_commands') {
                        availableCommands = projectedItem.commands;
                        continue;
                    }

                    if (projectedItem.role === 'context_usage') {
                        contextUsage = {
                            used: projectedItem.used,
                            size: projectedItem.size,
                        };
                        continue;
                    }

                    if (projectedItem.role === 'error') {
                        messages = mergeConsecutiveErrors([...messages, projectedItem]);
                        continue;
                    }

                    if (projectedItem.role === 'user') {
                        const cleanedChunk = stripInjectedSystemInstructions(projectedItem.content);
                        const lastUser = messages.findLast((m): m is AcpUserMessage => m.role === 'user');
                        // send_prompt adds the complete user message before ACP
                        // echoes user_message_chunk for the live prompt.
                        if (lastUser && cleanedChunk && lastUser.content === cleanedChunk) {
                            if (lastUser.client_id) {
                                const idx = messages.lastIndexOf(lastUser);
                                messages[idx] = {
                                    ...lastUser,
                                    client_id: undefined,
                                };
                            }
                            continue;
                        }
                    }

                    messages.push(projectedItem);
                }

                messages = mergeChunkMessages(messages);

                return {
                    ...existing,
                    messages,
                    contextUsage,
                    availableCommands,
                };
            });
            return;
        }

        if (
            data.item.role === 'tool_call'
            || data.item.role === 'tool_result'
            || data.item.role === 'tool_update'
            || data.item.role === 'media'
        ) {
            updateSession(data.agent_id, (existing) => existing ? {
                ...existing,
                messages: [...existing.messages, data.item],
            } : {
                agentId: data.agent_id,
                agentName: '',
                messages: [data.item],
                isActive: true,
            });
            return;
        }

        if (data.item.role !== 'user' && data.item.role !== 'assistant' && data.item.role !== 'thought') {
            return;
        }

        const message = data.item;
        const isChunk = message.is_chunk || false;

        updateSession(data.agent_id, (existing) => {
            if (!existing) {
                return {
                    agentId: data.agent_id,
                    agentName: '',
                    messages: [message],
                    isActive: true,
                };
            }

            if (message.role === 'user') {
                // Check if there is an optimistic user message to reconcile
                const optimisticIndex = existing.messages.findLastIndex(
                    (m) => m.role === 'user' && Boolean((m as AcpUserMessage).client_id)
                );
                if (optimisticIndex !== -1) {
                    const optimisticMessage = existing.messages[optimisticIndex] as AcpUserMessage;
                    if (
                        optimisticMessage.content === message.content
                        || (message.client_id && optimisticMessage.client_id === message.client_id)
                    ) {
                        const updatedMessages = [...existing.messages];
                        updatedMessages[optimisticIndex] = message;
                        return {
                            ...existing,
                            messages: updatedMessages,
                        };
                    }
                }

                // If the most recent user message already has identical content, ignore duplicate echo
                const lastUserMessage = existing.messages.findLast((m): m is AcpUserMessage => m.role === 'user');
                if (lastUserMessage && lastUserMessage.content === message.content) {
                    if (message.checkpoint_id && !lastUserMessage.checkpoint_id) {
                        const idx = existing.messages.lastIndexOf(lastUserMessage);
                        const updatedMessages = [...existing.messages];
                        updatedMessages[idx] = { ...lastUserMessage, checkpoint_id: message.checkpoint_id };
                        return { ...existing, messages: updatedMessages };
                    }
                    return existing;
                }
            }

            if (isChunk && existing.messages.length > 0) {
                const lastMessage = existing.messages[existing.messages.length - 1];
                if (lastMessage.role === message.role && (lastMessage.role === 'assistant' || lastMessage.role === 'thought')) {
                    const updatedMessages = [...existing.messages];
                    updatedMessages[updatedMessages.length - 1] = {
                        ...lastMessage,
                        content: lastMessage.content + message.content,
                    };

                    return {
                        ...existing,
                        messages: updatedMessages,
                    };
                }
            }

            const messageToAdd = isChunk && (message.role === 'thought' || message.role === 'assistant')
                ? { ...message, is_chunk: undefined }
                : message;

            return {
                ...existing,
                messages: [...existing.messages, messageToAdd],
            };
        });
    }, [updateSession, applyPendingRoleDefaults]);

    const flushPendingAcpMessages = useCallback(() => {
        if (flushTimerRef.current) {
            clearTimeout(flushTimerRef.current);
            flushTimerRef.current = null;
        }

        const pending = pendingEventsRef.current;
        if (pending.length === 0) return;

        pendingEventsRef.current = [];
        for (const event of pending) {
            handleAcpMessageImmediate(event);
        }
    }, [handleAcpMessageImmediate]);

    const scheduleAcpFlush = useCallback(() => {
        if (flushTimerRef.current) return;
        flushTimerRef.current = setTimeout(() => {
            flushPendingAcpMessages();
        }, MESSAGE_FLUSH_MS);
    }, [flushPendingAcpMessages]);

    const handleAcpMessage = useCallback((data: { agent_id: string; item: AcpMessage }) => {
        pendingEventsRef.current.push(data);
        scheduleAcpFlush();
    }, [scheduleAcpFlush]);

    const handleAcpHistory = useCallback((data: { agent_id: string; history: AcpMessage[] }) => {
        flushPendingAcpMessages();
        const expandedHistory: AcpMessage[] = [];
        for (const item of data.history) {
            if (item.role === 'raw_update') {
                expandedHistory.push(...projectRawUpdate(item));
                continue;
            }
            expandedHistory.push(item);
        }
        const normalizedHistory = mergeChunkMessages(expandedHistory);

        const reversedHistory = [...normalizedHistory].reverse();
        const modelSelector = reversedHistory.find((item): item is AcpModelSelectorMessage => item.role === 'session_model_selector');
        const reasoningSelector = reversedHistory.find((item): item is AcpReasoningSelectorMessage => item.role === 'session_reasoning_selector');
        const contextUsage = reversedHistory.find((item): item is AcpContextUsageMessage => item.role === 'context_usage');
        const availableCommandsMsg = reversedHistory.find((item): item is AcpAvailableCommandsMessage => item.role === 'available_commands');
        const visibleMessages = normalizedHistory.filter((item) =>
            item.role !== 'session_model_selector'
            && item.role !== 'session_reasoning_selector'
            && item.role !== 'context_usage'
            && item.role !== 'available_commands'
            && item.role !== 'raw_update'
            && item.role !== 'queue_update',
        );
        const mergedVisibleMessages = mergeConsecutiveErrors(visibleMessages);

        const savedCounts = loadReadMessageCounts();
        const storedReadCount = savedCounts[data.agent_id];

        updateSession(data.agent_id, (existing) => existing ? {
            ...existing,
            messages: mergedVisibleMessages,
            lastReadMessageCount: existing.lastReadMessageCount ?? storedReadCount,
            modelSelector: modelSelector ? {
                current_value: modelSelector.current_value,
                options: modelSelector.options,
            } : existing.modelSelector,
            reasoningSelector: reasoningSelector ? {
                current_value: reasoningSelector.current_value,
                options: reasoningSelector.options,
            } : existing.reasoningSelector,
            contextUsage: contextUsage ? {
                used: contextUsage.used,
                size: contextUsage.size,
            } : existing.contextUsage,
            availableCommands: availableCommandsMsg ? availableCommandsMsg.commands : existing.availableCommands,
        } : {
            agentId: data.agent_id,
            agentName: '',
            messages: mergedVisibleMessages,
            lastReadMessageCount: storedReadCount,
            isActive: true,
            modelSelector: modelSelector ? {
                current_value: modelSelector.current_value,
                options: modelSelector.options,
            } : undefined,
            reasoningSelector: reasoningSelector ? {
                current_value: reasoningSelector.current_value,
                options: reasoningSelector.options,
            } : undefined,
            contextUsage: contextUsage ? {
                used: contextUsage.used,
                size: contextUsage.size,
            } : undefined,
            availableCommands: availableCommandsMsg?.commands,
        });
        applyPendingRoleDefaults(
            data.agent_id,
            modelSelector ? { current_value: modelSelector.current_value, options: modelSelector.options } : undefined,
            reasoningSelector ? { current_value: reasoningSelector.current_value, options: reasoningSelector.options } : undefined,
        );
    }, [flushPendingAcpMessages, updateSession, applyPendingRoleDefaults]);

    const handleAcpQueue = useCallback((data: { agent_id: string; queue: AcpQueuedMessage[] }) => {
        updateSession(data.agent_id, (existing) => {
            if (!existing) {
                return {
                    agentId: data.agent_id,
                    agentName: '',
                    messages: [],
                    isActive: true,
                    queue: data.queue,
                };
            }
            return {
                ...existing,
                queue: mergeServerAndOptimisticQueue(existing.queue, data.queue),
            };
        });
    }, [updateSession]);

    const setSessionModel = useCallback((agentId: string, option: AcpSelectOption) => {
        if (!wsRef.current || !isConnected) return;

        const pending = pendingRoleDefaultsRef.current.get(agentId);
        if (pending) {
            pending.appliedModel = true;
            if (pending.appliedReasoning || !pending.reasoning) {
                pendingRoleDefaultsRef.current.delete(agentId);
            }
        }

        wsRef.current.emit('acp:set_model', {
            agent_id: agentId,
            option,
        }, (response: any) => {
            if (response.success) return;
            alert('Failed to set model: ' + response.error);
        });
    }, [wsRef, isConnected]);

    const setSessionReasoning = useCallback((agentId: string, option: AcpSelectOption) => {
        if (!wsRef.current || !isConnected) return;

        const pending = pendingRoleDefaultsRef.current.get(agentId);
        if (pending) {
            pending.appliedReasoning = true;
            if (pending.appliedModel || !pending.model) {
                pendingRoleDefaultsRef.current.delete(agentId);
            }
        }

        wsRef.current.emit('acp:set_reasoning', {
            agent_id: agentId,
            option,
        }, (response: any) => {
            if (response.success) return;
            alert('Failed to set thinking: ' + response.error);
        });
    }, [wsRef, isConnected]);

    const reconnectToAcpAgents = useCallback(() => {
        if (!wsRef.current || !isConnected) return;
        cancellingAgentIdsRef.current.clear();

        wsRef.current.emit('acp:reconnect', {}, (response: any) => {
            if (!response.success) return;

            const activeAgents = response.agents || [];
            setAcpSessions((prev) => {
                const newSessions = new Map(prev);

                activeAgents.forEach((agent: any) => {
                    closedAgentIdsRef.current.delete(agent.id);
                    const existing = newSessions.get(agent.id);
                    const roleId = agent.role_id ?? existing?.roleId;
                    const roleName = agent.role_name ?? existing?.roleName;
                    const roleAvatar = roleId ? agentRolesStore.getById(roleId)?.avatar : undefined;
                    if (existing) {
                        newSessions.set(agent.id, {
                            ...existing,
                            sessionId: agent.session_id ?? existing.sessionId,
                            projectId: agent.project_id ?? existing.projectId,
                            roleId,
                            roleName,
                            avatar: existing.avatar ?? roleAvatar,
                            isActive: true,
                            isProcessing: Boolean(agent.is_processing),
                            queue: agent.queue ?? existing.queue,
                        });
                    } else {
                        newSessions.set(agent.id, {
                            agentId: agent.id,
                            agentName: agent.name,
                            roleId,
                            roleName,
                            avatar: roleAvatar,
                            sessionId: agent.session_id,
                            projectId: agent.project_id,
                            messages: [],
                            isActive: true,
                            isProcessing: Boolean(agent.is_processing),
                            queue: agent.queue,
                        });
                    }

                    const baseAgentId = agent.id.split('-')[0];
                    const match = agent.id.match(/-(\d+)$/);
                    if (match) {
                        const counter = parseInt(match[1], 10);
                        const currentCounter = agentCounterRef.current.get(baseAgentId) || 0;
                        agentCounterRef.current.set(baseAgentId, Math.max(currentCounter, counter));
                    } else {
                        const currentCounter = agentCounterRef.current.get(baseAgentId) || 0;
                        if (currentCounter === 0) {
                            agentCounterRef.current.set(baseAgentId, 1);
                        }
                    }
                });

                newSessions.forEach((session, agentId) => {
                    if (!activeAgents.find((a: any) => a.id === agentId)) {
                        newSessions.set(agentId, { ...session, isActive: false, isProcessing: false });
                    }
                });

                return newSessions;
            });

            if (!selectedAgentId && activeAgents.length > 0) {
                setSelectedAgentId(activeAgents[0].id);
            }
        });
    }, [wsRef, isConnected, selectedAgentId]);

    const startAgent = useCallback((
        agent: AcpAgent | undefined,
        options?: { resumeSessionId?: string; projectId?: string; role?: AgentRole | null },
    ) => {
        if (!agent || !wsRef.current || !isConnected) return null;
        const targetProjectId = options?.projectId ?? projectId ?? undefined;
        const role = options?.role ?? null;
        const systemPrompt = options?.resumeSessionId
            ? null
            : composeSystemPrompt(globalInstructionsStore.get(), role);

        const { id, name, command, args, env, profile } = agent;
        const aid = generateAgentId(id);
        closedAgentIdsRef.current.delete(aid);

        if (!options?.resumeSessionId && (role?.defaultModel || role?.defaultReasoning)) {
            pendingRoleDefaultsRef.current.set(aid, {
                model: role.defaultModel,
                reasoning: role.defaultReasoning,
                appliedModel: !role.defaultModel,
                appliedReasoning: !role.defaultReasoning,
            });
        } else {
            pendingRoleDefaultsRef.current.delete(aid);
        }

        const effectiveAvatar = role?.avatar ?? agent.avatar;

        // Optimistically create session with isStarting: true
        setAcpSessions((prev) => {
            const newSessions = new Map(prev);
            const existing = newSessions.get(aid);
            newSessions.set(aid, {
                ...existing,
                agentId: aid,
                agentName: name,
                agentConfigId: id,
                projectId: targetProjectId,
                profile,
                avatar: effectiveAvatar,
                roleId: role?.id,
                roleName: role?.name,
                messages: existing?.messages ?? [],
                isActive: false,
                isStarting: true,
                isProcessing: false,
            });
            return newSessions;
        });
        setSelectedAgentId(aid);
        onAgentStarted?.();

        wsRef.current.emit('acp:start', {
            agent_id: aid,
            agent_name: name,
            command,
            args,
            env: env ?? {},
            resume_session_id: options?.resumeSessionId ?? null,
            project_id: targetProjectId ?? null,
            role_id: role?.id ?? null,
            role_name: role?.name ?? null,
            system_prompt: systemPrompt,
        }, (response: any) => {
            if (response.success) {
                setAcpSessions((prev) => {
                    const newSessions = new Map(prev);
                    const existing = newSessions.get(aid);
                    newSessions.set(aid, {
                        ...existing,
                        agentId: aid,
                        agentName: name,
                        agentConfigId: id,
                        projectId: response.project_id ?? targetProjectId,
                        profile,
                        avatar: existing?.avatar ?? effectiveAvatar,
                        roleId: existing?.roleId ?? role?.id,
                        roleName: existing?.roleName ?? role?.name,
                        sessionId: response.session_id,
                        messages: existing?.messages ?? [],
                        isActive: true,
                        isStarting: false,
                        startError: undefined,
                        isProcessing: existing?.isProcessing ?? false,
                        authRequired: response.auth_required ? {
                            methods: response.auth_methods ?? [],
                        } : undefined,
                    });
                    return newSessions;
                });
                setSelectedAgentId(aid);
                onAgentStarted?.();
            } else {
                pendingRoleDefaultsRef.current.delete(aid);
                const errorMessage = response.error || `Failed to start agent ${aid}`;
                setAcpSessions((prev) => {
                    const newSessions = new Map(prev);
                    const existing = newSessions.get(aid);
                    if (existing) {
                        newSessions.set(aid, {
                            ...existing,
                            isStarting: false,
                            startError: errorMessage,
                        });
                    }
                    return newSessions;
                });
            }
        });
        return aid;
    }, [wsRef, isConnected, generateAgentId, onAgentStarted, projectId]);

    const authenticateAgent = useCallback((agentId: string, methodId: string) => {
        if (!wsRef.current || !isConnected) return;

        setAcpSessions((prev) => {
            const newSessions = new Map(prev);
            const existing = newSessions.get(agentId);
            if (!existing) return prev;
            newSessions.set(agentId, {
                ...existing,
                isAuthenticating: true,
                pendingAuthMethod: methodId,
            });
            return newSessions;
        });

        wsRef.current.emit('acp:authenticate', {
            agent_id: agentId,
            method_id: methodId,
        }, (response: any) => {
            setAcpSessions((prev) => {
                const newSessions = new Map(prev);
                const existing = newSessions.get(agentId);
                if (!existing) return prev;

                if (response.success) {
                    newSessions.set(agentId, {
                        ...existing,
                        sessionId: response.session_id,
                        authRequired: undefined,
                        isAuthenticating: false,
                        pendingAuthMethod: undefined,
                    });
                } else {
                    newSessions.set(agentId, {
                        ...existing,
                        isAuthenticating: false,
                        pendingAuthMethod: undefined,
                    });
                    const errorMessage = response.error || 'Authentication failed';
                    alert(errorMessage);
                }
                return newSessions;
            });
        });
    }, [wsRef, isConnected]);

    const fetchAvailableSessions = useCallback((agent: AcpAgent | undefined, targetProjectId?: string): Promise<AcpSessionSummary[]> => {
        return new Promise((resolve, reject) => {
            if (!agent || !wsRef.current || !isConnected) {
                resolve([]);
                return;
            }

            wsRef.current.emit('acp:sessions_list', {
                command: agent.command,
                args: agent.args,
                project_id: targetProjectId ?? projectId,
            }, (response: any) => {
                if (!response.success) {
                    reject(new Error(response.error || 'Failed to load ACP sessions'));
                    return;
                }

                const sessions = (response.sessions || []).map((session: any) => ({
                    sessionId: session.session_id,
                    cwd: session.cwd,
                    projectId: targetProjectId ?? projectId ?? undefined,
                    title: session.title ?? undefined,
                    updatedAt: session.updated_at ?? undefined,
                })) as AcpSessionSummary[];

                resolve(sessions);
            });
        });
    }, [wsRef, isConnected, projectId]);

    const resumeSession = useCallback((agent: AcpAgent | undefined, sessionId: string, targetProjectId?: string): string | null => {
        return startAgent(agent, { resumeSessionId: sessionId, projectId: targetProjectId ?? projectId ?? undefined });
    }, [startAgent, projectId]);

    const sendPrompt = useCallback((agentId: string, prompt: string, attachments: AcpPromptAttachment[] = []) => {
        if (!wsRef.current || !isConnected) return;

        const currentSession = acpSessionsRef.current.get(agentId);
        const isProcessing = currentSession?.isProcessing;
        const hasQueue = (currentSession?.queue?.length ?? 0) > 0;

        if (isProcessing || hasQueue) {
            const tempQueuedItem: AcpQueuedMessage = {
                id: `queued-optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                prompt,
                attachments: attachments.length > 0 ? attachments : undefined,
                created_at: Date.now(),
            };

            updateSession(agentId, (existing) => {
                if (!existing) return existing;
                return {
                    ...existing,
                    queue: [...(existing.queue ?? []), tempQueuedItem],
                };
            });

            wsRef.current.emit('acp:prompt', { agent_id: agentId, prompt, attachments }, (response: any) => {
                if (response.success) {
                    if (response.id) {
                        updateSession(agentId, (existing) => {
                            if (!existing) return existing;
                            return {
                                ...existing,
                                queue: existing.queue?.map((q) => q.id === tempQueuedItem.id ? { ...q, id: response.id } : q),
                            };
                        });
                    }
                    return;
                }

                alert('Failed to queue prompt: ' + response.error);
                updateSession(agentId, (existing) => {
                    if (!existing) return existing;
                    return {
                        ...existing,
                        queue: existing.queue?.filter((q) => q.id !== tempQueuedItem.id),
                    };
                });
            });
            return;
        }

        const clientId = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const optimisticMessage: AcpUserMessage = {
            role: 'user',
            content: prompt,
            attachments: attachments.length > 0 ? attachments : undefined,
            client_id: clientId,
        };

        updateSession(agentId, (existing) => {
            if (!existing) return existing;
            return {
                ...existing,
                messages: [...existing.messages, optimisticMessage],
                isProcessing: true,
            };
        });

        wsRef.current.emit('acp:prompt', { agent_id: agentId, prompt, attachments }, (response: any) => {
            if (response.success) return;

            alert('Failed to send prompt: ' + response.error);
            updateSession(agentId, (existing) => {
                if (!existing) return existing;
                return {
                    ...existing,
                    messages: existing.messages.filter((message) => ('client_id' in message ? message.client_id !== clientId : true)),
                    isProcessing: false,
                };
            });
        });
    }, [wsRef, isConnected, updateSession]);

    const updateQueuedPrompt = useCallback((agentId: string, itemId: string, prompt: string) => {
        if (!wsRef.current || !isConnected) return;

        updateSession(agentId, (existing) => {
            if (!existing) return existing;
            return {
                ...existing,
                queue: (existing.queue ?? []).map((item) =>
                    item.id === itemId ? { ...item, prompt } : item
                ),
            };
        });

        wsRef.current.emit('acp:queue:update', {
            agent_id: agentId,
            item_id: itemId,
            prompt,
        }, (response: any) => {
            if (!response.success) {
                console.error('Failed to update queued prompt:', response.error);
            }
        });
    }, [wsRef, isConnected, updateSession]);

    const removeQueuedPrompt = useCallback((agentId: string, itemId: string) => {
        if (!wsRef.current || !isConnected) return;

        updateSession(agentId, (existing) => {
            if (!existing) return existing;
            return {
                ...existing,
                queue: (existing.queue ?? []).filter((item) => item.id !== itemId),
            };
        });

        wsRef.current.emit('acp:queue:remove', {
            agent_id: agentId,
            item_id: itemId,
        }, (response: any) => {
            if (!response.success) {
                console.error('Failed to remove queued prompt:', response.error);
            }
        });
    }, [wsRef, isConnected, updateSession]);

    const moveQueuedPrompt = useCallback((agentId: string, itemId: string, direction: 'up' | 'down') => {
        if (!wsRef.current || !isConnected) return;

        updateSession(agentId, (existing) => {
            if (!existing || !existing.queue) return existing;
            const index = existing.queue.findIndex((item) => item.id === itemId);
            if (index === -1) return existing;
            const targetIndex = direction === 'up' ? index - 1 : index + 1;
            if (targetIndex < 0 || targetIndex >= existing.queue.length) return existing;

            const newQueue = [...existing.queue];
            const temp = newQueue[index];
            newQueue[index] = newQueue[targetIndex];
            newQueue[targetIndex] = temp;

            return {
                ...existing,
                queue: newQueue,
            };
        });

        wsRef.current.emit('acp:queue:move', {
            agent_id: agentId,
            item_id: itemId,
            direction,
        }, (response: any) => {
            if (!response.success) {
                console.error('Failed to move queued prompt:', response.error);
            }
        });
    }, [wsRef, isConnected, updateSession]);

    const undoPrompt = useCallback((agentId: string, checkpointId?: string, prompt?: string) => {
        if (!wsRef.current || !isConnected) return;

        wsRef.current.emit('acp:undo', { agent_id: agentId, checkpoint_id: checkpointId, prompt }, (response: any) => {
            if (!response.success) {
                alert('Failed to undo prompt: ' + response.error);
            }
        });
    }, [wsRef, isConnected]);

    const cancelPrompt = useCallback((agentId: string) => {
        if (!wsRef.current || !isConnected) return;
        if (cancellingAgentIdsRef.current.has(agentId)) return;

        cancellingAgentIdsRef.current.add(agentId);
        wsRef.current.emit('acp:cancel', { agent_id: agentId }, (response: any) => {
            cancellingAgentIdsRef.current.delete(agentId);
            flushPendingAcpMessages();

            if (!response?.success) {
                console.error('Failed to cancel prompt:', response?.error);
                reconnectToAcpAgents();
                return;
            }

            setAcpSessions((prev) => {
                const newSessions = new Map(prev);
                const existing = newSessions.get(agentId);
                if (!existing) return newSessions;
                const updatedMessages = markUnfinishedToolCallsCanceled(existing.messages);
                newSessions.set(agentId, { ...existing, messages: updatedMessages, isProcessing: false });
                return newSessions;
            });
        });
    }, [wsRef, isConnected, flushPendingAcpMessages, reconnectToAcpAgents]);

    const sendQueuedPromptNow = useCallback((agentId: string, itemId: string) => {
        if (!wsRef.current || !isConnected) return;

        wsRef.current.emit('acp:queue:send_now', {
            agent_id: agentId,
            item_id: itemId,
        }, (response: any) => {
            if (!response.success) {
                console.error('Failed to send queued prompt now: item not found');
            }
        });
    }, [wsRef, isConnected]);

    const stopAgent = useCallback((agentId: string) => {
        if (!wsRef.current || !isConnected) return;
        cancellingAgentIdsRef.current.delete(agentId);
        pendingRoleDefaultsRef.current.delete(agentId);

        wsRef.current.emit('acp:stop', { agent_id: agentId }, (response: any) => {
            if (!response?.success) {
                console.error('Failed to stop agent:', response?.error);
                reconnectToAcpAgents();
                return;
            }

            setAcpSessions((prev) => {
                const newSessions = new Map(prev);
                const existing = newSessions.get(agentId);
                if (!existing) return newSessions;
                newSessions.set(agentId, { ...existing, isActive: false, isProcessing: false });
                return newSessions;
            });
        });
    }, [wsRef, isConnected, reconnectToAcpAgents]);

    const closeAgent = useCallback((agentId: string) => {
        closedAgentIdsRef.current.add(agentId);
        const wasSelected = selectedAgentId === agentId;
        const session = acpSessionsRef.current.get(agentId);

        if (session && session.isActive && wsRef.current && isConnected) {
            wsRef.current.emit('acp:stop', { agent_id: agentId }, (_response: any) => {
                removeAgentFromSessions(agentId, wasSelected);
            });
            return;
        }

        removeAgentFromSessions(agentId, wasSelected);
    }, [selectedAgentId, wsRef, isConnected, removeAgentFromSessions]);

    useEffect(() => {
        if (selectedAgentId && !acpSessions.has(selectedAgentId)) {
            setSelectedAgentId(null);
        }
    }, [acpSessions, selectedAgentId]);

    useEffect(() => {
        return () => {
            if (flushTimerRef.current) {
                clearTimeout(flushTimerRef.current);
                flushTimerRef.current = null;
            }
            pendingEventsRef.current = [];
        };
    }, []);

    const getToolOutput = useCallback(async (toolId: string, sessionId?: string): Promise<string | null> => {
        const cached = toolOutputCache.get(toolId);
        if (cached !== undefined) {
            console.log('[useAgents] Tool output served from cache:', toolId);
            return cached;
        }
        const socket = wsRef.current;
        if (!socket || !isConnected) return null;

        console.log('[useAgents] Fetching tool output via socket:', { toolId, sessionId });
        return new Promise((resolve) => {
            socket.emit('acp:get_tool_output', { tool_id: toolId, session_id: sessionId }, (res: { success: boolean; output?: string; error?: string }) => {
                if (res?.success && typeof res.output === 'string') {
                    console.log('[useAgents] Received tool output for', toolId, 'bytes:', res.output.length);
                    toolOutputCache.set(toolId, res.output);
                    resolve(res.output);
                } else {
                    console.warn('[useAgents] Failed to get tool output for', toolId, res?.error);
                    resolve(null);
                }
            });
        });
    }, [wsRef, isConnected]);


    const resetAgents = useCallback(() => {
        if (wsRef.current && isConnected) {
            wsRef.current.emit('acp:stop_all');
        }
        setAcpSessions(new Map());
        acpSessionsRef.current = new Map();
        setSelectedAgentId(null);
        agentCounterRef.current.clear();
        closedAgentIdsRef.current.clear();
        cancellingAgentIdsRef.current.clear();
        pendingRoleDefaultsRef.current.clear();
        pendingEventsRef.current = [];
        toolOutputCache.clear();
        if (flushTimerRef.current) {
            clearTimeout(flushTimerRef.current);
            flushTimerRef.current = null;
        }
    }, [wsRef, isConnected]);

    return {
        acpSessions,
        selectedAgentId,
        setSelectedAgentId,
        isAgentSettingsOpen,
        setIsAgentSettingsOpen,
        isRegistryOpen,
        setIsRegistryOpen,
        agentsVersion,
        setAgentsVersion,
        handleAcpMessage,
        handleAcpHistory,
        handleAcpQueue,
        reconnectToAcpAgents,
        resetAgents,
        startAgent,
        authenticateAgent,
        fetchAvailableSessions,
        resumeSession,
        sendPrompt,
        updateQueuedPrompt,
        removeQueuedPrompt,
        moveQueuedPrompt,
        sendQueuedPromptNow,
        undoPrompt,
        setSessionModel,
        setSessionReasoning,
        cancelPrompt,
        stopAgent,
        closeAgent,
        removeProjectSessions,
        getToolOutput,
        markSessionAsRead,
    };
};
