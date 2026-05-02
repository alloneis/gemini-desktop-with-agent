# Explore project structure

_Exported on 5/1/2026 at 22:54:44 GMT+8 from Cursor (2.5.22)_

---

**Cursor**

I apologize for the accidental tool calls in my previous turn. I am in Ask mode and cannot modify files. Let me now provide you with the comprehensive overview of the project based on my thorough exploration.

---

# Comprehensive Project Overview: Gemini Desktop

## 1. Overall Project Structure and Architecture

The project is located at `d:\Users\Administrator\AppData\Local\Programs\cursor\.project\gemini-desktop` and is an **Electron desktop wrapper for Google Gemini** with enhanced features.

### Top-Level Directory Structure

```
gemini-desktop/
├── package.json                 # Project manifest
├── package-lock.json
├── tsconfig.json               # Renderer TypeScript config
├── tsconfig.electron.json      # Main/preload TypeScript config
├── tsconfig.node.json
├── vite.config.ts              # Vite build configuration
├── index.html                  # Main window entry HTML
├── config/                     # Build/test configuration
│   ├── electron-builder.config.cjs
│   └── vitest/
├── scripts/                    # Build/release scripts
├── build/                      # Build assets (icons, entitlements)
├── src/                        # Source code
│   ├── main/                   # Electron main process
│   ├── renderer/               # Electron renderer process (React UI)
│   ├── preload/                # Preload scripts
│   ├── shared/                 # Shared types and constants
│   └── types/                  # Additional type definitions
└── tests/                      # Test suites
```

### Source Architecture

```
src/
├── main/                       # Main Process (Node.js/Electron)
│   ├── main.ts                 # Entry point
│   ├── ApplicationContext.ts   # Manager aggregation interface
│   ├── store.ts                # JSON-based settings store
│   ├── types.ts                # Main process types
│   ├── managers/               # Domain managers
│   │   ├── ipcManager.ts       # Central IPC orchestrator
│   │   ├── windowManager.ts    # Window lifecycle
│   │   ├── hotkeyManager.ts    # Keyboard shortcuts
│   │   ├── trayManager.ts      # System tray
│   │   ├── badgeManager.ts     # Taskbar badges
│   │   ├── notificationManager.ts  # OS notifications
│   │   ├── updateManager.ts    # Auto-updater
│   │   ├── exportManager.ts    # Chat export (PDF/Markdown)
│   │   ├── llmManager.ts       # Local LLM (text prediction)
│   │   ├── menuManager.ts      # Application menus
│   │   └── ipc/                # Individual IPC handlers
│   ├── windows/                # Window classes
│   │   ├── mainWindow.ts
│   │   ├── quickChatWindow.ts
│   │   ├── optionsWindow.ts
│   │   └── authWindow.ts
│   ├── platform/               # Platform adapters
│   │   ├── PlatformAdapter.ts  # Interface
│   │   ├── platformAdapterFactory.ts
│   │   └── adapters/
│   │       ├── WindowsAdapter.ts
│   │       ├── MacAdapter.ts
│   │       ├── LinuxX11Adapter.ts
│   │       └── LinuxWaylandAdapter.ts
│   └── utils/                  # Utilities
│       ├── security.ts         # Header stripping, permissions
│       ├── injectionScript.ts  # Quick Chat DOM injection
│       ├── chatExtraction.ts   # Chat export extraction scripts
│       ├── logger.ts
│       └── constants.ts
├── preload/                    # Preload Scripts
│   ├── preload.ts              # Exposes window.electronAPI
│   ├── createSubscription.ts   # IPC subscription helper
│   └── api/                    # API modules (theme, shell, etc.)
├── renderer/                   # Renderer Process (React)
│   ├── main.tsx                # React root entry
│   ├── App.tsx                 # Root App component
│   ├── components/             # React components
│   ├── context/                # React contexts
│   ├── hooks/                  # Custom React hooks
│   ├── windows/                # Multi-page entries
│   │   ├── options/
│   │   └── quickchat/
│   └── utils/
└── shared/                     # Shared code
    ├── constants/
    │   └── ipc-channels.ts     # IPC channel names
    └── types/
        └── ipc.ts              # ElectronAPI interface
```

---

## 2. Electron App Confirmation

**Yes, this is definitively an Electron application** with a standard three-process architecture:

### Main Process

**Entry Point:** `src/main/main.ts`

