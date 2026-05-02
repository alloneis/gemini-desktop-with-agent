/**
 * Agent IPC Handler
 *
 * Bridges renderer-side agent UIs (the Gemini reply scanner that lives in
 * the main window, the local-LLM Agent Chat, and the Options panel) with
 * `AgentManager`. Also routes approval responses for the YOLO-toggle modal.
 *
 * @module ipc/AgentIpcHandler
 */

import { dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, shell } from 'electron';
import { BaseIpcHandler } from './BaseIpcHandler';
import { IPC_CHANNELS, AGENT_SYSTEM_PROMPT_GEMINI, AGENT_SYSTEM_PROMPT_LOCAL } from '../../../shared/constants';
import {
    parseToolCallEnvelope,
    type AgentApprovalResponse,
    type AgentLocalChatMessage,
    type AgentSettings,
} from '../../../shared/types/agent';

export class AgentIpcHandler extends BaseIpcHandler {
    register(): void {
        ipcMain.handle(IPC_CHANNELS.AGENT_GET_SETTINGS, () => this._handleGetSettings());
        ipcMain.handle(IPC_CHANNELS.AGENT_SET_SETTINGS, (_event, partial: Partial<AgentSettings>) =>
            this._handleSetSettings(partial)
        );

        ipcMain.handle(IPC_CHANNELS.AGENT_EXECUTE_ENVELOPE, (event, raw: unknown, source: 'gemini' | 'local') =>
            this._handleExecuteEnvelope(event, raw, source)
        );

        ipcMain.on(IPC_CHANNELS.AGENT_APPROVAL_RESPONSE, (_event, payload: AgentApprovalResponse) =>
            this._handleApprovalResponse(payload)
        );

        ipcMain.handle(IPC_CHANNELS.AGENT_AUDIT_LOG_GET, (_event, limit?: number) => this._handleAuditLogGet(limit));
        ipcMain.on(IPC_CHANNELS.AGENT_AUDIT_LOG_REVEAL, () => this._handleAuditLogReveal());

        ipcMain.handle(IPC_CHANNELS.AGENT_PICK_WORKSPACE, (event) => this._handlePickWorkspace(event));

        ipcMain.handle(
            IPC_CHANNELS.AGENT_INJECT_GEMINI_PROMPT,
            (_event, kind: 'gemini' | 'local' = 'gemini', custom?: string) =>
                this._handleInjectGeminiPrompt(kind, custom)
        );

        ipcMain.on(IPC_CHANNELS.AGENT_LOCAL_CHAT_SEND, (event, messages: AgentLocalChatMessage[]) =>
            this._handleLocalChatSend(event, messages)
        );
    }

    initialize(): void {
        const agent = this.deps.agentManager;
        if (!agent) return;
        agent.on('settings-changed', (settings: AgentSettings) => {
            this.broadcastToAllWindows(IPC_CHANNELS.AGENT_SETTINGS_CHANGED, settings);
        });
    }

    unregister(): void {
        ipcMain.removeHandler(IPC_CHANNELS.AGENT_GET_SETTINGS);
        ipcMain.removeHandler(IPC_CHANNELS.AGENT_SET_SETTINGS);
        ipcMain.removeHandler(IPC_CHANNELS.AGENT_EXECUTE_ENVELOPE);
        ipcMain.removeAllListeners(IPC_CHANNELS.AGENT_APPROVAL_RESPONSE);
        ipcMain.removeHandler(IPC_CHANNELS.AGENT_AUDIT_LOG_GET);
        ipcMain.removeAllListeners(IPC_CHANNELS.AGENT_AUDIT_LOG_REVEAL);
        ipcMain.removeHandler(IPC_CHANNELS.AGENT_PICK_WORKSPACE);
        ipcMain.removeHandler(IPC_CHANNELS.AGENT_INJECT_GEMINI_PROMPT);
        ipcMain.removeAllListeners(IPC_CHANNELS.AGENT_LOCAL_CHAT_SEND);
    }

    // -----------------------------------------------------------------------

    private _handleGetSettings(): AgentSettings | null {
        const agent = this.deps.agentManager;
        if (!agent) return null;
        const view = agent.getSettings();
        return {
            enabled: view.enabled,
            fullControl: view.fullControl,
            workspaceRoot: view.workspaceRoot || view.effectiveWorkspaceRoot,
            denyCommands: view.denyCommands,
        };
    }

    private _handleSetSettings(partial: Partial<AgentSettings>): AgentSettings | null {
        const agent = this.deps.agentManager;
        if (!agent) return null;
        const view = agent.setSettings(partial ?? {});
        return {
            enabled: view.enabled,
            fullControl: view.fullControl,
            workspaceRoot: view.workspaceRoot || view.effectiveWorkspaceRoot,
            denyCommands: view.denyCommands,
        };
    }

