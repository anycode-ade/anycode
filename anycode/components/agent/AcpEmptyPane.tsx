import React, { useState, useMemo, useEffect } from 'react';
import { type AcpAgent, type AcpSession, type AcpSessionSummary, type AgentRole } from '../../types';
import { parseAgentDisplayName, resolveAgentDisplay, getAgentAvatar } from '../../agents';
import { AgentIcon } from './AgentIcon';
import { AcpAvatar } from './AcpAvatar';
import { Icons } from '../Icons';
import { loadSelectedProfiles, saveSelectedProfiles } from '../../storage';
import { AcpOpenedAgentCard } from './AcpOpenedAgentCard';
import { AcpSessionsView } from './AcpSessionsView';
import {
  useAgentRoles,
  loadSelectedRoleId,
  saveSelectedRoleId,
  sanitizeAvatarUrl,
} from '../../features/agents/agentRolesStore';
import type { WorkspaceProject } from '../../workspace';
import './AcpEmptyPane.css';

export { parseAgentDisplayName };

interface AcpEmptyPaneProps {
  agents: AcpSession[];
  projects: WorkspaceProject[];
  selectedProjectId: string;
  onSelectProject: (projectId: string) => void;
  availableAgents: AcpAgent[];
  onSelectAgent: (agentId: string) => void;
  onCloseAgent: (agentId: string) => void;
  onStartAgent: (agent: AcpAgent, projectId?: string, role?: AgentRole | null) => string | null | undefined;
  onOpenSettings?: () => void;
  onOpenRegistry?: () => void;
  onLoadSessions?: (agent: AcpAgent, projectId?: string) => Promise<AcpSessionSummary[]>;
  onResumeSession?: (agent: AcpAgent, sessionId: string, projectId?: string) => void;
}

