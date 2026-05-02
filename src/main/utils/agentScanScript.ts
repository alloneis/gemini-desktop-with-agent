/**
 * agentScanScript
 *
 * Runs inside the Gemini iframe via `frame.executeJavaScript()`. The built
 * script evaluates to a **native Promise** whose fulfillment value is a
 * **JSON string** (serialised {@link AgentScanResult}) so Angular Zone.js does
 * not leak odd objects across the bridge; the main process parses it.
 *
 * Uses MutationObserver + timeout inside the page (no main-process polling).
 *
 * Unread turns: only the newest `message-content:not([data-gemini-agent-read])`
 * is scanned; after success or timeout we set `data-gemini-agent-read="true"`
 * so the DOM is the source of truth for what was already handled.
 *
 * **Latest block heuristic:** `findNewestUnreadModelMessageContent` walks
 * `message-content` from the end of the NodeList (Gemini appends turns in
 * document order). Code blocks inside that turn are also scanned from last
 * to first; document-level `code-block` roots use the same reverse order so
 * the most recently appended block wins without main-process geometry.
 *
 * **Bridge:** each terminal result is also assigned to
 * `window.__GEMINI_DESKTOP_AGENT_SCAN_LAST` (JSON string) so the Electron main
 * process can read it if Zone.js corrupts the Promise return value from
 * `executeJavaScript`.
 *
 * Per-code-block dedupe: `data-gemini-processed="true"` on extracted blocks.
 *
 * If `JSON.parse` still fails after brace-slicing, the injected script applies
 * only conservative text hygiene (BOM strip, newline unify) — never
 * tag-stripping regexes on HTML.
 *
 * @module main/utils/agentScanScript
 */

import { TOOL_CALL_FENCE } from '../../shared/constants/agentPrompt';

/** DOM observer budget inside the iframe (ms); after this, scan result is final. */
export const AGENT_SCAN_MUTATION_TIMEOUT_MS = 30000;

/** Returned from `runAgentScan` after the script executes inside the iframe. */
export interface AgentScanResult {
    ok: boolean;
    reason?:
        | 'no_turns_found'
        | 'no_json_block'
        | 'no_json_block_after_timeout'
        | 'already_processed'
        | 'empty_text'
        | 'parse_error'
        | 'multiple_blocks'
        | 'unknown_error';
    rawJson?: string;
    matchedSelector?: string;
    diagnostics?: {
        turnsFound: number;
        codeBlocks: number;
        jsonBlocks: number;
        usedFallback: boolean;
    };
    error?: string;
}

/**
 * Build a self-contained script that returns a Promise that fulfills with
 * `JSON.stringify(AgentScanResult)`.
 *
 * @param mutationTimeoutMs - Observer budget in ms (defaults to {@link AGENT_SCAN_MUTATION_TIMEOUT_MS}).
 */
