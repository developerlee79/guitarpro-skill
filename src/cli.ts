#!/usr/bin/env node
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import { OPERATIONS, explain } from './operations.js';

const USAGE = [
  "Usage: guitarpro.mjs <command> <<'JSON'",
  '{ "path": "song.gp" }',
  'JSON',
  '',
  'Commands:',
  ...OPERATIONS.map(({ name, title }) => `  ${name}  ${title}`),
  '  help <command>  Explain a command and its input',
].join('\n');

async function main([command, argument]: readonly string[]): Promise<string> {
  if (command === 'help' && argument) {
    const { description, schema } = find(argument);
    return `${description}\n\nInput as JSON:\n${JSON.stringify(z.toJSONSchema(schema), null, 2)}`;
  }
  if (!command || command === 'help') return USAGE;
  const { schema, run } = find(command);
  const input = schema.safeParse(parseJson(argument ?? (await text(process.stdin))));
  if (!input.success) throw new InputError(`The input of ${command} is not valid:\n${z.prettifyError(input.error)}`);
  return run(input.data as never);
}

class InputError extends Error {}

function find(name: string) {
  const operation = OPERATIONS.find((candidate) => candidate.name === name);
  if (!operation) throw new InputError(`There is no command "${name}".\n\n${USAGE}`);
  return operation;
}

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch (cause) {
    throw new InputError(`The input is not valid JSON: ${(cause as Error).message}`);
  }
}

try {
  console.log(await main(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof InputError ? error.message : explain(error));
  process.exitCode = 1;
}
