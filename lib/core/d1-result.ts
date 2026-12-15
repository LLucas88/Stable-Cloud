export function d1MutationApplied(result: {
  meta: { changes?: number | null };
}) {
  return Number(result.meta.changes ?? 0) >= 1;
}
