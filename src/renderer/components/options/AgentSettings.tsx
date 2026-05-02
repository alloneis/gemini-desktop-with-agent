/**
 * Agent settings panel.
 *
 * Mounted inside the Options window. Lets the user:
 *  - Toggle the agent on/off (master switch).
 *  - Pick a workspace root (directory dialog).
 *  - Toggle "Full Control" (YOLO) mode behind a confirmation dialog.
 *  - Edit the deny-list of regex patterns blocking shell commands.
 *  - Reveal the JSONL audit log in the OS file explorer.
 */

import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';

import type { AgentSettings as AgentSettingsT } from '../../../shared/types/agent';
import './AgentSettings.css';

const FALLBACK_PLACEHOLDER = '(default sandboxed workspace under userData)';

export function AgentSettings(): ReactElement {
    const [settings, setSettings] = useState<AgentSettingsT | null>(null);
    const [denyDraft, setDenyDraft] = useState<string>('');
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        const load = async (): Promise<void> => {
            const next = await window.electronAPI?.getAgentSettings?.();
            if (cancelled || !next) return;
            setSettings(next);
            setDenyDraft(next.denyCommands.join('\n'));
        };
        void load();
        const unsubscribe = window.electronAPI?.onAgentSettingsChanged?.((next) => {
            if (cancelled) return;
            setSettings(next);
            setDenyDraft(next.denyCommands.join('\n'));
        });
        return () => {
            cancelled = true;
            unsubscribe?.();
        };
    }, []);

    const update = useCallback(async (partial: Partial<AgentSettingsT>): Promise<void> => {
        const next = await window.electronAPI?.setAgentSettings?.(partial);
        if (!next) return;
        setSettings(next);
        if (typeof partial.denyCommands !== 'undefined') {
            setDenyDraft(next.denyCommands.join('\n'));
        }
    }, []);

    const onToggleEnabled = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => {
            void update({ enabled: event.target.checked });
        },
        [update]
    );

    const onToggleFullControl = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => {
            const enabling = event.target.checked;
            if (enabling) {
                const ok = window.confirm(
                    [
                        'Full Control mode disables every approval prompt.',
                        '',
                        'The agent will be allowed to read, write, delete files, and run shell commands without asking - up to the deny list.',
                        '',
                        'Are you absolutely sure you want to enable this?',
                    ].join('\n')
                );
                if (!ok) {
                    event.target.checked = false;
                    return;
                }
            }
            void update({ fullControl: enabling });
        },
        [update]
    );

    const onPickWorkspace = useCallback(async () => {
        const picked = await window.electronAPI?.pickAgentWorkspace?.();
        if (!picked) return;
        void update({ workspaceRoot: picked });
    }, [update]);

    const onSaveDenyList = useCallback(() => {
        const lines = denyDraft
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean);

        // Validate every regex up-front so we don't ship a broken pattern.
        for (const pattern of lines) {
            try {
                new RegExp(pattern);
            } catch (err) {
                setError(`Invalid regex: ${pattern} (${(err as Error).message})`);
                return;
            }
        }
        setError(null);
        void update({ denyCommands: lines });
    }, [denyDraft, update]);

    const onRevealAuditLog = useCallback(() => {
        window.electronAPI?.revealAgentAuditLog?.();
    }, []);

    const workspacePlaceholder = useMemo(
        () => settings?.workspaceRoot || FALLBACK_PLACEHOLDER,
        [settings?.workspaceRoot]
    );

    if (!settings) return <p className="agent-settings__loading">Loading agent settings…</p>;

    return (
        <div className="agent-settings">
            <label className="agent-settings__row">
                <input type="checkbox" checked={settings.enabled} onChange={onToggleEnabled} />
                <div>
                    <strong>Enable agent (tool calling)</strong>
                    <p className="agent-settings__hint">
                        When enabled, Gemini and the local model can request file system and shell commands via JSON
                        tool-calls. Each call is approved one-by-one unless Full Control is on.
                    </p>
                </div>
            </label>

            <div className="agent-settings__row agent-settings__column">
                <strong>Workspace root</strong>
                <p className="agent-settings__hint">
                    All file operations are sandboxed to this directory. Leave blank to use a default folder under your
                    Electron userData path.
                </p>
                <div className="agent-settings__pickrow">
                    <input type="text" readOnly value={workspacePlaceholder} aria-label="Workspace root" />
                    <button type="button" onClick={onPickWorkspace}>
                        Browse…
                    </button>
                </div>
            </div>

            <label className="agent-settings__row agent-settings__danger">
                <input type="checkbox" checked={settings.fullControl} onChange={onToggleFullControl} />
                <div>
                    <strong>Full Control (YOLO) mode</strong>
                    <p className="agent-settings__hint">
                        Skip approval for every tool call. Workspace sandboxing is still relaxed: paths outside the
                        workspace become writable. <em>The deny-list is still enforced.</em> Only enable on trusted
                        prompts.
                    </p>
                </div>
            </label>

            <div className="agent-settings__row agent-settings__column">
                <strong>Shell command deny-list</strong>
                <p className="agent-settings__hint">
                    One regex per line. Commands matching any pattern are refused even in Full Control mode.
                </p>
                <textarea
                    className="agent-settings__deny"
                    rows={8}
                    spellCheck={false}
                    value={denyDraft}
                    onChange={(e) => setDenyDraft(e.target.value)}
                />
                {error ? <p className="agent-settings__error">{error}</p> : null}
                <div className="agent-settings__actions">
                    <button type="button" onClick={onSaveDenyList}>
                        Save deny-list
                    </button>
                    <button type="button" onClick={onRevealAuditLog}>
                        Reveal audit log
                    </button>
                </div>
            </div>
        </div>
    );
}

export default AgentSettings;
