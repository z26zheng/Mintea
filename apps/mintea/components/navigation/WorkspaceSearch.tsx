import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useRememberRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';
import { useAuth } from '../../lib/auth';
import { useIosDismissalRecovery } from '../../lib/useIosDismissalRecovery';
import { TabContent, useAccountAccess, useTabAccess } from '../../lib/accountAccessBoundary';
import { isWorkspaceSearchShortcut, type WorkspaceCommand } from '../../lib/workspaceCommands';
import { WorkspaceSearchPanel } from './WorkspaceSearchPanel';

type LauncherRef = RefObject<View | null>;
type ActivitySearch = { id: string; text: string; sessionScope: object; revision: number | undefined };
type Search = { open: (launcher?: LauncherRef) => boolean; visible: boolean; focused: boolean;
  consumeActivitySearch: (id: string) => string | undefined };
const SearchContext = createContext<Search | null>(null);
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const launcherIds = {
  sidebar: 'workspace-search-launcher',
  rail: 'workspace-search-launcher',
  overview: 'workspace-search-overview',
  more: 'workspace-search-more',
} as const;

type Closing = { command: WorkspaceCommand | null; activityQuery?: string };
type Phase = 'closed' | 'open' | Closing;

function workspaceFocusFallback() {
  return [
    document.getElementById(launcherIds.sidebar),
    document.getElementById(launcherIds.overview),
    document.getElementById(launcherIds.more),
    document.querySelector<HTMLElement>('a[aria-current="page"]'),
    document.getElementById('mintea-content'),
  ].find((node) => node?.getClientRects().length && !node.closest('[hidden],[inert],[aria-hidden="true"]'));
}