    private async _handleExecuteEnvelope(
        _event: IpcMainInvokeEvent,
        raw: unknown,
        source: 'gemini' | 'local'
    ): Promise<unknown> {
        const agent = this.deps.agentManager;
        if (!agent) return null;

        // Validate source string defensively - the IPC arg is untrusted.
        const safeSource: 'gemini' | 'local' = source === 'local' ? 'local' : 'gemini';

        const parsed = parseToolCallEnvelope(raw);
        if (!parsed) {
            this.logger.warn('Renderer sent invalid tool-call envelope; rejecting');
            return null;
        }
        try {
            return await agent.executeEnvelope(parsed, safeSource);
        } catch (error) {
            this.handleError('executing tool envelope', error);
            return null;
        }
    }

    private _handleApprovalResponse(payload: AgentApprovalResponse): void {
        const agent = this.deps.agentManager;
        if (!agent) return;
        if (!payload || typeof payload.requestId !== 'string' || typeof payload.approved !== 'boolean') {
            this.logger.warn('Ignoring malformed approval response payload');
            return;
        }
        agent.resolveApproval(payload);
    }

    private _handleAuditLogGet(limit?: number): unknown {
        const agent = this.deps.agentManager;
        if (!agent) return [];
        const safeLimit =
            typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.min(limit, 1000) : 200;
        return agent.readAuditLog(safeLimit);
    }

    private _handleAuditLogReveal(): void {
        const agent = this.deps.agentManager;
        if (!agent) return;
        try {
            shell.showItemInFolder(agent.getAuditLogPath());
        } catch (error) {
            this.handleError('revealing audit log', error);
        }
    }

    private async _handlePickWorkspace(event: IpcMainInvokeEvent): Promise<string | null> {
        try {
            const win = this.getWindowFromEvent(event);
            const result = win
                ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
                : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
            if (result.canceled || result.filePaths.length === 0) return null;
            return result.filePaths[0] ?? null;
        } catch (error) {
            this.handleError('picking workspace', error);
            return null;
        }
    }

    private async _handleInjectGeminiPrompt(kind: 'gemini' | 'local', custom?: string): Promise<boolean> {
        const agent = this.deps.agentManager;
        if (!agent) return false;
        const prompt =
            typeof custom === 'string' && custom.length > 0
                ? custom
                : kind === 'local'
                  ? AGENT_SYSTEM_PROMPT_LOCAL
                  : AGENT_SYSTEM_PROMPT_GEMINI;
        return agent.injectGeminiPrompt(prompt);
    }

    private async _handleLocalChatSend(event: IpcMainEvent, messages: AgentLocalChatMessage[]): Promise<void> {
        const llm = this.deps.llmManager;
        const agent = this.deps.agentManager;
        if (!llm || !agent) {
            event.sender.send(IPC_CHANNELS.AGENT_LOCAL_CHAT_DONE, '');
            return;
        }
        if (!Array.isArray(messages) || messages.length === 0) {
            event.sender.send(IPC_CHANNELS.AGENT_LOCAL_CHAT_DONE, '');
            return;
        }
        const turns: AgentLocalChatMessage[] = [
            { role: 'system', content: AGENT_SYSTEM_PROMPT_LOCAL },
            ...messages.filter((m) => m && typeof m.content === 'string'),
        ];

        let full = '';
        try {
            for await (const chunk of llm.agentChat(turns)) {
                full += chunk;
                if (event.sender.isDestroyed()) return;
                event.sender.send(IPC_CHANNELS.AGENT_LOCAL_CHAT_TOKEN, chunk);
            }
        } catch (error) {
            this.handleError('local agent chat', error);
        } finally {
            if (!event.sender.isDestroyed()) {
                event.sender.send(IPC_CHANNELS.AGENT_LOCAL_CHAT_DONE, full);
            }

            // After streaming completes, scan the full reply for a tool-call
            // envelope and route it through AgentManager so the model gets
            // the result fed back via the next turn.
            const envelope = this._extractToolCallEnvelope(full);
            if (envelope) {
                try {
                    await agent.executeRawEnvelope(envelope, 'local');
                } catch (execErr) {
                    this.handleError('executing local agent tool-call', execErr);
                }
            }
        }
    }

    private _extractToolCallEnvelope(text: string): unknown | null {
        if (!text) return null;
        const fence = '```json';
        const start = text.indexOf(fence);
        if (start < 0) return null;
        const bodyStart = text.indexOf('\n', start) + 1;
        const closeIdx = text.indexOf('```', bodyStart);
        if (bodyStart === 0 || closeIdx < 0) return null;
        const body = text.slice(bodyStart, closeIdx).trim();
        try {
            return JSON.parse(body);
        } catch {
            return null;
        }
    }
}

export default AgentIpcHandler;

// Suppress unused warning for IpcMainEvent (kept for clarity across handlers)
void (null as unknown as IpcMainEvent);
