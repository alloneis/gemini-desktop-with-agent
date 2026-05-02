/**
 * Unit tests for QuickChatIpcHandler.
 *
 * Tests Quick Chat IPC handlers including:
 * - quick-chat:submit, hide, cancel
 * - gemini:ready with text injection
 * - E2E mode handling
 * - Error scenarios
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QuickChatIpcHandler } from '../../../../src/main/managers/ipc/QuickChatIpcHandler';
import type { IpcHandlerDependencies } from '../../../../src/main/managers/ipc/types';
import { createMockLogger, createMockWindowManager, createMockStore } from '../../../helpers/mocks';
import { IPC_CHANNELS } from '../../../../src/shared/constants/ipc-channels';
import { getTabFrameName } from '../../../../src/shared/types/tabs';

/** Mirrors QuickChatIpcHandler internal pending shape for test seeding */
interface PendingQuickChatRequest {
    requestId: string;
    targetTabId: string;
    text: string;
    createdAt: number;
}

// Mock Electron
const { mockIpcMain } = vi.hoisted(() => {
    const mockIpcMain = {
        on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
            mockIpcMain._listeners.set(channel, listener);
        }),
        handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
            mockIpcMain._handlers.set(channel, handler);
        }),
        _listeners: new Map<string, (...args: unknown[]) => void>(),
        _handlers: new Map<string, (...args: unknown[]) => unknown>(),
        _reset: () => {
            mockIpcMain._listeners.clear();
            mockIpcMain._handlers.clear();
        },
    };

    return { mockIpcMain };
});

vi.mock('electron', () => ({
    ipcMain: mockIpcMain,
}));

// Mock InjectionScriptBuilder
let autoSubmitArg: boolean | null = null;

vi.mock('../../../../src/main/utils/injectionScript', () => ({
    InjectionScriptBuilder: class MockInjectionScriptBuilder {
        withText() {
            return this;
        }
        withAutoSubmit(value: boolean) {
            autoSubmitArg = value;
            return this;
        }
        build() {
            return 'mocked-injection-script';
        }
    },
}));

// Note: We don't mock isGeminiDomain - it uses real implementation
// The test uses URLs like 'https://gemini.google.com/app' which match the real function

