import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Regression guard for Vercel serverless bundling:
// api/*.ts handlers must not import from outside api/ (`../...`) or from a
// subdirectory of api/ (`./sub/...`), and must not use `.ts` relative
// specifiers. Vercel's function bundler drops underscore-prefixed paths and
// traces outside-api/ imports inconsistently, causing runtime 500
// ERR_MODULE_NOT_FOUND errors even when local typecheck/test/build pass.

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'api');

const IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const SIDE_EFFECT_IMPORT_RE = /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;

function importPaths(source: string): string[] {
  const paths: string[] = [];
  for (const match of source.matchAll(IMPORT_RE)) paths.push(match[1]);
  for (const match of source.matchAll(DYNAMIC_IMPORT_RE)) paths.push(match[1]);
  for (const match of source.matchAll(SIDE_EFFECT_IMPORT_RE)) {
    paths.push(match[1]);
  }
  return paths;
}

function isDisallowedRelativeImport(p: string): boolean {
  if (!p.startsWith('.')) return false;
  if (p.startsWith('../')) return true;
  if (p.endsWith('.ts')) return true;
  const rest = p.slice(2);
  return rest.includes('/');
}

describe('Vercel api/ handler imports', () => {
  it('no api/*.ts handler imports outside api/, from a subdirectory, or with a .ts extension', () => {
    const files = readdirSync(API_DIR).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(files.length).toBeGreaterThan(0);

    const offenders: Array<{ file: string; bad: string[] }> = [];
    for (const file of files) {
      const source = readFileSync(join(API_DIR, file), 'utf8');
      const bad = importPaths(source).filter(isDisallowedRelativeImport);
      if (bad.length > 0) offenders.push({ file, bad });
    }

    expect(offenders).toEqual([]);
  });

  it('flags disallowed relative paths and allows node/bare imports', () => {
    expect(isDisallowedRelativeImport('../src/lib/auth.ts')).toBe(true);
    expect(isDisallowedRelativeImport('./_lib/auth')).toBe(true);
    expect(isDisallowedRelativeImport('./auth.ts')).toBe(true);
    expect(isDisallowedRelativeImport('node:crypto')).toBe(false);
  });
});
