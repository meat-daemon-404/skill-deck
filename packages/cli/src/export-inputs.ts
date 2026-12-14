import fs from 'node:fs';

function key(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}`;
}

export function trackExportInputs() {
  const paths = new Set<string>();
  const identities = new Set<string>();

  function record(filename: string, realPath: string, stat: fs.BigIntStats): void {
    paths.add(filename);
    paths.add(realPath);
    if (stat.ino !== 0n) identities.add(key(stat));
  }

  // A selected alias might now point at another input. Add it before conversion;
  // never replace the paths and identities recorded on the original read handles.
  function includeCurrent(): void {
    // Snapshot the paths already observed, including configs with no servers.
    for (const filePath of [...paths]) {
      const current = fs.statSync(filePath, { bigint: true, throwIfNoEntry: false });
      if (current) record(filePath, fs.realpathSync.native(filePath), current);
    }
  }

  // Check actual file collisions, not directory names or matching skill contents.
  function check(dest: string, relativePath: string): void {
    if (!paths.size) return;
    const stat = fs.statSync(dest, { bigint: true, throwIfNoEntry: false });
    const alias = stat && (identities.has(key(stat)) || paths.has(fs.realpathSync.native(dest)));
    if (paths.has(dest) || alias) {
      throw new Error(
        `Error: Export destination ${relativePath} is also a scanned input. ` +
          'Narrow --path to the original sources, excluding previous exports, and use a separate --out directory.',
      );
    }
  }

  return { record, includeCurrent, check };
}
