/// <reference types="vite/client" />
import type { AgentDesktop } from '../src/ui-contract.js';

declare global {
  interface Window {
    agentDesktop?: AgentDesktop;
  }
}

export {};
