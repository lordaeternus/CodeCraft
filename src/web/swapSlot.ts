export function swapSlot(
  slots: Record<string, number>, visibleIds: readonly string[], id: string, slot: number | null,
): Record<string, number> {
  const next = { ...slots };
  if (slot === null) {
    delete next[id];
    return next;
  }
  const previousSlot = Object.hasOwn(slots, id) ? slots[id] : undefined;
  const occupant = visibleIds.find(other => other !== id && slots[other] === slot);
  if (occupant !== undefined) {
    if (previousSlot === undefined) delete next[occupant];
    else next[occupant] = previousSlot;
  }
  return { ...next, [id]: slot };
}
