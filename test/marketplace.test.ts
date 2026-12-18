import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const marketplace = readJson('.claude-plugin/marketplace.json');
const entries: { name: string; source: string }[] = marketplace.plugins;

test('marketplace keeps the name that install commands use', () => {
  expect(marketplace.name).toBe('guitarpro-skill');
});

test.each(entries.map((entry): [string, string] => [entry.name, entry.source]))(
  'marketplace entry %s points at a plugin of the same name with its skill',
  (name, source) => {
    expect(readJson(join(source, '.claude-plugin/plugin.json')).name).toBe(name);
    expect(existsSync(join(source, 'skills/guitarpro/SKILL.md'))).toBe(true);
    expect(existsSync(join(source, 'skills/guitarpro/scripts/guitarpro.mjs'))).toBe(true);
  },
);
