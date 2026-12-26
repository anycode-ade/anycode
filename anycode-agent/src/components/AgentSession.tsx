import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AcpMessage,
  type AcpAvailableCommand,
  type AcpContextUsageMessage,
  type AcpModelSelectorMessage,
  type AcpPromptAttachment,
  type AcpQueuedMessage,
  type AcpReasoningSelectorMessage,
  type AcpSelectOption,
  type FileSearchResult,
  type OpenFileInfo,
  type WorkspaceFileInfo,
  type AgentPromptTemplate,
} from '../types/protocol';
import './AgentSession.css';
import { AcpInput } from './AcpInput';
import { AcpMessages } from './AcpMessages';
import { AcpIcons } from './AcpIcons';
import { AgentIcon } from './AgentIcon';
import { AcpAvatar } from './AcpAvatar';
import { usePersistedScroll, hasPersistedScroll, isScrollReportSuspended } from '../utils/usePersistedScroll';
import { selectionQuoteStore } from '../utils/selectionQuoteStore';
import { useEvent } from '../utils/useEvent';
import { AcpComponentsContext, type AcpCustomComponents } from '../slots';
import { defaultStorage, type AcpStorage } from '../utils/storage';
import { DoubleEscapeTracker, DOUBLE_ESCAPE_WINDOW_MS } from '../utils/doubleEscape';

const hasBlockingOverlay = (root: HTMLElement | null): boolean => {
  if (root?.querySelector('[role="listbox"], [role="menu"], [role="dialog"]')) {
    return true;
  }
  if (typeof document !== 'undefined') {
    return Boolean(document.querySelector('[aria-modal="true"], [role="menu"]'));
  }
  return false;
};

const loadItem = <T,>(storage: AcpStorage, key: string, fallback: T): T => {
  try {
    const val = storage.getItem(key);
    return val ? JSON.parse(val) : fallback;
  } catch {
    return fallback;
  }
};

const saveItem = <T,>(storage: AcpStorage, key: string, value: T): void => {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {}
};

const ACP_INPUT_DRAFTS_STORAGE_KEY = 'acpInputDrafts';
const EMPTY_ARRAY: any[] = [];
// Share of the remaining gap to the bottom closed per frame while following streaming output.
const FOLLOW_EASE = 0.2;

const findTextMatches = (messages: AcpMessage[], query: string) => {
  const normalizedQuery = query.toLowerCase();
  if (!normalizedQuery) return [];

  return messages.flatMap((message, index) => {
    if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'thought') return [];
    let count = 0;
    let offset = message.content.toLowerCase().indexOf(normalizedQuery);
    while (offset >= 0) {
      count += 1;
      offset = message.content.toLowerCase().indexOf(normalizedQuery, offset + normalizedQuery.length);
    }
    return Array.from({ length: count }, (_, occurrence) => ({ messageIndex: index, occurrence }));
  });
};

