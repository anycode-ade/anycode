import React, { useState } from 'react';
import type { AcpAgent, AgentPromptMode, AgentRole } from '../../types';
import {
  agentRolesStore,
  globalInstructionsStore,
  isBuiltInRoleId,
  sanitizeAvatarUrl,
  useAgentRoles,
  useGlobalInstructions,
} from '../../features/agents/agentRolesStore';
import { AcpIcons } from './AcpIcons';
import './AgentRolesManager.css';

interface AgentRolesManagerProps {
  availableAgents: AcpAgent[];
  embedded?: boolean;
}

interface RoleFormState {
  name: string;
  description: string;
  instructions: string;
  promptMode: AgentPromptMode;
  defaultAgentId: string;
  defaultModel: string;
  defaultReasoning: string;
  avatar: string;
}

const EMPTY_FORM: RoleFormState = {
  name: '',
  description: '',
  instructions: '',
  promptMode: 'append',
  defaultAgentId: '',
  defaultModel: '',
  defaultReasoning: '',
  avatar: '',
};

const roleToForm = (role: AgentRole): RoleFormState => ({
  name: role.name,
  description: role.description ?? '',
  instructions: role.instructions,
  promptMode: role.promptMode,
  defaultAgentId: role.defaultAgentId ?? '',
  defaultModel: role.defaultModel ?? '',
  defaultReasoning: role.defaultReasoning ?? '',
  avatar: role.avatar ?? '',
});

