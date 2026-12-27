import { useSyncExternalStore } from 'react';
import type {
  AcpSelectOption,
  AgentPromptMode,
  AgentRole,
  AgentSystemPromptConfig,
} from '../../types';

export const ACP_AGENT_ROLES_STORAGE_KEY = 'acpAgentRoles';
export const ACP_GLOBAL_INSTRUCTIONS_STORAGE_KEY = 'acpGlobalInstructions';
export const ACP_SELECTED_ROLE_STORAGE_KEY = 'acpSelectedRoleId';

export const DEFAULT_BUILT_IN_AGENT_ROLES: AgentRole[] = [
  {
    id: 'spec-drafter',
    name: 'Spec Drafter',
    description: 'Reads relevant modules and drafts docs/specs/NNN-slug.md without editing code',
    instructions: [
      'Act as a pragmatic senior engineer drafting a concise 1-page specification in docs/specs/NNN-slug.md following docs/specs/_template.md.',
      'Inspect the existing codebase first to verify assumptions, interfaces, and constraints before proposing changes.',
      'Do not edit production source code while drafting the spec. Focus on Problem & Goal, Non-Goals, concrete Design & Contracts, Performance/Footprint, Acceptance Criteria, and Verification Plan.',
      'Surface trade-offs, dependencies, and open questions clearly so maintainers can approve before implementation begins.',
    ].join('\n'),
    promptMode: 'append',
    isBuiltIn: true,
  },
  {
    id: 'implementer',
    name: 'Implementer',
    description: 'Executes strictly against an approved spec or Issue and runs verification checks',
    instructions: [
      'Act as a focused implementation engineer executing strictly against the approved spec or GitHub Issue.',
      'Avoid unrequested scope creep or unrelated refactors. Keep hot paths lightweight and follow existing repository patterns.',
      'Write unit or integration tests covering the new behavior and run the relevant verification commands (tests, builds, formatting checks) before reporting completion.',
    ].join('\n'),
    promptMode: 'append',
    isBuiltIn: true,
  },
  {
    id: 'pre-pr-reviewer',
    name: 'Pre-PR Reviewer',
    description: 'Clean-context diff review against spec/Issue, edge cases, perf, and public English',
    instructions: [
      'Act as an independent Pre-PR reviewer inspecting git diff main...HEAD with fresh eyes.',
      'Verify: (1) alignment with the approved spec or Issue (no unrequested scope creep), (2) correctness, edge cases, concurrency/async races, and error handling, (3) performance and footprint, (4) test coverage and verification results, and (5) clarity of public English in docs, comments, and PR text.',
      'Cite exact file paths and line numbers, classify blocking vs non-blocking findings, and do not modify files unless explicitly asked.',
    ].join('\n'),
    promptMode: 'append',
    isBuiltIn: true,
  },
];

const BUILT_IN_ROLE_IDS = new Set(DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => role.id));

export const isBuiltInRoleId = (id: string): boolean => BUILT_IN_ROLE_IDS.has(id);

export const sanitizeRoleSlug = (input: string): string => {
  let slug = '';
  let prevDash = false;
  for (const ch of input.trim()) {
    if (/[a-zA-Z0-9]/.test(ch)) {
      slug += ch.toLowerCase();
      prevDash = false;
    } else if (!prevDash && slug.length > 0) {
      slug += '-';
      prevDash = true;
    }
    if (slug.length >= 32) {
      break;
    }
  }
  slug = slug.replace(/-+$/, '');
  return slug || 'role';
};

export const uniqueRoleId = (name: string, existingIds: readonly string[]): string => {
  const existing = new Set(existingIds);
  const base = sanitizeRoleSlug(name);
  if (!existing.has(base)) {
    return base;
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!existing.has(candidate)) {
      return candidate;
    }
  }
};

const normalizePromptMode = (mode: unknown): AgentPromptMode => {
  return mode === 'override' ? 'override' : 'append';
};

const normalizeOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const MAX_AVATAR_URL_LENGTH = 512 * 1024;
const RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Validates a role avatar URL or data URI.
 * Allows only `https:`, `http:`, and raster base64 `data:image/*` URIs
 * (rejecting `javascript:`, `file:`, `data:image/svg+xml`, relative paths, and oversized payloads).
 */
export const sanitizeAvatarUrl = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_AVATAR_URL_LENGTH) return undefined;

  if (trimmed.toLowerCase().startsWith('data:')) {
    return RASTER_DATA_URI_RE.test(trimmed) ? trimmed : undefined;
  }

  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname) {
      return trimmed;
    }
  } catch {
    return undefined;
  }

  return undefined;
};