const useAutoScroll = (messages: AcpMessage[], isProcessing: boolean, agentId: string, storage?: AcpStorage) => {
  const contentRef = usePersistedScroll<HTMLDivElement>('agent-session-' + agentId, 'session', [], storage);
  const innerRef = useRef<HTMLDivElement>(null);
  const autoScrollEnabledRef = useRef(true);
  const lastScrollTopRef = useRef<number>(0);
  const lastTouchYRef = useRef<number | null>(null);
  const pointerScrollStartRef = useRef<number | null>(null);
  const userScrollUpIntentRef = useRef(false);
  const isProgrammaticScrollRef = useRef(false);
  const pendingAutoScrollRafRef = useRef<number | null>(null);
  const forceScrollAfterUpdateRef = useRef(false);
  const followBottomRafRef = useRef<number | null>(null);
  const wasProcessingRef = useRef(isProcessing);
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(true);

  const checkIfScrolledToBottom = (element: HTMLElement): boolean => {
    if (element.clientHeight === 0) return false;
    return element.scrollHeight - element.scrollTop - element.clientHeight <= 48;
  };

  const setAutoScroll = (enabled: boolean) => {
    autoScrollEnabledRef.current = enabled;
    setAutoScrollEnabled((prev) => (prev === enabled ? prev : enabled));
  };

  const stopFollowBottom = useCallback(() => {
    if (followBottomRafRef.current !== null) {
      cancelAnimationFrame(followBottomRafRef.current);
      followBottomRafRef.current = null;
    }
  }, []);

  // Stable identity: it is passed down to memoized message rows, which re-render when it changes.
  const disableAutoScrollImmediately = useCallback(() => {
    autoScrollEnabledRef.current = false;
    stopFollowBottom();
    setAutoScrollEnabled((prev) => (prev ? false : prev));
  }, [stopFollowBottom]);

  const scrollToBottom = (behavior: ScrollBehavior = 'auto') => {
    const element = contentRef.current;
    if (!element) return;

    isProgrammaticScrollRef.current = true;
    element.scrollTo({
      top: element.scrollHeight,
      behavior,
    });
    requestAnimationFrame(() => {
      lastScrollTopRef.current = element.scrollTop;
      isProgrammaticScrollRef.current = false;
    });
  };

  // Streaming follow: each frame closes a fraction of the gap to the bottom, so frequent
  // content updates glide instead of jumping. A gap larger than a viewport is a jump (session
  // opened, tab re-shown, history restored), not streaming growth, so it snaps. Stops when
  // auto-scroll is disabled or caught up.
  const followBottom = () => {
    if (followBottomRafRef.current !== null) return;

    const step = () => {
      const element = contentRef.current;
      if (!element || !autoScrollEnabledRef.current) {
        followBottomRafRef.current = null;
        return;
      }

      const prevScrollTop = element.scrollTop;
      const gap = element.scrollHeight - element.clientHeight - prevScrollTop;
      if (gap <= 0) {
        followBottomRafRef.current = null;
        return;
      }

      const isJump = gap > element.clientHeight;
      if (gap < 2 || isJump) {
        element.scrollTop = element.scrollHeight;
        lastScrollTopRef.current = element.scrollTop;
        followBottomRafRef.current = null;
        return;
      }

      element.scrollTop = prevScrollTop + Math.max(1, gap * FOLLOW_EASE);
      lastScrollTopRef.current = element.scrollTop;
      if (element.scrollTop <= prevScrollTop) {
        followBottomRafRef.current = null;
        return;
      }

      followBottomRafRef.current = requestAnimationFrame(step);
    };

    followBottomRafRef.current = requestAnimationFrame(step);
  };

  useEffect(() => {
    const contentElement = contentRef.current;
    if (!contentElement) return;

    // Scrolling up only counts as user intent when there is content above to scroll to.
    const canScrollUp = () => contentElement.scrollTop > 0;

    const noteUserScrollIntent = (event: WheelEvent) => {
      if (event.deltaY < 0 && canScrollUp()) {
        userScrollUpIntentRef.current = true;
        disableAutoScrollImmediately();
      }
    };

    const noteTouchStart = () => {
      userScrollUpIntentRef.current = false;
      lastTouchYRef.current = null;
    };

    const noteTouchMove = (event: TouchEvent) => {
      const currentY = event.touches[0]?.clientY;
      const previousY = lastTouchYRef.current;
      lastTouchYRef.current = currentY ?? null;

      if (currentY !== undefined && previousY !== null && currentY > previousY && canScrollUp()) {
        userScrollUpIntentRef.current = true;
        disableAutoScrollImmediately();
      }
    };

    const notePointerDown = (event: PointerEvent) => {
      if (event.target !== contentElement) {
        return;
      }

      pointerScrollStartRef.current = contentElement.scrollTop;
    };

    const notePointerUp = () => {
      pointerScrollStartRef.current = null;
    };

    const noteKeyboardScrollIntent = (event: KeyboardEvent) => {
      if (
        event.key === 'ArrowUp' ||
        event.key === 'PageUp' ||
        event.key === 'Home'
      ) {
        if (!canScrollUp()) return;
        userScrollUpIntentRef.current = true;
        disableAutoScrollImmediately();
      }
    };

    const handleScroll = () => {
      if (contentElement.clientHeight === 0 || contentElement.clientWidth === 0) {
        return;
      }
      // Browser reset on show (or the restore that follows it): not user intent, only keep the baseline.
      if (isScrollReportSuspended(contentElement)) {
        lastScrollTopRef.current = contentElement.scrollTop;
        return;
      }
      const currentScrollTop = contentElement.scrollTop;
      const delta = currentScrollTop - lastScrollTopRef.current;
      const scrollDirection = delta < -1 ? 'up' : delta > 1 ? 'down' : 'none';
      const isAtBottom = checkIfScrolledToBottom(contentElement);

      const pointerDraggedUp =
        pointerScrollStartRef.current !== null &&
        currentScrollTop < pointerScrollStartRef.current - 1;

      // Any user-initiated upward scroll pauses follow, even a few px from the bottom.
      // Unexplained upward movement (e.g. content shrinking) only counts away from the bottom.
      if (
        !isProgrammaticScrollRef.current &&
        scrollDirection === 'up' &&
        (userScrollUpIntentRef.current || pointerDraggedUp || (delta < -1 && !isAtBottom))
      ) {
        disableAutoScrollImmediately();
      }

      // Follow resumes only on a real downward move that ends at the bottom. Sub-pixel moves
      // ('none', e.g. a trackpad nudge up) must not re-enable follow, or the button flickers.
      if (isAtBottom && scrollDirection === 'down') {
        setAutoScroll(true);
      }

      userScrollUpIntentRef.current = false;
      lastScrollTopRef.current = currentScrollTop;
    };

    contentElement.addEventListener('wheel', noteUserScrollIntent, { passive: true });
    contentElement.addEventListener('touchstart', noteTouchStart, { passive: true });
    contentElement.addEventListener('touchmove', noteTouchMove, { passive: true });
    contentElement.addEventListener('pointerdown', notePointerDown);
    window.addEventListener('pointerup', notePointerUp);
    contentElement.addEventListener('keydown', noteKeyboardScrollIntent);
    contentElement.addEventListener('scroll', handleScroll);
    lastScrollTopRef.current = contentElement.scrollTop;
    return () => {
      contentElement.removeEventListener('wheel', noteUserScrollIntent);
      contentElement.removeEventListener('touchstart', noteTouchStart);
      contentElement.removeEventListener('touchmove', noteTouchMove);
      contentElement.removeEventListener('pointerdown', notePointerDown);
      window.removeEventListener('pointerup', notePointerUp);
      contentElement.removeEventListener('keydown', noteKeyboardScrollIntent);
      contentElement.removeEventListener('scroll', handleScroll);
    };
  }, []);

  const prevAgentIdRef = useRef(agentId);
  const isInitialSettleRef = useRef(true);

  useLayoutEffect(() => {
    prevAgentIdRef.current = agentId;
    isInitialSettleRef.current = true;

    if (contentRef.current && !hasPersistedScroll('agent-session-' + agentId)) {
      scrollToBottom('auto');
    }
  }, [agentId]);

  useEffect(() => {
    if (pendingAutoScrollRafRef.current !== null) {
      cancelAnimationFrame(pendingAutoScrollRafRef.current);
      pendingAutoScrollRafRef.current = null;
    }

    if (contentRef.current) {
      pendingAutoScrollRafRef.current = requestAnimationFrame(() => {
        pendingAutoScrollRafRef.current = null;
        if (!autoScrollEnabledRef.current) return;
        followBottom();
      });
    }
  }, [messages, isProcessing, agentId]);

  useLayoutEffect(() => {
    if (!forceScrollAfterUpdateRef.current) return;

    forceScrollAfterUpdateRef.current = false;
    scrollToBottom('auto');
  }, [messages, isProcessing]);

  useEffect(() => {
    const justFinishedProcessing = wasProcessingRef.current && !isProcessing;
    wasProcessingRef.current = isProcessing;
    if (!justFinishedProcessing || !autoScrollEnabledRef.current) return;

    let settleRaf = 0;
    const scrollAfterLayoutSettles = () => {
      settleRaf = requestAnimationFrame(() => {
        if (autoScrollEnabledRef.current) {
          scrollToBottom('auto');
        }
      });
    };

    settleRaf = requestAnimationFrame(scrollAfterLayoutSettles);
    return () => cancelAnimationFrame(settleRaf);
  }, [isProcessing]);

  useEffect(() => {
    const innerElement = innerRef.current;
    if (!innerElement) return;

    const observer = new ResizeObserver(() => {
      if (!autoScrollEnabledRef.current) return;
      followBottom();
    });

    observer.observe(innerElement);
    return () => {
      observer.disconnect();
      stopFollowBottom();
    };
  }, [agentId]);

  const enableAutoScroll = () => {
    forceScrollAfterUpdateRef.current = true;
    setAutoScroll(true);

    requestAnimationFrame(() => {
      scrollToBottom('smooth');
    });
  };

  useEffect(() => () => {
    if (pendingAutoScrollRafRef.current !== null) {
      cancelAnimationFrame(pendingAutoScrollRafRef.current);
      pendingAutoScrollRafRef.current = null;
    }
  }, []);

  // Every scrollTop write that isn't the user's (scrollToBottom, followBottom, row measurement) must move
  // the baseline too. The scroll handler reads movement against it, and an unsynced move looks like a scroll up.
  const syncScrollBaseline = useCallback(() => {
    lastScrollTopRef.current = contentRef.current?.scrollTop ?? 0;
  }, [contentRef]);

  return {
    contentRef,
    innerRef,
    autoScrollEnabled,
    enableAutoScroll,
    disableAutoScroll: disableAutoScrollImmediately,
    syncScrollBaseline,
  };
};

