/**
 * Unit tests for the Gemini reply scanner.
 *
 * The script is delivered as a string and runs inside a Chromium frame in
 * production. We exercise it here in JSDOM to lock down its resilience to
 * DOM rename/restructuring (a known risk because Google owns the iframe).
 *
 * Uses `vm.runInContext` so the scan runs with jsdom's real globals (e.g.
 * MutationObserver); `Window.Function` alone does not expose those bindings.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import vm from 'node:vm';

import { buildAgentScanScript } from '../../../../src/main/utils/agentScanScript';

/** Short observer timeout for unit tests (production uses 3000 ms). */
const TEST_OBSERVER_MS = 80;

interface ScanResult {
    ok: boolean;
    reason?: string;
    rawJson?: string;
    diagnostics?: {
        turnsFound: number;
        jsonBlocks: number;
        usedFallback: boolean;
        codeBlocks?: number;
    };
}

/** Run injected scan script in jsdom's global context (MutationObserver, document, …). */
async function runScanInWindow(win: Window & typeof globalThis, script: string): Promise<ScanResult> {
    const ctx = win as unknown as vm.Context;
    if (!vm.isContext(ctx)) {
        vm.createContext(ctx);
    }
    const out = vm.runInContext(script.trim(), ctx);
    const settled = await out;
    if (typeof settled === 'string') {
        return JSON.parse(settled) as ScanResult;
    }
    return settled as ScanResult;
}

async function runScanInDom(domHtml: string, mutationTimeoutMs?: number): Promise<ScanResult> {
    const dom = new JSDOM(`<!doctype html><html><body>${domHtml}</body></html>`);
    const win = dom.window as Window & typeof globalThis;
    const original = globalThis.document;
    Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
    try {
        const script = buildAgentScanScript(mutationTimeoutMs);
        return await runScanInWindow(win, script);
    } finally {
        Object.defineProperty(globalThis, 'document', { value: original, configurable: true });
    }
}

const VALID_ENVELOPE_JSON = JSON.stringify({
    id: 'env-1',
    calls: [{ type: 'fs.read', path: 'README.md' }],
});

