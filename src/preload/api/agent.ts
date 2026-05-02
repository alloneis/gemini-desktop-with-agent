import { ipcRenderer } from 'electron';

import { IPC_CHANNELS } from '../../shared/constants/ipc-channels';
import type { ElectronAPI } from '../../shared/types';
import type {
    AgentApprovalRequest,
    AgentApprovalResponse,
    AgentAuditEntry,
    AgentLocalChatMessage,
    AgentSettings,
    ToolCallEnvelope,
    ToolResultEnvelope,
} from '../../shared/types/agent';
import { createSubscription } from '../createSubscription';

type AgentAPI = Pick<
    ElectronAPI,
    | 'getAgentSettings'
    | 'setAgentSettings'
    | 'onAgentSettingsChanged'
    | 'pickAgentWorkspace'
    | 'executeAgentEnvelope'
    | 'onAgentApprovalRequest'
    | 'respondAgentApproval'
    | 'getAgentAuditLog'
    | 'revealAgentAuditLog'
    | 'injectAgentSystemPrompt'
    | 'sendAgentLocalChat'
    | 'onAgentLocalChatToken'
    | 'onAgentLocalChatDone'
>;

export const agentAPI: AgentAPI = {
    getAgentSettings: () => ipcRenderer.invoke(IPC_CHANNELS.AGENT_GET_SETTINGS) as Promise<AgentSettings | null>,
    setAgentSettings: (partial) =>
        ipcRenderer.invoke(IPC_CHANNELS.AGENT_SET_SETTINGS, partial) as Promise<AgentSettings | null>,
    onAgentSettingsChanged: createSubscription<AgentSettings>(IPC_CHANNELS.AGENT_SETTINGS_CHANGED),
    pickAgentWorkspace: () => ipcRenderer.invoke(IPC_CHANNELS.AGENT_PICK_WORKSPACE) as Promise<string | null>,
    executeAgentEnvelope: (envelope: ToolCallEnvelope, source: 'gemini' | 'local') =>
        ipcRenderer.invoke(IPC_CHANNELS.AGENT_EXECUTE_ENVELOPE, envelope, source) as Promise<ToolResultEnvelope | null>,
    onAgentApprovalRequest: createSubscription<AgentApprovalRequest>(IPC_CHANNELS.AGENT_REQUEST_APPROVAL),
    respondAgentApproval: (response: AgentApprovalResponse) =>
        ipcRenderer.send(IPC_CHANNELS.AGENT_APPROVAL_RESPONSE, response),
    getAgentAuditLog: (limit?: number) =>
        ipcRenderer.invoke(IPC_CHANNELS.AGENT_AUDIT_LOG_GET, limit) as Promise<AgentAuditEntry[]>,
    revealAgentAuditLog: () => ipcRenderer.send(IPC_CHANNELS.AGENT_AUDIT_LOG_REVEAL),
    injectAgentSystemPrompt: (kind?: 'gemini' | 'local', custom?: string) =>
        ipcRenderer.invoke(IPC_CHANNELS.AGENT_INJECT_GEMINI_PROMPT, kind ?? 'gemini', custom) as Promise<boolean>,
    sendAgentLocalChat: (messages: AgentLocalChatMessage[]) =>
        ipcRenderer.send(IPC_CHANNELS.AGENT_LOCAL_CHAT_SEND, messages),
    onAgentLocalChatToken: createSubscription<string>(IPC_CHANNELS.AGENT_LOCAL_CHAT_TOKEN),
    onAgentLocalChatDone: createSubscription<string>(IPC_CHANNELS.AGENT_LOCAL_CHAT_DONE),
};
