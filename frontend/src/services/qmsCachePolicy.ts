/** Live authority must not be resurrected from a persisted or stale cache. */
export function isQmsLiveAuthority(value: string): boolean {
  return /(?:work[-/]inbox|authority[-/]workspace|audit[-/]programme|organogram|decision[-/]authorit|authority[-/]delegation|approval[-/]polic|register[-/]workspace|controlled-register|assignment[-/]eligibility|auditor[-/]eligibility|preparation[-/](?:readiness|context|revisions)|checklist[-/]bindings|checklist[-/]execution[-/]governance|live-audit-bindings|live-audit-checklist|checklist-execution-governance|audit[-/](?:session|activity)|audits\/[^/]+\/(?:session|activity)|approval[-/]authority|independence|active[-/]privilege)/i.test(value);
}

export function withoutQmsAuthority<T extends { clientState: { queries: Array<{ queryKey: readonly unknown[] }> } }>(client: T | undefined): T | undefined {
  if (!client) return client;
  return { ...client, clientState: { ...client.clientState, queries: client.clientState.queries.filter(
    (query) => !isQmsLiveAuthority(query.queryKey.map(String).join(":")),
  ) } };
}
