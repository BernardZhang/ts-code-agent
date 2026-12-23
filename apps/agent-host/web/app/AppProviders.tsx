import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useMemo,
  type ReactNode,
} from 'react';
import {
  createDesktopActivityTransport,
  createDesktopTransport,
  createHostClient,
  createWebActivityTransport,
  createWebTransport,
  createWorkbenchQueryClient,
  TaskCacheCoordinator,
  type ActivityTransport,
  type HostClient,
} from '../api/index.js';
import { ActivityProvider } from '../features/activity/index.js';
import {
  createConversationStore,
  createModelPreferenceStore,
  createNavigationStore,
  ScopeKind,
  scopeKey,
  type ConversationStore,
  type ModelPreferenceStore,
  type NavigationStore,
} from '../stores/index.js';

const ReactQueryDevtools =
  import.meta.env.DEV && import.meta.env.MODE !== 'test'
    ? lazy(async () => {
        const mod = await import('@tanstack/react-query-devtools');
        return { default: mod.ReactQueryDevtools };
      })
    : null;

export interface WorkbenchContextValue {
  client: HostClient;
  queryClient: QueryClient;
  taskCache: TaskCacheCoordinator;
  navigationStore: NavigationStore;
  conversationStore: ConversationStore;
  modelStore: ModelPreferenceStore;
  isDesktop: boolean;
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

export function useWorkbench(): WorkbenchContextValue {
  const value = useContext(WorkbenchContext);
  if (!value) {
    throw new Error('useWorkbench must be used inside AppProviders.');
  }
  return value;
}

export interface AppProvidersProps {
  client?: HostClient;
  activityTransport?: ActivityTransport;
  queryClient?: QueryClient;
  taskCache?: TaskCacheCoordinator;
  navigationStore?: NavigationStore;
  conversationStore?: ConversationStore;
  modelStore?: ModelPreferenceStore;
  isDesktop?: boolean;
  children: ReactNode;
}

export function AppProviders({
  client: injectedClient,
  activityTransport: injectedActivityTransport,
  queryClient: injectedQueryClient,
  taskCache: injectedTaskCache,
  navigationStore: injectedNavigationStore,
  conversationStore: injectedConversationStore,
  modelStore: injectedModelStore,
  isDesktop: injectedIsDesktop,
  children,
}: AppProvidersProps) {
  const runtime = useMemo(() => {
    const desktopBridge =
      typeof window !== 'undefined' ? window.agentDesktop : undefined;
    const isDesktop = injectedIsDesktop ?? Boolean(desktopBridge);

    const queryClient = injectedQueryClient ?? createWorkbenchQueryClient();
    const taskCache = injectedTaskCache ?? new TaskCacheCoordinator();
    const navigationStore = injectedNavigationStore ?? createNavigationStore();
    const conversationStore =
      injectedConversationStore ?? createConversationStore();
    const modelStore = injectedModelStore ?? createModelPreferenceStore();

    let client = injectedClient;
    let activityTransport = injectedActivityTransport;

    if (!client || !activityTransport) {
      if (desktopBridge) {
        const transport = createDesktopTransport(desktopBridge);
        client = client ?? createHostClient(transport);
        activityTransport =
          activityTransport ?? createDesktopActivityTransport(transport);
      } else {
        const transport = createWebTransport();
        client = client ?? createHostClient(transport);
        activityTransport =
          activityTransport ??
          createWebActivityTransport(
            transport.ensureSession
              ? { ensureSession: transport.ensureSession }
              : {},
          );
      }
    }

    return {
      client,
      activityTransport,
      queryClient,
      taskCache,
      navigationStore,
      conversationStore,
      modelStore,
      isDesktop,
    };
  }, [
    injectedActivityTransport,
    injectedClient,
    injectedConversationStore,
    injectedIsDesktop,
    injectedModelStore,
    injectedNavigationStore,
    injectedQueryClient,
    injectedTaskCache,
  ]);

  const getFocusedTaskId = useMemo(
    () => () => {
      const loc = runtime.navigationStore.getState().location;
      return loc.kind === ScopeKind.TASK ? loc.taskId : null;
    },
    [runtime.navigationStore],
  );

  const isFocusedTaskRunning = useMemo(
    () => () => {
      const loc = runtime.navigationStore.getState().location;
      const conv = runtime.conversationStore.getState().byScope[scopeKey(loc)];
      return (
        conv?.activeRequestId !== null && conv?.activeRequestId !== undefined
      );
    },
    [runtime.conversationStore, runtime.navigationStore],
  );

  return (
    <WorkbenchContext.Provider value={runtime}>
      <QueryClientProvider client={runtime.queryClient}>
        <ActivityProvider
          transport={runtime.activityTransport}
          client={runtime.client}
          queryClient={runtime.queryClient}
          taskCache={runtime.taskCache}
          getFocusedTaskId={getFocusedTaskId}
          isFocusedTaskRunning={isFocusedTaskRunning}
        >
          {children}
        </ActivityProvider>
        {ReactQueryDevtools ? (
          <Suspense fallback={null}>
            <ReactQueryDevtools initialIsOpen={false} />
          </Suspense>
        ) : null}
      </QueryClientProvider>
    </WorkbenchContext.Provider>
  );
}
