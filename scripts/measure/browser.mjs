/**
 * Resolve Playwright for the measurement scripts in this folder.
 *
 * 🔴 Playwright is NOT a dependency of this repo and must not become one. These
 * scripts are run by hand, by a person checking a layout rule that no test in
 * the suite can see (jsdom has no layout engine). `npm test` is vitest only and
 * stays that way; nothing in CI runs anything in this folder.
 *
 * So Playwright is resolved from wherever the person running it has one:
 *
 *   1. $PLAYWRIGHT_MODULE  — an explicit path, if you need to point at one
 *   2. a normal import     — a local install, if this repo ever gains one
 *   3. the global install  — `npm i -g playwright`, which is what was used to
 *                            take the numbers in the design document
 *
 * If none of those resolve, it says how to get one rather than failing with a
 * module-not-found stack.
 */
import { execSync } from 'node:child_process';
import path from 'node:path';
import url from 'node:url';

async function tryImport(spec) {
  try {
    return await import(spec);
  } catch {
    return null;
  }
}

export async function playwright() {
  if (process.env.PLAYWRIGHT_MODULE) {
    const m = await tryImport(url.pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
    if (m) return m;
  }

  const local = await tryImport('playwright');
  if (local) return local;

  let globalRoot = null;
  try {
    globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
  } catch {
    // npm not on PATH; fall through to the message below.
  }
  if (globalRoot) {
    const entry = path.join(globalRoot, 'playwright', 'index.mjs');
    const m = await tryImport(url.pathToFileURL(entry).href);
    if (m) return m;
  }

  throw new Error(
    'Playwright not found. These scripts are run by hand and Playwright is deliberately ' +
      'not a dependency of this repo.\n' +
      '  npm i -g playwright && npx playwright install chromium\n' +
      'or set PLAYWRIGHT_MODULE to the index.mjs of an install you already have.',
  );
}

/** The file:// URL of a path relative to this folder, for `page.goto`. */
export function pageUrl(relative) {
  return url.pathToFileURL(path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), relative))
    .href;
}
