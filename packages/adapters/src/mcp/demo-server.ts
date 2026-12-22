import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import {
  MCP_DEMO_TOOL,
  MCP_DEMO_RESOURCE,
  MCP_DEMO_PROMPT,
  mcpDemoInput,
} from './demo-contract.js';

const VERSION = '0.1.0';
const server = new McpServer({ name: 'ts-code-agent-demo', version: VERSION });
server.registerTool(
  MCP_DEMO_TOOL,
  {
    description: 'Return the version of the local MCP demo',
    inputSchema: mcpDemoInput,
  },
  ({ format }) => ({
    content: [
      {
        type: 'text',
        text:
          format === 'json' ? JSON.stringify({ version: VERSION }) : VERSION,
      },
    ],
  }),
);
server.registerResource(
  'version',
  MCP_DEMO_RESOURCE,
  { mimeType: 'text/plain' },
  (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'text/plain', text: VERSION }],
  }),
);
server.registerPrompt(
  MCP_DEMO_PROMPT,
  { description: 'Ask for the demo version' },
  () => ({
    messages: [
      {
        role: 'user',
        content: { type: 'text', text: 'Report the demo version.' },
      },
    ],
  }),
);
await server.connect(new StdioServerTransport());
