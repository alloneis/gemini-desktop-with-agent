/**
 * AgentManager
 *
 * Coordinates JSON tool-call execution across the two AI surfaces gemini-
 * desktop supports:
 *
 *  - The embedded Gemini iframe (primary). Tool-calls are scraped out of
 *    Gemini's reply DOM and routed here.
 *  - The local node-llama-cpp model (fallback / offline). Chat is driven by
 *    the renderer via IPC; the AgentManager streams tokens and parses the
 *    same fenced `tool-call` block protocol.
 *
 * Responsibilities:
 *  - Validate envelopes (uses `parseToolCallEnvelope`).
 *  - Decide approval: auto-execute when `agentFullControl` is on, otherwise
 *    request approval per-call via IPC.
 *  - Run the call through `ToolExecutor` and persist an `AuditLog` entry.
 *  - Inject the resulting `tool-result` block back into Gemini so it can
 *    continue reasoning (or return it to the local-LLM caller).
 *
 * @module main/managers/agentManager
 */

import { app, BrowserWindow } from 'electron';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
    parseToolCallEnvelope,
    type AgentApprovalResponse,
    type AgentAuditEntry,
    type AgentSettings,
    type AgentSource,
    type ToolCall,
    type ToolCallEnvelope,
    type ToolResult,
    type ToolResultEnvelope,
} from '../../shared/types/agent';
import ToolExecutor, { type ToolExecutorOptions } from './toolExecutor';
import AuditLog from './auditLog';
import { createLogger } from '../utils/logger';
import { showToast } from '../utils/toast';
import { IPC_CHANNELS, TOOL_RESULT_FENCE } from '../../shared/constants';
import { isGeminiDomain } from '../utils/constants';
import { InjectionScriptBuilder, type InjectionResult } from '../utils/injectionScript';
import type WindowManager from './windowManager';
// LlmManager dependency reserved for future grammar wiring.
import type LlmManager from './llmManager';
import type SettingsStore from '../store';

const logger = createLogger('[AgentManager]');

const DEFAULT_DENY_LIST: readonly string[] = [
    '^\\s*rm\\s+-rf\\s+/\\s*$',
    '^\\s*:\\(\\)\\s*\\{\\s*:\\|:&\\s*\\}\\s*;\\s*:\\s*$',
    'mkfs',
    '^\\s*format\\s+',
    '^\\s*del\\s+/[fF]\\s+/[sS]\\s+/[qQ]\\s+[a-zA-Z]:\\\\',
    '^\\s*shutdown\\s+',
];

interface AgentManagerDeps {
    windowManager: WindowManager;
    llmManager: LlmManager;
}

interface AgentSettingsView extends AgentSettings {
    /** Resolved workspace root used for guards (never empty). */
    effectiveWorkspaceRoot: string;
}

interface PendingApproval {
    requestId: string;
    resolve: (approved: boolean) => void;
}

interface AgentExecutionContext {
    tabFrameName?: string;
}

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_WORKSPACE_DIRNAME = 'agent-workspace';

export default class AgentManager extends EventEmitter {
    private readonly windowManager: WindowManager;
    /** Held for future grammar/agent-chat hooks (read by IPC handler). */
    readonly llmManager: LlmManager;
    private readonly auditLog: AuditLog;
    private readonly pendingApprovals = new Map<string, PendingApproval>();
    private store: SettingsStore<Record<string, unknown>> | null = null;
    private cachedSettings: AgentSettingsView | null = null;
    private disposed = false;

    constructor(deps: AgentManagerDeps) {
        super();
        this.windowManager = deps.windowManager;
        this.llmManager = deps.llmManager;
        this.auditLog = new AuditLog();
    }

    /**
     * Bind a settings store. Done lazily because IpcManager owns the store
     * and is created after AgentManager.
     */
    bindStore(store: SettingsStore<Record<string, unknown>>): void {
        this.store = store;
        this.cachedSettings = null;
    }

    /** Current settings view (reads from store, falling back to defaults). */
    getSettings(): AgentSettingsView {
        if (this.cachedSettings) return this.cachedSettings;

        const enabled = (this.store?.get('agentEnabled') as boolean | undefined) ?? false;
        const fullControl = (this.store?.get('agentFullControl') as boolean | undefined) ?? false;
        const workspaceRoot = (this.store?.get('agentWorkspaceRoot') as string | undefined) ?? '';
        const denyCommands = (this.store?.get('agentDenyCommands') as string[] | undefined) ?? [...DEFAULT_DENY_LIST];

        const effectiveWorkspaceRoot =
            workspaceRoot && path.isAbsolute(workspaceRoot)
                ? path.resolve(workspaceRoot)
                : path.join(app.getPath('userData'), DEFAULT_WORKSPACE_DIRNAME);

        const view: AgentSettingsView = {
            enabled,
            fullControl,
            workspaceRoot,
            denyCommands,
            effectiveWorkspaceRoot,
        };
        this.cachedSettings = view;
        return view;
    }

