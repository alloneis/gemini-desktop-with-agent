/**
 * Unit tests for AgentManager.
 *
 * The manager is the security gate between an LLM-emitted JSON envelope and
 * the actual ToolExecutor. Behaviour we want to lock down:
 *   - Reject malformed envelopes early.
 *   - Refuse to do anything when `agentEnabled` is false.
 *   - Auto-execute under fullControl, otherwise route through approval IPC.
 *   - Always write an audit entry per call (approved or denied).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('electron-log', () => ({
    default: {
        transports: { file: { level: 'info' } },
        scope: vi.fn().mockReturnThis(),
        log: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
        debug: vi.fn(),
    },
}));

vi.mock('electron', () => ({
    app: { getPath: vi.fn().mockReturnValue('/tmp/mock-userdata') },
    BrowserWindow: vi.fn(),
}));

const { auditAppend, auditDispose, executorExecute } = vi.hoisted(() => ({
    auditAppend: vi.fn(),
    auditDispose: vi.fn(),
    executorExecute: vi.fn(),
}));

vi.mock('../../../../src/main/managers/auditLog', () => {
    class FakeAuditLog {
        append = auditAppend;
        readRecent = vi.fn().mockReturnValue([]);
        getPath = () => '/tmp/mock-userdata/agent/audit.log.jsonl';
        dispose = auditDispose;
    }
    return { default: FakeAuditLog };
});

vi.mock('../../../../src/main/managers/toolExecutor', () => ({
    default: { execute: executorExecute },
}));

vi.mock('../../../../src/main/utils/toast', () => ({
    showToast: vi.fn(),
}));

vi.mock('../../../../src/main/utils/constants', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return { ...actual, isGeminiDomain: () => true };
});

import AgentManager from '../../../../src/main/managers/agentManager';

function makeStore(overrides: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = {
        agentEnabled: true,
        agentFullControl: false,
        agentWorkspaceRoot: '',
        agentDenyCommands: [],
        ...overrides,
    };
    return {
        get: (key: string) => data[key],
        set: (key: string, val: unknown) => {
            data[key] = val;
            return true;
        },
        getAll: () => data,
    } as never;
}

function makeWindowManager() {
    return {
        getMainWindow: () => null,
    } as never;
}

const llmManager = { agentChat: vi.fn() } as never;

beforeEach(() => {
    vi.clearAllMocks();
});

describe('AgentManager', () => {
    it('returns disabled results when the agent is off', async () => {
        const mgr = new AgentManager({ windowManager: makeWindowManager(), llmManager });
        mgr.bindStore(makeStore({ agentEnabled: false }));
        const env = await mgr.executeRawEnvelope({ id: 'e1', calls: [{ type: 'fs.read', path: 'foo.txt' }] }, 'gemini');
        expect(env).not.toBeNull();
        expect(env!.results).toHaveLength(1);
        expect(env!.results[0].ok).toBe(false);
        expect(env!.results[0].error).toBe('agent_disabled');
        expect(executorExecute).not.toHaveBeenCalled();
    });

    it('rejects malformed envelopes without invoking the executor', async () => {
        const mgr = new AgentManager({ windowManager: makeWindowManager(), llmManager });
        mgr.bindStore(makeStore());
        const env = await mgr.executeRawEnvelope({ id: 'oops' /* no calls */ }, 'gemini');
        expect(env).toBeNull();
        expect(executorExecute).not.toHaveBeenCalled();
    });

    it('runs every call under fullControl without firing approval IPC', async () => {
        executorExecute.mockResolvedValue({ type: 'fs.read', ok: true, data: 'hi' });
        const mgr = new AgentManager({ windowManager: makeWindowManager(), llmManager });
        mgr.bindStore(makeStore({ agentFullControl: true }));
        const env = await mgr.executeRawEnvelope(
            {
                id: 'e2',
                calls: [
                    { type: 'fs.read', path: 'a.txt' },
                    { type: 'fs.read', path: 'b.txt' },
                ],
            },
            'local'
        );
        expect(env!.results).toHaveLength(2);
        expect(env!.results.every((r) => r.approved === true)).toBe(true);
        expect(executorExecute).toHaveBeenCalledTimes(2);
        expect(auditAppend).toHaveBeenCalledTimes(2);
    });

    it('writes an audit entry even when no main window is available', async () => {
        executorExecute.mockResolvedValue({ type: 'fs.read', ok: true });
        const mgr = new AgentManager({ windowManager: makeWindowManager(), llmManager });
        mgr.bindStore(makeStore({ agentFullControl: true }));
        await mgr.executeRawEnvelope({ id: 'e3', calls: [{ type: 'fs.read', path: 'c.txt' }] }, 'gemini');
        expect(auditAppend).toHaveBeenCalledTimes(1);
        const [entry] = auditAppend.mock.calls[0] as [Record<string, unknown>];
        expect(entry.type).toBe('fs.read');
        expect(entry.fullControl).toBe(true);
        expect(entry.approved).toBe(true);
    });

    it('dispose() releases the audit log handle', () => {
        const mgr = new AgentManager({ windowManager: makeWindowManager(), llmManager });
        mgr.dispose();
        expect(auditDispose).toHaveBeenCalledTimes(1);
    });
});