export const normalizeAgentRoles = (raw: unknown): AgentRole[] => {
  if (!Array.isArray(raw)) {
    return DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => ({ ...role }));
  }

  const usedIds: string[] = [];
  const result: AgentRole[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) continue;

    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    const candidateBase = rawId ? sanitizeRoleSlug(rawId) : sanitizeRoleSlug(name);
    const id = usedIds.includes(candidateBase)
      ? uniqueRoleId(candidateBase, usedIds)
      : candidateBase;
    usedIds.push(id);

    const instructions = typeof item.instructions === 'string'
      ? item.instructions.trim()
      : typeof item.system_prompt === 'string'
        ? item.system_prompt.trim()
        : '';

    const isBuiltIn = typeof item.isBuiltIn === 'boolean'
      ? item.isBuiltIn
      : BUILT_IN_ROLE_IDS.has(id);

    result.push({
      id,
      name,
      description: normalizeOptionalString(item.description),
      instructions,
      promptMode: normalizePromptMode(item.promptMode ?? item.mode),
      defaultAgentId: normalizeOptionalString(item.defaultAgentId),
      defaultModel: normalizeOptionalString(item.defaultModel),
      defaultReasoning: normalizeOptionalString(item.defaultReasoning),
      avatar: sanitizeAvatarUrl(item.avatar),
      isBuiltIn: isBuiltIn || undefined,
    });
  }

  return result;
};

export const composeSystemPrompt = (
  globalPrompt: AgentSystemPromptConfig | null | undefined,
  role: Pick<AgentRole, 'instructions' | 'promptMode'> | null | undefined,
): AgentSystemPromptConfig | null => {
  const globalText = globalPrompt?.text.trim() ?? '';
  const globalClean: AgentSystemPromptConfig | null = globalText
    ? { text: globalText, mode: normalizePromptMode(globalPrompt?.mode) }
    : null;

  const roleText = role?.instructions.trim() ?? '';
  const roleMode = normalizePromptMode(role?.promptMode);

  if (!globalClean && !roleText) {
    return null;
  }
  if (!roleText) {
    return globalClean;
  }
  if (roleMode === 'override') {
    return { text: roleText, mode: 'override' };
  }
  if (!globalClean) {
    return { text: roleText, mode: 'append' };
  }
  return {
    text: `${globalClean.text}\n\n${roleText}`,
    mode: globalClean.mode,
  };
};

const ANYCODE_SYSTEM_INSTRUCTIONS_TAG_RE =
  /^\s*<system-instructions\b[^>]*\bdata-source="anycode"[^>]*>[\s\S]*?<\/system-instructions>\s*/i;

/**
 * Strips leading Anycode-injected `<system-instructions data-source="anycode">...</system-instructions>`
 * blocks so replayed/echoed user messages stay clean without ever stripping genuine user prompts.
 */
export const stripInjectedSystemInstructions = (text: string): string => {
  if (!text.trimStart().startsWith('<system-instructions')) {
    return text;
  }
  let rest = text;
  let strippedAny = false;
  while (ANYCODE_SYSTEM_INSTRUCTIONS_TAG_RE.test(rest)) {
    rest = rest.replace(ANYCODE_SYSTEM_INSTRUCTIONS_TAG_RE, '');
    strippedAny = true;
  }
  return strippedAny ? rest : text;
};

/**
 * Resolves a role's preferred model or reasoning string against live ACP selector options.
 */
export const findMatchingSelectOption = (
  options: AcpSelectOption[] | undefined,
  preferred: string | undefined,
): AcpSelectOption | undefined => {
  if (!options || options.length === 0 || !preferred) return undefined;
  const target = preferred.trim();
  if (!target) return undefined;
  const targetLower = target.toLowerCase();

  return (
    options.find((opt) => opt.value === target)
    ?? options.find((opt) => opt.value.toLowerCase() === targetLower)
    ?? options.find((opt) => opt.name === target)
    ?? options.find((opt) => opt.name.toLowerCase() === targetLower)
  );
};

const loadInitialRoles = (): AgentRole[] => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => ({ ...role }));
  }
  try {
    const raw = window.localStorage.getItem(ACP_AGENT_ROLES_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => ({ ...role }));
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => ({ ...role }));
    }
    return normalizeAgentRoles(parsed);
  } catch (err) {
    console.error('Failed to load agent roles from localStorage', err);
    return DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => ({ ...role }));
  }
};

const loadInitialGlobalInstructions = (): AgentSystemPromptConfig => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { text: '', mode: 'append' };
  }
  try {
    const raw = window.localStorage.getItem(ACP_GLOBAL_INSTRUCTIONS_STORAGE_KEY);
    if (!raw) return { text: '', mode: 'append' };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        text: typeof parsed.text === 'string' ? parsed.text : '',
        mode: normalizePromptMode(parsed.mode),
      };
    }
  } catch (err) {
    console.error('Failed to load global agent instructions from localStorage', err);
  }
  return { text: '', mode: 'append' };
};