const useExpandableItems = () => {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const toggle = useCallback((index: number) => {
    setExpanded((prev) => {
      const newSet = new Set(prev);
      newSet.has(index) ? newSet.delete(index) : newSet.add(index);
      return newSet;
    });
  }, []);

  return { expanded, toggle };
};

export type AcpEmptyStateRenderProps = {
  onSelectTemplate: (template: AgentPromptTemplate, sendImmediately?: boolean) => void;
  onOpenSettings?: () => void;
  agentTitle?: string;
  agentId?: string;
  agentAuthors?: string[];
};

export interface AgentSessionProps {
  agentId: string;
  title: string;
  agentAuthors?: string[];
  projectName?: string;
  projectPath?: string;
  isConnected: boolean;
  isProcessing?: boolean;
  isStarting?: boolean;
  startError?: string;
  messages: AcpMessage[];
  queue?: AcpQueuedMessage[];
  onUpdateQueueItem?: (agentId: string, itemId: string, prompt: string) => void;
  onRemoveQueueItem?: (agentId: string, itemId: string) => void;
  onMoveQueueItem?: (agentId: string, itemId: string, direction: 'up' | 'down') => void;
  onSendQueueItemNow?: (agentId: string, itemId: string) => void;
  modelSelector?: Omit<AcpModelSelectorMessage, 'role'>;
  reasoningSelector?: Omit<AcpReasoningSelectorMessage, 'role'>;
  contextUsage?: Omit<AcpContextUsageMessage, 'role'>;
  availableCommands?: AcpAvailableCommand[];
  getOpenFiles?: () => OpenFileInfo[];
  getRootFiles?: () => WorkspaceFileInfo[];
  onSearchFiles?: (query: string) => Promise<FileSearchResult[]>;
  authRequired?: {
    methods: Array<{ id: string; name: string; description?: string }>;
  };
  isAuthenticating?: boolean;
  pendingAuthMethod?: string;
  onAuthenticate?: (agentId: string, methodId: string) => void;
  onFocusPane: () => void;
  onSendPrompt: (agentId: string, prompt: string, attachments?: AcpPromptAttachment[]) => void;
  onCancelPrompt: (agentId: string) => void;
  onUndoPrompt: (agentId: string, checkpointId?: string, prompt?: string) => void;
  onCloseAgent: (agentId: string) => void;
  onSelectModel?: (agentId: string, option: AcpSelectOption) => void;
  onSelectReasoning?: (agentId: string, option: AcpSelectOption) => void;
  onOpenFile?: (path: string, line?: number, column?: number) => void;
  onOpenFileDiff?: (path: string, line?: number, column?: number) => void;
  onOpenSettings?: () => void;
  onGetToolOutput?: (toolId: string, sessionId?: string) => Promise<string | null>;
  components?: AcpCustomComponents;
  emptyState?: React.ReactNode | ((props: AcpEmptyStateRenderProps) => React.ReactNode);
  storage?: AcpStorage;
  storagePrefix?: string;
}

