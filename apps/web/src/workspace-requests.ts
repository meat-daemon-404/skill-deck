import type { WorkspaceMode, WorkspaceQuery } from './api.js';

/** The server's startup preference is only a default, not a later user selection. */
export function getStartupWorkspaceMode(
  defaultMode: unknown,
  userSelected: boolean,
): WorkspaceMode | undefined {
  if (!userSelected && (defaultMode === 'demo' || defaultMode === 'local')) return defaultMode;
  return undefined;
}

interface Ticket {
  readonly query: WorkspaceQuery;
  readonly revision: number;
}

interface ScanTicket {
  readonly report: Ticket;
  readonly hub: Ticket;
}

/** Order asynchronous scan and hub responses independently within the current
 * workspace. A full scan also starts a hub request, while live hub events may
 * start newer hub-only requests without invalidating the scan itself.
 */
export function createWorkspaceRequestGate() {
  let active: WorkspaceQuery | null = null;
  let reportRevision = 0;
  let hubRevision = 0;
  return {
    activate(query: WorkspaceQuery): () => void {
      active = query;
      reportRevision++;
      hubRevision++;
      return () => {
        if (active !== query) return;
        active = null;
        reportRevision++;
        hubRevision++;
      };
    },
    beginScan(query: WorkspaceQuery): ScanTicket | undefined {
      if (active !== query) return undefined;
      return {
        report: { query, revision: ++reportRevision },
        hub: { query, revision: ++hubRevision },
      };
    },
    beginHub(query: WorkspaceQuery): Ticket | undefined {
      if (active !== query) return undefined;
      return { query, revision: ++hubRevision };
    },
    isCurrentReport(ticket: Ticket): boolean {
      return active === ticket.query && ticket.revision === reportRevision;
    },
    isCurrentHub(ticket: Ticket): boolean {
      return active === ticket.query && ticket.revision === hubRevision;
    },
  };
}

export type ReportFreshness = 'current' | 'refreshing' | 'previous' | 'failed';

/** Report provenance follows the committed query identity used by the request
 * gate, so a quick A → B → A selection still marks the retained snapshot until
 * the new request succeeds. Same-query refreshes can also retain an old report.
 */
export function getReportFreshness(
  reportQuery: WorkspaceQuery,
  activeQuery: WorkspaceQuery,
  loading: boolean,
  failed: boolean,
): ReportFreshness {
  if (failed) return 'failed';
  if (reportQuery !== activeQuery) return 'previous';
  return loading ? 'refreshing' : 'current';
}