export const loadSelectedRoleId = (): string | null => {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(ACP_SELECTED_ROLE_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
};

export const saveSelectedRoleId = (roleId: string | null): void => {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (roleId) {
      window.localStorage.setItem(ACP_SELECTED_ROLE_STORAGE_KEY, roleId);
    } else {
      window.localStorage.removeItem(ACP_SELECTED_ROLE_STORAGE_KEY);
    }
  } catch (err) {
    console.error('Failed to save selected role ID', err);
  }
};

let currentRoles: AgentRole[] = loadInitialRoles();
const roleListeners = new Set<() => void>();

const notifyRoles = () => {
  roleListeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.error('Error in agentRolesStore listener', err);
    }
  });
};

const persistRoles = (roles: AgentRole[]) => {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(ACP_AGENT_ROLES_STORAGE_KEY, JSON.stringify(roles));
    } catch (err) {
      console.error('Failed to persist agent roles to localStorage', err);
    }
  }
  const selectedId = loadSelectedRoleId();
  if (selectedId && !roles.some((role) => role.id === selectedId)) {
    saveSelectedRoleId(null);
  }
};

export interface AgentRoleInput {
  id?: string;
  name: string;
  description?: string;
  instructions: string;
  promptMode?: AgentPromptMode;
  defaultAgentId?: string;
  defaultModel?: string;
  defaultReasoning?: string;
  avatar?: string;
  isBuiltIn?: boolean;
}

export const agentRolesStore = {
  get: (): AgentRole[] => currentRoles,

  getById: (id: string | null | undefined): AgentRole | undefined => {
    if (!id) return undefined;
    return currentRoles.find((role) => role.id === id);
  },

  set: (roles: AgentRole[]): void => {
    currentRoles = normalizeAgentRoles(roles);
    persistRoles(currentRoles);
    notifyRoles();
  },

  add: (input: AgentRoleInput): AgentRole => {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error('Role name cannot be empty');
    }

    const existingIds = currentRoles.map((role) => role.id);
    const id = input.id && input.id.trim()
      ? uniqueRoleId(input.id.trim(), existingIds)
      : uniqueRoleId(trimmedName, existingIds);

    const created: AgentRole = {
      id,
      name: trimmedName,
      description: normalizeOptionalString(input.description),
      instructions: input.instructions.trim(),
      promptMode: normalizePromptMode(input.promptMode),
      defaultAgentId: normalizeOptionalString(input.defaultAgentId),
      defaultModel: normalizeOptionalString(input.defaultModel),
      defaultReasoning: normalizeOptionalString(input.defaultReasoning),
      avatar: sanitizeAvatarUrl(input.avatar),
      isBuiltIn: input.isBuiltIn ? true : undefined,
    };

    currentRoles = [...currentRoles, created];
    persistRoles(currentRoles);
    notifyRoles();
    return created;
  },

  update: (id: string, patch: Partial<Omit<AgentRole, 'id'>>): void => {
    let hasChanges = false;
    currentRoles = currentRoles.map((role) => {
      if (role.id !== id) return role;
      const nextName = patch.name !== undefined ? patch.name.trim() : role.name;
      if (!nextName) return role;

      hasChanges = true;
      return {
        ...role,
        name: nextName,
        description: patch.description !== undefined
          ? normalizeOptionalString(patch.description)
          : role.description,
        instructions: patch.instructions !== undefined
          ? patch.instructions.trim()
          : role.instructions,
        promptMode: patch.promptMode !== undefined
          ? normalizePromptMode(patch.promptMode)
          : role.promptMode,
        defaultAgentId: patch.defaultAgentId !== undefined
          ? normalizeOptionalString(patch.defaultAgentId)
          : role.defaultAgentId,
        defaultModel: patch.defaultModel !== undefined
          ? normalizeOptionalString(patch.defaultModel)
          : role.defaultModel,
        defaultReasoning: patch.defaultReasoning !== undefined
          ? normalizeOptionalString(patch.defaultReasoning)
          : role.defaultReasoning,
        avatar: patch.avatar !== undefined
          ? sanitizeAvatarUrl(patch.avatar)
          : role.avatar,
        isBuiltIn: patch.isBuiltIn !== undefined ? (patch.isBuiltIn || undefined) : role.isBuiltIn,
      };
    });

    if (hasChanges) {
      persistRoles(currentRoles);
      notifyRoles();
    }
  },

  duplicate: (id: string): AgentRole | null => {
    const idx = currentRoles.findIndex((role) => role.id === id);
    if (idx === -1) return null;
    const source = currentRoles[idx];
    const copyName = `${source.name} (Copy)`;
    const newId = uniqueRoleId(copyName, currentRoles.map((role) => role.id));
    const duplicated: AgentRole = {
      ...source,
      id: newId,
      name: copyName,
      isBuiltIn: undefined,
    };

    const next = [...currentRoles];
    next.splice(idx + 1, 0, duplicated);
    currentRoles = next;
    persistRoles(currentRoles);
    notifyRoles();
    return duplicated;
  },

  remove: (id: string): void => {
    const next = currentRoles.filter((role) => role.id !== id);
    if (next.length !== currentRoles.length) {
      currentRoles = next;
      persistRoles(currentRoles);
      notifyRoles();
    }
  },

  reorder: (startIndex: number, endIndex: number): void => {
    if (
      startIndex < 0
      || startIndex >= currentRoles.length
      || endIndex < 0
      || endIndex >= currentRoles.length
      || startIndex === endIndex
    ) {
      return;
    }
    const next = [...currentRoles];
    const [moved] = next.splice(startIndex, 1);
    next.splice(endIndex, 0, moved);
    currentRoles = next;
    persistRoles(currentRoles);
    notifyRoles();
  },

  resetBuiltInRole: (id: string): boolean => {
    const builtIn = DEFAULT_BUILT_IN_AGENT_ROLES.find((role) => role.id === id);
    if (!builtIn) return false;

    const existingIdx = currentRoles.findIndex((role) => role.id === id);
    if (existingIdx !== -1) {
      const next = [...currentRoles];
      next[existingIdx] = { ...builtIn };
      currentRoles = next;
    } else {
      currentRoles = [...currentRoles, { ...builtIn }];
    }
    persistRoles(currentRoles);
    notifyRoles();
    return true;
  },

  resetBuiltInsToDefaults: (): void => {
    const customRoles = currentRoles.filter((role) => !BUILT_IN_ROLE_IDS.has(role.id));
    currentRoles = [
      ...DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => ({ ...role })),
      ...customRoles,
    ];
    persistRoles(currentRoles);
    notifyRoles();
  },

  resetToDefaults: (): void => {
    currentRoles = DEFAULT_BUILT_IN_AGENT_ROLES.map((role) => ({ ...role }));
    persistRoles(currentRoles);
    notifyRoles();
  },

  reloadFromStorage: (): void => {
    currentRoles = loadInitialRoles();
    notifyRoles();
  },

  subscribe: (listener: () => void): (() => void) => {
    roleListeners.add(listener);
    return () => {
      roleListeners.delete(listener);
    };
  },
};

