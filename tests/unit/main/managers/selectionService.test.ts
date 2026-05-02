/**
 * Unit tests for SelectionService.
 *
 * Validates two key behaviours of the cross-platform clipboard fallback:
 *
 *   1. Sentinel-based detection: the service writes a unique sentinel to the
 *      clipboard before synthesizing Ctrl+C, then polls until the clipboard
 *      no longer holds the sentinel. This avoids the false-negative where
 *      the user's selection happens to match what was already on the
 *      clipboard.
 *   2. Polling: a synthesized copy keystroke does not land instantly, so the
 *      service must keep reading the clipboard until it changes (or the
 *      timeout expires).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('electron-log', () => ({
    default: {
        transports: { file: { level: 'info' } },
        scope: vi.fn().mockReturnThis(),
        log: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
        debug: vi.fn(),
    },
}));

/**
 * Stateful clipboard mock. Tests can plug in a `clipboardController` to
 * change the value the next `readText()` returns - this lets us simulate
 * the synthesized Ctrl+C eventually landing in the clipboard after the
 * sentinel was written.
 */
let clipboardText = '';
let clipboardHtml = '';
const writeTextSpy = vi.fn<(text: string) => void>();
const writeSpy = vi.fn<(data: { text: string; html?: string }) => void>();
/**
 * Hook invoked on every read. Lets a test transition the clipboard value
 * mid-poll (e.g. "after the third read, return the captured selection").
 */
let onReadHook: (() => void) | null = null;

vi.mock('electron', () => ({
    clipboard: {
        readText: () => {
            if (onReadHook) onReadHook();
            return clipboardText;
        },
        readHTML: () => clipboardHtml,
        writeText: (text: string) => {
            writeTextSpy(text);
            clipboardText = text;
        },
        write: (data: { text: string; html?: string }) => {
            writeSpy(data);
            clipboardText = data.text;
            clipboardHtml = data.html ?? '';
        },
    },
}));

vi.mock('node:child_process', () => ({
    spawn: vi.fn().mockImplementation(() => ({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn().mockImplementation((event: string, cb: (...args: unknown[]) => void) => {
            if (event === 'close') setTimeout(() => cb(0), 0);
            return undefined;
        }),
    })),
}));

vi.mock('../../../../src/main/utils/toast', () => ({
    showToast: vi.fn(),
}));

import SelectionService from '../../../../src/main/managers/selectionService';

describe('SelectionService.captureAndOpenPrompt', () => {
    const showQuickChatWithPrefill = vi.fn();
    const getMainWindow = vi.fn().mockReturnValue(null);
    const windowManager = {
        showQuickChatWithPrefill,
        getMainWindow,
    } as unknown as ConstructorParameters<typeof SelectionService>[0]['windowManager'];

    beforeEach(() => {
        vi.clearAllMocks();
        clipboardText = '';
        clipboardHtml = '';
        onReadHook = null;
        writeTextSpy.mockClear();
        writeSpy.mockClear();
    });

    function stubSynthesizeCopy(returnValue: boolean): () => void {
        const proto = SelectionService.prototype as unknown as {
            _synthesizeCopy: () => Promise<boolean>;
        };
        const original = proto._synthesizeCopy;
        proto._synthesizeCopy = vi.fn().mockResolvedValue(returnValue);
        return () => {
            proto._synthesizeCopy = original;
        };
    }

    function withWindowsPlatform<T>(fn: () => Promise<T>): Promise<T> {
        const realPlatform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'win32' });
        return fn().finally(() => {
            Object.defineProperty(process, 'platform', { value: realPlatform });
        });
    }

    it('returns the captured selection once the synthesized Ctrl+C lands', async () => {
        const service = new SelectionService({ windowManager });
        const stashed = 'previous-clipboard-text';
        const captured = 'this is the user selection';

        clipboardText = stashed;
        clipboardHtml = '';

        // After 3 polling reads return the sentinel, flip the clipboard to
        // the captured value to simulate the OS finishing the copy.
        let pollReads = 0;
        onReadHook = () => {
            // Skip the very first read (the stash read) and the writeText
            // mock. We only want to count poll-loop reads.
            if (clipboardText.startsWith('__GEMINI_CLIPBOARD_SENTINEL_')) {
                pollReads += 1;
                if (pollReads >= 3) {
                    clipboardText = captured;
                }
            }
        };

        const restoreSynth = stubSynthesizeCopy(true);
        try {
            await withWindowsPlatform(() => service.captureAndOpenPrompt());
            expect(showQuickChatWithPrefill).toHaveBeenCalledTimes(1);
            expect(showQuickChatWithPrefill).toHaveBeenCalledWith(captured);
            // Verify the original clipboard was restored.
            expect(clipboardText).toBe(stashed);
        } finally {
            restoreSynth();
        }
    });

    it('does NOT prefill when the sentinel never gets replaced (no selection)', async () => {
        const service = new SelectionService({ windowManager });
        clipboardText = 'same-clipboard-text';
        clipboardHtml = '';

        // No onReadHook -> the sentinel sits in the clipboard forever, so
        // _captureViaCopySynth will time out and return ''.
        const restoreSynth = stubSynthesizeCopy(true);
        try {
            await withWindowsPlatform(() => service.captureAndOpenPrompt());
            expect(showQuickChatWithPrefill).not.toHaveBeenCalled();
            // Original clipboard restored even when capture failed.
            expect(clipboardText).toBe('same-clipboard-text');
        } finally {
            restoreSynth();
        }
    }, 5_000);

    it('restores the clipboard when the synthesized Ctrl+C fails to spawn', async () => {
        const service = new SelectionService({ windowManager });
        clipboardText = 'preserved';
        clipboardHtml = '<b>preserved</b>';

        const restoreSynth = stubSynthesizeCopy(false);
        try {
            await withWindowsPlatform(() => service.captureAndOpenPrompt());
            expect(showQuickChatWithPrefill).not.toHaveBeenCalled();
            expect(clipboardText).toBe('preserved');
            expect(clipboardHtml).toBe('<b>preserved</b>');
            // The HTML stash means restore goes via clipboard.write(), not writeText().
            expect(writeSpy).toHaveBeenCalledWith({ text: 'preserved', html: '<b>preserved</b>' });
        } finally {
            restoreSynth();
        }
    });
});
