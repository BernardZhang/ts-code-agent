import { z } from 'zod';

export const MCP_DEMO_TOOL = 'demo_version';
export const MCP_DEMO_RESOURCE = 'demo://version';
export const MCP_DEMO_PROMPT = 'inspect_version';
export const mcpDemoInput = z.strictObject({
  format: z.enum(['plain', 'json']),
});
