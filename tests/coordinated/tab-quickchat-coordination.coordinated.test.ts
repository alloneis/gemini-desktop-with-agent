import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockIpcMain, mockBrowserWindow, mockNativeTheme, mockShell } = vi.hoisted(() => {
    const mockIpcMain = {
        on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
            mockIpcMain._listeners.set(channel, listener);
        }),
        handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
            mockIpcMain._handlers.set(channel, handler);
        }),
        removeAllListeners: vi.fn(),
        removeHandler: vi.fn(),
        _listeners: new Map<string, (...args: unknown[]) => unknown>(),
        _handlers: new Map<string, (...args: unknown[]) => unknown>(),
        _reset: () => {
            mockIpcMain._listeners.clear();
            mockIpcMain._handlers.clear();
        },
    };

    const mockBrowserWindow = {
        fromWebContents: vi.fn(),
        getAllWindows: vi.fn().mockReturnValue([]),
        _reset: () => {
            mockBrowserWindow.fromWebContents.mockReset();
            mockBrowserWindow.getAllWindows.mockReset();
            mockBrowserWindow.getAllWindows.mockReturnValue([]);
        },
    };

    let themeSource: 'light' | 'dark' | 'system' = 'system';
    const mockNativeTheme = {
        get themeSource() {
            return themeSource;
        },
        set themeSource(value: 'light' | 'dark' | 'system') {
            themeSource = value;
        },
        shouldUseDarkColors: false,
        _reset: () => {
            themeSource = 'system';
            mockNativeTheme.shouldUseDarkColors = false;
        },
    };

    const mockShell = {
        showItemInFolder: vi.fn(),
        _reset: () => {
            mockShell.showItemInFolder.mockReset();
        },
    };

    return { mockIpcMain, mockBrowserWindow, mockNativeTheme, mockShell };
});

vi.mock('electron', () => ({
    ipcMain: mockIpcMain,
    BrowserWindow: mockBrowserWindow,
    nativeTheme: mockNativeTheme,
    shell: mockShell,
    app: {
        isPackaged: false,
        getPath: vi.fn().mockReturnValue('/tmp'),
        on: vi.fn(),
        whenReady: vi.fn().mockResolvedValue(undefined),
    },
}));

vi.mock('../../src/main/store', () => ({
    default: class MockSettingsStore {
        private data: Record<string, unknown>;

        constructor(options: { defaults?: Record<string, unknown> }) {
            this.data = { ...(options.defaults ?? {}) };
        }

        get(key: string): unknown {
            return this.data[key];
        }

        set(key: string, value: unknown): void {
            this.data[key] = value;
        }
    },
}));

vi.mock('../../src/main/utils/logger');

import IpcManager from '../../src/main/managers/ipcManager';
import { IPC_CHANNELS } from '../../src/shared/constants/ipc-channels';
import { mockLogger } from '../../src/main/utils/__mocks__/logger';
import { createMockStore, createMockWindowManager, type MockWindowManager } from '../helpers/mocks';

function sendMessage(channel: string, ...args: unknown[]) {
    const listener = mockIpcMain._listeners.get(channel);
    if (!listener) {
        throw new Error(`No listener for channel: ${channel}`);
    }

    return listener({}, ...args);
}

describe('Tab + Quick Chat coordination', () => {
    let ipcManager: IpcManager;
    let windowManager: MockWindowManager;

    beforeEach(() => {
        vi.clearAllMocks();
        mockIpcMain._reset();
        mockBrowserWindow._reset();
        mockNativeTheme._reset();
        mockShell._reset();

        windowManager = createMockWindowManager();
        ipcManager = new IpcManager(
            windowManager as never,
            null,
            null,
            null,
            null,
            null,
            createMockStore({ theme: 'system' }) as never,
            mockLogger as never
        );
        ipcManager.setupIpcHandlers();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('each Quick Chat submit calls injectQuickChatSubmit with latest text (no tab churn)', async () => {
        const mainWindow = {
            webContents: {
                send: vi.fn(),
                mainFrame: { frames: [] },
            },
        };

        vi.spyOn(windowManager, 'getMainWindow').mockReturnValue(mainWindow as never);
        vi.spyOn(windowManager, 'hideQuickChat').mockImplementation(() => undefined);
        vi.spyOn(windowManager, 'focusMainWindow').mockImplementation(() => undefined);

        sendMessage(IPC_CHANNELS.QUICK_CHAT_SUBMIT, 'first');
        await Promise.resolve();
        sendMessage(IPC_CHANNELS.QUICK_CHAT_SUBMIT, 'second');
        await Promise.resolve();

        expect(windowManager.injectQuickChatSubmit).toHaveBeenNthCalledWith(1, 'first');
        expect(windowManager.injectQuickChatSubmit).toHaveBeenNthCalledWith(2, 'second');
        expect(mainWindow.webContents.send).not.toHaveBeenCalled();
    });

    it('ignores stale ready payload with unknown request metadata', async () => {
        await sendMessage(IPC_CHANNELS.GEMINI_READY, {
            requestId: 'expired-request',
            targetTabId: 'tab-expired',
        });

        expect(mockLogger.warn).toHaveBeenCalledWith('Ignoring stale gemini:ready payload with unknown requestId');
    });
});