export const AgentRolesManager: React.FC<AgentRolesManagerProps> = ({
  availableAgents,
  embedded = false,
}) => {
  const roles = useAgentRoles();
  const globalInstructions = useGlobalInstructions();

  const [isAdding, setIsAdding] = useState(false);
  const [newForm, setNewForm] = useState<RoleFormState>(EMPTY_FORM);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<RoleFormState>(EMPTY_FORM);
  const [brokenAvatarUrls, setBrokenAvatarUrls] = useState<Record<string, boolean>>({});

  const markAvatarBroken = (url: string) => {
    setBrokenAvatarUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  };

  const handleStartAdd = () => {
    setEditingId(null);
    setNewForm(EMPTY_FORM);
    setIsAdding(true);
  };

  const handleSaveNew = () => {
    const trimmedName = newForm.name.trim();
    if (!trimmedName) return;

    agentRolesStore.add({
      name: trimmedName,
      description: newForm.description,
      instructions: newForm.instructions,
      promptMode: newForm.promptMode,
      defaultAgentId: newForm.defaultAgentId,
      defaultModel: newForm.defaultModel,
      defaultReasoning: newForm.defaultReasoning,
      avatar: newForm.avatar,
    });

    setNewForm(EMPTY_FORM);
    setIsAdding(false);
  };

  const handleCancelNew = () => {
    setIsAdding(false);
    setNewForm(EMPTY_FORM);
  };

  const handleStartEdit = (role: AgentRole) => {
    setIsAdding(false);
    setEditingId(role.id);
    setEditForm(roleToForm(role));
  };

  const handleSaveEdit = (id: string) => {
    const trimmedName = editForm.name.trim();
    if (!trimmedName) return;

    agentRolesStore.update(id, {
      name: trimmedName,
      description: editForm.description,
      instructions: editForm.instructions,
      promptMode: editForm.promptMode,
      defaultAgentId: editForm.defaultAgentId,
      defaultModel: editForm.defaultModel,
      defaultReasoning: editForm.defaultReasoning,
      avatar: editForm.avatar,
    });

    setEditingId(null);
  };

  const handleCancelEdit = () => {
    setEditingId(null);
  };

  const handleDuplicate = (id: string) => {
    agentRolesStore.duplicate(id);
  };

  const handleDelete = (id: string) => {
    if (editingId === id) {
      setEditingId(null);
    }
    agentRolesStore.remove(id);
  };

  const handleResetBuiltIn = (id: string) => {
    agentRolesStore.resetBuiltInRole(id);
    if (editingId === id) {
      const resetRole = agentRolesStore.getById(id);
      if (resetRole) {
        setEditForm(roleToForm(resetRole));
      }
    }
  };

  const handleResetAllBuiltIns = () => {
    setEditingId(null);
    agentRolesStore.resetBuiltInsToDefaults();
  };

  const handleMoveUp = (index: number) => {
    if (index > 0) {
      agentRolesStore.reorder(index, index - 1);
    }
  };

  const handleMoveDown = (index: number) => {
    if (index < roles.length - 1) {
      agentRolesStore.reorder(index, index + 1);
    }
  };

  const getAgentLabel = (agentId?: string): string | null => {
    if (!agentId) return null;
    const found = availableAgents.find((a) => a.id === agentId);
    if (!found) return agentId;
    return found.profile ? `${found.name} (${found.profile})` : found.name;
  };

  const renderFormFields = (
    form: RoleFormState,
    setForm: React.Dispatch<React.SetStateAction<RoleFormState>>,
    onSubmit: () => void,
    onCancel: () => void,
  ) => {
    const handleKeyDown = (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onSubmit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };

    return (
      <div className="agent-role-form-fields">
        <div className="agent-role-form-row">
          <div className="agent-role-field">
            <label>Name</label>
            <input
              type="text"
              value={form.name}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="e.g. Spec Drafter"
              autoFocus
              onKeyDown={handleKeyDown}
            />
          </div>

          <div className="agent-role-field agent-role-field-mode">
            <label>Prompt Mode</label>
            <div className="agent-role-mode-toggle" role="radiogroup" aria-label="Prompt mode">
              <button
                type="button"
                role="radio"
                aria-checked={form.promptMode === 'append'}
                className={`agent-role-mode-btn ${form.promptMode === 'append' ? 'active' : ''}`}
                onClick={() => setForm((prev) => ({ ...prev, promptMode: 'append' }))}
                title="Append role instructions to global and default agent instructions"
              >
                Append
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={form.promptMode === 'override'}
                className={`agent-role-mode-btn ${form.promptMode === 'override' ? 'active' : ''}`}
                onClick={() => setForm((prev) => ({ ...prev, promptMode: 'override' }))}
                title="Replace global base instructions and instruct the agent to prioritize this role over default general instructions"
              >
                Override
              </button>
            </div>
          </div>
        </div>

        <div className="agent-role-field">
          <label>Description (optional)</label>
          <input
            type="text"
            value={form.description}
            onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
            placeholder="Short one-line summary shown in the launcher"
            onKeyDown={handleKeyDown}
          />
        </div>

        <div className="agent-role-field">
          <label>Instructions</label>
          <textarea
            value={form.instructions}
            onChange={(e) => setForm((prev) => ({ ...prev, instructions: e.target.value }))}
            placeholder="System instructions applied when starting a session with this role..."
            rows={4}
            onKeyDown={handleKeyDown}
          />
        </div>

        <div className="agent-role-form-grid">
          <div className="agent-role-field">
            <label>Default Agent</label>
            <select
              value={form.defaultAgentId}
              onChange={(e) => setForm((prev) => ({ ...prev, defaultAgentId: e.target.value }))}
            >
              <option value="">Any agent (choose on launch)</option>
              {form.defaultAgentId && !availableAgents.some((agent) => agent.id === form.defaultAgentId) && (
                <option value={form.defaultAgentId}>
                  {form.defaultAgentId} (unavailable)
                </option>
              )}
              {availableAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.profile ? `${agent.name} (${agent.profile})` : agent.name}
                </option>
              ))}
            </select>
          </div>

          <div className="agent-role-field">
            <label>Default Model</label>
            <input
              type="text"
              value={form.defaultModel}
              onChange={(e) => setForm((prev) => ({ ...prev, defaultModel: e.target.value }))}
              placeholder="e.g. claude-sonnet-4"
              onKeyDown={handleKeyDown}
            />
          </div>

          <div className="agent-role-field">
            <label>Default Reasoning</label>
            <input
              type="text"
              value={form.defaultReasoning}
              onChange={(e) => setForm((prev) => ({ ...prev, defaultReasoning: e.target.value }))}
              placeholder="e.g. high, medium, low"
              onKeyDown={handleKeyDown}
            />
          </div>
        </div>

        <div className="agent-role-field">
          <label>Avatar URL (optional)</label>
          {(() => {
            const validPreviewUrl = sanitizeAvatarUrl(form.avatar);
            const hasInvalidAvatar = Boolean(form.avatar.trim()) && !validPreviewUrl;
            return (
              <>
                <div className="agent-role-avatar-input-row">
                  {validPreviewUrl && !brokenAvatarUrls[validPreviewUrl] && (
                    <img
                      src={validPreviewUrl}
                      alt=""
                      className="agent-role-avatar-preview"
                      onError={() => markAvatarBroken(validPreviewUrl)}
                    />
                  )}
                  <input
                    type="text"
                    value={form.avatar}
                    onChange={(e) => setForm((prev) => ({ ...prev, avatar: e.target.value }))}
                    placeholder="https://... or raster data:image/* URI"
                    onKeyDown={handleKeyDown}
                  />
                </div>
                {hasInvalidAvatar && (
                  <span className="agent-role-field-hint">
                    Use an http(s) image URL or base64 PNG/JPEG/GIF/WebP/AVIF data URI; invalid values are ignored on save.
                  </span>
                )}
              </>
            );
          })()}
        </div>
      </div>
    );
  };

  return (
    <div id="agent-settings-roles" className={`agent-roles-manager ${embedded ? 'embedded' : ''}`}>
      <div className="agent-roles-header">
        <div>
          <h4 className="agent-roles-title">Agent Roles</h4>
          <p className="agent-roles-desc">
            Reusable instruction presets and model/reasoning defaults selectable when starting a session.
          </p>
        </div>
        <div className="agent-roles-header-actions">
          <button
            type="button"
            className="agent-roles-btn secondary"
            onClick={handleResetAllBuiltIns}
            title="Restore built-in SDD roles to defaults (keeps custom roles)"
          >
            Reset Built-ins
          </button>
          {!isAdding && (
            <button
              type="button"
              className="agent-roles-btn primary"
              onClick={handleStartAdd}
            >
              <AcpIcons.Add />
              <span>Add Role</span>
            </button>
          )}
        </div>
      </div>

      <details className="agent-roles-global-details">
        <summary className="agent-roles-global-summary">
          <span>Global Base Instructions</span>
          {globalInstructions.text.trim() && (
            <span className="agent-role-badge mode">{globalInstructions.mode}</span>
          )}
        </summary>
        <div className="agent-roles-global-body">
          <div className="agent-role-field">
            <div className="agent-roles-global-mode-row">
              <label>Applied to every new session unless overridden by a role</label>
              <div className="agent-role-mode-toggle" role="radiogroup" aria-label="Global instructions mode">
                <button
                  type="button"
                  role="radio"
                  aria-checked={globalInstructions.mode === 'append'}
                  className={`agent-role-mode-btn ${globalInstructions.mode === 'append' ? 'active' : ''}`}
                  onClick={() => globalInstructionsStore.set({ mode: 'append' })}
                >
                  Append
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={globalInstructions.mode === 'override'}
                  className={`agent-role-mode-btn ${globalInstructions.mode === 'override' ? 'active' : ''}`}
                  onClick={() => globalInstructionsStore.set({ mode: 'override' })}
                >
                  Override
                </button>
              </div>
            </div>
            <textarea
              value={globalInstructions.text}
              onChange={(e) => globalInstructionsStore.set({ text: e.target.value })}
              placeholder="Optional base instructions appended to or overriding agent defaults..."
              rows={3}
            />
          </div>
        </div>
      </details>

      {isAdding && (
        <div className="agent-role-form-card">
          <div className="agent-role-form-title">New Role</div>
          {renderFormFields(newForm, setNewForm, handleSaveNew, handleCancelNew)}
          <div className="agent-role-form-actions">
            <button
              type="button"
              className="agent-roles-btn secondary"
              onClick={handleCancelNew}
            >
              Cancel
            </button>
            <button
              type="button"
              className="agent-roles-btn primary"
              onClick={handleSaveNew}
              disabled={!newForm.name.trim()}
            >
              Save Role
            </button>
          </div>
        </div>
      )}

      <div className="agent-roles-list">
        {roles.length === 0 ? (
          <div className="agent-roles-empty">
            No roles configured. Click &quot;Add Role&quot; or &quot;Reset Built-ins&quot;.
          </div>
        ) : (
          roles.map((role, index) => {
            const isEditing = editingId === role.id;
            const builtIn = isBuiltInRoleId(role.id);
            const defaultAgentLabel = getAgentLabel(role.defaultAgentId);
            const validRoleAvatar = sanitizeAvatarUrl(role.avatar);

            if (isEditing) {
              return (
                <div key={role.id} className="agent-role-form-card editing">
                  <div className="agent-role-form-title">Edit Role: {role.name}</div>
                  {renderFormFields(
                    editForm,
                    setEditForm,
                    () => handleSaveEdit(role.id),
                    handleCancelEdit,
                  )}
                  <div className="agent-role-form-actions">
                    {builtIn && (
                      <button
                        type="button"
                        className="agent-roles-btn secondary"
                        onClick={() => handleResetBuiltIn(role.id)}
                        title="Reset this built-in role to its default instructions"
                      >
                        Reset Default
                      </button>
                    )}
                    <button
                      type="button"
                      className="agent-roles-btn secondary"
                      onClick={handleCancelEdit}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="agent-roles-btn primary"
                      onClick={() => handleSaveEdit(role.id)}
                      disabled={!editForm.name.trim()}
                    >
                      Save
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div key={role.id} className="agent-role-item">
                <div className="agent-role-item-main">
                  {validRoleAvatar && !brokenAvatarUrls[validRoleAvatar] && (
                    <img
                      src={validRoleAvatar}
                      alt={role.name}
                      className="agent-role-item-avatar"
                      onError={() => markAvatarBroken(validRoleAvatar)}
                    />
                  )}
                  <div className="agent-role-item-content">
                    <div className="agent-role-item-title-row">
                      <span className="agent-role-item-name">{role.name}</span>
                      <span className={`agent-role-badge mode mode-${role.promptMode}`}>
                        {role.promptMode}
                      </span>
                      {builtIn && (
                        <span className="agent-role-badge builtin">Built-in</span>
                      )}
                    </div>
                    {role.description && (
                      <div className="agent-role-item-desc">{role.description}</div>
                    )}
                    {role.instructions && (
                      <div className="agent-role-item-instructions">{role.instructions}</div>
                    )}
                    {(defaultAgentLabel || role.defaultModel || role.defaultReasoning) && (
                      <div className="agent-role-item-meta">
                        {defaultAgentLabel && (
                          <span className="agent-role-meta-chip">Agent: {defaultAgentLabel}</span>
                        )}
                        {role.defaultModel && (
                          <span className="agent-role-meta-chip">Model: {role.defaultModel}</span>
                        )}
                        {role.defaultReasoning && (
                          <span className="agent-role-meta-chip">Reasoning: {role.defaultReasoning}</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="agent-role-item-actions">
                  <button
                    type="button"
                    className="agent-role-icon-btn"
                    onClick={() => handleMoveUp(index)}
                    disabled={index === 0}
                    title="Move up"
                    aria-label={`Move ${role.name} up`}
                  >
                    <AcpIcons.ChevronUp />
                  </button>
                  <button
                    type="button"
                    className="agent-role-icon-btn"
                    onClick={() => handleMoveDown(index)}
                    disabled={index === roles.length - 1}
                    title="Move down"
                    aria-label={`Move ${role.name} down`}
                  >
                    <AcpIcons.ChevronDown />
                  </button>
                  <button
                    type="button"
                    className="agent-role-icon-btn"
                    onClick={() => handleDuplicate(role.id)}
                    title="Duplicate role"
                    aria-label={`Duplicate ${role.name}`}
                  >
                    <AcpIcons.Duplicate />
                  </button>
                  <button
                    type="button"
                    className="agent-role-icon-btn"
                    onClick={() => handleStartEdit(role)}
                    title="Edit role"
                    aria-label={`Edit ${role.name}`}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                    </svg>
                  </button>
                  {builtIn && (
                    <button
                      type="button"
                      className="agent-role-icon-btn"
                      onClick={() => handleResetBuiltIn(role.id)}
                      title="Reset built-in role to defaults"
                      aria-label={`Reset ${role.name} to defaults`}
                    >
                      <AcpIcons.Refresh />
                    </button>
                  )}
                  <button
                    type="button"
                    className="agent-role-icon-btn danger"
                    onClick={() => handleDelete(role.id)}
                    title="Delete role"
                    aria-label={`Delete ${role.name}`}
                  >
                    <AcpIcons.CloseSmall />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
