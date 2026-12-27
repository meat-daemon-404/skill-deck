import { describe, expect, it } from 'vitest';
import { createWorkspaceRequestGate, getStartupWorkspaceMode, getReportFreshness, resolveInspectedSkill } from '../src/workspace-requests.js';

describe('startup workspace preference', () => {
  it.each(['demo', 'local'] as const)('uses the server default %s before any selection', (mode) => {
    expect(getStartupWorkspaceMode(mode, false)).toBe(mode);
  });

  it.each(['demo', 'local', 'custom', undefined])('ignores late default %s after explicit selection', (mode) => {
    expect(getStartupWorkspaceMode(mode, true)).toBeUndefined();
  });

  it.each(['custom', 'unknown', null, undefined, 123])('ignores unsupported startup default %s', (mode) => {
    expect(getStartupWorkspaceMode(mode, false)).toBeUndefined();
  });
});

describe('workspace request ordering', () => {
  const demo = { mode: 'demo' } as const;
  const local = { mode: 'local' } as const;

  it('does not let old scans finish loading or replace the new workspace', () => {
    const gate = createWorkspaceRequestGate();
    const deactivate = gate.activate(demo);
    const old = gate.beginScan(demo)!;
    deactivate();
    gate.activate(local);
    const latest = gate.beginScan(local)!;
    expect(gate.isCurrentReport(old.report)).toBe(false);
    expect(gate.isCurrentHub(old.hub)).toBe(false);
    expect(gate.beginScan(demo)).toBeUndefined();
    expect(gate.beginHub(demo)).toBeUndefined();
    expect(gate.isCurrentReport(latest.report)).toBe(true);
    expect(gate.isCurrentHub(latest.hub)).toBe(true);
  });

  it('allows only the newest scan in a single workspace', () => {
    const gate = createWorkspaceRequestGate();
    gate.activate(demo);
    const old = gate.beginScan(demo)!;
    const latest = gate.beginScan(demo)!;
    expect(gate.isCurrentReport(old.report)).toBe(false);
    expect(gate.isCurrentHub(old.hub)).toBe(false);
    expect(gate.isCurrentReport(latest.report)).toBe(true);
    expect(gate.isCurrentHub(latest.hub)).toBe(true);
  });

  it('orders newer hub-only refreshes independently of a pending scan', () => {
    const gate = createWorkspaceRequestGate();
    gate.activate(demo);
    const scan = gate.beginScan(demo)!;
    const older = gate.beginHub(demo)!;
    const newer = gate.beginHub(demo)!;
    expect(gate.isCurrentReport(scan.report)).toBe(true);
    expect(gate.isCurrentHub(scan.hub)).toBe(false);
    expect(gate.isCurrentHub(older)).toBe(false);
    expect(gate.isCurrentHub(newer)).toBe(true);
    const latestScan = gate.beginScan(demo)!;
    expect(gate.isCurrentHub(newer)).toBe(false);
    expect(gate.isCurrentHub(latestScan.hub)).toBe(true);
  });

  it('invalidates pending requests on cleanup, even when reactivating the same query', () => {
    const gate = createWorkspaceRequestGate();
    const deactivate = gate.activate(demo);
    const old = gate.beginScan(demo)!;
    deactivate();
    expect(gate.beginScan(demo)).toBeUndefined();
    expect(gate.isCurrentReport(old.report)).toBe(false);
    gate.activate(demo);
    const latest = gate.beginScan(demo)!;
    expect(gate.isCurrentReport(old.report)).toBe(false);
    expect(gate.isCurrentHub(old.hub)).toBe(false);
    expect(gate.isCurrentReport(latest.report)).toBe(true);
    expect(gate.isCurrentHub(latest.hub)).toBe(true);
  });
});

describe('retained workspace report provenance', () => {
  const a = { mode: 'custom', customPath: '/fixture/a' } as const;
  const b = { mode: 'custom', customPath: '/fixture/b' } as const;

  it('distinguishes another selection even before the new scan starts', () => {
    expect(getReportFreshness(a, b, false, false)).toBe('previous');
    expect(getReportFreshness(a, b, true, false)).toBe('previous');
    expect(getReportFreshness(a, { ...a }, true, false)).toBe('previous');
  });

  it('tracks pending and failed same-query refreshes', () => {
    expect(getReportFreshness(a, a, true, false)).toBe('refreshing');
    expect(getReportFreshness(a, a, false, true)).toBe('failed');
    expect(getReportFreshness(a, b, false, true)).toBe('failed');
  });

  it('labels only the latest successful query as current', () => {
    expect(getReportFreshness(a, a, false, false)).toBe('current');
    expect(getReportFreshness(b, b, false, false)).toBe('current');
  });
});

describe('skill inspector report binding', () => {
  const oldQuery = { mode: 'custom', customPath: 'synthetic-a' } as const;
  const otherQuery = { mode: 'custom', customPath: 'synthetic-b' } as const;
  const selection = { query: oldQuery, skillId: 'one' };
  const original = { id: 'one', description: 'old' };
  const updated = { id: 'one', description: 'new' };
  const other = { id: 'two', description: 'other' };

  it('keeps the selection from the retained report while a replacement is pending', () => {
    expect(resolveInspectedSkill(selection, oldQuery, [original, other])).toBe(original);
  });

  it('uses the freshly accepted object for the same stable id in the same query', () => {
    expect(resolveInspectedSkill(selection, oldQuery, [updated, other])).toBe(updated);
  });

  it('does not retain an object after its id disappears', () => {
    expect(resolveInspectedSkill(selection, oldQuery, [other])).toBeNull();
  });

  it('does not attach the old selection to an overlapping new query', () => {
    expect(resolveInspectedSkill(selection, otherQuery, [updated, other])).toBeNull();
    expect(resolveInspectedSkill(selection, { ...oldQuery }, [updated, other])).toBeNull();
  });

  it('cannot resolve anything after selection is cleared', () => {
    expect(resolveInspectedSkill(null, oldQuery, [updated, other])).toBeNull();
  });
});
