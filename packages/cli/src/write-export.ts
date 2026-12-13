import fs from 'node:fs';
import path from 'node:path';
import type { ExportedFile } from '@skilldeck/core';

interface StagedFile {
  dest: string;
  next: string;
  backup?: string;
}

// Publish only complete files. A failed export must not leave an older plugin
// pointing at a mix of old and new skills. This is not a multi-writer lock.
export function writeExportFiles(outDir: string, files: ExportedFile[]): void {
  if (!files.length) return;
  const created: string[] = [];
  const published: StagedFile[] = [];
  let staging: string | undefined;

  function ensureDirectory(dir: string, kind: 'selected' | 'generated'): void {
    // Honor directory aliases in the user's --out (including e.g. /tmp).
    // Below that root each generated component must be a real directory.
    const stat = kind === 'selected' ? fs.statSync : fs.lstatSync;
    const entry = stat(dir, { throwIfNoEntry: false });
    if (entry?.isDirectory()) return;
    if (entry) throw new Error(`Expected an export directory, not a file or link: ${dir}`);
    const parent = path.dirname(dir);
    if (kind === 'selected' && parent !== dir) ensureDirectory(parent, kind);
    fs.mkdirSync(dir);
    created.push(dir);
  }

  function cleanup(): void {
    if (!staging) return;
    try {
      fs.rmSync(staging, { recursive: true });
    } catch (error) {
      console.warn(`Could not remove temporary export files at ${staging}: ${error}`);
    }
  }

  try {
    ensureDirectory(outDir, 'selected');
    const root = fs.realpathSync.native(outDir);
    staging = fs.mkdtempSync(path.join(root, '.skilldeck-export-'));
    const staged: StagedFile[] = [];
    for (const { relativePath, content } of files) {
      // Check each component below the selected output, not just the leaf.
      let dir = root;
      for (const part of relativePath.split('/').slice(0, -1)) {
        dir = path.join(dir, part);
        ensureDirectory(dir, 'generated');
      }
      const dest = path.join(root, relativePath);
      const old = fs.lstatSync(dest, { throwIfNoEntry: false });
      const next = path.join(staging, `new-${staged.length}`);
      let backup: string | undefined;
      if (old) {
        if (!old.isFile()) throw new Error(`Expected a regular export file: ${dest}`);
        fs.accessSync(dest, fs.constants.W_OK);
        backup = path.join(staging, `old-${staged.length}`);
        fs.copyFileSync(dest, backup, fs.constants.COPYFILE_FICLONE);
      }
      fs.writeFileSync(next, content, 'utf8');
      // A replacement must retain the original mode even under a stricter umask.
      if (old) fs.chmodSync(next, old.mode & 0o777);
      staged.push({ dest, next, backup });
    }

    // Publish the Antigravity manifest last without changing the reported order.
    if (files[0]?.relativePath === 'plugin.json') staged.push(staged.shift()!);
    for (const file of staged) {
      fs.renameSync(file.next, file.dest);
      published.push(file);
    }
  } catch (error) {
    const failures: string[] = [];
    for (const { dest, backup } of published.reverse()) {
      try {
        if (backup) fs.renameSync(backup, dest);
        else fs.unlinkSync(dest);
      } catch {
        failures.push(backup ? `restore ${backup} to ${dest}` : `remove ${dest}`);
      }
    }
    // Never discard the last recoverable copy if rollback itself failed.
    if (failures.length) throw new Error(`${error}. Rollback incomplete: ${failures.join('; ')}`);
    cleanup();
    for (const dir of created.reverse()) {
      try {
        fs.rmdirSync(dir);
      } catch (cleanupError) {
        console.warn(`Could not remove newly created directory ${dir}: ${cleanupError}`);
      }
    }
    throw error;
  }
  cleanup();
}
