import React, { useMemo } from 'react';
import {
  AgentSession,
  type AgentSessionProps,
  type AcpCustomComponents,
  type AcpEmptyStateRenderProps,
  type AcpAvatarProps,
} from 'anycode-agent';
import { AnycodeCodeBlock, AnycodeDiffBlock } from './AnycodeBlocks';
import { AcpTerminalView } from './AcpTerminalView';
import { AcpEmptyTemplates } from './AcpEmptyTemplates';
import { AcpAvatar } from './AcpAvatar';

export interface AnycodeAgentSessionProps extends AgentSessionProps {
  roleName?: string;
  roleAvatar?: string;
}

export const AnycodeAgentSession: React.FC<AnycodeAgentSessionProps> = ({
  roleName,
  roleAvatar,
  ...props
}) => {
  const AvatarComponent = useMemo(() => {
    if (!roleAvatar) return AcpAvatar;
    const RoleAvatarSlot: React.FC<AcpAvatarProps> = (avatarProps) => (
      <AcpAvatar
        {...avatarProps}
        avatar={avatarProps.type === 'agent' ? (avatarProps.avatar ?? roleAvatar) : avatarProps.avatar}
      />
    );
    return RoleAvatarSlot;
  }, [roleAvatar]);

  const customComponents: AcpCustomComponents = useMemo(() => ({
    CodeBlock: AnycodeCodeBlock,
    DiffBlock: AnycodeDiffBlock,
    TerminalView: AcpTerminalView,
    Avatar: AvatarComponent,
    ...props.components,
  }), [AvatarComponent, props.components]);

  const emptyState = useMemo(() => {
    if (props.emptyState) return props.emptyState;
    return ({ onSelectTemplate, onOpenSettings, agentTitle, agentId, agentAuthors }: AcpEmptyStateRenderProps) => (
      <AcpEmptyTemplates
        onSelectTemplate={onSelectTemplate}
        onOpenSettings={onOpenSettings}
        agentTitle={agentTitle}
        agentId={agentId}
        agentAuthors={agentAuthors}
        roleName={roleName}
        roleAvatar={roleAvatar}
      />
    );
  }, [props.emptyState, roleName, roleAvatar]);

  return (
    <AgentSession
      {...props}
      components={customComponents}
      emptyState={emptyState}
    />
  );
};

export { AnycodeAgentSession as AcpSession };
