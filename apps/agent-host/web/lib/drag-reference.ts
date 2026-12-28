export const REFERENCE_DRAG_MIME = 'application/x-ts-code-agent-ref';

export function writeDraggedReferencePath(
  dataTransfer: DataTransfer | null,
  path: string,
): void {
  if (!dataTransfer || !path) {
    return;
  }
  dataTransfer.setData(REFERENCE_DRAG_MIME, path);
  dataTransfer.setData('text/plain', `@${path}`);
  dataTransfer.effectAllowed = 'copy';
}

export function hasDraggedReferencePath(
  dataTransfer: DataTransfer | null,
): boolean {
  if (!dataTransfer) {
    return false;
  }
  return Array.from(dataTransfer.types ?? []).includes(REFERENCE_DRAG_MIME);
}

export function readDraggedReferencePath(
  dataTransfer: DataTransfer | null,
): string | null {
  if (!dataTransfer) {
    return null;
  }
  const value = dataTransfer.getData(REFERENCE_DRAG_MIME).trim();
  return value.length > 0 ? value : null;
}