```1:30:src/main/main.ts
/**
 * Electron Main Process
 *
 * This is the entry point for the Electron application.
 * It creates a frameless window with a custom titlebar and
 * strips X-Frame-Options headers to allow embedding Gemini in an iframe.
 */
```

The main process initializes a suite of managers:

- `WindowManager` - Creates/manages all windows
- `IpcManager` - Handles all IPC communication
- `HotkeyManager` - Global and application shortcuts
- `TrayManager` - System tray icon
- `BadgeManager` - Taskbar badge counts
- `NotificationManager` - OS native notifications
- `UpdateManager` - Auto-update via electron-updater
- `ExportManager` - PDF/Markdown chat export
- `LlmManager` - Local LLM text prediction
- `MenuManager` - Native application menus

### Renderer Process

**Entry Point:** `src/renderer/main.tsx`

```1:15:src/renderer/main.tsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

// Mark app start for performance measurement
performance.mark('app-start');

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
        <ErrorBoundary>
            <App />
        </ErrorBoundary>
    </React.StrictMode>
);
```

### Preload Script

**Entry Point:** `src/preload/preload.ts`

```1:43:src/preload/preload.ts
import { contextBridge } from 'electron';
import type { ElectronAPI } from '../shared/types';
import { alwaysOnTopAPI } from './api/alwaysOnTop';
// ... other API imports

const electronAPI: ElectronAPI = {
    ...windowAPI,
    ...platformAPI,
    ...themeAPI,
    ...quickChatAPI,
    ...geminiAPI,
    ...hotkeysAPI,
    ...alwaysOnTopAPI,
    ...zoomAPI,
    ...updatesAPI,
    ...devTestingAPI,
    ...toastAPI,
    ...shellAPI,
    ...textPredictionAPI,
    ...notificationsAPI,
    ...startupAPI,
    ...exportAPI,
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
```

The preload script exposes a typed `window.electronAPI` object to the renderer, aggregating 18 different API modules.

---

## 3. AI/Gemini Integration

### Primary Integration: Gemini Web App via Iframe

The app embeds `https://gemini.google.com` in an iframe within the main window. The main process strips security headers (`X-Frame-Options`, CSP `frame-ancestors`) to allow this embedding.

**Security header stripping** (`src/main/utils/security.ts`):

```21:58:src/main/utils/security.ts
export function setupHeaderStripping(session: Session): void {
    const allowedUrls = [
        '*://gemini.google.com/*',
        '*://*.gemini.google.com/*',
        '*://aistudio.google.com/*',
        '*://accounts.google.com/*',
        // ...
    ];

    session.webRequest.onHeadersReceived({ urls: allowedUrls }, (details, callback) => {
        const responseHeaders = { ...details.responseHeaders };
        delete responseHeaders['x-frame-options'];
        delete responseHeaders['X-Frame-Options'];
        // Remove frame-ancestors from CSP
        if (responseHeaders['content-security-policy']) {
            responseHeaders['content-security-policy'] = responseHeaders['content-security-policy'].map((csp) =>
                csp.replace(/frame-ancestors[^;]*(;|$)/gi, '')
            );
        }
        callback({ responseHeaders });
    });
}
```

### Quick Chat Integration

Quick Chat submits text that gets injected into the Gemini iframe via JavaScript execution:

```214:260:src/main/managers/ipc/QuickChatIpcHandler.ts
    private async _injectTextIntoGeminiIframe(request: PendingQuickChatRequest): Promise<void> {
        const mainWindow = this.deps.windowManager.getMainWindow();
        // ...
        const frameName = getTabFrameName(request.targetTabId);
        const frames = mainWindow.webContents.mainFrame.frames;
        const targetFrame = frames.find((frame) => frame.name === frameName);
        // ...
        const injectionScript = new InjectionScriptBuilder().withText(request.text).withAutoSubmit(!isE2EMode).build();
        const result = (await targetFrame.executeJavaScript(injectionScript)) as InjectionResult;
```

### Response Completion Detection

The main window monitors Gemini's streaming API to detect when a response finishes:

```421:485:src/main/windows/mainWindow.ts
    private setupResponseDetection(): void {
        const geminiApiFilter = { urls: [GEMINI_RESPONSE_API_PATTERN] };
        this.responseDetectionListener = (details: Electron.OnCompletedListenerDetails) => {
            if (!this.responseDetectionActive) return;
            if (details.statusCode !== 200) return;
            // Debounce to prevent rapid notifications
            const now = Date.now();
            if (now - this.lastResponseCompleteTime < MainWindow.RESPONSE_DEBOUNCE_MS) return;
            this.lastResponseCompleteTime = now;
            this.emit('response-complete');
        };
        session.defaultSession.webRequest.onCompleted(geminiApiFilter, this.responseDetectionListener);
    }
```