describe('QuickChatIpcHandler', () => {
    let handler: QuickChatIpcHandler;
    let mockDeps: IpcHandlerDependencies;
    let mockLogger: ReturnType<typeof createMockLogger>;
    let mockWindowManager: ReturnType<typeof createMockWindowManager>;
    let mockMainWindow: {
        webContents: {
            send: ReturnType<typeof vi.fn>;
            mainFrame: {
                frames: Array<{
                    name?: string;
                    url: string;
                    executeJavaScript: ReturnType<typeof vi.fn>;
                }>;
            };
        };
    };

    const getLatestRequestByTab = (): Map<string, string> =>
        (handler as unknown as { latestRequestByTab: Map<string, string> }).latestRequestByTab;

    const getPendingRequests = (): Map<string, PendingQuickChatRequest> =>
        (handler as unknown as { pendingRequests: Map<string, PendingQuickChatRequest> }).pendingRequests;

    function seedPendingQuickChat(text: string): { requestId: string; targetTabId: string } {
        const requestId = 'seed-request-id';
        const targetTabId = 'seed-tab-id';
        const request: PendingQuickChatRequest = {
            requestId,
            targetTabId,
            text,
            createdAt: Date.now(),
        };
        getPendingRequests().set(requestId, request);
        getLatestRequestByTab().set(targetTabId, requestId);
        return { requestId, targetTabId };
    }

    beforeEach(() => {
        vi.clearAllMocks();
        mockIpcMain._reset();
        autoSubmitArg = null;

        mockLogger = createMockLogger();
        mockWindowManager = createMockWindowManager();

        // Create mock main window with webContents
        mockMainWindow = {
            webContents: {
                send: vi.fn(),
                mainFrame: {
                    frames: [],
                },
            },
        };

        // Mock windowManager.getMainWindow to return our mock
        (mockWindowManager.getMainWindow as ReturnType<typeof vi.fn>).mockReturnValue(mockMainWindow);

        mockDeps = {
            store: createMockStore({}),
            logger: mockLogger,
            windowManager: mockWindowManager,
        } as unknown as IpcHandlerDependencies;

        handler = new QuickChatIpcHandler(mockDeps);
    });

    describe('register', () => {
        it('registers all expected IPC listeners', () => {
            handler.register();

            expect(mockIpcMain.on).toHaveBeenCalledWith(IPC_CHANNELS.QUICK_CHAT_SUBMIT, expect.any(Function));
            expect(mockIpcMain.on).toHaveBeenCalledWith(IPC_CHANNELS.GEMINI_READY, expect.any(Function));
            expect(mockIpcMain.on).toHaveBeenCalledWith(IPC_CHANNELS.QUICK_CHAT_HIDE, expect.any(Function));
            expect(mockIpcMain.on).toHaveBeenCalledWith(IPC_CHANNELS.QUICK_CHAT_CANCEL, expect.any(Function));
        });
    });

    describe('quick-chat:submit handler', () => {
        beforeEach(() => {
            handler.register();
        });

        it('hides quick chat and focuses main window (4.2.7)', async () => {
            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_SUBMIT);
            listener!({}, 'Hello Gemini!');
            await Promise.resolve();

            expect(mockWindowManager.hideQuickChat).toHaveBeenCalled();
            expect(mockWindowManager.focusMainWindow).toHaveBeenCalled();
        });

        it('injects into active tab via windowManager.injectQuickChatSubmit (no new tab)', async () => {
            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_SUBMIT);
            listener!({}, 'Hello Gemini!');
            await Promise.resolve();

            expect(mockWindowManager.injectQuickChatSubmit).toHaveBeenCalledWith('Hello Gemini!');
            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
        });

        it('injects via iframe when persisted active tab id is set', async () => {
            const tabId = 'unit-persisted-tab';
            (mockWindowManager.getPersistedActiveTabId as ReturnType<typeof vi.fn>).mockReturnValue(tabId);
            const geminiFrame = {
                name: getTabFrameName(tabId),
                url: 'https://gemini.google.com/app',
                executeJavaScript: vi.fn().mockResolvedValue({ success: true }),
            };
            mockMainWindow.webContents.mainFrame.frames = [geminiFrame];

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_SUBMIT);
            listener!({}, 'Hello persisted!');
            await Promise.resolve();
            await Promise.resolve();

            expect(mockWindowManager.injectQuickChatSubmit).not.toHaveBeenCalled();
            expect(mockLogger.log).toHaveBeenCalledWith('Quick Chat submit using persisted active tab:', tabId);
            expect(geminiFrame.executeJavaScript).toHaveBeenCalledWith('mocked-injection-script');
        });

        it('logs when injection returns false (4.2.8)', async () => {
            (mockWindowManager.injectQuickChatSubmit as ReturnType<typeof vi.fn>).mockResolvedValue(false);

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_SUBMIT);
            listener!({}, 'Hello Gemini!');
            await Promise.resolve();
            await Promise.resolve();

            expect(mockLogger.warn).toHaveBeenCalledWith(
                'Quick Chat submit did not complete injection; check main window / Gemini tab'
            );
        });

        it('logs truncated text preview', async () => {
            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_SUBMIT);
            listener!({}, 'Hello Gemini!');
            await Promise.resolve();

            expect(mockLogger.log).toHaveBeenCalledWith(
                'Quick Chat submit received:',
                expect.stringContaining('Hello Gemini')
            );
        });
    });

    describe('quick-chat:hide handler', () => {
        beforeEach(() => {
            handler.register();
        });

        it('calls windowManager.hideQuickChat (4.2.9)', () => {
            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_HIDE);
            listener!();

            expect(mockWindowManager.hideQuickChat).toHaveBeenCalled();
        });

        it('handles error gracefully', () => {
            (mockWindowManager.hideQuickChat as ReturnType<typeof vi.fn>).mockImplementation(() => {
                throw new Error('Hide error');
            });

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_HIDE);

            expect(() => listener!()).not.toThrow();
            expect(mockLogger.error).toHaveBeenCalledWith(
                'Error during hiding quick chat:',
                expect.objectContaining({ error: 'Hide error' })
            );
        });
    });

    describe('quick-chat:cancel handler', () => {
        beforeEach(() => {
            handler.register();
        });

        it('calls windowManager.hideQuickChat (4.2.10)', () => {
            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_CANCEL);
            listener!();

            expect(mockWindowManager.hideQuickChat).toHaveBeenCalled();
        });

        it('logs cancellation', () => {
            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.QUICK_CHAT_CANCEL);
            listener!();

            expect(mockLogger.log).toHaveBeenCalledWith('Quick Chat cancelled');
        });
    });

    describe('gemini:ready handler', () => {
        beforeEach(() => {
            handler.register();
        });

        it('triggers text injection (4.2.11)', async () => {
            const { requestId, targetTabId } = seedPendingQuickChat('Inject this text');

            const mockGeminiFrame = {
                name: getTabFrameName(targetTabId),
                url: 'https://gemini.google.com/app',
                executeJavaScript: vi.fn().mockResolvedValue({ success: true }),
            };
            mockMainWindow.webContents.mainFrame.frames = [mockGeminiFrame];

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.GEMINI_READY);
            await listener!({}, { requestId, targetTabId });

            expect(mockGeminiFrame.executeJavaScript).toHaveBeenCalled();
            expect(mockLogger.log).toHaveBeenCalledWith('Text injected into Gemini successfully');
            expect(getLatestRequestByTab().has(targetTabId)).toBe(false);
        });

        it('logs error when Gemini iframe not found (4.2.12)', async () => {
            const { requestId, targetTabId } = seedPendingQuickChat('Inject this text');

            mockMainWindow.webContents.mainFrame.frames = [
                { name: 'gemini-tab-some-other-id', url: 'https://gemini.google.com/app', executeJavaScript: vi.fn() },
            ];

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.GEMINI_READY);
            await listener!({}, { requestId, targetTabId });

            expect(mockLogger.error).toHaveBeenCalledWith('Cannot inject text: target tab frame not found');
        });

        it('logs error when main window not found', async () => {
            const { requestId, targetTabId } = seedPendingQuickChat('Inject this text');

            (mockWindowManager.getMainWindow as ReturnType<typeof vi.fn>).mockReturnValue(null);

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.GEMINI_READY);
            await listener!({}, { requestId, targetTabId });

            expect(mockLogger.error).toHaveBeenCalledWith('Cannot inject text: main window not found');
        });

        it('handles injection script failure (4.2.14)', async () => {
            const { requestId, targetTabId } = seedPendingQuickChat('Inject this text');

            const mockGeminiFrame = {
                name: getTabFrameName(targetTabId),
                url: 'https://gemini.google.com/app',
                executeJavaScript: vi.fn().mockResolvedValue({ success: false, error: 'Editor not found' }),
            };
            mockMainWindow.webContents.mainFrame.frames = [mockGeminiFrame];

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.GEMINI_READY);
            await listener!({}, { requestId, targetTabId });

            expect(mockLogger.error).toHaveBeenCalledWith(
                'Injection script returned failure:',
                expect.objectContaining({
                    details: undefined,
                    error: 'Editor not found',
                })
            );
        });

        it('handles executeJavaScript exception', async () => {
            const { requestId, targetTabId } = seedPendingQuickChat('Inject this text');

            const mockGeminiFrame = {
                name: getTabFrameName(targetTabId),
                url: 'https://gemini.google.com/app',
                executeJavaScript: vi.fn().mockRejectedValue(new Error('JS execution failed')),
            };
            mockMainWindow.webContents.mainFrame.frames = [mockGeminiFrame];

            const listener = mockIpcMain._listeners.get(IPC_CHANNELS.GEMINI_READY);
            await listener!({}, { requestId, targetTabId });

            expect(mockLogger.error).toHaveBeenCalledWith('Failed to inject text into Gemini:', expect.any(Error));
        });
    });

    describe('E2E mode handling', () => {
        beforeEach(() => {
            handler.register();
        });

        it('disables auto-submit in E2E mode for gemini:ready injection (4.2.13)', async () => {
            const originalArgv = process.argv;
            process.argv = [...originalArgv, '--e2e-disable-auto-submit'];

            try {
                const { requestId, targetTabId } = seedPendingQuickChat('Test text');

                const mockGeminiFrame = {
                    name: getTabFrameName(targetTabId),
                    url: 'https://gemini.google.com/app',
                    executeJavaScript: vi.fn().mockResolvedValue({ success: true }),
                };
                mockMainWindow.webContents.mainFrame.frames = [mockGeminiFrame];

                const listener = mockIpcMain._listeners.get(IPC_CHANNELS.GEMINI_READY);
                await listener!({}, { requestId, targetTabId });

                expect(autoSubmitArg).toBe(false);
            } finally {
                process.argv = originalArgv;
            }
        });
    });
});
