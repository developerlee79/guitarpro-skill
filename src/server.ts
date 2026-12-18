import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { INSTRUCTIONS } from './guide.js';
import { OPERATIONS, type Operation, explain } from './operations.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

function annotationsOf({ effect }: Operation) {
  return {
    readOnlyHint: effect === 'reads',
    destructiveHint: effect === 'replaces a brief',
    idempotentHint: effect !== 'adds a version',
    openWorldHint: false,
  };
}

export function createServer(): McpServer {
  const server = new McpServer({ name: 'guitarpro', version }, { instructions: INSTRUCTIONS });
  for (const operation of OPERATIONS) {
    const { name, title, description, schema, run } = operation;
    server.registerTool(
      name,
      { title, description, inputSchema: schema, annotations: annotationsOf(operation) },
      async (input) => {
        try {
          return { content: [{ type: 'text', text: await run(input as never) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: explain(error) }], isError: true };
        }
      },
    );
  }
  return server;
}
