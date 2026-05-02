/**
 * Coordinated tests for QuickChatIpcHandler.
 *
 * Tests the full submit flow orchestration (4.2.15).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ipcMain, BrowserWindow } from 'electron';
import IpcManager from '../../../src/main/managers/ipcManager';
import WindowManager from '../../../src/main/managers/windowManager';
import { getTabFrameName } from '../../../src/shared/types/tabs';

// Use the centralized logger mock
vi.mock('../../../src/main/utils/logger');
import { mockLogger } from '../../../src/main/utils/__mocks__/logger';

// Mock electron-updater
vi.mock('electron-updater', () => ({
    autoUpdater: {
        on: vi.fn(),
        checkForUpdates: vi.fn().mockResolvedValue(undefined),
        quitAndInstall: vi.fn(),
        autoDownload: true,
        autoInstallOnAppQuit: true,
    },
}));

// Mock InjectionScriptBuilder
vi.mock('../../../src/main/utils/injectionScript', () => ({
    InjectionScriptBuilder: class MockInjectionScriptBuilder {
        withText() {
            return this;
        }
        withAutoSubmit() {
            return this;
        }
        build() {
            return 'mocked-injection-script';
        }
    },
}));

describe('QuickChatIpcHandler Coordinated Tests', () => {
    let mockStore: any;

    beforeEach(() => {
        vi.clearAllMocks();
        if ((ipcMain as any)._reset) (ipcMain as any)._reset();
        if ((BrowserWindow as any)._reset) (BrowserWindow as any)._reset();

        mockStore = {
            get: vi.fn(),
            set: vi.fn(),
            getAll: vi.fn(() => ({})),
        };
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('Full Submit Flow Orchestration (4.2.15)', () => {
        it('should submit quick chat via injectQuickChatSubmit without gemini:navigate', async () => {
            const windowManager = new WindowManager(false);

            const mockGeminiFrame = {
                name: 'placeholder',
                url: 'https://gemini.google.com/app',
                executeJavaScript: vi.fn().mockResolvedValue({ success: true }),
            };
            const mockMainWindow = {
                isDestroyed: () => false,
                webContents: {
                    send: vi.fn(),
                    mainFrame: {
                        frames: [mockGeminiFrame],
                    },
                },
                show: vi.fn(),
                focus: vi.fn(),
            };
            vi.spyOn(windowManager, 'getMainWindow').mockReturnValue(mockMainWindow as any);
            vi.spyOn(windowManager, 'hideQuickChat').mockImplementation(() => {});
            vi.spyOn(windowManager, 'focusMainWindow').mockImplementation(() => {});

            const ipcManager = new IpcManager(windowManager, null, null, null, null, null, mockStore, mockLogger);
            ipcManager.setupIpcHandlers();

            const submitListener = (ipcMain as any)._listeners.get('quick-chat:submit');
            expect(submitListener).toBeDefined();

            submitListener({}, 'Hello Gemini from Quick Chat');

            expect(windowManager.hideQuickChat).toHaveBeenCalled();
            expect(windowManager.focusMainWindow).toHaveBeenCalled();

            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();

            await Promise.resolve();
            await Promise.resolve();

            expect(mockGeminiFrame.executeJavaScript).toHaveBeenCalled();
        });

        it('should inject directly when persisted active tab id is available', async () => {
            const windowManager = new WindowManager(false);
            const tabId = 'persisted-tab-id';
            const mockGeminiFrame = {
                name: getTabFrameName(tabId),
                url: 'https://gemini.google.com/app',
                executeJavaScript: vi.fn().mockResolvedValue({ success: true }),
            };
            const mockMainWindow = {
                isDestroyed: () => false,
                webContents: {
                    send: vi.fn(),
                    mainFrame: {
                        frames: [mockGeminiFrame],
                    },
                },
                show: vi.fn(),
                focus: vi.fn(),
            };
            vi.spyOn(windowManager, 'getMainWindow').mockReturnValue(mockMainWindow as any);
            vi.spyOn(windowManager, 'getPersistedActiveTabId').mockReturnValue(tabId);
            const injectSubmitSpy = vi.spyOn(windowManager, 'injectQuickChatSubmit');
            vi.spyOn(windowManager, 'hideQuickChat').mockImplementation(() => {});
            vi.spyOn(windowManager, 'focusMainWindow').mockImplementation(() => {});

            const ipcManager = new IpcManager(windowManager, null, null, null, null, null, mockStore, mockLogger);
            ipcManager.setupIpcHandlers();

            const submitListener = (ipcMain as any)._listeners.get('quick-chat:submit');
            submitListener({}, 'Hello persisted tab');

            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
            expect(injectSubmitSpy).not.toHaveBeenCalled();
            expect(mockLogger.log).toHaveBeenCalledWith('Quick Chat submit using persisted active tab:', tabId);

            await Promise.resolve();
            await Promise.resolve();

            expect(mockGeminiFrame.executeJavaScript).toHaveBeenCalled();
        });

        it('should handle hide and cancel operations', () => {
            const windowManager = new WindowManager(false);
            vi.spyOn(windowManager, 'hideQuickChat').mockImplementation(() => {});

            const ipcManager = new IpcManager(windowManager, null, null, null, null, null, mockStore, mockLogger);
            ipcManager.setupIpcHandlers();

            // Test hide
            const hideListener = (ipcMain as any)._listeners.get('quick-chat:hide');
            hideListener();
            expect(windowManager.hideQuickChat).toHaveBeenCalled();

            // Reset mock
            (windowManager.hideQuickChat as ReturnType<typeof vi.fn>).mockClear();

            // Test cancel
            const cancelListener = (ipcMain as any)._listeners.get('quick-chat:cancel');
            cancelListener();
            expect(windowManager.hideQuickChat).toHaveBeenCalled();
        });

        it('should gracefully handle missing main window during injectQuickChatSubmit', async () => {
            const windowManager = new WindowManager(false);

            const mockMainWindow = {
                isDestroyed: () => false,
                webContents: {
                    send: vi.fn(),
                    mainFrame: {
                        frames: [],
                    },
                },
            };

            vi.spyOn(windowManager, 'getMainWindow')
                .mockReturnValueOnce(mockMainWindow as any)
                .mockReturnValue(null);
            vi.spyOn(windowManager, 'hideQuickChat').mockImplementation(() => {});
            vi.spyOn(windowManager, 'focusMainWindow').mockImplementation(() => {});

            const ipcManager = new IpcManager(windowManager, null, null, null, null, null, mockStore, mockLogger);
            ipcManager.setupIpcHandlers();

            const submitListener = (ipcMain as any)._listeners.get('quick-chat:submit');
            submitListener({}, 'Test text');

            await Promise.resolve();
            await Promise.resolve();

            expect(mockMainWindow.webContents.send).not.toHaveBeenCalled();
            expect(mockLogger.warn).toHaveBeenCalledWith('Cannot inject into Gemini: main window not found');
        });
    });
});
