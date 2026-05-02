/**
 * SelectionService
 *
 * Captures text the user has selected anywhere on the operating system
 * and forwards it to the Quick Chat window as a prefill (after focusing the
 * main chat window).
 *
 * Strategy per platform:
 *  - Linux X11: read the PRIMARY selection via `clipboard.readText('selection')`
 *    (no key synthesis required).
 *  - Linux Wayland: try `wl-paste -p` (PRIMARY), fall back to clipboard sync.
 *  - Windows/macOS/everything else: stash the current clipboard, synthesize
 *    Ctrl+C / Cmd+C against the foreground window via the platform's built-in
 *    scripting host, read the new clipboard, then restore the stash. Avoids a
 *    native dependency which would otherwise need recompiling per Electron
 *    version.
 *
 * @module main/managers/selectionService
 */

import { randomBytes } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clipboard } from 'electron';
import { spawn } from 'node:child_process';
import { createLogger } from '../utils/logger';
import type WindowManager from './windowManager';
import { showToast } from '../utils/toast';

const logger = createLogger('[SelectionService]');

/**
 * Maximum time we will wait for the synthesized Ctrl+C to land in the
 * clipboard. Some apps (Office, VS Code Remote, RDP sessions) need >250 ms.
 */
/** Must cover: OS clipboard latency + Windows copy synth delay (see `_synthesizeCopyWindows`). */
const CLIPBOARD_POLL_TIMEOUT_MS = 1200;
/** Interval at which we re-read the clipboard while polling. */
const CLIPBOARD_POLL_INTERVAL_MS = 20;
/** Initial settle delay after sending the keystroke before the first poll. */
const CLIPBOARD_INITIAL_DELAY_MS = 30;

const MAX_SELECTION_BYTES = 16 * 1024;

interface SelectionServiceDeps {
    windowManager: WindowManager;
}

export default class SelectionService {
    private readonly windowManager: WindowManager;
    private busy = false;

    constructor(deps: SelectionServiceDeps) {
        this.windowManager = deps.windowManager;
    }

    /**
     * Read the current OS-wide selection and open the Quick Chat window with
     * the result prefilled. Re-entrant calls while a capture is in flight are
     * dropped to keep clipboard restoration consistent.
     */
    async captureAndOpenPrompt(): Promise<void> {
        if (this.busy) {
            logger.warn('captureAndOpenPrompt() invoked while a capture is in flight; ignoring');
            return;
        }
        this.busy = true;
        try {
            const text = await this._readSelection();
            if (!text) {
                this._toast('warning', 'No text selection found.');
                return;
            }
            const truncated = text.length > MAX_SELECTION_BYTES ? text.slice(0, MAX_SELECTION_BYTES) : text;
            if (truncated.length !== text.length) {
                this._toast('warning', `Selection truncated to ${MAX_SELECTION_BYTES} bytes.`);
            }
            this.windowManager.showQuickChatWithPrefill(truncated);
        } catch (error) {
            logger.error('Selection capture failed:', error);
            this._toast('error', 'Failed to capture selection.');
        } finally {
            this.busy = false;
        }
    }

    private _toast(type: 'info' | 'success' | 'error' | 'warning', message: string): void {
        const win = this.windowManager.getMainWindow();
        if (win) {
            showToast(win, { type, message });
        }
    }

    private async _readSelection(): Promise<string> {
        if (process.platform === 'linux') {
            const x11Primary = this._tryX11Primary();
            if (x11Primary) return x11Primary;

            const wlPrimary = await this._tryCommand('wl-paste', ['-p', '-n']);
            if (wlPrimary) return wlPrimary;
        }
        return await this._captureViaCopySynth();
    }

    private _tryX11Primary(): string {
        try {
            const value = clipboard.readText('selection');
            if (value && value.trim().length > 0) {
                logger.log('Read selection via X11 PRIMARY');
                return value;
            }
        } catch (error) {
            logger.debug('X11 PRIMARY read failed (expected on Wayland):', error);
        }
        return '';
    }

    private async _tryCommand(cmd: string, args: string[]): Promise<string> {
        return new Promise<string>((resolve) => {
            try {
                const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
                let out = '';
                child.stdout.on('data', (chunk) => {
                    out += chunk.toString('utf8');
                });
                child.on('error', (error) => {
                    logger.debug(`${cmd} unavailable:`, error.message);
                    resolve('');
                });
                child.on('close', () => {
                    resolve(out);
                });
            } catch (error) {
                logger.debug(`${cmd} spawn threw:`, error);
                resolve('');
            }
        });
    }

    private async _captureViaCopySynth(): Promise<string> {
        const stash = {
            text: clipboard.readText() ?? '',
            html: clipboard.readHTML() ?? '',
        };

        // Use a random sentinel value as the "before" clipboard.  This fixes
        // the false-negative case where the user already has the exact same
        // text on the clipboard as what they selected.
        const sentinel = `__GEMINI_CLIPBOARD_SENTINEL_${Date.now()}_${Math.random()}__`;
        try {
            clipboard.writeText(sentinel);
        } catch (error) {
            logger.error('Failed to write sentinel to clipboard:', error);
            return '';
        }

        // Give the OS a moment to commit the sentinel
        await new Promise((resolve) => setTimeout(resolve, 20));

        const synthOk = await this._synthesizeCopy();
        if (!synthOk) {
            logger.warn('Could not synthesize copy keystroke for current platform');
            // Restore before returning
            this._restoreClipboard(stash);
            return '';
        }

        const after = await this._pollClipboardForChange(sentinel);

        // Always restore the original clipboard content
        this._restoreClipboard(stash);

        // If the clipboard still contains the sentinel, the copy keystroke
        // did not actually replace it (i.e. nothing was selected).
        if (after === sentinel || after.length === 0) {
            return '';
        }
        return after;
    }