### Local LLM Text Prediction (Optional)

The app includes an optional local LLM feature using `node-llama-cpp` for text prediction in Quick Chat.

**Model Registry** (`src/main/managers/llmManager.ts`):

```67:95:src/main/managers/llmManager.ts
export const MODEL_REGISTRY: Record<string, ModelConfig> = {
    'qwen3-0.6b': {
        id: 'qwen3-0.6b',
        displayName: 'Qwen3 0.6B',
        uri: 'hf:Qwen/Qwen3-0.6B-GGUF/Qwen3-0.6B-Q8_0.gguf',
        fileName: 'hf_Qwen_Qwen3-0.6B-Q8_0.gguf',
        sizeBytes: 640_000_000,
    },
    'qwen3-1.7b': { ... },
    'qwen3-4b': { ... },
};
```

---

## 4. IPC Communication Patterns

### Centralized IPC Architecture

IPC is managed through `IpcManager` which orchestrates domain-specific handlers extending `BaseIpcHandler`.

**IPC Channel Constants** (`src/shared/constants/ipc-channels.ts`):

```14:134:src/shared/constants/ipc-channels.ts
export const IPC_CHANNELS = {
    WINDOW_MINIMIZE: 'window-minimize',
    WINDOW_MAXIMIZE: 'window-maximize',
    THEME_GET: 'theme:get',
    THEME_SET: 'theme:set',
    QUICK_CHAT_SUBMIT: 'quick-chat:submit',
    GEMINI_NAVIGATE: 'gemini:navigate',
    TABS_GET_STATE: 'tabs:get-state',
    EXPORT_CHAT_PDF: 'export-chat:pdf',
    EXPORT_CHAT_MARKDOWN: 'export-chat:markdown',
    SHELL_SHOW_ITEM_IN_FOLDER: 'shell:show-item-in-folder',
    TEXT_PREDICTION_PREDICT: 'text-prediction:predict',
    // ... 60+ channels total
} as const;
```

### IPC Handler Pattern

Each domain has its own handler class:

```1:48:src/main/managers/ipc/ShellIpcHandler.ts
/**
 * Shell IPC Handler.
 *
 * Handles shell-related IPC channels for filesystem operations.
 */
export class ShellIpcHandler extends BaseIpcHandler {
    register(): void {
        ipcMain.on(IPC_CHANNELS.SHELL_SHOW_ITEM_IN_FOLDER, (_event, filePath: string) => {
            try {
                if (typeof filePath !== 'string' || filePath.trim().length === 0) {
                    this.logger.warn('Invalid file path for reveal in folder:', filePath);
                    return;
                }
                this.logger.log('Revealing file in folder:', filePath);
                shell.showItemInFolder(filePath);
            } catch (error) {
                this.handleError('Error revealing file in folder:', error, { filePath });
            }
        });
    }

    unregister(): void {
        ipcMain.removeAllListeners(IPC_CHANNELS.SHELL_SHOW_ITEM_IN_FOLDER);
    }
}
```

### Typed Preload API

The `ElectronAPI` interface (`src/shared/types/ipc.ts`) defines all methods exposed to the renderer:

```27:427:src/shared/types/ipc.ts
export interface ElectronAPI {
    minimizeWindow: () => void;
    maximizeWindow: () => void;
    closeWindow: () => void;
    getTheme: () => Promise<ThemeData>;
    setTheme: (theme: ThemePreference) => void;
    submitQuickChat: (text: string) => void;
    exportChatToPdf: () => void;
    exportChatToMarkdown: () => void;
    revealInFolder: (path: string) => void;
    predictText: (partialText: string) => Promise<string | null>;
    // ... 70+ methods
}
```

---

## 5. UI Structure (React)

### Framework

- **React 19.2.4** with TypeScript
- **Vite 7.0.4** as the build tool with `@vitejs/plugin-react`
- **Framer Motion** for animations
- Custom CSS (no Tailwind/MUI)

### Component Architecture

**Main App** (`src/renderer/App.tsx`):

