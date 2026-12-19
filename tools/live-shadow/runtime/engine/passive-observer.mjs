export function classify({full, direction, at, ttl, same, opposite}) {
  if (!full || !['inbound', 'outbound'].includes(direction)) return 'outside-scope';
  const available = pair => pair && Number.isFinite(pair.availableAt) &&
    Number.isFinite(pair.end) && pair.end <= pair.availableAt &&
    pair.availableAt <= at && pair.end >= at - ttl;
  if (available(opposite) && opposite.direction !== direction) return 'review-conflict';
  if (available(same) && same.direction === direction) return 'rejection-supported';
  return 'review-insufficient';
}
