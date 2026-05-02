/**
 * Shared Constants
 *
 * Barrel export for all shared constants.
 */

export { IPC_CHANNELS, type IpcChannel } from './ipc-channels';
export * from './urls';
export {
    TOOL_CALL_FENCE,
    TOOL_RESULT_FENCE,
    AGENT_SYSTEM_PROMPT_GEMINI,
    AGENT_SYSTEM_PROMPT_LOCAL,
} from './agentPrompt';