export function buildAgentScanScript(mutationTimeoutMs = AGENT_SCAN_MUTATION_TIMEOUT_MS): string {
    const fence = TOOL_CALL_FENCE;
    const timeoutMs = mutationTimeoutMs;
    return `
(function() {
    'use strict';

    var FENCE = '${fence}';
    var SCAN_TIMEOUT_MS = ${timeoutMs};
    var PROCESS_ATTR = 'data-gemini-processed';
    var READ_ATTR = 'data-gemini-agent-read';

    var TURN_SELECTORS = [
        'message-content',
        '[id^="message-content-id"]',
        'structured-content-container',
        'response-element',
        '.response-content',
        'chat-turn',
        'conversation-turn',
        '.conversation-turn',
        '.message',
        '[data-test-id="message"]',
    ];

    var CODE_BLOCK_SELECTORS = [
        'code-block',
        '.code-block',
        '[class*="code-block"]',
    ];

    function firstQueryAll(selectors) {
        for (var i = 0; i < selectors.length; i++) {
            try {
                var els = document.querySelectorAll(selectors[i]);
                if (els && els.length > 0) {
                    return { selector: selectors[i], elements: Array.prototype.slice.call(els) };
                }
            } catch (e) { /* ignore */ }
        }
        return { selector: null, elements: [] };
    }

    function isModelTurn(el) {
        if (el.querySelector('response-element, code-block, .model-response')) return true;
        return !el.querySelector('textarea, [contenteditable="true"]');
    }

    function findNewestUnreadModelMessageContent() {
        try {
            var list = document.querySelectorAll('message-content:not([' + READ_ATTR + '="true"])');
            for (var i = list.length - 1; i >= 0; i--) {
                var el = list[i];
                if (el && isModelTurn(el)) return el;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    /**
     * Gemini shows the language chip as "JSON" (case-sensitive). Do not treat
     * "json" / "Json" as the UI chip. Some layouts nest buttons inside the same
     * span as the label; then textContent is not exactly "JSON", but the leading text node is.
     */
    function hasGeminiJsonUiHeader(block) {
        if (!block) return false;
        try {
            var spans = block.querySelectorAll('.code-block-decoration span, .header-formatted span');
            for (var i = 0; i < spans.length; i++) {
                var s = spans[i];
                if ((s.textContent || '').trim() === 'JSON') return true;
                var fc = s.firstChild;
                if (fc && fc.nodeType === 3 && (fc.nodeValue || '').trim() === 'JSON') return true;
            }
        } catch (e) { /* ignore */ }
        return false;
    }

    /** Plain text inside <code> (hljs spans collapse to text in document order). */
    function extractJsonTextFromCodeEl(code) {
        if (!code) return '';
        var t = (code.textContent || '').trim();
        if (t) return t;
        return (code.innerText || '').trim();
    }

    function getCodeText(block) {
        var code = block.querySelector('pre code, .code-container, code');
        return extractJsonTextFromCodeEl(code);
    }

    function stripFenceLine(text) {
        var lines = text.split(/\\r?\\n/);
        if (lines.length > 0 && lines[0].trim().toLowerCase() === FENCE.toLowerCase()) {
            lines.shift();
        }
        return lines.join('\\n').trim();
    }

    /**
     * Last-resort before giving up: strip UTF-8 BOM, unify CRLF/CR to LF.
     * Does not regex-strip tags (would break < inside JSON strings).
     */
    function conservativeJsonTextHygiene(s) {
        if (s == null || s === '') return s;
        var t = s;
        while (t.length > 0 && t.charCodeAt(0) === 0xfeff) {
            t = t.slice(1);
        }
        t = t.replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
        return t;
    }

    /** Best-effort JSON slice (handles hljs noise / trailing text). */
    function tryNormalizeJsonPayload(raw) {
        if (!raw) return null;
        function attempt(t) {
            if (!t) return null;
            try {
                JSON.parse(t);
                return t;
            } catch (eTry0) {
                var s = t.indexOf('{');
                var e = t.lastIndexOf('}');
                if (s >= 0 && e > s) {
                    var slice = t.substring(s, e + 1);
                    try {
                        JSON.parse(slice);
                        return slice;
                    } catch (eTry1) { /* ignore */ }
                }
            }
            return null;
        }
        var r0 = attempt(raw);
        if (r0) return r0;
        var cleaned = conservativeJsonTextHygiene(raw);
        if (cleaned === raw) return null;
        return attempt(cleaned);
    }

    function markProcessed(block) {
        try { block.setAttribute(PROCESS_ATTR, 'true'); } catch (e) {}
    }

    function isProcessed(block) {
        try { return block.getAttribute(PROCESS_ATTR) === 'true'; } catch (e) { return false; }
    }

    function findAllCodeBlocks(turn) {
        var all = [];
        for (var i = 0; i < CODE_BLOCK_SELECTORS.length; i++) {
            try {
                var nodeList = turn.querySelectorAll(CODE_BLOCK_SELECTORS[i]);
                for (var j = 0; j < nodeList.length; j++) {
                    all.push(nodeList[j]);
                }
            } catch (e) { /* ignore */ }
        }
        var seen = [];
        var out = [];
        for (var k = 0; k < all.length; k++) {
            var el = all[k];
            if (seen.indexOf(el) === -1) {
                seen.push(el);
                out.push(el);
            }
        }
        return out;
    }

    function listDocumentCodeBlockRoots(scopeRoot) {
        var roots = [];
        try {
            var hosts = document.querySelectorAll('code-block');
            if (hosts && hosts.length > 0) {
                roots = Array.prototype.slice.call(hosts);
            }
        } catch (e) { /* ignore */ }

        if (roots.length === 0) {
            var seen = [];
            try {
                var codeEls = document.querySelectorAll('[data-test-id="code-content"]');
                for (var c = 0; c < codeEls.length; c++) {
                    var node = codeEls[c];
                    if (!node || (node.tagName || '').toUpperCase() !== 'CODE') continue;
                    var host = null;
                    try {
                        host = node.closest('code-block');
                    } catch (e2) { host = null; }
                    if (!host) {
                        try {
                            host = node.closest('.code-block') || node.closest('[class*="code-block"]');
                        } catch (e3) { host = node.parentElement; }
                    }
                    if (!host) continue;
                    if (seen.indexOf(host) === -1) {
                        seen.push(host);
                        roots.push(host);
                    }
                }
            } catch (e4) { /* ignore */ }
        }

        if (roots.length === 0) {
            try {
                roots = Array.prototype.slice.call(document.querySelectorAll(CODE_BLOCK_SELECTORS.join(', ')));
            } catch (e5) {
                roots = [];
            }
        }

        if (scopeRoot && scopeRoot !== document.body && scopeRoot !== document.documentElement) {
            roots = roots.filter(function (r) {
                try {
                    return scopeRoot.contains(r);
                } catch (e6) {
                    return false;
                }
            });
        }
        return roots;
    }

    function tryExtractJsonFromBlock(block) {
        if (!block || isProcessed(block)) return null;

        var text = getCodeText(block);
        if (!text) return null;

        // Strategy A: Gemini UI chip is strict "JSON" (not FENCE / lowercase).
        if (hasGeminiJsonUiHeader(block)) {
            var bodyA = stripFenceLine(text);
            var normA = tryNormalizeJsonPayload(bodyA);
            if (normA) {
                markProcessed(block);
                return normA;
            }
        }

        var firstLine = text.split(/\\r?\\n/)[0].trim().toLowerCase();
        if (firstLine === FENCE.toLowerCase()) {
            var bodyB = stripFenceLine(text);
            var normB = tryNormalizeJsonPayload(bodyB);
            if (normB) {
                markProcessed(block);
                return normB;
            }
        }

        try {
            var parsed = JSON.parse(text);
            if (Array.isArray(parsed.calls)) {
                markProcessed(block);
                return text;
            }
        } catch (e) { /* ignore */ }

        var hygiened = conservativeJsonTextHygiene(text);
        if (hygiened !== text) {
            try {
                var parsed2 = JSON.parse(hygiened);
                if (Array.isArray(parsed2.calls)) {
                    markProcessed(block);
                    return hygiened;
                }
            } catch (e2) { /* ignore */ }
        }

        return null;
    }

    function findJsonBlock(turn) {
        var blocks = findAllCodeBlocks(turn);
        for (var i = blocks.length - 1; i >= 0; i--) {
            var extracted = tryExtractJsonFromBlock(blocks[i]);
            if (extracted) return extracted;
        }
        return null;
    }

    function findJsonByRegex(turn) {
        try {
            var raw = turn.innerText || turn.textContent || '';
            var pattern = new RegExp(
                '\\\`\\\`\\\`' + FENCE + '\\\\s*\\\\n([\\\\s\\\\S]*?)\\\\n\\\`\\\`\\\`',
                'i'
            );
            var match = raw.match(pattern);
            return match ? match[1] : null;
        } catch (e) {
            return null;
        }
    }

    return new Promise(function (resolve) {
        try {
            delete window.__GEMINI_DESKTOP_AGENT_SCAN_LAST;
        } catch (e0) {
            try {
                window.__GEMINI_DESKTOP_AGENT_SCAN_LAST = '';
            } catch (e1) { /* ignore */ }
        }

        var targetTurnEl = findNewestUnreadModelMessageContent();

        function sealTurn() {
            if (!targetTurnEl) return;
            try {
                targetTurnEl.setAttribute(READ_ATTR, 'true');
            } catch (e) { /* ignore */ }
        }

        function resolveOut(payload) {
            var s;
            try {
                s = JSON.stringify(payload);
            } catch (ser) {
                s = JSON.stringify({ ok: false, reason: 'unknown_error', error: String(ser) });
            }
            try {
                window.__GEMINI_DESKTOP_AGENT_SCAN_LAST = s;
            } catch (e2) { /* ignore */ }
            resolve(s);
        }

        function performScan() {
            try {
                var diagnostics = {
                    turnsFound: 0,
                    codeBlocks: 0,
                    jsonBlocks: 0,
                    usedFallback: false,
                };

                var scopeRoot = targetTurnEl || document.body;

                var docRoots = listDocumentCodeBlockRoots(scopeRoot);
                diagnostics.codeBlocks = docRoots.length;
                // Newest appended roots are usually at the end of the list.
                for (var dr = docRoots.length - 1; dr >= 0; dr--) {
                    var docExtracted = tryExtractJsonFromBlock(docRoots[dr]);
                    if (docExtracted) {
                        diagnostics.jsonBlocks++;
                        return {
                            ok: true,
                            rawJson: docExtracted,
                            matchedSelector: 'document:code-block(s)',
                            diagnostics: diagnostics,
                        };
                    }
                }

                var turns;
                if (targetTurnEl && isModelTurn(targetTurnEl)) {
                    turns = {
                        selector: 'message-content:not([' + READ_ATTR + '="true"])',
                        elements: [targetTurnEl],
                    };
                } else {
                    turns = firstQueryAll(TURN_SELECTORS);
                }
                diagnostics.turnsFound = turns.elements.length;

                if (turns.elements.length === 0) {
                    var bodyRoot = targetTurnEl || document.body;
                    var bodyMatch = findJsonByRegex(bodyRoot);
                    if (bodyMatch) {
                        diagnostics.jsonBlocks++;
                        diagnostics.usedFallback = true;
                        return { ok: true, rawJson: bodyMatch, matchedSelector: 'body-regex', diagnostics: diagnostics };
                    }
                    return { ok: false, reason: 'no_turns_found', diagnostics: diagnostics };
                }

                for (var idx = turns.elements.length - 1; idx >= 0; idx--) {
                    var turn = turns.elements[idx];
                    if (!isModelTurn(turn)) continue;

                    var fromDom = findJsonBlock(turn);
                    if (docRoots.length === 0) {
                        diagnostics.codeBlocks += findAllCodeBlocks(turn).length;
                    }

                    if (fromDom) {
                        diagnostics.jsonBlocks++;
                        return {
                            ok: true,
                            rawJson: fromDom,
                            matchedSelector: turns.selector,
                            diagnostics: diagnostics,
                        };
                    }

                    var fromText = findJsonByRegex(turn);
                    if (fromText) {
                        diagnostics.jsonBlocks++;
                        diagnostics.usedFallback = true;
                        return {
                            ok: true,
                            rawJson: fromText,
                            matchedSelector: turns.selector,
                            diagnostics: diagnostics,
                        };
                    }

                    return {
                        ok: false,
                        reason: 'no_json_block',
                        matchedSelector: turns.selector,
                        diagnostics: diagnostics,
                    };
                }

                return { ok: false, reason: 'no_turns_found', diagnostics: diagnostics };
            } catch (e) {
                return {
                    ok: false,
                    reason: 'unknown_error',
                    error: (e && e.message) ? e.message : String(e),
                };
            }
        }

        var initial = performScan();
        if (initial.ok) {
            sealTurn();
            resolveOut(initial);
            return;
        }
        if (initial.reason === 'unknown_error') {
            sealTurn();
            resolveOut(initial);
            return;
        }
        if (initial.reason === 'no_turns_found') {
            resolveOut(initial);
            return;
        }

        var root = document.body || document.documentElement;
        if (!root) {
            sealTurn();
            resolveOut(initial);
            return;
        }

        var finished = false;
        var observer;
        var tid;

        function finish(payload) {
            if (finished) return;
            finished = true;
            try {
                if (observer) observer.disconnect();
            } catch (discErr) { /* ignore */ }
            if (tid) clearTimeout(tid);
            sealTurn();
            resolveOut(payload);
        }

        observer = new MutationObserver(function () {
            var r = performScan();
            if (r.ok || r.reason === 'unknown_error') {
                finish(r);
            }
        });

        observer.observe(root, {
            childList: true,
            subtree: true,
            characterData: true,
        });

        tid = setTimeout(function () {
            var r = performScan();
            if (r.ok || r.reason === 'unknown_error') {
                finish(r);
                return;
            }
            finish({
                ok: false,
                reason: 'no_json_block_after_timeout',
                matchedSelector: r.matchedSelector,
                diagnostics: r.diagnostics,
            });
        }, SCAN_TIMEOUT_MS);
    });
})();
    `.trim();
}
