import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import {
  createConversationClient,
  type ConversationClient,
} from '../api/conversation-client.js';
import {
  createDesktopTransport,
  createHostClient,
  createWebTransport,
  createWorkbenchQueryClient,
  type HostClient,
} from '../api/index.js';
import {
  createSpeechClient,
  type SpeechClient,
} from '../features/conversation/speech-client.js';
import {
  createApprovalPolicyStore,
  type ApprovalPolicyStore,
} from '../stores/approval-policy-store.js';
import {
  createModelPreferenceStore,
  type ModelPreferenceStore,
} from '../stores/model-preference-store.js';

export interface WorkbenchServices {
  host: HostClient;
  conversationClient: ConversationClient;
  speechClient: SpeechClient;
  queryClient: QueryClient;
  modelStore: ModelPreferenceStore;
  approvalPolicyStore: ApprovalPolicyStore;
  isDesktop: boolean;
}

const WorkbenchServicesContext = createContext<WorkbenchServices | null>(null);

export function useWorkbenchServices(): WorkbenchServices {
  const value = useContext(WorkbenchServicesContext);
  if (!value) {
    throw new Error(
      'useWorkbenchServices must be used inside WorkbenchProvider.',
    );
  }
  return value;
}

export interface WorkbenchProviderProps {
  host?: HostClient;
  conversationClient?: ConversationClient;
  speechClient?: SpeechClient;
  queryClient?: QueryClient;
  modelStore?: ModelPreferenceStore;
  approvalPolicyStore?: ApprovalPolicyStore;
  isDesktop?: boolean;
  children: ReactNode;
}

export function WorkbenchProvider({
  host: injectedHost,
  conversationClient: injectedConversationClient,
  speechClient: injectedSpeechClient,
  queryClient: injectedQueryClient,
  modelStore: injectedModelStore,
  approvalPolicyStore: injectedApprovalPolicyStore,
  isDesktop: injectedIsDesktop,
  children,
}: WorkbenchProviderProps) {
  const services = useMemo<WorkbenchServices>(() => {
    const desktopBridge =
      typeof window !== 'undefined' ? window.agentDesktop : undefined;
    const isDesktop = injectedIsDesktop ?? Boolean(desktopBridge);
    const queryClient = injectedQueryClient ?? createWorkbenchQueryClient();
    const modelStore = injectedModelStore ?? createModelPreferenceStore();
    const approvalPolicyStore =
      injectedApprovalPolicyStore ?? createApprovalPolicyStore();

    if (injectedHost && injectedConversationClient && injectedSpeechClient) {
      return {
        host: injectedHost,
        conversationClient: injectedConversationClient,
        speechClient: injectedSpeechClient,
        queryClient,
        modelStore,
        approvalPolicyStore,
        isDesktop,
      };
    }

    const transport = desktopBridge
      ? createDesktopTransport(desktopBridge)
      : createWebTransport();
    return {
      host: injectedHost ?? createHostClient(transport),
      conversationClient:
        injectedConversationClient ?? createConversationClient(transport),
      speechClient: injectedSpeechClient ?? createSpeechClient(transport),
      queryClient,
      modelStore,
      approvalPolicyStore,
      isDesktop,
    };
  }, [
    injectedHost,
    injectedConversationClient,
    injectedSpeechClient,
    injectedQueryClient,
    injectedModelStore,
    injectedApprovalPolicyStore,
    injectedIsDesktop,
  ]);

  return (
    <QueryClientProvider client={services.queryClient}>
      <WorkbenchServicesContext.Provider value={services}>
        {children}
      </WorkbenchServicesContext.Provider>
    </QueryClientProvider>
  );
}
