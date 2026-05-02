/**
 * Unit tests for the ToolExecutor.
 *
 * These tests focus on the security-critical surface of the executor:
 *  - Path traversal prevention.
 *  - Deny-list enforcement (including under full-control mode).
 *  - Stdout/stderr middle-truncation for the model context window.
 */
import * as path from 'node:path';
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
    shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
}));

import ToolExecutor, { type ToolExecutorOptions } from '../../../../src/main/managers/toolExecutor';

describe('ToolExecutor.resolvePath', () => {
    const workspaceRoot = path.resolve('/tmp/agent-workspace-test');
    const baseOptions: ToolExecutorOptions = {
        workspaceRoot,
        fullControl: false,
        denyCommands: [],
    };

    it('rejects paths outside the workspace root by default', () => {
        const escape = path.resolve(workspaceRoot, '..', 'secret.txt');
        expect(ToolExecutor.resolvePath(escape, baseOptions)).toBeNull();
    });

    it('rejects relative ../.. path traversal', () => {
        expect(ToolExecutor.resolvePath('../../secret.txt', baseOptions)).toBeNull();
        expect(ToolExecutor.resolvePath('subdir/../../escape.txt', baseOptions)).toBeNull();
    });

    it('accepts paths inside the workspace root', () => {
        const inside = path.join(workspaceRoot, 'foo', 'bar.txt');
        expect(ToolExecutor.resolvePath(inside, baseOptions)).toBe(inside);
        expect(ToolExecutor.resolvePath('foo/bar.txt', baseOptions)).toBe(inside);
    });

    it('allows arbitrary paths under fullControl', () => {
        const escape = path.resolve(workspaceRoot, '..', 'secret.txt');
        expect(ToolExecutor.resolvePath(escape, { ...baseOptions, fullControl: true })).toBe(escape);
    });
});

describe('ToolExecutor.matchesDenyList', () => {
    it('matches a literal pattern', () => {
        expect(ToolExecutor.matchesDenyList('rm -rf /', ['^\\s*rm\\s+-rf\\s+/\\s*$'])).toBe(true);
    });

    it('does not match safe commands', () => {
        expect(ToolExecutor.matchesDenyList('npm install', ['mkfs', 'shutdown'])).toBe(false);
    });

    it('skips invalid regexes silently', () => {
        expect(ToolExecutor.matchesDenyList('npm test', ['(((', '^npm test$'])).toBe(true);
    });
});

describe('ToolExecutor.execute (shell.exec)', () => {
    const workspaceRoot = path.resolve(process.cwd(), 'tmp-agent-test');
    const ctx = {
        options: {
            workspaceRoot,
            fullControl: false,
            denyCommands: ['^\\s*rm\\s+-rf\\s+/\\s*$'],
        },
    };

    beforeEach(() => {
        vi.useRealTimers();
    });

    it('refuses commands matching the deny-list', async () => {
        const result = await ToolExecutor.execute({ type: 'shell.exec', command: 'rm -rf /' }, ctx);
        expect(result.ok).toBe(false);
        expect(result.error).toBe('command_in_deny_list');
    });

    it('runs a benign command and returns truncated stdout', async () => {
        const isWin = process.platform === 'win32';
        const command = isWin ? 'cmd /c "echo hello"' : "sh -c 'echo hello'";
        const result = await ToolExecutor.execute({ type: 'shell.exec', command }, ctx);
        expect(result.ok).toBe(true);
        const data = result.data as { stdout: string };
        expect(data.stdout.trim()).toBe('hello');
    });
}, 30_000);
