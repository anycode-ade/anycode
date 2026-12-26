import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  ACP_AGENT_ROLES_STORAGE_KEY,
  ACP_GLOBAL_INSTRUCTIONS_STORAGE_KEY,
  ACP_SELECTED_ROLE_STORAGE_KEY,
  DEFAULT_BUILT_IN_AGENT_ROLES,
  agentRolesStore,
  composeSystemPrompt,
  findMatchingSelectOption,
  globalInstructionsStore,
  loadSelectedRoleId,
  normalizeAgentRoles,
  sanitizeAvatarUrl,
  sanitizeRoleSlug,
  saveSelectedRoleId,
  stripInjectedSystemInstructions,
  uniqueRoleId,
} from './agentRolesStore';
import { mergeChunkMessages } from '../../hooks/useAgents';

const mockLocalStorage = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    clear: () => {
      store = {};
    },
    removeItem: (key: string) => {
      delete store[key];
    },
  };
})();

(globalThis as any).localStorage = mockLocalStorage;
(globalThis as any).window = { localStorage: mockLocalStorage };

describe('agentRolesStore', () => {
  beforeEach(() => {
    mockLocalStorage.clear();
    agentRolesStore.resetToDefaults();
    globalInstructionsStore.reset();
  });

  it('initializes with the three built-in SDD roles', () => {
    const roles = agentRolesStore.get();
    expect(roles.map((r) => r.id)).toEqual([
      'spec-drafter',
      'implementer',
      'pre-pr-reviewer',
    ]);
    expect(roles.map((r) => r.name)).toEqual([
      'Spec Drafter',
      'Implementer',
      'Pre-PR Reviewer',
    ]);
    expect(roles.every((r) => r.isBuiltIn)).toBe(true);
    expect(roles.every((r) => r.promptMode === 'append')).toBe(true);
  });

  it('adds, persists, reloads, updates, duplicates, reorders, and deletes custom roles', () => {
    const created = agentRolesStore.add({
      name: 'Perf Auditor',
      description: 'Profiles hot paths first',
      instructions: 'Always benchmark before optimizing.',
      promptMode: 'override',
      defaultAgentId: 'claude',
      defaultModel: 'claude-opus-4',
      defaultReasoning: 'high',
      avatar: 'https://example.com/perf.png',
    });

    expect(created.id).toBe('perf-auditor');
    expect(created.promptMode).toBe('override');
    expect(created.defaultModel).toBe('claude-opus-4');
    expect(created.defaultReasoning).toBe('high');
    expect(created.avatar).toBe('https://example.com/perf.png');
    expect(created.isBuiltIn).toBeUndefined();

    // Verify localStorage persistence and reload
    const storedRaw = mockLocalStorage.getItem(ACP_AGENT_ROLES_STORAGE_KEY);
    expect(storedRaw).toBeTruthy();
    agentRolesStore.reloadFromStorage();
    expect(agentRolesStore.getById('perf-auditor')?.instructions).toBe('Always benchmark before optimizing.');

    // Update role
    agentRolesStore.update('perf-auditor', {
      name: 'Performance Auditor',
      promptMode: 'append',
      defaultModel: 'gpt-5',
    });
    const updated = agentRolesStore.getById('perf-auditor');
    expect(updated?.name).toBe('Performance Auditor');
    expect(updated?.promptMode).toBe('append');
    expect(updated?.defaultModel).toBe('gpt-5');

    // Duplicate role inserts copy right after source with isBuiltIn cleared
    const copy = agentRolesStore.duplicate('perf-auditor');
    expect(copy).not.toBeNull();
    expect(copy?.name).toBe('Performance Auditor (Copy)');
    expect(copy?.id).toBe('performance-auditor-copy');
    expect(copy?.isBuiltIn).toBeUndefined();

    const idsBeforeReorder = agentRolesStore.get().map((r) => r.id);
    const copyIndex = idsBeforeReorder.indexOf('performance-auditor-copy');
    expect(copyIndex).toBe(idsBeforeReorder.indexOf('perf-auditor') + 1);

    // Reorder moves copy to index 0
    agentRolesStore.reorder(copyIndex, 0);
    expect(agentRolesStore.get()[0].id).toBe('performance-auditor-copy');

    // Remove deletes role
    agentRolesStore.remove('performance-auditor-copy');
    expect(agentRolesStore.getById('performance-auditor-copy')).toBeUndefined();
  });

  it('rejects empty role names on add and ignores empty name on update', () => {
    expect(() => agentRolesStore.add({ name: '   ', instructions: 'Test' })).toThrow();

    agentRolesStore.update('spec-drafter', { name: '   ' });
    expect(agentRolesStore.getById('spec-drafter')?.name).toBe('Spec Drafter');
  });

  it('resets a single built-in role or restores all built-ins while keeping custom roles', () => {
    agentRolesStore.update('spec-drafter', {
      name: 'Custom Spec Drafter',
      instructions: 'Modified instructions',
      promptMode: 'override',
    });
    agentRolesStore.remove('pre-pr-reviewer');
    const custom = agentRolesStore.add({
      name: 'Security Reviewer',
      instructions: 'Check OWASP top 10',
    });

    // Reset single built-in
    expect(agentRolesStore.resetBuiltInRole('spec-drafter')).toBe(true);
    expect(agentRolesStore.getById('spec-drafter')?.name).toBe('Spec Drafter');
    expect(agentRolesStore.getById('spec-drafter')?.promptMode).toBe('append');

    // Unknown built-in returns false
    expect(agentRolesStore.resetBuiltInRole(custom.id)).toBe(false);

    // Restore all built-ins preserves custom roles
    agentRolesStore.resetBuiltInsToDefaults();
    const ids = agentRolesStore.get().map((r) => r.id);
    expect(ids).toEqual([
      'spec-drafter',
      'implementer',
      'pre-pr-reviewer',
      'security-reviewer',
    ]);
    expect(DEFAULT_BUILT_IN_AGENT_ROLES.length).toBe(3);
  });

  it('notifies subscribers on store mutations', () => {
    const listener = vi.fn();
    const unsubscribe = agentRolesStore.subscribe(listener);

    agentRolesStore.add({ name: 'Doc Writer', instructions: 'Write clear docs.' });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    agentRolesStore.add({ name: 'Test Writer', instructions: 'Write tests.' });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('sanitizes slugs, deduplicates IDs, and normalizes malformed persisted roles', () => {
    expect(sanitizeRoleSlug('  Pre-PR Reviewer!!  ')).toBe('pre-pr-reviewer');
    expect(sanitizeRoleSlug('   ')).toBe('role');
    expect(uniqueRoleId('Reviewer', ['reviewer', 'reviewer-2'])).toBe('reviewer-3');

    const normalized = normalizeAgentRoles([
      { id: '', name: '  Boss Mode! ', instructions: '  Ship fast ', promptMode: 'override' },
      { id: 'boss-mode', name: 'Boss Mode Copy', system_prompt: 'Check tests', mode: 'append' },
      { id: 'empty', name: '   ', instructions: 'ignored' },
      null,
    ]);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toMatchObject({
      id: 'boss-mode',
      name: 'Boss Mode!',
      instructions: 'Ship fast',
      promptMode: 'override',
    });
    expect(normalized[1]).toMatchObject({
      id: 'boss-mode-2',
      name: 'Boss Mode Copy',
      instructions: 'Check tests',
      promptMode: 'append',
    });
  });

  it('composes global and role system prompts across append, override, and empty cases', () => {
    const globalAppend = { text: 'Follow AGENTS.md', mode: 'append' as const };
    const globalOverride = { text: 'Custom base', mode: 'override' as const };
    const roleAppend = { instructions: 'Review carefully', promptMode: 'append' as const };
    const roleOverride = { instructions: 'Only output JSON', promptMode: 'override' as const };
    const roleEmpty = { instructions: '   ', promptMode: 'append' as const };

    expect(composeSystemPrompt(null, null)).toBeNull();
    expect(composeSystemPrompt(globalAppend, null)).toEqual(globalAppend);
    expect(composeSystemPrompt(globalAppend, roleEmpty)).toEqual(globalAppend);
    expect(composeSystemPrompt(null, roleAppend)).toEqual({
      text: 'Review carefully',
      mode: 'append',
    });
    expect(composeSystemPrompt(globalAppend, roleAppend)).toEqual({
      text: 'Follow AGENTS.md\n\nReview carefully',
      mode: 'append',
    });
    expect(composeSystemPrompt(globalOverride, roleAppend)).toEqual({
      text: 'Custom base\n\nReview carefully',
      mode: 'override',
    });
    expect(composeSystemPrompt(globalAppend, roleOverride)).toEqual({
      text: 'Only output JSON',
      mode: 'override',
    });
  });

  it('strips only Anycode-injected system-instructions blocks and preserves genuine user text', () => {
    expect(
      stripInjectedSystemInstructions(
        '<system-instructions data-source="anycode">\nBe concise\n</system-instructions>',
      ),
    ).toBe('');
    expect(
      stripInjectedSystemInstructions(
        '<system-instructions data-source="anycode" mode="override">\nOverride prompt\n</system-instructions>\n\nHello agent',
      ),
    ).toBe('Hello agent');
    // Genuine user message containing <system-instructions> must never be stripped
    expect(
      stripInjectedSystemInstructions('<system-instructions>\nUser example\n</system-instructions>'),
    ).toBe('<system-instructions>\nUser example\n</system-instructions>');
    expect(stripInjectedSystemInstructions('Regular user message')).toBe('Regular user message');
  });

  it('matches model and reasoning selector options flexibly without false positives', () => {
    const options = [
      { config_id: 'model', value: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
      { config_id: 'model', value: 'claude-opus-4', name: 'Claude Opus 4' },
    ];

    expect(findMatchingSelectOption(options, 'claude-opus-4')?.value).toBe('claude-opus-4');
    expect(findMatchingSelectOption(options, 'CLAUDE-OPUS-4')?.value).toBe('claude-opus-4');
    expect(findMatchingSelectOption(options, 'Claude Sonnet 4')?.value).toBe('claude-sonnet-4');
    expect(findMatchingSelectOption(options, 'claude sonnet 4')?.value).toBe('claude-sonnet-4');
    expect(findMatchingSelectOption(options, 'unknown-model')).toBeUndefined();
    expect(findMatchingSelectOption(options, '   ')).toBeUndefined();
  });

  it('persists global instructions and selected role ID in localStorage', () => {
    globalInstructionsStore.set({ text: 'Always write tests.', mode: 'override' });
    expect(mockLocalStorage.getItem(ACP_GLOBAL_INSTRUCTIONS_STORAGE_KEY)).toBeTruthy();

    globalInstructionsStore.reloadFromStorage();
    expect(globalInstructionsStore.get()).toEqual({
      text: 'Always write tests.',
      mode: 'override',
    });

    saveSelectedRoleId('implementer');
    expect(mockLocalStorage.getItem(ACP_SELECTED_ROLE_STORAGE_KEY)).toBe('implementer');
    expect(loadSelectedRoleId()).toBe('implementer');

    saveSelectedRoleId(null);
    expect(loadSelectedRoleId()).toBeNull();
  });

  it('clears stale selectedRoleId when the selected role is deleted or reset out', () => {
    const custom = agentRolesStore.add({ name: 'Temp Role', instructions: 'Temporary' });
    saveSelectedRoleId(custom.id);
    expect(loadSelectedRoleId()).toBe(custom.id);

    agentRolesStore.remove(custom.id);
    expect(loadSelectedRoleId()).toBeNull();
  });

  it('sanitizes avatar URLs and rejects unsafe schemes, relative paths, SVG, and oversized payloads', () => {
    expect(sanitizeAvatarUrl('https://example.com/any.png')).toBe('https://example.com/any.png');
    expect(sanitizeAvatarUrl('http://localhost:3000/a.webp')).toBe('http://localhost:3000/a.webp');
    expect(sanitizeAvatarUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');

    expect(sanitizeAvatarUrl('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeAvatarUrl('file:///etc/passwd')).toBeUndefined();
    expect(sanitizeAvatarUrl('data:text/html;base64,PHNjcmlwdD4=')).toBeUndefined();
    expect(sanitizeAvatarUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeUndefined();
    expect(sanitizeAvatarUrl('/relative/path.png')).toBeUndefined();
    expect(sanitizeAvatarUrl('h')).toBeUndefined();
    expect(sanitizeAvatarUrl(`data:image/png;base64,${'A'.repeat(600 * 1024)}`)).toBeUndefined();
  });

  it('handles corrupt JSON, non-array payloads, and intentionally empty arrays in localStorage', () => {
    mockLocalStorage.setItem(ACP_AGENT_ROLES_STORAGE_KEY, '{not valid json');
    agentRolesStore.reloadFromStorage();
    expect(agentRolesStore.get().map((r) => r.id)).toEqual([
      'spec-drafter',
      'implementer',
      'pre-pr-reviewer',
    ]);

    mockLocalStorage.setItem(ACP_AGENT_ROLES_STORAGE_KEY, '{"bad":true}');
    agentRolesStore.reloadFromStorage();
    expect(agentRolesStore.get()).toHaveLength(3);

    mockLocalStorage.setItem(ACP_AGENT_ROLES_STORAGE_KEY, '[]');
    agentRolesStore.reloadFromStorage();
    expect(agentRolesStore.get()).toEqual([]);
  });

  it('strips multi-chunk Anycode <system-instructions> blocks after merging user chunks and preserves user XML', () => {
    // Multi-chunk replay splitting opening and closing tags
    const replayed = mergeChunkMessages([
      { role: 'user', content: '<system-instructions data-source="anycode">\nAct as ', is_chunk: true },
      { role: 'user', content: 'Spec Drafter\n</system-instructions>\n\nDraft ', is_chunk: true },
      { role: 'user', content: 'spec 002', is_chunk: true },
      { role: 'assistant', content: 'On it.', is_chunk: true },
    ]);
    expect(replayed).toEqual([
      { role: 'user', content: 'Draft spec 002', is_chunk: undefined },
      { role: 'assistant', content: 'On it.', is_chunk: undefined },
    ]);

    // Live finalized prompt followed by multi-chunk system-instructions block + echoed prompt
    const liveWithEcho = mergeChunkMessages([
      { role: 'user', content: 'Draft spec 002', checkpoint_id: 'cp-1' },
      { role: 'user', content: '<system-instructions data-source="anycode" mode="override">\nRule', is_chunk: true },
      { role: 'user', content: ' 1\n</system-instructions>', is_chunk: true },
      { role: 'user', content: 'Draft spec 002', is_chunk: true },
    ]);
    expect(liveWithEcho).toEqual([
      { role: 'user', content: 'Draft spec 002', checkpoint_id: 'cp-1' },
    ]);

    // Genuine user prompt containing <system-instructions> is preserved intact
    const userXmlPrompt = mergeChunkMessages([
      { role: 'user', content: '<system-instructions>\nExample prompt\n</system-instructions>', checkpoint_id: 'cp-2' },
    ]);
    expect(userXmlPrompt).toEqual([
      { role: 'user', content: '<system-instructions>\nExample prompt\n</system-instructions>', checkpoint_id: 'cp-2' },
    ]);
  });
});
