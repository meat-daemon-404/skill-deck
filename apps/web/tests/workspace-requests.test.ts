import { describe, expect, it } from 'vitest';
import { createWorkspaceRequestGate, getStartupWorkspaceMode } from '../src/workspace-requests.js';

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
