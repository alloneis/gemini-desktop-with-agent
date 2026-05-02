/**
 * Per-call approval modal for the Agent.
 *
 * Subscribes to {@link window.electronAPI.onAgentApprovalRequest} and renders
 * a blocking dialog with a structured preview of the requested call:
 *  - `fs.write` -> shows path + a body preview with byte size
 *  - `fs.delete` -> shows path with a strong-warn style
 *  - `shell.exec` -> shows the command and cwd
 *  - `open.url` -> shows the URL
 *
 * The user can Approve or Deny; the response is sent via
 * `respondAgentApproval`. Closing the modal without a decision is treated as
 * "deny" so the agent never silently auto-runs anything.
 */

import { useEffect, useMemo, useState, type ReactElement } from 'react';

import type { AgentApprovalRequest, ToolCall } from '../../../shared/types/agent';
import './ApprovalModal.css';

const MAX_PREVIEW_CHARS = 800;

function previewCommand(call: ToolCall): ReactElement {
    switch (call.type) {
        case 'shell.exec':
            return (
                <>
                    <h4>Run shell command</h4>
                    <pre className="agent-approval-pre agent-approval-danger">{call.command}</pre>
                    <dl>
                        <dt>cwd</dt>
                        <dd>{call.cwd ?? '(workspace root)'}</dd>
                        {typeof call.timeoutMs === 'number' ? (
                            <>
                                <dt>timeout</dt>
                                <dd>{call.timeoutMs} ms</dd>
                            </>
                        ) : null}
                    </dl>
                </>
            );
        case 'fs.read':
            return (
                <>
                    <h4>Read file</h4>
                    <pre className="agent-approval-pre">{call.path}</pre>
                </>
            );
        case 'fs.list':
            return (
                <>
                    <h4>List directory</h4>
                    <pre className="agent-approval-pre">{call.path}</pre>
                </>
            );
        case 'fs.delete':
            return (
                <>
                    <h4 className="agent-approval-danger-text">Delete path</h4>
                    <pre className="agent-approval-pre agent-approval-danger">{call.path}</pre>
                </>
            );
        case 'fs.write': {
            const preview =
                call.content.length > MAX_PREVIEW_CHARS
                    ? `${call.content.slice(0, MAX_PREVIEW_CHARS)}\n[... ${call.content.length - MAX_PREVIEW_CHARS} more chars ...]`
                    : call.content;
            return (
                <>
                    <h4>Write file</h4>
                    <pre className="agent-approval-pre">{call.path}</pre>
                    <p className="agent-approval-meta">
                        {call.content.length.toLocaleString()} bytes
                        {call.mode === 'append' ? ' (append)' : ''}
                    </p>
                    <pre className="agent-approval-pre agent-approval-content">{preview}</pre>
                </>
            );
        }
        case 'open.url':
            return (
                <>
                    <h4>Open URL</h4>
                    <pre className="agent-approval-pre">{call.url}</pre>
                </>
            );
        default:
            return <pre className="agent-approval-pre">{JSON.stringify(call, null, 2)}</pre>;
    }
}

export function ApprovalModal(): ReactElement | null {
    const [queue, setQueue] = useState<AgentApprovalRequest[]>([]);

    useEffect(() => {
        const unsubscribe = window.electronAPI?.onAgentApprovalRequest?.((request) => {
            setQueue((prev) => [...prev, request]);
        });
        return () => {
            unsubscribe?.();
        };
    }, []);

    const current = queue[0] ?? null;

    const respond = (approved: boolean): void => {
        if (!current) return;
        window.electronAPI?.respondAgentApproval({ requestId: current.requestId, approved });
        setQueue((prev) => prev.slice(1));
    };

    useEffect(() => {
        if (!current) return;
        const handler = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') respond(false);
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) respond(true);
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [current?.requestId]);

    const sourceLabel = useMemo(() => {
        if (!current) return '';
        return current.source === 'gemini' ? 'Gemini' : 'Local LLM';
    }, [current]);

    if (!current) return null;

    return (
        <div className="agent-approval-overlay" role="dialog" aria-modal="true">
            <div className="agent-approval-modal">
                <header className="agent-approval-header">
                    <span className="agent-approval-source">{sourceLabel}</span>
                    <span className="agent-approval-type">{current.call.type}</span>
                </header>

                <section className="agent-approval-body">{previewCommand(current.call)}</section>

                <footer className="agent-approval-footer">
                    <button type="button" className="agent-approval-deny" onClick={() => respond(false)} autoFocus>
                        Deny
                    </button>
                    <button type="button" className="agent-approval-approve" onClick={() => respond(true)}>
                        Approve
                    </button>
                </footer>
                <p className="agent-approval-hint">Esc denies · Ctrl/⌘+Enter approves</p>
            </div>
        </div>
    );
}

export default ApprovalModal;
