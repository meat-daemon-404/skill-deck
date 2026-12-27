/** A template replacement must yield to a newer reset, an explicit external
 * graph, a draft edit, or the composer being unmounted.
 */
export function createWorkflowTemplateRequestGate() {
  let revision = 0;
  return {
    begin(): number {
      return ++revision;
    },
    invalidate(): void {
      revision++;
    },
    isCurrent(ticket: number): boolean {
      return ticket === revision;
    },
  };
}

/** React Flow reports selection and measured dimensions even when the user
 * hasn't edited the draft. Only graph-changing events invalidate a template.
 */
export function hasWorkflowDraftEdit(changes: readonly { type: string }[]): boolean {
  return changes.some((change) => change.type !== 'select' && change.type !== 'dimensions');
}