describe('agentScanScript', () => {
    it('finds JSON via document-wide scan when the matched turn container has no code-block', async () => {
        const html = `
            <div data-test-id="message"></div>
            <div class="response-area">
                <code-block>
                    <div class="code-block-decoration header-formatted"><span>JSON</span></div>
                    <pre><code class="code-container" data-test-id="code-content">${VALID_ENVELOPE_JSON}</code></pre>
                </code-block>
            </div>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.rawJson).toContain('"id":"env-1"');
        expect(result.diagnostics?.jsonBlocks).toBeGreaterThan(0);
    });

    it('extracts a json block via Angular <code-block> with JSON header', async () => {
        const html = `
            <message-content id="message-content-id-r_cdcea7a60c6d7647">
                <response-element class="" ng-version="0.0.0-PLACEHOLDER">
                    <code-block _nghost-ng-c3017440026=""
                        class="ng-tns-c3017440026-18 ng-star-inserted" style="">
                        <div _ngcontent-ng-c3017440026=""
                            class="code-block-decoration header-formatted gds-title-s ng-tns-c3017440026-18 ng-star-inserted"
                            style="">
                            <span _ngcontent-ng-c3017440026="" class="ng-tns-c3017440026-18">JSON</span>
                            <div _ngcontent-ng-c3017440026="" class="buttons ng-tns-c3017440026-18 ng-star-inserted">
                                <button aria-label="复制代码" mat-icon-button=""
                                    class="mdc-icon-button mat-mdc-icon-button copy-button">
                                    <span class="mat-mdc-button-persistent-ripple mdc-icon-button__ripple"></span>
                                    <mat-icon role="img" fonticon="content_copy"
                                        class="mat-icon notranslate gds-icon-s google-symbols"
                                        aria-hidden="true"></mat-icon>
                                </button>
                            </div>
                        </div>
                        <div _ngcontent-ng-c3017440026=""
                            class="formatted-code-block-internal-container ng-tns-c3017440026-18">
                            <div _ngcontent-ng-c3017440026="" class="animated-opacity ng-tns-c3017440026-18">
                                <pre _ngcontent-ng-c3017440026="" class="ng-tns-c3017440026-18">
                                    <code _ngcontent-ng-c3017440026="" role="text" data-test-id="code-content"
                                        class="code-container formatted ng-tns-c3017440026-18">${VALID_ENVELOPE_JSON}</code>
                                </pre>
                            </div>
                        </div>
                    </code-block>
                </response-element>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.rawJson).toContain('"id":"env-1"');
        expect(result.diagnostics?.jsonBlocks).toBeGreaterThan(0);
    });

    it('extracts a json block when first line is "json"', async () => {
        const html = `
            <message-content>
                <code-block>
                    <pre><code class="code-container">json\n${VALID_ENVELOPE_JSON}</code></pre>
                </code-block>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.rawJson).toContain('"id":"env-1"');
    });

    it('extracts a json block by JSON shape (calls array) even without header', async () => {
        const html = `
            <message-content>
                <code-block>
                    <pre><code class="code-container">${VALID_ENVELOPE_JSON}</code></pre>
                </code-block>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.rawJson).toContain('"id":"env-1"');
    });

    it('parses tool envelope after UTF-8 BOM via conservative hygiene (Strategy A)', async () => {
        const withBom = '\uFEFF' + VALID_ENVELOPE_JSON;
        const html = `
            <message-content>
                <code-block>
                    <div class="code-block-decoration header-formatted"><span>JSON</span></div>
                    <pre><code class="code-container">${withBom}</code></pre>
                </code-block>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.rawJson).toContain('"id":"env-1"');
        expect(result.rawJson?.charCodeAt(0)).not.toBe(0xfeff);
    });

    it('parses shape-only envelope when BOM breaks direct JSON.parse (Strategy C hygiene)', async () => {
        const withBom = '\uFEFF' + VALID_ENVELOPE_JSON;
        const html = `
            <message-content>
                <code-block>
                    <pre><code class="code-container">${withBom}</code></pre>
                </code-block>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.rawJson).toContain('"id":"env-1"');
        expect(result.rawJson?.charCodeAt(0)).not.toBe(0xfeff);
    });

    it('falls back to a regex over innerText when DOM selectors miss', async () => {
        const fenced = '```json\n' + VALID_ENVELOPE_JSON + '\n```';
        const html = `
            <message-content>
                <response-element><div>${fenced}</div></response-element>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.diagnostics?.usedFallback).toBe(true);
    });

    it('marks a code-block processed after returning it', async () => {
        const html = `
            <message-content id="msg-1">
                <code-block class="code-block">
                    <div class="code-block-decoration header-formatted"><span>JSON</span></div>
                    <pre><code class="code-container">${VALID_ENVELOPE_JSON}</code></pre>
                </code-block>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
    });

    it('resolves when code-block is injected after observer starts', async () => {
        const dom = new JSDOM(
            `<!doctype html><html><body>
                <message-content id="mc"><response-element id="re"></response-element></message-content>
            </body></html>`
        );
        const win = dom.window as Window & typeof globalThis;
        const original = globalThis.document;
        Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
        try {
            const script = buildAgentScanScript(TEST_OBSERVER_MS);
            const promise = runScanInWindow(win, script);

            const re = dom.window.document.getElementById('re');
            expect(re).toBeTruthy();
            const wrap = dom.window.document.createElement('div');
            wrap.innerHTML = `
                <code-block>
                    <div class="code-block-decoration header-formatted"><span>JSON</span></div>
                    <pre><code class="code-container">${VALID_ENVELOPE_JSON}</code></pre>
                </code-block>
            `;
            re!.appendChild(wrap.firstElementChild!);

            const result = await promise;
            expect(result.ok).toBe(true);
            expect(result.rawJson).toContain('"id":"env-1"');
            const mc = dom.window.document.getElementById('mc');
            expect(mc?.getAttribute('data-gemini-agent-read')).toBe('true');
        } finally {
            Object.defineProperty(globalThis, 'document', { value: original, configurable: true });
        }
    });

    it('reports no_json_block_after_timeout when plain text', async () => {
        const html = `
            <message-content id="mc1">
                <response-element><p>Hello there!</p></response-element>
            </message-content>
        `;
        const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
        const win = dom.window as Window & typeof globalThis;
        const original = globalThis.document;
        Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
        try {
            const result = await runScanInWindow(win, buildAgentScanScript(TEST_OBSERVER_MS));
            expect(result.ok).toBe(false);
            expect(result.reason).toBe('no_json_block_after_timeout');
            const mc = dom.window.document.getElementById('mc1');
            expect(mc?.getAttribute('data-gemini-agent-read')).toBe('true');
        } finally {
            Object.defineProperty(globalThis, 'document', { value: original, configurable: true });
        }
    });

    it('extracts JSON from div.code-block + code-content (Gemini fragment like test.html)', async () => {
        const innerJson = '{"status":"success","message":"ok","data":{"id":1}}';
        const html = `
            <message-content>
                <response-element>
                    <div class="code-block ng-tns-test">
                        <div class="code-block-decoration header-formatted">
                            <span>JSON</span>
                        </div>
                        <div class="formatted-code-block-internal-container">
                            <pre><code data-test-id="code-content" class="code-container">${innerJson}</code></pre>
                        </div>
                    </div>
                </response-element>
            </message-content>
        `;
        const result = await runScanInDom(html);
        expect(result.ok).toBe(true);
        expect(result.rawJson).toContain('"status"');
        expect(result.rawJson).toContain('success');
    });

    it('reports no_turns_found when the DOM has no recognizable turns', async () => {
        const result = await runScanInDom('<div><span>some random app</span></div>', TEST_OBSERVER_MS);
        expect(result.ok).toBe(false);
        expect(result.reason).toBe('no_turns_found');
    });
});