```1:167:src/renderer/App.tsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { MainLayout, OfflineOverlay, GeminiErrorBoundary, TabBar, TabPanel } from './components';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider, useToast } from './context/ToastContext';
import { UpdateToastProvider } from './context/UpdateToastContext';
import { TabProvider, useTabContext } from './context/TabContext';
import './App.css';

function AppContent() {
    const { tabs, activeTabId, createTabAndActivate, closeTab, setActiveTab } = useTabContext();
    // ...
    return (
        <MainLayout tabBar={<TabBar ... />}>
            <TabPanel tabs={tabs} activeTabId={activeTabId} ... />
        </MainLayout>
    );
}

function App() {
    return (
        <ThemeProvider>
            <ToastProvider>
                <UpdateToastProvider>
                    <TabProvider>
                        <AppContent />
                    </TabProvider>
                </UpdateToastProvider>
            </ToastProvider>
        </ThemeProvider>
    );
}
```

### Multi-Page App

Vite is configured as a multi-page app with three entry points:

```30:38:vite.config.ts
    build: {
        rollupOptions: {
            input: {
                main: resolve(__dirname, 'index.html'),
                options: resolve(__dirname, 'src/renderer/windows/options/options.html'),
                quickchat: resolve(__dirname, 'src/renderer/windows/quickchat/quickchat.html'),
            },
        },
    },
```

### Key Components

1. **TabPanel** (`src/renderer/components/tabs/TabPanel.tsx`) - Renders multiple iframes, one per tab
2. **Titlebar** (`src/renderer/components/titlebar/Titlebar.tsx`) - Custom frameless titlebar with VS Code-style menus
3. **QuickChatApp** (`src/renderer/components/quickchat/QuickChatApp.tsx`) - Spotlight-style floating input
4. **OptionsWindow** (`src/renderer/components/options/OptionsWindow.tsx`) - Settings with tabs for Theme, Hotkeys, Updates, Text Prediction, Notifications, Startup

---

## 6. File Management and Command Execution Features

### File Operations

1. **Shell API** (`src/preload/api/shell.ts`):
    - `revealInFolder(path)` - Opens file explorer and selects the file

2. **Export Manager** (`src/main/managers/exportManager.ts`):
    - **Export to PDF**: Extracts chat DOM, renders styled HTML, uses `printToPDF()` in hidden window
    - **Export to Markdown**: Extracts chat DOM, converts HTML to Markdown via Turndown

### Chat Extraction Script

