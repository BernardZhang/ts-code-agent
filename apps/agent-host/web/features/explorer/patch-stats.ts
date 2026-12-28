export interface PatchLineStats {
  added: number;
  removed: number;
}

export function countPatchLines(diffSlice: string): PatchLineStats {
  if (!diffSlice) {
    return { added: 0, removed: 0 };
  }
  let added = 0;
  let removed = 0;
  for (const line of diffSlice.split('\n')) {
    if (
      line.startsWith('+++') ||
      line.startsWith('---') ||
      line.startsWith('diff --git ') ||
      line.startsWith('@@ ')
    ) {
      continue;
    }
    if (line.startsWith('+')) {
      added += 1;
    } else if (line.startsWith('-')) {
      removed += 1;
    }
  }
  return { added, removed };
}

export interface BreadcrumbPath {
  display: string;
  full: string;
}

export function formatBreadcrumbPath(
  path: string,
  maxSegments = 4,
): BreadcrumbPath {
  const segments = path.split('/').filter(Boolean);
  if (segments.length <= maxSegments) {
    return {
      display: segments.join(' / '),
      full: path,
    };
  }
  const tail = segments.slice(-maxSegments);
  return {
    display: `… / ${tail.join(' / ')}`,
    full: path,
  };
}

export function formatTabLabel(
  path: string,
  allPaths: readonly string[],
): string {
  const parts = path.split('/');
  const base = parts.at(-1) ?? path;
  const duplicates = allPaths.filter(
    (other) => (other.split('/').at(-1) ?? other) === base,
  );
  if (duplicates.length > 1 && parts.length >= 2) {
    return `${parts.at(-2)}/${base}`;
  }
  return base;
}