    private _restoreClipboard(stash: { text: string; html: string }): void {
        try {
            if (stash.html) {
                clipboard.write({ text: stash.text, html: stash.html });
            } else {
                clipboard.writeText(stash.text);
            }
        } catch (error) {
            logger.error('Failed to restore clipboard:', error);
        }
    }

    /**
     * Poll the clipboard until its text content differs from `before` (i.e.
     * the OS finished applying the synthesized Ctrl+C) or the timeout fires.
     *
     * Synthesizing a copy keystroke and reading the clipboard immediately is
     * a well-known race: depending on the foreground app and OS scheduling
     * the new contents may take anywhere from a few ms to several hundred ms
     * to land. A short polling loop is the standard fix.
     */
    private async _pollClipboardForChange(before: string): Promise<string> {
        await new Promise((resolve) => setTimeout(resolve, CLIPBOARD_INITIAL_DELAY_MS));

        const deadline = Date.now() + CLIPBOARD_POLL_TIMEOUT_MS;
        let latest = '';
        while (Date.now() < deadline) {
            try {
                latest = clipboard.readText() ?? '';
            } catch (error) {
                logger.debug('clipboard.readText() threw during poll:', error);
                latest = '';
            }
            if (latest.length > 0 && latest !== before) {
                return latest;
            }
            await new Promise((resolve) => setTimeout(resolve, CLIPBOARD_POLL_INTERVAL_MS));
        }
        // Timed out without observing a change; return whatever the last read
        // produced so the caller can decide if it's still useful.
        return latest;
    }

    private async _synthesizeCopy(): Promise<boolean> {
        if (process.platform === 'win32') {
            return this._synthesizeCopyWindows();
        }
        if (process.platform === 'darwin') {
            return this._synthesizeCopyMac();
        }
        return this._synthesizeCopyLinuxX11();
    }

    /**
     * Windows: synthesize Ctrl+C without spawning PowerShell.
     *
     * PowerShell (`powershell.exe`) is a **console-subsystem** process. Even
     * with `-WindowStyle Hidden` and Node's `windowsHide: true`, many setups
     * still flash a window or route through Windows Terminal — users report a
     * visible "PowerShell popup" on every hotkey press.
     *
     * `wscript.exe` hosts the Windows Script Host **GUI** subsystem: running a
     * tiny `.vbs` file produces **no console window at all**.  `//B` enables
     * batch mode (suppresses script error prompts); `//Nologo` skips the
     * banner.
     *
     * We sleep first so the user can finish releasing `Ctrl+Shift+G`. If we
     * fire `SendKeys "^c"` while Shift is still physically down, many apps
     * interpret **Ctrl+Shift+C** instead of copy.
     */
    private async _synthesizeCopyWindows(): Promise<boolean> {
        const scriptPath = join(tmpdir(), `gemini-sel-${Date.now()}-${randomBytes(8).toString('hex')}.vbs`);
        /** Inline delay — must stay below clipboard poll timeout budget. */
        const winCopyDelayMs = 450;
        const vbsSource = [`WScript.Sleep ${winCopyDelayMs}`, 'CreateObject("WScript.Shell").SendKeys "^c"', ''].join(
            '\r\n'
        );

        try {
            await writeFile(scriptPath, vbsSource, 'utf8');
        } catch (error) {
            logger.debug('Failed to write temp VBS for copy synth:', error);
            return false;
        }

        const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
        const wscriptPath = join(systemRoot, 'System32', 'wscript.exe');

        try {
            return await this._spawnAndWait(wscriptPath, ['//B', '//Nologo', scriptPath]);
        } finally {
            try {
                await unlink(scriptPath);
            } catch {
                /* temp cleanup best-effort */
            }
        }
    }

    private _synthesizeCopyMac(): Promise<boolean> {
        return this._spawnAndWait('osascript', [
            '-e',
            'tell application "System Events" to keystroke "c" using {command down}',
        ]);
    }

    private _synthesizeCopyLinuxX11(): Promise<boolean> {
        return this._spawnAndWait('xdotool', ['key', '--clearmodifiers', 'ctrl+c']);
    }

    private _spawnAndWait(cmd: string, args: string[]): Promise<boolean> {
        return new Promise<boolean>((resolve) => {
            try {
                // `windowsHide: true` prevents a console window when spawning
                // console-subsystem children (rare here — Windows copy synth
                // uses GUI-subsystem `wscript.exe`). `shell: false` avoids cmd.exe
                // quoting bugs.
                const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true, shell: false });
                child.on('error', (error) => {
                    logger.debug(`${cmd} unavailable:`, error.message);
                    resolve(false);
                });
                child.on('close', (code) => {
                    resolve(code === 0);
                });
            } catch (error) {
                logger.debug(`${cmd} spawn threw:`, error);
                resolve(false);
            }
        });
    }
}
