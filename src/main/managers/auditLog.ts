/**
 * AuditLog
 *
 * Append-only JSONL log of every tool call the AgentManager executes.
 * Stored under `<userData>/agent/audit.log.jsonl` so it survives restarts and
 * can be inspected from the Agent Settings tab.
 *
 * @module main/managers/auditLog
 */

import { app } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AgentAuditEntry } from '../../shared/types/agent';
import { createLogger } from '../utils/logger';

const logger = createLogger('[AuditLog]');

/** Maximum number of bytes a single entry may contribute to the file. */
const MAX_ENTRY_BYTES = 64 * 1024;

export default class AuditLog {
    private readonly filePath: string;
    private stream: fs.WriteStream | null = null;
    private streamOpenError = false;

    constructor(filePath?: string) {
        this.filePath = filePath ?? path.join(app.getPath('userData'), 'agent', 'audit.log.jsonl');
    }

    /** Absolute path to the log file. */
    getPath(): string {
        return this.filePath;
    }

    /** Append an entry to the log. Errors are logged but not thrown. */
    append(entry: AgentAuditEntry): void {
        try {
            const line = JSON.stringify(entry);
            const truncated = line.length > MAX_ENTRY_BYTES ? line.slice(0, MAX_ENTRY_BYTES) + '"<TRUNCATED>"' : line;
            const stream = this._ensureStream();
            if (!stream) return;
            stream.write(truncated + '\n');
        } catch (error) {
            logger.error('Failed to append audit entry:', error);
        }
    }

    /** Read up to `limit` most recent entries. Returns oldest-first. */
    readRecent(limit = 200): AgentAuditEntry[] {
        try {
            if (!fs.existsSync(this.filePath)) return [];
            const data = fs.readFileSync(this.filePath, 'utf8');
            const lines = data.split('\n').filter((line) => line.trim().length > 0);
            const slice = lines.slice(-limit);
            const entries: AgentAuditEntry[] = [];
            for (const line of slice) {
                try {
                    entries.push(JSON.parse(line) as AgentAuditEntry);
                } catch {
                    // Skip malformed lines
                }
            }
            return entries;
        } catch (error) {
            logger.error('Failed to read audit log:', error);
            return [];
        }
    }

    /** Close the underlying stream. */
    dispose(): void {
        if (this.stream) {
            try {
                this.stream.end();
            } catch (error) {
                logger.warn('Error closing audit log stream:', error);
            }
            this.stream = null;
        }
    }

    private _ensureStream(): fs.WriteStream | null {
        if (this.stream) return this.stream;
        if (this.streamOpenError) return null;
        try {
            const dir = path.dirname(this.filePath);
            fs.mkdirSync(dir, { recursive: true });
            this.stream = fs.createWriteStream(this.filePath, { flags: 'a', encoding: 'utf8' });
            this.stream.on('error', (error) => {
                logger.error('Audit log stream error:', error);
                this.streamOpenError = true;
                this.stream = null;
            });
            return this.stream;
        } catch (error) {
            logger.error('Failed to open audit log stream:', error);
            this.streamOpenError = true;
            return null;
        }
    }
}