export const useAgentRoles = (): AgentRole[] => {
  return useSyncExternalStore(
    agentRolesStore.subscribe,
    agentRolesStore.get,
    agentRolesStore.get,
  );
};

let currentGlobalInstructions: AgentSystemPromptConfig = loadInitialGlobalInstructions();
const globalInstructionsListeners = new Set<() => void>();

const notifyGlobalInstructions = () => {
  globalInstructionsListeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.error('Error in globalInstructionsStore listener', err);
    }
  });
};

const persistGlobalInstructions = (config: AgentSystemPromptConfig) => {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(ACP_GLOBAL_INSTRUCTIONS_STORAGE_KEY, JSON.stringify(config));
    } catch (err) {
      console.error('Failed to persist global instructions to localStorage', err);
    }
  }
};

export const globalInstructionsStore = {
  get: (): AgentSystemPromptConfig => currentGlobalInstructions,

  set: (config: Partial<AgentSystemPromptConfig>): void => {
    currentGlobalInstructions = {
      text: config.text !== undefined ? config.text : currentGlobalInstructions.text,
      mode: config.mode !== undefined ? normalizePromptMode(config.mode) : currentGlobalInstructions.mode,
    };
    persistGlobalInstructions(currentGlobalInstructions);
    notifyGlobalInstructions();
  },

  reset: (): void => {
    currentGlobalInstructions = { text: '', mode: 'append' };
    persistGlobalInstructions(currentGlobalInstructions);
    notifyGlobalInstructions();
  },

  reloadFromStorage: (): void => {
    currentGlobalInstructions = loadInitialGlobalInstructions();
    notifyGlobalInstructions();
  },

  subscribe: (listener: () => void): (() => void) => {
    globalInstructionsListeners.add(listener);
    return () => {
      globalInstructionsListeners.delete(listener);
    };
  },
};

export const useGlobalInstructions = (): AgentSystemPromptConfig => {
  return useSyncExternalStore(
    globalInstructionsStore.subscribe,
    globalInstructionsStore.get,
    globalInstructionsStore.get,
  );
};
