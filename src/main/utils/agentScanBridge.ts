/**
 * Unwrap `webFrame.executeJavaScript` results from the Gemini iframe when
 * Angular Zone.js wraps non-thenable pockets around the real JSON string.
 *
 * @module main/utils/agentScanBridge
 */

import type { AgentScanResult } from './agentScanScript';

export const READ_AGENT_SCAN_RESULT_SCRIPT = `(function(){try{return String(window.__GEMINI_DESKTOP_AGENT_SCAN_LAST||'');}catch(e){return'';}})()`;

export function parseAgentScanResult(raw: unknown): AgentScanResult | null {
    if (raw == null) return null;
    if (typeof raw === 'string') {
        const t = raw.trim();
        if (!t) return null;
        try {
            return JSON.parse(t) as AgentScanResult;
        } catch {
            return null;
        }
    }
    if (typeof raw === 'object' && raw !== null && 'ok' in (raw as object)) {
        return raw as AgentScanResult;
    }
    return null;
}

/** Angular Zone can wrap the value returned from `executeJavaScript`; unwrap nested thenables. */
export async function unwrapThenableChain(value: unknown, maxSteps = 12): Promise<unknown> {
    let cur: unknown = value;
    for (let s = 0; s < maxSteps; s++) {
        if (cur != null && typeof cur === 'object' && typeof (cur as PromiseLike<unknown>).then === 'function') {
            cur = await Promise.resolve(cur as PromiseLike<unknown>);
            continue;
        }
        break;
    }
    return cur;
}

/**
 * One step: Zone.js sometimes puts the real return value in `__zone_symbol__…value`
 * (often an array). Does not strip HTML or mutate strings.
 */
export function coerceZoneAwareValueOnce(v: unknown): unknown {
    if (v == null || typeof v !== 'object' || Array.isArray(v)) return v;
    const o = v as Record<string, unknown>;
    for (const key of Object.keys(o)) {
        if (!key.includes('__zone_symbol__')) continue;
        if (!key.includes('value')) continue;
        const inner = o[key];
        if (Array.isArray(inner) && inner.length > 0) {
            return inner[0];
        }
        if (inner != null && typeof inner === 'object') {
            return inner;
        }
        if (typeof inner === 'string') {
            return inner;
        }
    }
    return v;
}

/** Unwrap thenables and Zone pockets until stable (Electron + Angular iframe). */
export async function fullyUnwrapAgentScanBridgeValue(value: unknown): Promise<unknown> {
    let cur: unknown = value;
    for (let i = 0; i < 20; i++) {
        cur = await unwrapThenableChain(cur);
        const next = coerceZoneAwareValueOnce(cur);
        if (next === cur) break;
        cur = next;
    }
    return await unwrapThenableChain(cur);
}

/** BFS for a string that parses to {@link AgentScanResult} (has `ok`). */
export function deepFindAgentScanJsonString(root: unknown, maxNodes = 250): string | null {
    const seen = new Set<unknown>();
    const queue: unknown[] = [root];
    let nodes = 0;
    while (queue.length > 0 && nodes < maxNodes) {
        const v = queue.shift()!;
        nodes++;
        if (v == null || typeof v === 'number' || typeof v === 'boolean') continue;
        if (typeof v === 'string') {
            const t = v.trim();
            if (!t.startsWith('{')) continue;
            try {
                const p = JSON.parse(t) as { ok?: unknown };
                if (p && typeof p === 'object' && 'ok' in p) return t;
            } catch {
                /* not JSON */
            }
            continue;
        }
        if (typeof v === 'object') {
            if (seen.has(v)) continue;
            seen.add(v);
            for (const val of Object.values(v as Record<string, unknown>)) {
                queue.push(val);
            }
        }
    }
    return null;
}
