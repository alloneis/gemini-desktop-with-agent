/**
 * Agent (Tool-Calling) Shared Types
 *
 * Defines the wire format used between the Gemini iframe / local LLM and the
 * Electron main process. The contract is enforced as a discriminated union so
 * that both the parser (renderer) and the executor (main) can refuse anything
 * that does not match exactly.
 *
 * @module shared/types/agent
 */

export type ToolCallType = 'fs.read' | 'fs.write' | 'fs.list' | 'fs.delete' | 'shell.exec' | 'open.url';

export interface FsReadCall {
    type: 'fs.read';
    path: string;
}

export interface FsWriteCall {
    type: 'fs.write';
    path: string;
    content: string;
    mode?: 'overwrite' | 'append';
}

export interface FsListCall {
    type: 'fs.list';
    path: string;
}

export interface FsDeleteCall {
    type: 'fs.delete';
    path: string;
}

export interface ShellExecCall {
    type: 'shell.exec';
    command: string;
    cwd?: string;
    timeoutMs?: number;
}

export interface OpenUrlCall {
    type: 'open.url';
    url: string;
}

export type ToolCall = FsReadCall | FsWriteCall | FsListCall | FsDeleteCall | ShellExecCall | OpenUrlCall;

export interface ToolCallEnvelope {
    /** Echoed back in the corresponding ToolResultEnvelope */
    id: string;
    calls: ToolCall[];
}

export interface ToolResult {
    type: ToolCallType;
    ok: boolean;
    /** Result payload (file contents, listing, stdout/stderr, etc.) */
    data?: unknown;
    error?: string;
    durationMs?: number;
    approved?: boolean;
}

export interface ToolResultEnvelope {
    id: string;
    results: ToolResult[];
}

export type AgentSource = 'gemini' | 'local';

export interface AgentSettings {
    enabled: boolean;
    fullControl: boolean;
    workspaceRoot: string;
    denyCommands: string[];
}

export interface AgentApprovalRequest {
    requestId: string;
    source: AgentSource;
    envelopeId: string;
    callIndex: number;
    call: ToolCall;
    /** Existing file contents when the tool is fs.write and the file exists */
    existingContent?: string;
}

export interface AgentApprovalResponse {
    requestId: string;
    approved: boolean;
}

export interface AgentAuditEntry {
    timestamp: number;
    source: AgentSource;
    envelopeId: string;
    type: ToolCallType;
    args: Record<string, unknown>;
    ok: boolean;
    error?: string;
    approved: boolean;
    fullControl: boolean;
}

export interface AgentLocalChatMessage {
    role: 'user' | 'assistant' | 'system';
    content: string;
}

/** Validate a raw object as a ToolCallEnvelope (returns null on failure). */
export function parseToolCallEnvelope(input: unknown): ToolCallEnvelope | null {
    if (!input || typeof input !== 'object') return null;
    const candidate = input as Record<string, unknown>;
    const id = candidate.id;
    const calls = candidate.calls;
    if (typeof id !== 'string' || id.length === 0) return null;
    if (!Array.isArray(calls)) return null;
    const validCalls: ToolCall[] = [];
    for (const c of calls) {
        const parsed = parseToolCall(c);
        if (parsed === null) return null;
        validCalls.push(parsed);
    }
    return { id, calls: validCalls };
}

/** Validate a single tool call object (returns null on failure). */
export function parseToolCall(input: unknown): ToolCall | null {
    if (!input || typeof input !== 'object') return null;
    const c = input as Record<string, unknown>;
    const type = c.type;
    switch (type) {
        case 'fs.read':
            return typeof c.path === 'string' && c.path.length > 0 ? { type, path: c.path } : null;
        case 'fs.write': {
            if (typeof c.path !== 'string' || c.path.length === 0) return null;
            if (typeof c.content !== 'string') return null;
            const mode = c.mode;
            if (mode !== undefined && mode !== 'overwrite' && mode !== 'append') return null;
            return { type, path: c.path, content: c.content, mode: mode as 'overwrite' | 'append' | undefined };
        }
        case 'fs.list':
            return typeof c.path === 'string' && c.path.length > 0 ? { type, path: c.path } : null;
        case 'fs.delete':
            return typeof c.path === 'string' && c.path.length > 0 ? { type, path: c.path } : null;
        case 'shell.exec': {
            if (typeof c.command !== 'string' || c.command.length === 0) return null;
            const cwd = typeof c.cwd === 'string' ? c.cwd : undefined;
            const timeoutMs =
                typeof c.timeoutMs === 'number' && Number.isFinite(c.timeoutMs) && c.timeoutMs > 0
                    ? c.timeoutMs
                    : undefined;
            return { type, command: c.command, cwd, timeoutMs };
        }
        case 'open.url': {
            if (typeof c.url !== 'string' || c.url.length === 0) return null;
            try {
                new URL(c.url);
            } catch {
                return null;
            }
            return { type, url: c.url };
        }
        default:
            return null;
    }
}