export type AcpSessionProps = AgentSessionProps;

const AgentSessionComponent: React.FC<AgentSessionProps> = ({
  components,
  emptyState,
  storage,
  storagePrefix,
  agentId,
  title,
  agentAuthors,
  projectName,
  projectPath,
  isConnected,
  isProcessing = false,
  isStarting = false,
  startError,
  messages,
  queue,
  onUpdateQueueItem,
  onRemoveQueueItem,
  onMoveQueueItem,
  onSendQueueItemNow,
  modelSelector,
  reasoningSelector,
  contextUsage,
  availableCommands,
  getOpenFiles,
  getRootFiles,
  onSearchFiles,
  authRequired,
  isAuthenticating = false,
  pendingAuthMethod: _pendingAuthMethod,
  onAuthenticate,
  onFocusPane,
  onSendPrompt,
  onCancelPrompt,
  onUndoPrompt,
  onCloseAgent,
  onSelectModel,
  onSelectReasoning,
  onOpenFile,
  onOpenFileDiff,
  onOpenSettings,
  onGetToolOutput,
}) => {
  const sessionRef = useRef<HTMLDivElement>(null);
  const Avatar = components?.Avatar ?? AcpAvatar;
  const effectiveStorage = storage ?? defaultStorage;
  const draftsStorageKey = storagePrefix
    ? `${storagePrefix}:${ACP_INPUT_DRAFTS_STORAGE_KEY}`
    : ACP_INPUT_DRAFTS_STORAGE_KEY;

  const searchInputRef = useRef<HTMLInputElement>(null);
  const pointerInsideRef = useRef(false);
  const doubleEscapeRef = useRef<DoubleEscapeTracker | null>(null);
  const getDoubleEscapeTracker = () => {
    if (!doubleEscapeRef.current) {
      doubleEscapeRef.current = new DoubleEscapeTracker(DOUBLE_ESCAPE_WINDOW_MS);
    }
    return doubleEscapeRef.current;
  };
  const doubleEscapeHintTimerRef = useRef<number | null>(null);
  const [doubleEscapeArmed, setDoubleEscapeArmed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentSearchMatch, setCurrentSearchMatch] = useState(0);
  const [searchRenderVersion, setSearchRenderVersion] = useState(0);
  const [inputValues, setInputValues] = useState<Record<string, string>>(() => {
    const savedDrafts = loadItem<Record<string, unknown>>(effectiveStorage, draftsStorageKey, {});
    if (!savedDrafts || typeof savedDrafts !== 'object') {
      return {};
    }

    return Object.fromEntries(
      Object.entries(savedDrafts).filter(([, value]) => typeof value === 'string'),
    ) as Record<string, string>;
  });
  const { expanded: expandedToolCalls, toggle: toggleToolCall } = useExpandableItems();
  const { expanded: expandedToolResults, toggle: toggleToolResult } = useExpandableItems();
  const { expanded: expandedThoughts, toggle: toggleThought } = useExpandableItems();
  const {
    contentRef,
    innerRef,
    autoScrollEnabled,
    enableAutoScroll,
    disableAutoScroll,
    syncScrollBaseline,
  } = useAutoScroll(messages, isProcessing, agentId, effectiveStorage);

  // Pulses the scroll-to-bottom button while the working agent avatar is scrolled out of view.
  const [workingAvatarOffscreen, setWorkingAvatarOffscreen] = useState(false);
  useEffect(() => {
    const scroller = contentRef.current;
    const avatar = scroller?.querySelector<HTMLElement>('.acp-turn-agent-working .acp-turn-avatar');
    if (!scroller || !avatar) {
      setWorkingAvatarOffscreen(false);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => setWorkingAvatarOffscreen(!entry.isIntersecting),
      { root: scroller },
    );
    observer.observe(avatar);
    return () => observer.disconnect();
  }, [contentRef, messages, isProcessing, agentId, autoScrollEnabled]);

  const searchMatches = useMemo(
    () => findTextMatches(messages, searchOpen ? searchQuery : ''),
    [messages, searchOpen, searchQuery],
  );
  const activeSearchMessageIndex = searchMatches[currentSearchMatch]?.messageIndex;
  const activeOccurrence = searchMatches[currentSearchMatch]?.occurrence ?? 0;
  const handleWorkGroupExpansionChange = useCallback(() => {
    disableAutoScroll();
    setSearchRenderVersion((version) => version + 1);
  }, [disableAutoScroll]);

  const handleToggleToolCall = useCallback((index: number) => {
    disableAutoScroll();
    toggleToolCall(index);
  }, [disableAutoScroll, toggleToolCall]);

  const handleToggleToolResult = useCallback((index: number) => {
    disableAutoScroll();
    toggleToolResult(index);
  }, [disableAutoScroll, toggleToolResult]);

  const handleToggleThought = useCallback((index: number) => {
    disableAutoScroll();
    toggleThought(index);
  }, [disableAutoScroll, toggleThought]);

  useEffect(() => {
    if (searchMatches.length === 0 || currentSearchMatch < searchMatches.length) return;
    setCurrentSearchMatch(0);
  }, [currentSearchMatch, searchMatches.length]);

  const searchExpandedThoughts = useMemo(() => {
    if (activeSearchMessageIndex === undefined || messages[activeSearchMessageIndex]?.role !== 'thought') {
      return expandedThoughts;
    }
    return new Set([...expandedThoughts, activeSearchMessageIndex]);
  }, [activeSearchMessageIndex, expandedThoughts, messages]);

  const moveSearch = useCallback((direction: number) => {
    if (searchMatches.length === 0) return;
    disableAutoScroll();
    setCurrentSearchMatch((current) => (
      (current + direction + searchMatches.length) % searchMatches.length
    ));
  }, [disableAutoScroll, searchMatches.length]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
  }, []);

  const openSearch = useCallback(() => {
    const selectedText = window.getSelection()?.toString().trim();
    if (selectedText) {
      disableAutoScroll();
      setSearchQuery(selectedText);
      setCurrentSearchMatch(0);
    }
    setSearchOpen(true);
  }, [disableAutoScroll]);

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [searchOpen]);

  const resetDoubleEscape = useCallback(() => {
    doubleEscapeRef.current?.reset();
    if (doubleEscapeHintTimerRef.current !== null) {
      window.clearTimeout(doubleEscapeHintTimerRef.current);
      doubleEscapeHintTimerRef.current = null;
    }
    setDoubleEscapeArmed((prev) => (prev ? false : prev));
  }, []);

  useEffect(() => () => {
    if (doubleEscapeHintTimerRef.current !== null) {
      window.clearTimeout(doubleEscapeHintTimerRef.current);
      doubleEscapeHintTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isProcessing || !isConnected || authRequired || searchOpen) {
      resetDoubleEscape();
    }
  }, [isProcessing, isConnected, authRequired, searchOpen, resetDoubleEscape]);

  useEffect(() => {
    resetDoubleEscape();
  }, [agentId, resetDoubleEscape]);

  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      const root = sessionRef.current;
      const isThisSessionActive = pointerInsideRef.current || !!root?.contains(document.activeElement);

      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        if (!isThisSessionActive) return;
        event.preventDefault();
        event.stopPropagation();
        openSearch();
        return;
      }

      if (event.key === 'Escape' && searchOpen && root?.contains(document.activeElement)) {
        event.preventDefault();
        event.stopPropagation();
        resetDoubleEscape();
        closeSearch();
        root.focus({ preventScroll: true });
      }
    };

    window.addEventListener('keydown', handleFindShortcut, true);
    return () => window.removeEventListener('keydown', handleFindShortcut, true);
  }, [closeSearch, openSearch, resetDoubleEscape, searchOpen]);

  useEffect(() => {
    const clearHighlights = () => {
      CSS.highlights.delete('acp-search-match');
      CSS.highlights.delete('acp-search-current');
    };

    if (activeSearchMessageIndex === undefined || !searchQuery) {
      clearHighlights();
      return;
    }

    // Highlights only cover mounted messages, so repaint whenever rows mount or unmount while
    // scrolling or streaming. Only the first paint scrolls to the active match.
    const paint = (scrollToMatch: boolean) => {
      const messageTargets = innerRef.current
        ? Array.from(innerRef.current.querySelectorAll<HTMLElement>('[data-message-index]'))
        : [];
      if (messageTargets.length === 0) {
        clearHighlights();
        return;
      }

      const query = searchQuery.toLowerCase();
      const ranges: Range[] = [];
      let currentRange: Range | undefined;

      for (const target of messageTargets) {
        const messageIndex = Number(target.dataset.messageIndex);
        const targetRanges: Range[] = [];
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node) {
          // Do not search text that is present in the DOM but is not visible.
          // ACP messages contain collapsed/auxiliary controls whose text can
          // otherwise produce a misleading highlight.
          const parent = node.parentElement;
          const isVisible = !!parent && parent.getClientRects().length > 0;
          const text = isVisible ? node.textContent?.toLowerCase() ?? '' : '';
          let offset = text.indexOf(query);
          while (offset >= 0) {
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + query.length);
            targetRanges.push(range);
            offset = text.indexOf(query, offset + query.length);
          }
          node = walker.nextNode();
        }

        if (messageIndex === activeSearchMessageIndex) {
          currentRange = targetRanges[activeOccurrence];
        }
        ranges.push(...targetRanges);
      }
      clearHighlights();
      CSS.highlights.set('acp-search-match', new Highlight(...ranges));
      if (currentRange) {
        CSS.highlights.set('acp-search-current', new Highlight(currentRange));
      }

      if (!scrollToMatch) return;
      const scroller = contentRef.current;
      if (scroller) {
        const activeTarget = messageTargets.find(
          (target) => Number(target.dataset.messageIndex) === activeSearchMessageIndex,
        );
        const matchRect = (currentRange ?? activeTarget)?.getBoundingClientRect();
        if (!matchRect) return;
        const scrollerRect = scroller.getBoundingClientRect();
        scroller.scrollTo({
          top: scroller.scrollTop + matchRect.top - scrollerRect.top
            - (scroller.clientHeight - matchRect.height) / 2,
          behavior: 'auto',
        });
      }
    };

    const frame = requestAnimationFrame(() => paint(true));
    let repaintFrame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(repaintFrame);
      repaintFrame = requestAnimationFrame(() => paint(false));
    });
    if (innerRef.current) {
      observer.observe(innerRef.current, { childList: true, subtree: true, characterData: true });
    }

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(repaintFrame);
      observer.disconnect();
      clearHighlights();
    };
  }, [activeOccurrence, activeSearchMessageIndex, contentRef, innerRef, searchQuery, searchRenderVersion]);

  const handleUndoMessage = useCallback(
    (message: AcpMessage) => {
      if (message.role !== 'user') return;
      onUndoPrompt(agentId, message.checkpoint_id, message.content);
    },
    [agentId, onUndoPrompt],
  );

  const inputValue = inputValues[agentId] ?? '';

  useEffect(() => {
    const nonEmptyDrafts = Object.fromEntries(
      Object.entries(inputValues).filter(([, draft]) => draft.length > 0),
    );
    saveItem(effectiveStorage, draftsStorageKey, nonEmptyDrafts);
  }, [inputValues, effectiveStorage, draftsStorageKey]);

  const handleInputChange = useCallback((value: string) => {
    setInputValues((prev) => {
      if ((prev[agentId] ?? '') === value) {
        return prev;
      }

      return {
        ...prev,
        [agentId]: value,
      };
    });
  }, [agentId]);

  const handleSend = useCallback((attachments: AcpPromptAttachment[] = [], promptOverride?: string) => {
    const finalPrompt = promptOverride !== undefined ? promptOverride : inputValue.trim();
    if ((finalPrompt || attachments.length > 0) && isConnected && !isStarting) {
      enableAutoScroll();
      onSendPrompt(agentId, finalPrompt, attachments);
      setInputValues((prev) => {
        if ((prev[agentId] ?? '') === '') {
          return prev;
        }

        return {
          ...prev,
          [agentId]: '',
        };
      });
    }
  }, [agentId, enableAutoScroll, inputValue, isConnected, isStarting, onSendPrompt]);

  // useEvent keeps the identity stable; handleSend changes on every keystroke (it reads the draft).
  const handleSelectTemplate = useEvent((template: AgentPromptTemplate, sendImmediately = true) => {
    const promptText = (template.text || template.prompt || template.label || template.title || '').trim();
    if (!promptText) return;
    if (sendImmediately && isConnected && !isStarting && !isProcessing) {
      handleSend([], promptText);
    } else {
      handleInputChange(promptText);
    }
  });

  const renderedEmptyState = useMemo(() => {
    if (typeof emptyState === 'function') {
      return emptyState({
        onSelectTemplate: handleSelectTemplate,
        onOpenSettings,
        agentTitle: title,
        agentId,
        agentAuthors,
      });
    }
    return emptyState;
  }, [emptyState, handleSelectTemplate, onOpenSettings, title, agentId, agentAuthors]);

  const handleCheckMessagesSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      if (selectionQuoteStore.get()?.source === 'agent') {
        selectionQuoteStore.clear();
      }
      return;
    }

    const container = contentRef.current;
    if (!container || !sel.anchorNode || !container.contains(sel.anchorNode)) {
      const current = selectionQuoteStore.get();
      if (current?.id?.startsWith(`agent:${agentId}:`)) {
        selectionQuoteStore.clear();
      }
      return;
    }

    const text = sel.toString().trim();
    if (text.length >= 2) {
      const anchorEl = sel.anchorNode.nodeType === Node.ELEMENT_NODE
        ? (sel.anchorNode as HTMLElement)
        : sel.anchorNode.parentElement;
      const isUser = Boolean(anchorEl?.closest('.acp-message-user'));

      selectionQuoteStore.set({
        id: `agent:${agentId}:${isUser ? 'user' : 'assistant'}`,
        text,
        source: 'agent',
        label: isUser ? 'Quote from You' : `Quote from ${title}`,
      });
    } else {
      if (selectionQuoteStore.get()?.source === 'agent') {
        selectionQuoteStore.clear();
      }
    }
  }, [agentId, title]);

  useEffect(() => {
    document.addEventListener('selectionchange', handleCheckMessagesSelection);
    return () => {
      document.removeEventListener('selectionchange', handleCheckMessagesSelection);
    };
  }, [handleCheckMessagesSelection]);

  const [isClosing, setIsClosing] = useState(false);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setIsClosing(false);
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, [agentId]);

  const handleCancel = useCallback(() => {
    resetDoubleEscape();
    onCancelPrompt(agentId);
  }, [agentId, onCancelPrompt, resetDoubleEscape]);

  const handleSessionKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLSelectElement) {
      resetDoubleEscape();
      return;
    }

    const tracker = getDoubleEscapeTracker();
    const action = tracker.handleKeyDown(
      {
        key: event.key,
        repeat: event.repeat,
        defaultPrevented: event.defaultPrevented || event.nativeEvent.defaultPrevented,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        isComposing: event.nativeEvent.isComposing,
        keyCode: event.keyCode,
      },
      {
        isProcessing: isProcessing && !isStarting,
        isConnected: isConnected && !authRequired,
        hasOpenOverlay: searchOpen || hasBlockingOverlay(sessionRef.current),
      },
      performance.now(),
    );

    if (action === 'armed') {
      setDoubleEscapeArmed(true);
      if (doubleEscapeHintTimerRef.current !== null) {
        window.clearTimeout(doubleEscapeHintTimerRef.current);
      }
      doubleEscapeHintTimerRef.current = window.setTimeout(() => {
        doubleEscapeHintTimerRef.current = null;
        doubleEscapeRef.current?.reset();
        setDoubleEscapeArmed(false);
      }, DOUBLE_ESCAPE_WINDOW_MS);
    } else if (action === 'triggered') {
      event.preventDefault();
      handleCancel();
    } else if (action === 'reset') {
      resetDoubleEscape();
    }
  }, [authRequired, handleCancel, isConnected, isProcessing, isStarting, resetDoubleEscape, searchOpen]);

  const handleCloseAgent = useCallback(() => {
    if (isClosing) return;
    setIsClosing(true);
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      onCloseAgent(agentId);
    }, 180);
  }, [agentId, onCloseAgent, isClosing]);

  const handleSelectModel = useCallback((option: AcpSelectOption) => {
    onSelectModel?.(agentId, option);
  }, [agentId, onSelectModel]);

  const handleSelectReasoning = useCallback((option: AcpSelectOption) => {
    onSelectReasoning?.(agentId, option);
  }, [agentId, onSelectReasoning]);

  return (
    <AcpComponentsContext.Provider value={components || {}}>
      <div
        ref={sessionRef}
        className={`acp-session ${isClosing ? 'is-closing' : ''}`}
        tabIndex={-1}
        onKeyDown={handleSessionKeyDown}
        onMouseDown={onFocusPane}
        onMouseEnter={() => { pointerInsideRef.current = true; }}
        onMouseLeave={() => { pointerInsideRef.current = false; }}
      >
      {authRequired && !isStarting && (
        <div className="acp-auth-banner" role="region" aria-label="Authentication required">
          <div className="acp-auth-header">
            <div className="acp-auth-icon">
              {isAuthenticating ? (
                <div className="acp-auth-spinner" />
              ) : (
                <AcpIcons.Lock />
              )}
            </div>
            <div className="acp-auth-info">
              <div className="acp-auth-title">
                {isAuthenticating
                  ? `Authenticating to ${title}…`
                  : `Authenticate to ${title}`}
              </div>
              <div className="acp-auth-description">
                {isAuthenticating
                  ? 'Please complete sign-in in your browser, or wait for authentication to finish.'
                  : 'Authentication is required to use this agent. Choose an authentication method below:'}
              </div>
            </div>
          </div>
          {!isAuthenticating && (
            <div className="acp-auth-actions">
              {authRequired.methods.map((method, index) => (
                <button
                  key={method.id}
                  className={`acp-auth-btn${index === 0 ? ' primary' : ''}`}
                  onClick={() => onAuthenticate?.(agentId, method.id)}
                  title={method.description}
                  disabled={isAuthenticating}
                >
                  {method.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="acp-session-content">
        {searchOpen ? (
          <div className="acp-search-bar" role="search">
            <AcpIcons.Search />
            <input
              ref={searchInputRef}
              className="acp-search-input"
              type="text"
              value={searchQuery}
              placeholder="Find in conversation"
              aria-label="Find in conversation"
              onChange={(event) => {
                disableAutoScroll();
                setCurrentSearchMatch(0);
                setSearchQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  moveSearch(event.shiftKey ? -1 : 1);
                }
              }}
            />
            <span className="acp-search-count" aria-live="polite">
              {searchQuery ? (
                searchMatches.length > 0
                  ? `${currentSearchMatch + 1} / ${searchMatches.length}`
                  : 'No results'
              ) : ''}
            </span>
            <button
              type="button"
              className="acp-search-action"
              onClick={() => moveSearch(-1)}
              disabled={searchMatches.length === 0}
              aria-label="Previous match"
              title="Previous match (Shift+Enter)"
            >
              <AcpIcons.ChevronUp />
            </button>
            <button
              type="button"
              className="acp-search-action"
              onClick={() => moveSearch(1)}
              disabled={searchMatches.length === 0}
              aria-label="Next match"
              title="Next match (Enter)"
            >
              <AcpIcons.ChevronDown />
            </button>
            <button
              type="button"
              className="acp-search-action"
              onClick={closeSearch}
              aria-label="Close search"
              title="Close search (Escape)"
            >
              <AcpIcons.CloseSmall />
            </button>
          </div>
        ) : null}
        <div
          className="acp-messages"
          ref={contentRef}
          onMouseUp={handleCheckMessagesSelection}
          onKeyUp={handleCheckMessagesSelection}
        >
          <div className="acp-messages-inner" ref={innerRef}>
            {isStarting && (
              <div className="acp-session-starting" role="status" aria-live="polite">
                <div className="acp-session-starting-content">
                  <div className="acp-session-starting-icon-container">
                    <Avatar type="agent" agentId={agentId} agentTitle={title} size={44} className="acp-session-starting-avatar" />
                  </div>
                  <div className="acp-session-starting-title">Starting {title}…</div>
                  <div className="acp-session-starting-status">Connecting to ACP server and preparing session</div>
                  <div className="acp-session-starting-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                </div>
              </div>
            )}
            {startError && (
              <div className="acp-session-starting acp-session-error" role="alert">
                <div className="acp-session-starting-content">
                  <div className="acp-session-starting-icon-container error">
                    <Avatar type="agent" agentId={agentId} agentTitle={title} size={42} className="acp-session-starting-avatar" />
                  </div>
                  <div className="acp-session-starting-title">Failed to start {title}</div>
                  <div className="acp-session-starting-status error-message">{startError}</div>
                  <button
                    type="button"
                    className="acp-auth-btn primary"
                    style={{ marginTop: 12 }}
                    onClick={() => onCloseAgent(agentId)}
                  >
                    Close
                  </button>
                </div>
              </div>
            )}
            {!isStarting && !startError && (
              <AcpMessages
                emptyState={renderedEmptyState}
                messages={messages}
                toolCalls={EMPTY_ARRAY}
                expandedToolCalls={expandedToolCalls}
                expandedToolResults={expandedToolResults}
                expandedThoughts={searchExpandedThoughts}
                activeSearchMessageIndex={activeSearchMessageIndex}
                scrollerRef={contentRef}
                onScrollPositionSet={syncScrollBaseline}
                onWorkGroupExpansionChange={handleWorkGroupExpansionChange}
                onUserMessageToggle={disableAutoScroll}
                onToggleToolCall={handleToggleToolCall}
                onToggleToolResult={handleToggleToolResult}
                onToggleThought={handleToggleThought}
                onUndoMessage={handleUndoMessage}
                onOpenFile={onOpenFile}
                onOpenFileDiff={onOpenFileDiff}
                onSelectTemplate={handleSelectTemplate}
                onOpenSettings={onOpenSettings}
                agentTitle={title}
                agentId={agentId}
                agentAuthors={agentAuthors}
                agentWorking={isProcessing}
                onGetToolOutput={onGetToolOutput}
              />
            )}

            <AcpInput
              value={inputValue}
              onChange={handleInputChange}
              onSend={handleSend}
              onCancel={handleCancel}
              agentLabel={title}
              projectName={projectName}
              projectPath={projectPath}
              onCloseAgent={handleCloseAgent}
              isConnected={isConnected && !authRequired}
              isStarting={isStarting}
              isProcessing={isProcessing}
              queue={queue}
              onUpdateQueueItem={onUpdateQueueItem ? (itemId, prompt) => onUpdateQueueItem(agentId, itemId, prompt) : undefined}
              onRemoveQueueItem={onRemoveQueueItem ? (itemId) => onRemoveQueueItem(agentId, itemId) : undefined}
              onMoveQueueItem={onMoveQueueItem ? (itemId, dir) => onMoveQueueItem(agentId, itemId, dir) : undefined}
              onSendQueueItemNow={onSendQueueItemNow ? (itemId) => onSendQueueItemNow(agentId, itemId) : undefined}
              modelSelector={modelSelector}
              reasoningSelector={reasoningSelector}
              contextUsage={contextUsage}
              availableCommands={availableCommands}
              getOpenFiles={getOpenFiles}
              getRootFiles={getRootFiles}
              onSearchFiles={onSearchFiles}
              onSelectModel={handleSelectModel}
              onSelectReasoning={handleSelectReasoning}
            />
          </div>
        </div>
        {doubleEscapeArmed && isProcessing && (
          <div className="acp-double-esc-hint" role="status" aria-live="polite">
            Press Esc again to stop
          </div>
        )}
        {!autoScrollEnabled && (
          <button
            className={`acp-scroll-to-bottom-btn${workingAvatarOffscreen ? ' acp-scroll-to-bottom-btn-pulse' : ''}`}
            onClick={enableAutoScroll}
            title="Enable auto-scroll"
            aria-label="Enable auto-scroll"
          >
            <AcpIcons.ScrollDown />
          </button>
        )}
      </div>
    </div>
    </AcpComponentsContext.Provider>
  );
};

export const AgentSession = React.memo(AgentSessionComponent);
export const AcpSession = AgentSession;
