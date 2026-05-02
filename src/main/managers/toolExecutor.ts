/**
 * ToolExecutor
 *
 * Performs the actual filesystem and shell operations requested by the
 * AgentManager. The executor is intentionally narrow: it does NOT interpret
 * the chat output or decide whether to call the user for approval - that is
 * the AgentManager's job. The executor just guards paths, enforces deny lists
 * and timeouts, and returns serializable results.
 *
 * @module main/managers/toolExecutor
 */

import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { shell } from 'electron';
import type { ToolCall, ToolResult } from '../../shared/types/agent';
import { createLogger } from '../utils/logger';

const logger = createLogger('[ToolExecutor]');

/** Maximum bytes captured from stdout/stderr per shell command. */
const SHELL_OUTPUT_CAP = 64 * 1024;
/**
 * Maximum bytes returned to the model. Long stdout would otherwise blow out
 * the LLM context window (e.g. `npm install` or `tree /`), so we keep the
 * head + tail and drop the middle. The actual full capture is still written
 * to the audit log via `data.fullStdoutBytes`.
 */
const SHELL_OUTPUT_MODEL_CAP = 2_000;
/** Default shell timeout if the call did not specify one. */
const DEFAULT_SHELL_TIMEOUT_MS = 30 * 1000;
/** Hard upper bound for shell timeouts even when the model asks for more. */
const MAX_SHELL_TIMEOUT_MS = 5 * 60 * 1000;
/** Maximum bytes returned by fs.read; larger files are truncated. */
const FS_READ_CAP = 256 * 1024;
/** Maximum number of items returned by fs.list. */
const FS_LIST_CAP = 1024;
/** Maximum bytes accepted for fs.write `content`. */
const FS_WRITE_CAP = 1 * 1024 * 1024;

export interface ToolExecutorOptions {
    /** Directory to which all relative paths and unsandboxed paths are anchored. */
    workspaceRoot: string;
    /**
     * If true, paths outside `workspaceRoot` are accepted (still subject to
     * deny lists). Used for the "Full Control" mode.
     */
    fullControl: boolean;
    /** Regex strings; any matching `shell.exec` is rejected. */
    denyCommands: readonly string[];
}

export interface ToolExecutionContext {
    options: ToolExecutorOptions;
}

export class ToolExecutor {
    private static readonly _shellQueue: Promise<unknown>[] = [];
    private static readonly _shellConcurrencyCap = 2;

    /** Execute a single tool call. Never throws. */
    static async execute(call: ToolCall, ctx: ToolExecutionContext): Promise<ToolResult> {
        const start = Date.now();
        try {
            switch (call.type) {
                case 'fs.read':
                    return await this._fsRead(call.path, ctx, start);
                case 'fs.write':
                    return await this._fsWrite(call, ctx, start);
                case 'fs.list':
                    return await this._fsList(call.path, ctx, start);
                case 'fs.delete':
                    return await this._fsDelete(call.path, ctx, start);
                case 'shell.exec':
                    return await this._shellExec(call, ctx, start);
                case 'open.url':
                    return await this._openUrl(call.url, start);
            }
        } catch (error) {
            return {
                type: call.type,
                ok: false,
                error: (error as Error).message,
                durationMs: Date.now() - start,
            };
        }
    }