    /** Persist settings (partial). Emits `settings-changed` once saved. */
    setSettings(partial: Partial<AgentSettings>): AgentSettingsView {
        if (!this.store) {
            logger.warn('setSettings() called before store bind; ignoring');
            return this.getSettings();
        }
        if (typeof partial.enabled === 'boolean') this.store.set('agentEnabled', partial.enabled);
        if (typeof partial.fullControl === 'boolean') this.store.set('agentFullControl', partial.fullControl);
        if (typeof partial.workspaceRoot === 'string') this.store.set('agentWorkspaceRoot', partial.workspaceRoot);
        if (Array.isArray(partial.denyCommands)) {
            const sanitized = partial.denyCommands.filter((s) => typeof s === 'string' && s.length > 0);
            this.store.set('agentDenyCommands', sanitized);
        }
        this.cachedSettings = null;
        const view = this.getSettings();
        this.emit('settings-changed', view);
        return view;
    }

    /** Path to the JSONL audit log file (e.g. for "Reveal in Folder"). */
    getAuditLogPath(): string {
        return this.auditLog.getPath();
    }

    /** Read recent audit entries (most-recent last). */
    readAuditLog(limit = 200): AgentAuditEntry[] {
        return this.auditLog.readRecent(limit);
    }

    /**
     * Process an unparsed envelope object (e.g. from `JSON.parse` of a fenced
     * `tool-call` block). Returns `null` if validation fails.
     */
    async executeRawEnvelope(
        raw: unknown,
        source: AgentSource,
        ctx: AgentExecutionContext = {}
    ): Promise<ToolResultEnvelope | null> {
        const envelope = parseToolCallEnvelope(raw);
        if (!envelope) {
            logger.warn('Rejecting malformed tool-call envelope', raw);
            this._toast('error', 'Agent: malformed tool call rejected.');
            return null;
        }
        return this.executeEnvelope(envelope, source, ctx);
    }

    /** Execute a validated envelope and return the matching result envelope. */
    async executeEnvelope(
        envelope: ToolCallEnvelope,
        source: AgentSource,
        ctx: AgentExecutionContext = {}
    ): Promise<ToolResultEnvelope> {
        const settings = this.getSettings();
        if (!settings.enabled) {
            const denied: ToolResult[] = envelope.calls.map((c) => ({
                type: c.type,
                ok: false,
                error: 'agent_disabled',
                approved: false,
            }));
            return { id: envelope.id, results: denied };
        }

        const executorOptions: ToolExecutorOptions = {
            workspaceRoot: settings.effectiveWorkspaceRoot,
            fullControl: settings.fullControl,
            denyCommands: settings.denyCommands,
        };

        const results: ToolResult[] = [];
        for (let index = 0; index < envelope.calls.length; index += 1) {
            const call = envelope.calls[index];
            if (!call) continue;
            const approved = await this._authorize(call, source, envelope.id, index);

            if (!approved) {
                const denied: ToolResult = {
                    type: call.type,
                    ok: false,
                    error: 'denied_by_user',
                    approved: false,
                };
                this._writeAudit(envelope, source, call, denied, settings.fullControl);
                results.push(denied);
                continue;
            }

            const result = await ToolExecutor.execute(call, { options: executorOptions });
            const stamped: ToolResult = { ...result, approved: true };
            this._writeAudit(envelope, source, call, stamped, settings.fullControl);
            results.push(stamped);
        }

        const resultEnvelope: ToolResultEnvelope = { id: envelope.id, results };

        if (source === 'gemini') {
            await this._injectResultIntoGemini(resultEnvelope, ctx).catch((error) => {
                logger.error('Failed to inject tool-result into Gemini iframe:', error);
            });
        }

        this.emit('envelope-completed', { source, envelope: resultEnvelope });
        return resultEnvelope;
    }

    /**
     * Resolve a pending approval (called by IPC handler).
     */
    resolveApproval(response: AgentApprovalResponse): void {
        const pending = this.pendingApprovals.get(response.requestId);
        if (!pending) {
            logger.warn('Approval response for unknown request:', response.requestId);
            return;
        }
        this.pendingApprovals.delete(response.requestId);
        pending.resolve(response.approved);
    }