export function WorkspaceSearchProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const remember = useRememberRouteModal();
  const focused = useIsFocused();
  const { blocked, revision } = useTabAccess() ?? {};
  const { sessionScope, isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const monitor = access?.managed ? access.monitor : undefined;
  const accessRevision = access?.revision;
  const [phase, setPhase] = useState<Phase>('closed');
  const phaseRef = useRef<Phase>('closed');
  const launcherRef = useRef<LauncherRef | undefined>(undefined);
  const priorFocus = useRef<HTMLElement | null>(null);
  const afterDismiss = useRef<number | null>(null);
  const destinationFrame = useRef<number | null>(null);
  const available = useRef(false);
  const checking = useRef(false);
  const activeRevision = useRef(revision);
  const activeSession = useRef(sessionScope);
  // Activity waits for the profile and a fresh access check. Keep just the
  // latest query in memory until it is consumed, superseded or loses scope.
  const activitySearch = useRef<ActivitySearch | undefined>(undefined);
  const nextActivitySearch = useRef(0);

  const canOpenSimplefin = useCallback(() => Boolean(monitor?.verifiedScope() &&
    monitor.getSnapshot().revision === accessRevision && isCurrentSession()), [accessRevision, isCurrentSession, monitor]);

  const clearActivitySearch = useCallback(() => {
    activitySearch.current = undefined;
  }, []);
  const consumeActivitySearch = useCallback((id: string) => {
    const pending = activitySearch.current;
    if (!available.current || pending?.id !== id || pending.sessionScope !== sessionScope || pending.revision !== revision) return;
    clearActivitySearch();
    return pending.text;
  }, [clearActivitySearch, revision, sessionScope]);

  const cancelDestinationFocus = useCallback(() => {
    if (destinationFrame.current !== null) cancelAnimationFrame(destinationFrame.current);
    destinationFrame.current = null;
  }, []);

  const focusDestinationTab = useCallback((route: string, previous: HTMLElement | null, findEntry: boolean,
    selector = findEntry ? 'input[role="searchbox"]' : undefined) => {
    const source = document.getElementById('mintea-content');
    const deadline = performance.now() + 1500;
    const expectedRevision = activeRevision.current;
    function readDestination() {
      destinationFrame.current = null;
      if (activeRevision.current !== expectedRevision || document.visibilityState !== 'visible' ||
          performance.now() > deadline || document.querySelector('[aria-modal="true"]')) return;
      // Changing tabs can briefly hide the whole workspace while access is
      // checked. Wait only for this navigation in the same access revision.
      if (checking.current) {
        destinationFrame.current = requestAnimationFrame(readDestination);
        return;
      }
      if (!available.current) return;
      const current = document.getElementById('mintea-content');
      const destination = current?.dataset.workspaceRoute === route ? current : null;
      if (current && current !== source && !destination) return;
      // React Native Web may restore the Search opener when the dialog unmounts.
      // The page can take that focus, but leave any newer control alone.
      const target = selector ? destination?.querySelector(selector) : destination;
      if (focusReturnedControl({ opener: null, fallback: () => target, replaceFocus: previous }, document) !== 'wait') return;
      destinationFrame.current = requestAnimationFrame(readDestination);
    }
    destinationFrame.current = requestAnimationFrame(readDestination);
  }, []);

  const open = useCallback((launcher?: LauncherRef) => {
    if (!available.current || phaseRef.current !== 'closed' || afterDismiss.current !== null) return false;
    if (Platform.OS === 'web') {
      if (document.querySelector('[aria-modal="true"]')) return false;
      const active = document.activeElement;
      priorFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    cancelDestinationFocus();
    clearActivitySearch();
    launcherRef.current = launcher;
    phaseRef.current = 'open';
    setPhase('open');
    return true;
  }, [cancelDestinationFocus, clearActivitySearch]);

  const close = useCallback((command?: WorkspaceCommand, activityQuery?: string) => {
    if (phaseRef.current !== 'open' || (command?.id === 'simplefin-access' && !canOpenSimplefin())) return;
    const closing = { command: command ?? null, ...(activityQuery ? { activityQuery } : {}) };
    phaseRef.current = closing;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setPhase(closing);
  }, [canOpenSimplefin]);

  const reset = useCallback(() => {
    launcherRef.current = undefined;
    priorFocus.current = null;
    phaseRef.current = 'closed';
    setPhase('closed');
  }, []);

  useIosDismissalRecovery(typeof phase === 'object' ? phase : null, (closing) => {
    if (phaseRef.current === closing) reset();
  });

  const finishClose = useCallback((closing: Closing) => {
    if (phaseRef.current !== closing) return;
    const { command } = closing;
    const launcher = launcherRef.current;
    const previous = priorFocus.current;
    reset();
    if (!available.current) return;
    afterDismiss.current = requestAnimationFrame(() => {
      afterDismiss.current = null;
      if (phaseRef.current !== 'closed' || !available.current) return;
      if (command && (command.id !== 'simplefin-access' || canOpenSimplefin())) {
        const pathname = typeof command.href === 'string' ? command.href : command.href.pathname;
        if (pathname.startsWith('/(tabs)/')) {
          const planTask = pathname === '/(tabs)/plan' && typeof command.href !== 'string' ? command.href.params?.task : undefined;
          if (Platform.OS === 'web' && (planTask === 'recurring-contributions' || planTask === 'automated-savings')) {
            // The sidebar survives tab navigation and can receive focus again
            // when Search closes. Let the requested guide take that focus.
            const opener = launcher?.current;
            focusDestinationTab('plan', previous ?? (opener instanceof HTMLElement ? opener : null), false, `#${planTask}`);
          }
          if (Platform.OS === 'web' && command.id === 'overview-privacy') {
            focusDestinationTab('dashboard', previous, false, '#overview-privacy-control');
          }
          // Settings disclosures and other task-specific routes own their focus.
          const findEntry = command.id === 'find-transaction';
          if (Platform.OS === 'web' && (typeof command.href === 'string' || (findEntry && !closing.activityQuery))) {
            focusDestinationTab(pathname.slice('/(tabs)/'.length), previous, findEntry);
          }
          if (findEntry && closing.activityQuery) {
            const id = `workspace-${Date.now()}-${++nextActivitySearch.current}`;
            activitySearch.current = { id, text: closing.activityQuery, sessionScope: activeSession.current, revision: activeRevision.current };
            router.navigate({ pathname: '/(tabs)/transactions', params: { focusSearch: id } });
          } else router.navigate(command.href);
        } else {
          remember(command.href, launcher?.current ?? previous, workspaceFocusFallback);
          router.push(command.href);
        }
      } else if (Platform.OS === 'web') {
        const restored = focusReturnedControl({ opener: launcher?.current, fallback: () => previous }, document);
        if (restored === 'wait') {
          focusReturnedControl({ opener: null, fallback: workspaceFocusFallback }, document);
        }
      } else if (launcher?.current) {
        AccessibilityInfo.sendAccessibilityEvent(launcher.current, 'focus');
      }
    });
  }, [canOpenSimplefin, focusDestinationTab, remember, reset, router]);

  useLayoutEffect(() => {
    if (!focused || activeSession.current !== sessionScope || activeRevision.current !== revision) clearActivitySearch();
    if (!focused || activeRevision.current !== revision) cancelDestinationFocus();
    activeSession.current = sessionScope;
    activeRevision.current = revision;
    available.current = focused && !blocked;
    checking.current = focused && Boolean(blocked);
    return () => {
      // A scheduled read stops on unmount. A synchronous same-revision
      // recheck reinstates checking before the next frame.
      available.current = false;
      checking.current = false;
      // Access checks and suspended screens can remove the modal without a
      // dismissal callback. Retire its pending selection before resuming.
      if (phaseRef.current !== 'closed') {
        if (Platform.OS !== 'web') Keyboard.dismiss();
        reset();
      }
      if (afterDismiss.current !== null) {
        cancelAnimationFrame(afterDismiss.current);
        afterDismiss.current = null;
      }
    };
  }, [blocked, cancelDestinationFocus, clearActivitySearch, focused, reset, revision, sessionScope]);

  useEffect(() => {
    // Android does not provide Modal.onDismiss. The next frame is after the
    // non-animated modal is hidden, so a destination can present its own UI.
    if (Platform.OS !== 'android' || typeof phase !== 'object') return;
    const frame = requestAnimationFrame(() => finishClose(phase));
    return () => cancelAnimationFrame(frame);
  }, [finishClose, phase]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const shortcut = isWorkspaceSearchShortcut(event);
      if (phaseRef.current === 'open' && (event.key === 'Escape' || shortcut)) close();
      else if (!shortcut || !open()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    // React Native Web text fields stop keydown before it bubbles to window.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [close, focused, open]);

  return (
    <SearchContext.Provider value={{ open, visible: !blocked && phase === 'open', focused, consumeActivitySearch }}>
      {Platform.OS === 'web' && focused && !blocked && phase === 'closed' ? (
        <a className="mintea-skip" href="#mintea-content" onClick={(event) => {
          event.preventDefault();
          document.getElementById('mintea-content')?.focus({ preventScroll: true });
        }}>Skip to content</a>
      ) : null}
      {children}
      {blocked || !focused || phase === 'closed' ? null : (
        <TabContent><WorkspaceSearchPanel visible={phase === 'open'} close={() => close()}
          dismissed={() => { if (typeof phase === 'object') finishClose(phase); }} select={close} /></TabContent>
      )}
    </SearchContext.Provider>
  );
}

export function useWorkspaceActivitySearch() {
  return useContext(SearchContext)?.consumeActivitySearch;
}

export function WorkspaceSearchButton({ placement, short = false, horizontalRail = false }: {
  placement: keyof typeof launcherIds; short?: boolean; horizontalRail?: boolean;
}) {
  const search = useContext(SearchContext);
  const launcher = useRef<View>(null);
  const { colors } = useTheme();
  if (!search) return null;
  const compact = placement === 'rail';
  const inlineRail = compact && horizontalRail;
  const card = placement === 'more';
  const overview = placement === 'overview';
  const shortSidebar = short && placement === 'sidebar';
  const label = card ? 'Find pages or transactions' : 'Search';
  const web = Platform.OS === 'web';
  const shortcut = web && typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  const target = overview ? 'min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px]'
    : inlineRail ? 'min-h-[44px]' : 'min-h-11 ios:min-h-[44px] android:min-h-[48px]';
  const layout = overview ? 'max-w-full shrink flex-row items-center justify-center gap-1.5 rounded-full px-2 py-2'
    : inlineRail ? 'flex-row items-center gap-[6px] rounded-xl px-[7px] py-[4px]'
    : compact ? 'items-center justify-center gap-0.5 rounded-xl py-1'
    : shortSidebar ? 'min-w-0 flex-1 flex-row items-center justify-center gap-1.5 rounded-xl px-2'
    : card ? 'flex-row items-center gap-[8px] rounded-xl px-[12px] py-[8px]' : 'flex-row items-center gap-2 rounded-xl px-3';
  const surface = card || overview ? 'bg-white dark:bg-ink-900' : 'bg-ink-50 dark:bg-ink-800';
  const spacing = card ? 'mx-4 mb-[12px] min-h-[56px]' : overview || shortSidebar || inlineRail ? '' : short ? 'mb-1' : 'mb-4';

  return (
    <Pressable ref={launcher} nativeID={search.focused ? launcherIds[placement] : undefined}
      accessibilityRole="button" accessibilityLabel={card ? `${label} in Mintea` : 'Search Mintea'}
      accessibilityHint="Search by task, merchant, description or amount."
      accessibilityState={{ expanded: search.visible }} aria-expanded={search.visible}
      {...(web ? { 'aria-haspopup': 'dialog', 'aria-keyshortcuts': 'Meta+K Control+K' } : {})}
      onPress={() => { search.open(launcher); }}
      className={`${target} border border-ink-200 dark:border-ink-700 hover:bg-ink-100 dark:hover:bg-ink-700 ${focus} ${layout} ${surface} ${spacing}`}>
      <Ionicons name="search-outline" size={overview ? 18 : 20} color={colors.accent} accessible={false} aria-hidden />
      {overview && short ? null : compact ? <Text className={`min-w-0 text-ink-800 dark:text-ink-100 ${
        inlineRail ? 'shrink text-[0.6875rem] leading-[1.2] font-semibold web:[overflow-wrap:anywhere]' : 'text-[11px] font-medium'}`}>Search</Text> : (
        <Text className={`min-w-0 font-semibold text-ink-800 dark:text-ink-100 ${overview || shortSidebar ? 'shrink text-sm'
          : card ? 'flex-1 text-base web:!leading-[1.25] web:[overflow-wrap:anywhere]' : 'flex-1 text-sm'}`}>
          {label}
        </Text>
      )}
      {web && compact && !short && !inlineRail ? <Text aria-hidden className="text-[10px] text-ink-600 dark:text-ink-300">{shortcut}</Text> : null}
      {web && placement === 'sidebar' && !shortSidebar ? (
        <Text aria-hidden className="rounded-md border border-ink-200 px-1.5 py-0.5 text-xs font-medium text-ink-600 dark:border-ink-700 dark:text-ink-300">{shortcut}</Text>
      ) : null}
    </Pressable>
  );
}