export const AcpEmptyPane: React.FC<AcpEmptyPaneProps> = ({
  agents,
  projects,
  selectedProjectId,
  onSelectProject,
  availableAgents,
  onSelectAgent,
  onCloseAgent,
  onStartAgent,
  onOpenSettings,
  onOpenRegistry,
  onLoadSessions,
  onResumeSession,
}) => {
  const openedSessions = agents.filter((item) => item.isActive || item.isStarting);
  const roles = useAgentRoles();
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(() => loadSelectedRoleId());
  const [brokenAvatarUrls, setBrokenAvatarUrls] = useState<Record<string, boolean>>({});
  const [selectedProfiles, setSelectedProfiles] = useState<Record<string, string>>(() => loadSelectedProfiles());
  const [activeSessionsAgent, setActiveSessionsAgent] = useState<{ agent: AcpAgent; baseName: string } | null>(null);
  const [openedProjectFilter, setOpenedProjectFilter] = useState<string>('all');
  const selectedProject = projects.find((project) => project.id === selectedProjectId);

  const selectedRole = useMemo(() => {
    if (!selectedRoleId) return null;
    return roles.find((role) => role.id === selectedRoleId) ?? null;
  }, [roles, selectedRoleId]);

  useEffect(() => {
    if (selectedRoleId && !roles.some((role) => role.id === selectedRoleId)) {
      setSelectedRoleId(null);
      saveSelectedRoleId(null);
    }
  }, [roles, selectedRoleId]);

  const handleSelectRole = (roleId: string | null) => {
    setSelectedRoleId(roleId);
    saveSelectedRoleId(roleId);
  };

  const roleDefaultAgent = useMemo(() => {
    if (!selectedRole?.defaultAgentId) return null;
    return availableAgents.find((agent) => agent.id === selectedRole.defaultAgentId) ?? null;
  }, [availableAgents, selectedRole]);

  const openedProjectOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of openedSessions) {
      const pid = s.projectId || '__none__';
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }

    const opts: { id: string; name: string; count: number; title?: string }[] = [];
    for (const proj of projects) {
      const count = counts.get(proj.id) ?? 0;
      if (count > 0 || projects.length > 1) {
        opts.push({ id: proj.id, name: proj.name, count, title: proj.root });
      }
      counts.delete(proj.id);
    }

    for (const [pid, count] of counts.entries()) {
      opts.push({
        id: pid,
        name: pid === '__none__' ? 'No project' : 'Other',
        count,
      });
    }

    return opts;
  }, [openedSessions, projects]);

  const showProjectFilter = openedProjectOptions.length > 1;

  useEffect(() => {
    if (openedProjectFilter !== 'all' && !openedProjectOptions.some((o) => o.id === openedProjectFilter)) {
      setOpenedProjectFilter('all');
    }
  }, [openedProjectFilter, openedProjectOptions]);

  const filteredOpenedSessions = useMemo(() => {
    if (openedProjectFilter === 'all') return openedSessions;
    return openedSessions.filter((s) => (s.projectId || '__none__') === openedProjectFilter);
  }, [openedSessions, openedProjectFilter]);

  const startAgent = (agent: AcpAgent) => {
    if (!selectedProjectId) return;
    const startedAgentId = onStartAgent(agent, selectedProjectId, selectedRole);
    if (startedAgentId) {
      onSelectAgent(startedAgentId);
    }
  };

  const handleSelectProfile = (baseName: string, agentId: string) => {
    setSelectedProfiles((prev) => {
      const next = { ...prev, [baseName]: agentId };
      saveSelectedProfiles(next);
      return next;
    });
  };

  if (activeSessionsAgent && onLoadSessions && onResumeSession) {
    return (
      <AcpSessionsView
        agent={activeSessionsAgent.agent}
        baseName={activeSessionsAgent.baseName}
        onClose={() => setActiveSessionsAgent(null)}
        onLoadSessions={(agent) => onLoadSessions(agent, selectedProjectId)}
        onResumeSession={onResumeSession}
      />
    );
  }

  return (
    <div className="acp-pane-empty">
      {openedSessions.length > 0 && (
        <div className="acp-pane-opened-agents">
          <div className="acp-pane-opened-agents-header">
            <div className="acp-pane-opened-agents-title">Opened agents</div>
            {showProjectFilter && (
              <div className="acp-pane-project-filter" role="tablist" aria-label="Filter opened agents by project">
                <button
                  type="button"
                  role="tab"
                  aria-selected={openedProjectFilter === 'all'}
                  className={`acp-pane-project-filter-btn ${openedProjectFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setOpenedProjectFilter('all')}
                >
                  <span>All</span>
                  <span className="acp-pane-project-filter-count">{openedSessions.length}</span>
                </button>
                {openedProjectOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={openedProjectFilter === opt.id}
                    className={`acp-pane-project-filter-btn ${openedProjectFilter === opt.id ? 'is-active' : ''}`}
                    onClick={() => setOpenedProjectFilter(opt.id)}
                    title={opt.title ?? opt.name}
                  >
                    <span className="acp-pane-project-filter-label">{opt.name}</span>
                    <span className="acp-pane-project-filter-count">{opt.count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {filteredOpenedSessions.length > 0 ? (
            <div className="acp-pane-opened-agents-list">
              {filteredOpenedSessions.map((openedSession) => (
                <AcpOpenedAgentCard
                  key={openedSession.agentId}
                  session={openedSession}
                  availableAgents={availableAgents}
                  projects={projects}
                  onSelectAgent={onSelectAgent}
                  onCloseAgent={onCloseAgent}
                />
              ))}
            </div>
          ) : (
            <div className="acp-pane-opened-empty-filter">
              No opened agents in this project
            </div>
          )}
        </div>
      )}
      {availableAgents.length > 0 ? (
        <div className="acp-pane-start-agents acp-pane-start-agents-wide">
          <div className="acp-pane-start-agents-title">Start a new agent</div>

          <div className="acp-pane-roles-section" aria-label="Agent role preset">
            <div className="acp-pane-roles-bar" role="radiogroup" aria-label="Select agent role">
              <button
                type="button"
                role="radio"
                aria-checked={selectedRole === null}
                className={`acp-pane-role-pill ${selectedRole === null ? 'is-active' : ''}`}
                onClick={() => handleSelectRole(null)}
                title="Start with default agent instructions (no role preset)"
              >
                Default
              </button>
              {roles.map((role) => {
                const safeRoleAvatar = sanitizeAvatarUrl(role.avatar);
                return (
                <button
                  key={role.id}
                  type="button"
                  role="radio"
                  aria-checked={selectedRole?.id === role.id}
                  className={`acp-pane-role-pill ${selectedRole?.id === role.id ? 'is-active' : ''}`}
                  onClick={() => handleSelectRole(role.id)}
                  title={role.description || role.instructions || role.name}
                >
                  {safeRoleAvatar && !brokenAvatarUrls[safeRoleAvatar] && (
                    <img
                      src={safeRoleAvatar}
                      alt=""
                      className="acp-pane-role-pill-avatar"
                      onError={() => setBrokenAvatarUrls((prev) => (prev[safeRoleAvatar] ? prev : { ...prev, [safeRoleAvatar]: true }))}
                    />
                  )}
                  <span>{role.name}</span>
                </button>
                );
              })}
              {onOpenSettings && (
                <button
                  type="button"
                  className="acp-pane-role-manage-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenSettings();
                  }}
                  title="Manage roles in Agent Settings"
                  aria-label="Manage roles"
                >
                  + Manage
                </button>
              )}
            </div>

            {selectedRole && (
              <div className="acp-pane-role-summary">
                <div className="acp-pane-role-summary-info">
                  <span className={`acp-pane-role-mode-tag mode-${selectedRole.promptMode}`}>
                    {selectedRole.promptMode}
                  </span>
                  <span className="acp-pane-role-summary-text">
                    {selectedRole.description || selectedRole.instructions || selectedRole.name}
                  </span>
                  {selectedRole.defaultModel && (
                    <span className="acp-pane-role-hint">model: {selectedRole.defaultModel}</span>
                  )}
                  {selectedRole.defaultReasoning && (
                    <span className="acp-pane-role-hint">reasoning: {selectedRole.defaultReasoning}</span>
                  )}
                </div>
                {roleDefaultAgent && (
                  <button
                    type="button"
                    className="acp-pane-role-launch-btn"
                    disabled={!selectedProjectId}
                    onClick={(event) => {
                      event.stopPropagation();
                      startAgent(roleDefaultAgent);
                    }}
                    title={`Launch ${selectedRole.name} with ${roleDefaultAgent.name}`}
                  >
                    Start {selectedRole.name}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="acp-pane-empty-actions">
            {(() => {
              // Group available agents by baseName
              interface AgentGroup {
                baseName: string;
                defaultAgent: AcpAgent;
                profiles: { agent: AcpAgent; profileName: string }[];
              }
              const groupsMap = new Map<string, AgentGroup>();

              availableAgents.forEach((agent) => {
                const { baseName, accountName } = resolveAgentDisplay(agent, availableAgents);
                let group = groupsMap.get(baseName);
                if (!group) {
                  group = {
                    baseName,
                    defaultAgent: agent,
                    profiles: [],
                  };
                  groupsMap.set(baseName, group);
                }
                const profileLabel = accountName || 'Default';
                group.profiles.push({ agent, profileName: profileLabel });
              });

              return Array.from(groupsMap.values()).map((group) => {
                const hasMultipleProfiles = group.profiles.length > 1;
                const hasSingleProfileWithAccount = group.profiles.length === 1 && group.profiles[0].profileName !== 'Default';
                const isRoleDefaultCard = Boolean(
                  selectedRole?.defaultAgentId
                  && group.profiles.some((p) => p.agent.id === selectedRole.defaultAgentId),
                );
                const selectedAgent = selectedProfiles[group.baseName]
                  ? group.profiles.find((p) => p.agent.id === selectedProfiles[group.baseName])?.agent || group.defaultAgent
                  : isRoleDefaultCard && roleDefaultAgent
                    ? roleDefaultAgent
                    : group.defaultAgent;

                const authorsLabel = selectedAgent.authors?.filter((author) => author.trim()).join(', ');
                const baseLower = group.baseName.toLowerCase();

                const rawDescription =
                  selectedAgent.description ||
                  (baseLower.includes('antigravity')
                    ? "Google's AI coding agent"
                    : baseLower.includes('codex')
                    ? "OpenAI's coding assistant"
                    : baseLower.includes('claude')
                    ? "Anthropic's coding assistant"
                    : null);
                const descriptionText = rawDescription
                  ? rawDescription.replace(/\s*\[Profile:[^\]]*\]/gi, '').trim()
                  : null;

                return (
                  <div
                    key={group.baseName}
                    className={`acp-start-card ${isRoleDefaultCard ? 'is-role-default' : ''}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      startAgent(selectedAgent);
                    }}
                    role="button"
                    tabIndex={0}
                    aria-disabled={!selectedProjectId}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        startAgent(selectedAgent);
                      }
                    }}
                    title={selectedProjectId
                      ? `Start ${group.baseName}${selectedRole ? ` as ${selectedRole.name}` : ''} in ${selectedProject?.name ?? 'selected project'}`
                      : 'Select a project before starting an agent'}
                  >
                    <div className={`acp-start-card-icon-box ${selectedAgent.avatar || getAgentAvatar(selectedAgent.id, group.baseName) ? 'has-avatar' : ''}`}>
                      <AcpAvatar
                        type="agent"
                        agentId={selectedAgent.id}
                        agentTitle={group.baseName}
                        avatar={selectedAgent.avatar}
                        size={18}
                      />
                    </div>

                    <div className="acp-start-card-content">
                      <div className="acp-start-card-title-row">
                        <span className="acp-start-card-title">{group.baseName}</span>
                        {authorsLabel && (
                          <span className="acp-start-card-authors" title={`Authors: ${authorsLabel}`}>by {authorsLabel}</span>
                        )}
                        {isRoleDefaultCard && (
                          <span className="acp-start-card-role-badge" title={`Default agent for ${selectedRole?.name}`}>
                            Role default
                          </span>
                        )}
                      </div>

                      {descriptionText && (
                        <div className="acp-start-card-desc" title={descriptionText}>
                          {descriptionText}
                        </div>
                      )}

                      <div className="acp-start-card-footer">
                        {hasMultipleProfiles ? (
                          <div
                            className="acp-start-card-profile-wrap"
                            onClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                          >
                            <svg className="acp-start-card-meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <circle cx="12" cy="8" r="4" />
                              <path d="M20 21a8 8 0 1 0-16 0" />
                            </svg>
                            {(() => {
                              const currentProfileName = group.profiles.find((p) => p.agent.id === selectedAgent.id)?.profileName || selectedAgent.profile || 'Default';
                              return (
                                <>
                                  <span className="acp-start-card-profile-label">{currentProfileName}</span>
                                  <span className="acp-start-card-profile-arrow">▾</span>
                                  <select
                                    className="acp-start-card-profile-select"
                                    value={selectedAgent.id}
                                    onChange={(e) => {
                                      e.stopPropagation();
                                      handleSelectProfile(group.baseName, e.target.value);
                                    }}
                                    title="Select profile"
                                  >
                                    {group.profiles.map((p) => (
                                      <option key={p.agent.id} value={p.agent.id}>
                                        {p.profileName}
                                      </option>
                                    ))}
                                  </select>
                                </>
                              );
                            })()}
                          </div>
                        ) : hasSingleProfileWithAccount ? (
                          <div className="acp-start-card-profile-static">
                            <svg className="acp-start-card-meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <circle cx="12" cy="8" r="4" />
                              <path d="M20 21a8 8 0 1 0-16 0" />
                            </svg>
                            <span>{group.profiles[0].profileName}</span>
                          </div>
                        ) : null}

                        {projects.length > 1 ? (
                          <div
                            className="acp-start-card-project-wrap"
                            onClick={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                          >
                            <svg className="acp-start-card-meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                            </svg>
                            <span className="acp-start-card-project-label">
                              {selectedProject?.name ?? 'Select project'}
                            </span>
                            <span className="acp-start-card-profile-arrow">▾</span>
                            <select
                              className="acp-start-card-project-select"
                              value={selectedProjectId}
                              onChange={(event) => {
                                event.stopPropagation();
                                onSelectProject(event.target.value);
                              }}
                              title={selectedProject?.root ?? 'Select the project for this agent'}
                              aria-label={`Project for ${group.baseName}`}
                            >
                              {projects.map((project) => (
                                <option key={project.id} value={project.id}>{project.name}</option>
                              ))}
                            </select>
                          </div>
                        ) : projects.length === 1 ? (
                          // A single project has nothing to choose; a static label keeps clicks on the card.
                          <div className="acp-start-card-profile-static">
                            <svg className="acp-start-card-meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                            </svg>
                            <span>{selectedProject?.name ?? 'Select project'}</span>
                          </div>
                        ) : null}

                        {onLoadSessions && onResumeSession && (
                          <button
                            className="acp-start-card-sessions-btn"
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveSessionsAgent({
                                agent: selectedAgent,
                                baseName: group.baseName,
                              });
                            }}
                            title={`Browse ${group.baseName} sessions`}
                          >
                            <svg className="acp-start-card-meta-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <circle cx="12" cy="12" r="10" />
                              <polyline points="12 6 12 12 16 14" />
                            </svg>
                            <span>Sessions</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="acp-start-card-arrow">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </div>
                  </div>
                );
              });
            })()}
          </div>
          {(onOpenSettings || onOpenRegistry) && (
            <div className="acp-pane-settings-wrap">
              {onOpenRegistry && (
                <button
                  className="acp-pane-settings-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenRegistry();
                  }}
                  title="Explore and install agents from ACP Registry"
                  type="button"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="acp-settings-icon">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="2" y1="12" x2="22" y2="12" />
                    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                  </svg>
                  <span>ACP Registry</span>
                </button>
              )}
              {onOpenSettings && (
                <button
                  className="acp-pane-settings-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenSettings();
                  }}
                  type="button"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="acp-settings-icon">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                  <span>Settings</span>
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="acp-pane-start-agents">
          <div className="acp-pane-start-agents-title">No agents configured</div>
          <div style={{ color: 'var(--theme-muted-foreground, #888)', fontSize: '0.86em', marginBottom: '14px', maxWidth: '360px', margin: '0 auto 16px' }}>
            Install agents from the ACP Registry or configure a custom agent in Settings.
          </div>
          {(onOpenSettings || onOpenRegistry) && (
            <div className="acp-pane-settings-wrap" style={{ marginTop: 0 }}>
              {onOpenRegistry && (
                <button
                  className="acp-pane-settings-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenRegistry();
                  }}
                  title="Explore and install agents from ACP Registry"
                  type="button"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="acp-settings-icon">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="2" y1="12" x2="22" y2="12" />
                    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                  </svg>
                  <span>ACP Registry</span>
                </button>
              )}
              {onOpenSettings && (
                <button
                  className="acp-pane-settings-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenSettings();
                  }}
                  type="button"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="acp-settings-icon">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                  <span>Settings</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