    /**
     * Inject the configured Gemini system prompt into the active tab via the
     * QuickChat injection script. Returns true on success.
     */
    async injectGeminiPrompt(prompt: string): Promise<boolean> {
        const mainWindow = this.windowManager.getMainWindow();
        if (!mainWindow) {
            logger.warn('injectGeminiPrompt(): main window unavailable');
            return false;
        }
        const frame = mainWindow.webContents.mainFrame.frames.find((f) => isGeminiDomain(f.url));
        if (!frame) {
            logger.warn('injectGeminiPrompt(): no Gemini frame on the active page');
            return false;
        }
        const script = new InjectionScriptBuilder().withText(prompt).withAutoSubmit(true).build();
        try {
            const result = (await frame.executeJavaScript(script)) as InjectionResult;
            return Boolean(result?.success);
        } catch (error) {
            logger.error('injectGeminiPrompt() failed:', error);
            return false;
        }
    }

    /** Cancel any pending approvals and close the audit log stream. */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const pending of this.pendingApprovals.values()) {
            pending.resolve(false);
        }
        this.pendingApprovals.clear();
        this.auditLog.dispose();
    }

    // -----------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------

    private async _authorize(
        call: ToolCall,
        source: AgentSource,
        envelopeId: string,
        callIndex: number
    ): Promise<boolean> {
        const settings = this.getSettings();
        if (settings.fullControl) {
            this._toast('info', `Auto-executed: ${call.type}`);
            return true;
        }

        const requestId = randomUUID();
        const win = this._approvalTargetWindow();
        if (!win || win.isDestroyed()) {
            logger.warn('No window available to host approval modal; denying call');
            return false;
        }

        const payload = {
            requestId,
            source,
            envelopeId,
            callIndex,
            call,
        };

        let approved = false;
        try {
            approved = await new Promise<boolean>((resolve) => {
                this.pendingApprovals.set(requestId, { requestId, resolve });
                win.webContents.send(IPC_CHANNELS.AGENT_REQUEST_APPROVAL, payload);

                const timer = setTimeout(() => {
                    if (this.pendingApprovals.delete(requestId)) {
                        logger.warn(`Approval request ${requestId} timed out; denying`);
                        resolve(false);
                    }
                }, APPROVAL_TIMEOUT_MS);
                timer.unref?.();
            });
        } catch (error) {
            logger.error('Approval request failed:', error);
            approved = false;
        }
        return approved;
    }

    private _approvalTargetWindow(): BrowserWindow | null {
        const main = this.windowManager.getMainWindow();
        if (main && !main.isDestroyed()) return main;
        return null;
    }

    private _writeAudit(
        envelope: ToolCallEnvelope,
        source: AgentSource,
        call: ToolCall,
        result: ToolResult,
        fullControl: boolean
    ): void {
        try {
            const args: Record<string, unknown> = { ...call };
            // Don't write entire file contents into the audit log
            if (call.type === 'fs.write' && typeof args.content === 'string') {
                args.content = `<${(args.content as string).length} bytes>`;
            }
            const entry: AgentAuditEntry = {
                timestamp: Date.now(),
                source,
                envelopeId: envelope.id,
                type: call.type,
                args,
                ok: result.ok,
                error: result.error,
                approved: result.approved ?? false,
                fullControl,
            };
            this.auditLog.append(entry);
        } catch (error) {
            logger.error('Failed to write audit entry:', error);
        }
    }

    private _toast(type: 'info' | 'success' | 'error' | 'warning', message: string): void {
        const win = this.windowManager.getMainWindow();
        if (win) showToast(win, { type, message });
    }

    private async _injectResultIntoGemini(
        resultEnvelope: ToolResultEnvelope,
        ctx: AgentExecutionContext
    ): Promise<void> {
        const mainWindow = this.windowManager.getMainWindow();
        if (!mainWindow) return;

        const frames = mainWindow.webContents.mainFrame.frames;
        const targetFrame = ctx.tabFrameName
            ? frames.find((f) => f.name === ctx.tabFrameName)
            : frames.find((f) => isGeminiDomain(f.url));
        if (!targetFrame) {
            logger.warn('No matching Gemini frame for tool-result injection');
            return;
        }
        if (!isGeminiDomain(targetFrame.url)) {
            logger.warn('Refusing to inject tool-result: target frame is not Gemini');
            return;
        }

        const message = `\`\`\`${TOOL_RESULT_FENCE}\n${JSON.stringify(resultEnvelope, null, 2)}\n\`\`\``;
        const script = new InjectionScriptBuilder().withText(message).withAutoSubmit(true).build();

        try {
            const result = (await targetFrame.executeJavaScript(script)) as InjectionResult;
            if (!result?.success) {
                logger.warn('tool-result injection script returned failure', result?.error);
            }
        } catch (error) {
            logger.error('tool-result injection threw:', error);
        }
    }
}
