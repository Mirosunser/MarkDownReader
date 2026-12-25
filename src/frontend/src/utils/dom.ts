export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function scrollToAnchorIn(
  container: HTMLElement | null,
  rawAnchor: string,
  behavior: ScrollBehavior = 'smooth',
): boolean {
  if (!container || !rawAnchor) return false;
  const candidates = [rawAnchor];
  const decoded = safeDecode(rawAnchor);
  if (decoded !== rawAnchor) candidates.push(decoded);
  for (const id of candidates) {
    if (!id) continue;
    const target = document.getElementById(id);
    if (target && (container === target || container.contains(target))) {
      target.scrollIntoView({ behavior, block: 'start' });
      return true;
    }
  }
  return false;
}