    /**
     * Resolve `target` relative to `workspaceRoot`. Returns null if the path
     * escapes the sandbox and `fullControl` is disabled.
     */
    static resolvePath(target: string, options: ToolExecutorOptions): string | null {
        if (typeof target !== 'string' || target.length === 0) return null;
        const root = options.workspaceRoot;
        const absRoot = root && path.isAbsolute(root) ? path.resolve(root) : '';

        let resolved: string;
        if (path.isAbsolute(target)) {
            resolved = path.resolve(target);
        } else if (absRoot) {
            resolved = path.resolve(absRoot, target);
        } else {
            resolved = path.resolve(target);
        }

        if (options.fullControl) return resolved;
        if (!absRoot) return null;
        const rel = path.relative(absRoot, resolved);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
            return null;
        }
        return resolved;
    }

    /**
     * True if `command` matches any deny-list regex. Invalid regexes are
     * skipped (logged as a warning).
     */
    static matchesDenyList(command: string, deny: readonly string[]): boolean {
        for (const raw of deny) {
            try {
                const re = new RegExp(raw);
                if (re.test(command)) return true;
            } catch (error) {
                logger.warn(`Invalid deny-list regex: ${raw}`, error);
            }
        }
        return false;
    }

    private static async _fsRead(target: string, ctx: ToolExecutionContext, start: number): Promise<ToolResult> {
        const resolved = this.resolvePath(target, ctx.options);
        if (!resolved) {
            return {
                type: 'fs.read',
                ok: false,
                error: 'path_outside_workspace',
                durationMs: Date.now() - start,
            };
        }
        const buffer = await fs.readFile(resolved);
        const truncated = buffer.length > FS_READ_CAP;
        const slice = truncated ? buffer.subarray(0, FS_READ_CAP) : buffer;
        return {
            type: 'fs.read',
            ok: true,
            data: {
                path: resolved,
                bytes: buffer.length,
                truncated,
                content: slice.toString('utf8'),
            },
            durationMs: Date.now() - start,
        };
    }

    private static async _fsWrite(
        call: { path: string; content: string; mode?: 'overwrite' | 'append' },
        ctx: ToolExecutionContext,
        start: number
    ): Promise<ToolResult> {
        const resolved = this.resolvePath(call.path, ctx.options);
        if (!resolved) {
            return {
                type: 'fs.write',
                ok: false,
                error: 'path_outside_workspace',
                durationMs: Date.now() - start,
            };
        }
        if (call.content.length > FS_WRITE_CAP) {
            return {
                type: 'fs.write',
                ok: false,
                error: `content_too_large_${call.content.length}`,
                durationMs: Date.now() - start,
            };
        }
        await fs.mkdir(path.dirname(resolved), { recursive: true });
        if (call.mode === 'append') {
            await fs.appendFile(resolved, call.content, 'utf8');
        } else {
            await fs.writeFile(resolved, call.content, 'utf8');
        }
        return {
            type: 'fs.write',
            ok: true,
            data: {
                path: resolved,
                bytesWritten: Buffer.byteLength(call.content, 'utf8'),
                mode: call.mode ?? 'overwrite',
            },
            durationMs: Date.now() - start,
        };
    }

    private static async _fsList(target: string, ctx: ToolExecutionContext, start: number): Promise<ToolResult> {
        const resolved = this.resolvePath(target, ctx.options);
        if (!resolved) {
            return {
                type: 'fs.list',
                ok: false,
                error: 'path_outside_workspace',
                durationMs: Date.now() - start,
            };
        }
        const dirents = await fs.readdir(resolved, { withFileTypes: true });
        const entries = dirents.slice(0, FS_LIST_CAP).map((d) => ({
            name: d.name,
            isDirectory: d.isDirectory(),
            isFile: d.isFile(),
            isSymlink: d.isSymbolicLink(),
        }));
        return {
            type: 'fs.list',
            ok: true,
            data: {
                path: resolved,
                truncated: dirents.length > FS_LIST_CAP,
                count: entries.length,
                entries,
            },
            durationMs: Date.now() - start,
        };
    }

    private static async _fsDelete(target: string, ctx: ToolExecutionContext, start: number): Promise<ToolResult> {
        const resolved = this.resolvePath(target, ctx.options);
        if (!resolved) {
            return {
                type: 'fs.delete',
                ok: false,
                error: 'path_outside_workspace',
                durationMs: Date.now() - start,
            };
        }
        const stat = await fs.stat(resolved).catch(() => null);
        if (!stat) {
            return {
                type: 'fs.delete',
                ok: false,
                error: 'not_found',
                durationMs: Date.now() - start,
            };
        }
        if (stat.isDirectory()) {
            await fs.rm(resolved, { recursive: true, force: true });
        } else {
            await fs.unlink(resolved);
        }
        return {
            type: 'fs.delete',
            ok: true,
            data: { path: resolved },
            durationMs: Date.now() - start,
        };
    }

    private static async _shellExec(
        call: { command: string; cwd?: string; timeoutMs?: number },
        ctx: ToolExecutionContext,
        start: number
    ): Promise<ToolResult> {
        if (this.matchesDenyList(call.command, ctx.options.denyCommands)) {
            return {
                type: 'shell.exec',
                ok: false,
                error: 'command_in_deny_list',
                durationMs: Date.now() - start,
            };
        }

        let cwd: string | undefined;
        if (call.cwd) {
            const resolved = this.resolvePath(call.cwd, ctx.options);
            if (!resolved) {
                return {
                    type: 'shell.exec',
                    ok: false,
                    error: 'cwd_outside_workspace',
                    durationMs: Date.now() - start,
                };
            }
            cwd = resolved;
        } else if (ctx.options.workspaceRoot && fsSync.existsSync(ctx.options.workspaceRoot)) {
            cwd = ctx.options.workspaceRoot;
        }

        const timeoutMs = Math.min(call.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS, MAX_SHELL_TIMEOUT_MS);

        await this._waitForShellSlot();
        const exec = this._runShell(call.command, cwd, timeoutMs);
        this._shellQueue.push(exec);
        try {
            const result = await exec;
            return {
                type: 'shell.exec',
                ok: result.code === 0,
                data: {
                    code: result.code,
                    signal: result.signal,
                    timedOut: result.timedOut,
                    cwd: cwd ?? null,
                    stdout: this._truncateForModel(result.stdout),
                    stderr: this._truncateForModel(result.stderr),
                    fullStdoutBytes: result.stdout.length,
                    fullStderrBytes: result.stderr.length,
                },
                error: result.code === 0 ? undefined : `exit_${result.code ?? 'null'}`,
                durationMs: Date.now() - start,
            };
        } finally {
            const idx = this._shellQueue.indexOf(exec);
            if (idx >= 0) this._shellQueue.splice(idx, 1);
        }
    }

    /**
     * Trim long output for return to the model: keep the first ~25% and the
     * last ~75% of the budget (the tail is usually the most useful for the
     * model: success/error summary lines), insert a marker in the middle.
     *
     * The full capture is still recorded in the audit log; the model just
     * never sees it. This avoids the classic context-window blow-out where a
     * single `npm install` flood pushes the chat over the token limit.
     */
    private static _truncateForModel(text: string): string {
        if (text.length <= SHELL_OUTPUT_MODEL_CAP) return text;
        const headBudget = Math.floor(SHELL_OUTPUT_MODEL_CAP * 0.25);
        const tailBudget = SHELL_OUTPUT_MODEL_CAP - headBudget;
        const head = text.slice(0, headBudget);
        const tail = text.slice(text.length - tailBudget);
        const droppedBytes = text.length - head.length - tail.length;
        const droppedLines = (text.slice(headBudget, text.length - tailBudget).match(/\n/g) ?? []).length;
        return `${head}\n[... ${droppedLines} lines / ${droppedBytes} bytes truncated ...]\n${tail}`;
    }

    private static async _waitForShellSlot(): Promise<void> {
        while (this._shellQueue.length >= this._shellConcurrencyCap) {
            await Promise.race(this._shellQueue).catch(() => undefined);
        }
    }

    private static _runShell(
        command: string,
        cwd: string | undefined,
        timeoutMs: number
    ): Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        stdout: string;
        stderr: string;
        timedOut: boolean;
    }> {
        return new Promise((resolve) => {
            const child = spawn(command, {
                shell: true,
                cwd,
                env: process.env,
            });

            let stdoutBytes = 0;
            let stderrBytes = 0;
            let stdout = '';
            let stderr = '';
            let timedOut = false;

            const onData = (which: 'stdout' | 'stderr') => (chunk: Buffer) => {
                const text = chunk.toString('utf8');
                if (which === 'stdout') {
                    if (stdoutBytes < SHELL_OUTPUT_CAP) {
                        const remaining = SHELL_OUTPUT_CAP - stdoutBytes;
                        stdout += text.length > remaining ? text.slice(0, remaining) : text;
                    }
                    stdoutBytes += text.length;
                } else {
                    if (stderrBytes < SHELL_OUTPUT_CAP) {
                        const remaining = SHELL_OUTPUT_CAP - stderrBytes;
                        stderr += text.length > remaining ? text.slice(0, remaining) : text;
                    }
                    stderrBytes += text.length;
                }
            };

            child.stdout.on('data', onData('stdout'));
            child.stderr.on('data', onData('stderr'));

            const timer = setTimeout(() => {
                timedOut = true;
                try {
                    child.kill('SIGTERM');
                    setTimeout(() => {
                        if (child.exitCode === null) {
                            child.kill('SIGKILL');
                        }
                    }, 1000).unref?.();
                } catch (error) {
                    logger.warn('Failed to kill timed-out shell:', error);
                }
            }, timeoutMs);
            timer.unref?.();

            child.on('error', (error) => {
                clearTimeout(timer);
                resolve({
                    code: -1,
                    signal: null,
                    stdout,
                    stderr: stderr + `\n[spawn error] ${error.message}`,
                    timedOut,
                });
            });

            child.on('close', (code, signal) => {
                clearTimeout(timer);
                resolve({
                    code: code ?? null,
                    signal: signal ?? null,
                    stdout,
                    stderr,
                    timedOut,
                });
            });
        });
    }

    private static async _openUrl(url: string, start: number): Promise<ToolResult> {
        try {
            new URL(url);
        } catch {
            return {
                type: 'open.url',
                ok: false,
                error: 'invalid_url',
                durationMs: Date.now() - start,
            };
        }
        await shell.openExternal(url);
        return {
            type: 'open.url',
            ok: true,
            data: { url },
            durationMs: Date.now() - start,
        };
    }
}

export default ToolExecutor;
