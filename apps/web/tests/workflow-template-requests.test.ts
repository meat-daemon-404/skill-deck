import { describe, expect, it } from 'vitest';
import { createWorkflowTemplateRequestGate, hasWorkflowDraftEdit } from '../src/workflow-template-requests.js';

describe('workflow starter template ordering', () => {
  it('lets the newest explicit reset replace the template, not an older response', () => {
    const gate = createWorkflowTemplateRequestGate();
    const initial = gate.begin();
    const firstReset = gate.begin();
    const latestReset = gate.begin();
    expect(gate.isCurrent(initial)).toBe(false);
    expect(gate.isCurrent(firstReset)).toBe(false);
    expect(gate.isCurrent(latestReset)).toBe(true);
  });

  it('invalidates a pending template on later draft edits, while allowing a new reset', () => {
    const gate = createWorkflowTemplateRequestGate();
    const initial = gate.begin();
    gate.invalidate();
    expect(gate.isCurrent(initial)).toBe(false);
    const reset = gate.begin();
    expect(gate.isCurrent(reset)).toBe(true);
    gate.invalidate();
    expect(gate.isCurrent(reset)).toBe(false);
  });

  it('invalidates pending responses on explicit external graph load or cleanup', () => {
    const gate = createWorkflowTemplateRequestGate();
    const pending = gate.begin();
    gate.invalidate();
    expect(gate.isCurrent(pending)).toBe(false);
  });

  it('does not interpret node measurement or selection as a draft edit', () => {
    expect(hasWorkflowDraftEdit([])).toBe(false);
    expect(hasWorkflowDraftEdit([{ type: 'dimensions' }, { type: 'select' }])).toBe(false);
  });

  it.each(['position', 'remove', 'add', 'replace'])('recognizes %s as a draft edit', (type) => {
    expect(hasWorkflowDraftEdit([{ type: 'dimensions' }, { type }])).toBe(true);
  });
});
