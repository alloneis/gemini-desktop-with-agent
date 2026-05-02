/**
 * Unit tests for the agent envelope parser.
 *
 * Covers the strict-validation surface that protects the main process from
 * malformed/hallucinated tool-calls coming back through the iframe scanner.
 */
import { describe, it, expect } from 'vitest';
import { parseToolCallEnvelope } from '../../../src/shared/types/agent';

describe('parseToolCallEnvelope', () => {
    it('accepts a well-formed envelope with mixed call types', () => {
        const env = parseToolCallEnvelope({
            id: 'env-1',
            calls: [
                { type: 'fs.read', path: 'README.md' },
                { type: 'shell.exec', command: 'echo hi', timeoutMs: 1000 },
                { type: 'fs.write', path: 'foo.txt', content: 'hello', mode: 'append' },
                { type: 'open.url', url: 'https://example.com' },
            ],
        });
        expect(env).not.toBeNull();
        expect(env!.calls).toHaveLength(4);
    });

    it('rejects envelope when id is missing', () => {
        expect(parseToolCallEnvelope({ calls: [] })).toBeNull();
    });

    it('rejects envelope when calls is not an array', () => {
        expect(parseToolCallEnvelope({ id: 'x', calls: 'nope' })).toBeNull();
    });

    it('rejects when any call is malformed', () => {
        expect(
            parseToolCallEnvelope({
                id: 'x',
                calls: [
                    { type: 'fs.read', path: 'ok.md' },
                    { type: 'fs.write' }, // missing path/content
                ],
            })
        ).toBeNull();
    });

    it('rejects unknown call types', () => {
        expect(
            parseToolCallEnvelope({
                id: 'x',
                calls: [{ type: 'eval.unsafe', code: 'rm -rf /' }],
            })
        ).toBeNull();
    });

    it('rejects open.url with non-URL string', () => {
        expect(
            parseToolCallEnvelope({
                id: 'x',
                calls: [{ type: 'open.url', url: 'not a url' }],
            })
        ).toBeNull();
    });

    it('rejects negative or zero timeouts on shell.exec', () => {
        const env = parseToolCallEnvelope({
            id: 'x',
            calls: [{ type: 'shell.exec', command: 'echo', timeoutMs: -1 }],
        });
        expect(env).not.toBeNull();
        const call = env!.calls[0];
        expect(call.type).toBe('shell.exec');
        if (call.type === 'shell.exec') {
            expect(call.timeoutMs).toBeUndefined();
        }
    });
});
