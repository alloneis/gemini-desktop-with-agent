import { describe, expect, it } from 'vitest';
import {
    coerceZoneAwareValueOnce,
    deepFindAgentScanJsonString,
    parseAgentScanResult,
} from '../../../../src/main/utils/agentScanBridge';

const SCAN_JSON = JSON.stringify({
    ok: true,
    reason: undefined,
    rawJson: '{"id":"1","calls":[]}',
    diagnostics: { turnsFound: 1, codeBlocks: 1, jsonBlocks: 1, usedFallback: false },
});

describe('agentScanBridge', () => {
    it('coerceZoneAwareValueOnce peels first element from __zone_symbol__value array', () => {
        const inner = JSON.parse(SCAN_JSON) as object;
        const wrapped = {
            __zone_symbol__state: null,
            __zone_symbol__value: [inner],
        };
        expect(coerceZoneAwareValueOnce(wrapped)).toBe(inner);
    });

    it('deepFindAgentScanJsonString finds scan JSON nested under Zone-like keys', () => {
        const wrapped = {
            __zone_symbol__state: null,
            __zone_symbol__value: [SCAN_JSON],
        };
        expect(deepFindAgentScanJsonString(wrapped)).toBe(SCAN_JSON);
        expect(parseAgentScanResult(deepFindAgentScanJsonString(wrapped))?.ok).toBe(true);
    });

    it('parseAgentScanResult accepts trimmed string', () => {
        expect(parseAgentScanResult(`  ${SCAN_JSON}  `)?.ok).toBe(true);
    });
});