```1:140:src/main/utils/chatExtraction.ts
export const CHAT_EXTRACTION_SCRIPT = `
(() => {
    try {
        const selectors = {
            turns: ['chat-turn', 'conversation-turn', '.conversation-container'],
            userQuery: ['.user-query', '.user-prompt-container'],
            modelResponse: ['.model-response', 'model-response', '.markdown'],
            title: ${TITLE_SELECTORS_JSON},
        };
        // DOM traversal to extract conversation turns...
    })()
`;
```

### Settings Store

A simple JSON-based settings store (`src/main/store.ts`) persists user preferences:

```80:102:src/main/store.ts
export default class SettingsStore<T extends Record<string, unknown>> {
    readonly _path: string;
    readonly _defaults: Partial<T>;
    _data: T;

    constructor(opts: SettingsStoreOptions = {}) {
        const userDataPath = app.getPath('userData');
        this._path = path.join(userDataPath, opts.configName + '.json');
        this._data = this._loadData();
    }
}
```

### No Arbitrary Command Execution

The app does **not** expose arbitrary shell command execution to the renderer. The only filesystem-related operations are:

- `shell.showItemInFolder()` (reveal file in explorer)
- File save dialogs for export
- Standard Electron auto-updater operations

---

## 7. Build System and Package.json Dependencies

### Build System

- **Vite** for renderer bundling (dev server on port 1420)
- **TypeScript** (`tsc`) for type checking
- **electron-builder** for packaging (NSIS for Windows, DMG/ZIP for macOS, AppImage/DEB/RPM for Linux)

**Key Scripts** (`package.json`):

```21:66:package.json
    "

# Comprehensive Project Overview: Gemini Desktop

## 1. Overall Project Structure and Architecture

**Gemini Desktop** is an Electron-based desktop wrapper for Google Gemini with enhanced features. It is built as a multi-page Electron application with a sophisticated architecture that cleanly separates concerns across main process, preload scripts, and renderer processes.

### Key Directories

```

gemini-desktop/
├── src/
│ ├── main/ # Electron main process code
│ │ ├── managers/ # Manager classes (Window, IPC, Hotkey, Tray, etc.)
│ │ ├── windows/ # Window classes (Main, Auth, Options, QuickChat)
│ │ ├── platform/ # Platform adapters (Windows, macOS, Linux)
│ │ └── utils/ # Utilities (security, logger, paths, etc.)
│ ├── preload/ # Preload scripts exposing APIs to renderer
│ │ └── api/ # Domain-specific API modules
│ ├── renderer/ # React UI code
│ │ ├── components/ # React components (tabs, titlebar, options, etc.)
│ │ ├── context/ # React context providers (Tab, Theme, Toast)
│ │ ├── hooks/ # Custom React hooks
│ │ ├── windows/ # Entry points for options/quickchat pages
│ │ └── utils/ # Renderer utilities
│ └── shared/ # Shared types and constants
│ ├── constants/ # IPC channel names, URLs
│ └── types/ # TypeScript interfaces
├── tests/ # Comprehensive test suite (unit, integration, e2e)
├── config/ # Configuration files (electron-builder, vitest, wdio)
├── scripts/ # Build and release scripts
└── build/ # App icons and build resources

````

### Architecture Pattern

The project uses a **manager-centric architecture** in the main process:
- `WindowManager` - Coordinates all application windows
- `IpcManager` - Centralizes all IPC communication via domain-specific handlers
- `HotkeyManager` - Manages global and application shortcuts
- `TrayManager` - System tray integration
- `UpdateManager` - Auto-update logic
- `NotificationManager` - Response notifications
- `LlmManager` - Local LLM inference for text prediction
- `ExportManager` - Chat export to PDF/Markdown

---

## 2. Electron App Structure

This is definitively an Electron application with a clear separation of main process, renderer process, and preload scripts.

### Main Process Entry Point

```typescript:1:10:src/main/main.ts
/**
 * Electron Main Process
 *
 * This is the entry point for the Electron application.
 * It creates a frameless window with a custom titlebar and
 * strips X-Frame-Options headers to allow embedding Gemini in an iframe.
 */
````

The main process is located at `src/main/main.ts`. Key responsibilities:

- Initializes all managers (`WindowManager`, `IpcManager`, `HotkeyManager`, etc.)
- Sets up crash reporting
- Handles single-instance lock
- Manages app lifecycle (`ready`, `window-all-closed`, `before-quit`, `will-quit`)
- Applies security settings (header stripping, webview blocking)
- Registers global hotkeys

### Preload Script

```typescript:1:43:src/preload/preload.ts
import { contextBridge } from 'electron';

import type { ElectronAPI } from '../shared/types';
import { alwaysOnTopAPI } from './api/alwaysOnTop';
import { devTestingAPI } from './api/devTesting';
// ... other API imports

const electronAPI: ElectronAPI = {
    ...windowAPI,
    ...platformAPI,
    ...themeAPI,
    ...quickChatAPI,
    ...geminiAPI,
    ...hotkeysAPI,
    ...alwaysOnTopAPI,
    ...zoomAPI,
    ...updatesAPI,
    ...devTestingAPI,
    ...toastAPI,
    ...shellAPI,
    ...textPredictionAPI,
    ...notificationsAPI,
    ...startupAPI,
    ...exportAPI,
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
```

The preload script (`src/preload/preload.ts`) uses `contextBridge.exposeInMainWorld()` to expose a typed `window.electronAPI` object to the renderer process. It is organized into domain-specific API modules under `src/preload/api/`.

### Renderer Process

The renderer is a **React 19** application with multiple entry points:

- **Main window**: `src/renderer/main.tsx` -> `src/renderer/App.tsx`
- **Options window**: `src/renderer/windows/options/main.tsx`
- **Quick Chat window**: `src/renderer/windows/quickchat/main.tsx`

The renderer uses Vite for development and bundling.

---

## 3. AI/Gemini Integration

### Gemini Embedding via iframe

The core AI integration is achieved by embedding `https://gemini.google.com/app` in an iframe within the main window. The Electron main process strips security headers (`X-Frame-Options`, CSP `frame-ancestors`) to allow this embedding:

```typescript:21:58:src/main/utils/security.ts
export function setupHeaderStripping(session: Session): void {
    const allowedUrls = [
        '*://gemini.google.com/*',
        '*://*.gemini.google.com/*',
        '*://aistudio.google.com/*',
        // ...
    ];

    session.webRequest.onHeadersReceived({ urls: allowedUrls }, (details, callback) => {
        const responseHeaders = { ...details.responseHeaders };
        delete responseHeaders['x-frame-options'];
        delete responseHeaders['X-Frame-Options'];
        // Remove frame-ancestors from CSP
        // ...
        callback({ responseHeaders });
    });
}
```

### Tab-Based Multi-Session Support

The app supports up to 20 tabs, each with its own Gemini iframe:

```typescript:1:30:src/renderer/context/TabContext.tsx
const MAX_TABS = 20;
const SAVE_DEBOUNCE_MS = 200;

interface TabContextValue {
    tabs: TabState[];
    activeTabId: string;
    maxTabs: number;
    isAtTabLimit: boolean;
    createTab: () => string | null;
    createTabAndActivate: (preferredTabId?: string) => string | null;
    closeTab: (id: string) => void;
    setActiveTab: (id: string) => void;
    // ...
}
```

### Response Detection

The main process monitors Gemini's streaming API endpoints to detect when a response is complete:

```typescript:421:485:src/main/windows/mainWindow.ts
private setupResponseDetection(): void {
    // Monitor Gemini's streaming API endpoints
    const geminiApiFilter = { urls: [GEMINI_RESPONSE_API_PATTERN] };

    session.defaultSession.webRequest.onCompleted(geminiApiFilter, (details) => {
        // Only process successful streaming response completions
        if (details.statusCode !== 200) return;

        // Apply debouncing
        const now = Date.now();
        if (now - this.lastResponseCompleteTime < MainWindow.RESPONSE_DEBOUNCE_MS) return;

        this.lastResponseCompleteTime = now;
        this.emit('response-complete');
    });
}
```

### Quick Chat Feature

A Spotlight-like floating input window (`QuickChatApp.tsx`) allows users to quickly send prompts to Gemini without switching to the main window. It navigates the main window's iframe via IPC when submitted.

### Local LLM Text Prediction (Optional)

The app includes an optional local LLM feature using `node-llama-cpp` for text prediction in the Quick Chat window:

```typescript:120:144:src/main/managers/llmManager.ts
export default class LlmManager {
    private status: ModelStatus = 'not-downloaded';
    private gpuEnabled = false;
    private errorMessage: string | null = null;
    private downloadProgress = 0;
    private currentModelId: string = DEFAULT_MODEL_ID;

    // node-llama-cpp instances
    private llama: Llama | null = null;
    private model: LlamaModel | null = null;
    private context: LlamaContext | null = null;
    private completion: LlamaCompletion | null = null;
```

Supported models include Qwen3 0.6B, 1.7B, and 4B downloaded from Hugging Face.

---

## 4. IPC Communication Patterns

The IPC architecture is highly structured and type-safe.

### IPC Channel Constants

All channels are centralized in `src/shared/constants/ipc-channels.ts`:

```typescript:14:40:src/shared/constants/ipc-channels.ts
export const IPC_CHANNELS = {
    // Window controls
    WINDOW_MINIMIZE: 'window-minimize',
    WINDOW_MAXIMIZE: 'window-maximize',
    WINDOW_CLOSE: 'window-close',
    // Theme
    THEME_GET: 'theme:get',
    THEME_SET: 'theme:set',
    THEME_CHANGED: 'theme:changed',
    // Quick Chat
    QUICK_CHAT_SUBMIT: 'quick-chat:submit',
    QUICK_CHAT_HIDE: 'quick-chat:hide',
    // Gemini Iframe Navigation
    GEMINI_NAVIGATE: 'gemini:navigate',
    GEMINI_READY: 'gemini:ready',
    // ...
} as const;
```

### Domain-Specific IPC Handlers

The `IpcManager` orchestrates multiple domain-specific handlers:

```typescript:82:199:src/main/managers/ipcManager.ts
export default class IpcManager {
    private readonly handlers: BaseIpcHandler[] = [];

    constructor(...) {
        this.handlers = [
            new ShellIpcHandler(handlerDeps),
            new WindowIpcHandler(handlerDeps),
            new ThemeIpcHandler(handlerDeps),
            new ZoomIpcHandler(handlerDeps),
            new AlwaysOnTopIpcHandler(handlerDeps),
            new HotkeyIpcHandler(handlerDeps),
            new AppIpcHandler(handlerDeps),
            new AutoUpdateIpcHandler(handlerDeps),
            this.quickChatHandler,
            this.textPredictionHandler,
            this.responseNotificationHandler,
            new LaunchAtStartupIpcHandler(handlerDeps),
            new ExportIpcHandler(handlerDeps),
            this.tabStateHandler,
        ];
    }

    setupIpcHandlers(): void {
        for (const handler of this.handlers) {
            handler.register();
        }
    }
}
```

### Preload API Pattern

The preload uses a `createSubscription` helper for event-based IPC:

```typescript:1:27:src/preload/api/gemini.ts
import { ipcRenderer } from 'electron';
import { createSubscription } from '../createSubscription';

export const geminiAPI = {
    onGeminiNavigate: createSubscription<GeminiNavigatePayload>(IPC_CHANNELS.GEMINI_NAVIGATE),
    signalGeminiReady: (payload) => ipcRenderer.send(IPC_CHANNELS.GEMINI_READY, payload),
    getTabState: () => ipcRenderer.invoke(IPC_CHANNELS.TABS_GET_STATE),
    saveTabState: (state) => ipcRenderer.send(IPC_CHANNELS.TABS_SAVE_STATE, state),
    // ...
};
```

### Typed ElectronAPI

The renderer accesses IPC through a fully typed `window.electronAPI`:

```typescript:27:50:src/shared/types/ipc.ts
export interface ElectronAPI {
    minimizeWindow: () => void;
    maximizeWindow: () => void;
    closeWindow: () => void;
    getTheme: () => Promise<ThemeData>;
    setTheme: (theme: ThemePreference) => void;
    onThemeChanged: (callback: (themeData: ThemeData) => void) => () => void;
    submitQuickChat: (text: string) => void;
    exportChatToPdf: () => void;
    exportChatToMarkdown: () => void;
    predictText: (partialText: string) => Promise<string | null>;
    // ... 70+ methods
}
```

---

## 5. UI Structure (React)

The UI is built with **React 19** using modern patterns.

### Component Architecture

**Main Layout** (`src/renderer/App.tsx`):

```tsx
function App() {
    return (
        <ThemeProvider>
            <ToastProvider>
                <UpdateToastProvider>
                    <TabProvider>
                        <AppContent />
                    </TabProvider>
                    <LinuxHotkeyNotice />
                </UpdateToastProvider>
            </ToastProvider>
        </ThemeProvider>
    );
}
```

**Key Components**:

- `TabBar` - Custom tab bar for multiple Gemini sessions
- `TabPanel` - Renders iframes for each tab
- `Titlebar` - Custom frameless window titlebar with VS Code-style menus
- `WindowControls` - Minimize/maximize/close buttons
- `OfflineOverlay` - Network error display
- `QuickChatApp` - Spotlight-style floating input
- `OptionsWindow` - Settings window with tabs (Appearance, Hotkeys, Updates, Text Prediction, Notifications, Startup)

### Context Providers

- `TabContext` - Manages tab state (create/close/activate, max 20 tabs)
- `ThemeContext` - Dark/light/system theme management
- `ToastContext` - In-app toast notifications
- `UpdateToastContext` - Update availability notifications
- `IndividualHotkeysContext` - Hotkey enable/disable states

### Custom Hooks

- `useGeminiIframe` - Manages iframe loading, error, and network status
- `useTabKeyboardShortcuts` - Keyboard shortcuts for tab management
- `useNetworkStatus` - Online/offline detection
- `useWindowControls` - Window minimize/maximize/close
- `useUpdateNotifications` - Auto-update state
- `useQuickChatNavigation` - Quick Chat window behavior

### Styling

The app uses CSS files (not Tailwind or styled-components) with platform-specific classes:

- `titlebar.css` - Custom titlebar styling
- `App.css` - Main layout styles
- `QuickChat.css` - Glassmorphism floating input
- `options-window.css` - Settings window styling

---

## 6. File Management and Command Execution Features

### Chat Export

The `ExportManager` extracts chat data from the Gemini iframe and exports to:

1. **PDF Export** - Renders HTML to PDF using a hidden BrowserWindow:

```typescript:195:222:src/main/managers/exportManager.ts
async exportToPdf(webContents: WebContents): Promise<void> {
    const data = await this.extractChatData(webContents);
    // ... generate styled HTML, render to PDF via printToPDF()
}
```

2. **Markdown Export** - Converts HTML to Markdown using `turndown`:

```typescript:162:190:src/main/managers/exportManager.ts
async exportToMarkdown(webContents: WebContents): Promise<void> {
    const data = await this.extractChatData(webContents);
    // ... convert to Markdown, save via dialog
}
```

### Shell Operations

The `ShellIpcHandler` provides limited filesystem access:

```typescript:1:48:src/main/managers/ipc/ShellIpcHandler.ts
export class ShellIpcHandler extends BaseIpcHandler {
    register(): void {
        ipcMain.on(IPC_CHANNELS.SHELL_SHOW_ITEM_IN_FOLDER, (_event, filePath: string) => {
            shell.showItemInFolder(filePath);
        });
    }
}
```

This is exposed to the renderer as `window.electronAPI.revealInFolder(path)` - used to reveal exported files in the system file explorer.

### Security Considerations

The app has strict security:

- Only allows `shell.showItemInFolder()` (no arbitrary command execution)
- Blocks webview creation
- Only strips headers for Gemini/Google domains
- Only grants media/clipboard permissions to `.google.com` domains
- Validates URLs before navigation
- Chat extraction is scoped to `gemini.google.com` and `aistudio.google.com`

---

## 7. Build System and Dependencies

### Build System

**Vite** is used for development and bundling:

```typescript:1:49:src/../vite.config.ts
export default defineConfig(async () => ({
    plugins: [react()],
    define: {
        __APP_VERSION__: JSON.stringify(packageJson.version),
    },
    resolve: {
        alias: {
            '@': resolve(__dirname, './src/renderer'),
            '@components': resolve(__dirname, './src/renderer/components'),
            // ...
        },
    },
    base: './',
    build: {
        rollupOptions: {
            input: {
                main: resolve(__dirname, 'index.html'),
                options: resolve(__dirname, 'src/renderer/windows/options/options.html'),
                quickchat: resolve(__dirname, 'src/renderer/windows/quickchat/quickchat.html'),
            },
        },
    },
    server: { port: 1420, strictPort: true },
}));
```

### Electron Builder Configuration

```javascript:35:155:config/electron-builder.config.cjs
module.exports = {
    appId: 'com.benwendell.gemini-desktop',
    productName: 'Gemini Desktop',
    directories: { output: 'release', buildResources: 'build' },
    files: ['dist-electron', 'dist', 'package.json'],
    win: { target: [{ target: 'nsis', arch: ['x64', 'arm64'] }] },
    mac: { target: ['dmg', 'zip'] },
    linux: { target: ['AppImage', 'deb', 'rpm', 'tar.gz'] },
    publish: { provider: 'github', releaseType: 'release' },
};
```

### Key Dependencies

**Production Dependencies**:

- `electron` (^39.8.7) - Electron framework
- `react` (^19.2.4) + `react-dom` (^19.2.4) - UI framework
- `framer-motion` (^12.37.0) - Animations
- `marked` (^17.0.5) - Markdown parsing
- `turndown` (^7.2.2) + `turndown-plugin-gfm` (^1.0.2) - HTML to Markdown
- `electron-log` (^5.4.3) - Logging
- `electron-updater` (^6.8.3) - Auto-updates
- `dbus-next` (^0.10.2) - Linux D-Bus integration (Wayland hotkeys)
- `semver` (^7.7.4) - Version comparison

**Optional Dependencies**:

- `node-llama-cpp` (^3.18.0) - Local LLM inference

**Dev Dependencies**:

- `vite` (^7.0.4) + `@vitejs/plugin-react` - Build tool
- `typescript` (~5.9.3) - Type checking
- `vitest` (^4.0.15) + `@testing-library/react` - Unit testing
- `electron-builder` (^26.8.1) - App packaging
- `@wdio/cli` + `wdio-electron-service` - E2E testing
- `eslint` + `prettier` - Code quality

### TypeScript Configuration

The project uses a multi-tsconfig setup:

- `tsconfig.json` - Renderer + shared code (ES2020, React JSX, bundler resolution)
- `tsconfig.electron.json` - Main + preload code
- `tsconfig.node.json` - Vite config

Path aliases are configured for clean imports:

- `@/` -> `src/renderer/`
- `@components/` -> `src/renderer/components/`
- `@hooks/` -> `src/renderer/hooks/`
- `@context/` -> `src/renderer/context/`
- `@utils/` -> `src/renderer/utils/`

---

## Summary

**Gemini Desktop** is a well-architected Electron application that wraps Google Gemini in a desktop experience. It features:

- Multi-tab Gemini sessions via iframes with header-stripping for embedding
- A custom frameless window with VS Code-style menus
- Quick Chat floating window for rapid prompting
- Comprehensive hotkey system (global + application shortcuts)
- Chat export to PDF and Markdown
- Optional local LLM text prediction via `node-llama-cpp`
- Auto-updater, system tray, notification badges
- Extensive test coverage (unit, integration, E2E)
- Cross-platform support (Windows, macOS, Linux) with platform-specific adapters

The codebase demonstrates strong architectural patterns with manager classes, typed IPC, React context/hooks, and comprehensive error handling.
