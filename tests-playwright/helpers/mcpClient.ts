/**
 * An MCP client on a fresh Inka MCP server, started over stdio as an agent's
 * host does, driving its own headless admin against the mock API.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { URLS } from '../ports';

const SERVER = new URL('../../packages/inka-mcp/stdio.mjs', import.meta.url).pathname;

// A call loads an editor (and a preview loads the front end too); the SDK's
// default 60s per request is less than that under a loaded test machine.
export const CALL = { timeout: 170000 };

/**
 * `person`, when given, answers what the server puts to the person themselves
 * ('accept', 'decline' or 'cancel' to each question): the client then says it
 * can ask, as a host with a place to show a question does.
 */
export async function connect(env: Record<string, string>, person?: (question: string) => 'accept' | 'decline' | 'cancel'): Promise<Client> {
  const client = new Client({ name: 'mcp-server-spec', version: '0.0.1' }, { capabilities: person ? { elicitation: {} } : {} });
  if (person) client.setRequestHandler(ElicitRequestSchema, async ({ params }) => ({ action: person(params.message) }));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...process.env, INKA_ADMIN_URL: URLS.voltoSsr, ...env } as Record<string, string>,
  }));
  return client;
}
