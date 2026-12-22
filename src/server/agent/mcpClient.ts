import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { handleMcp } from '../mcp/http';

export interface ToolCallRecord {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  error_code?: string;
  summary: string;
  ms: number;
  result?: unknown;
}

export interface McpSession {
  call<T = Record<string, unknown>>(tool: string, args?: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string; hint?: string } }>;
  close(): Promise<void>;
  calls: ToolCallRecord[];
}

/**
 * Genie uses the exact same MCP tools as external assistants.
 * By default requests are routed in-process to the /mcp handler (same auth, same protocol, no network hop);
 * set GENIE_MCP_URL to go over real HTTP instead.
 */
export async function openMcpSession(token: string, onCall?: (c: ToolCallRecord, phase: 'start' | 'end') => void): Promise<McpSession> {
  const remote = process.env.GENIE_MCP_URL;
  const url = new URL(remote || 'http://twiggy.internal/mcp');
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    ...(remote ? {} : { fetch: (input: string | URL | Request, init?: RequestInit) => handleMcp(new Request(input, init)) }),
  });
  const client = new Client({ name: 'genie', version: '1.0.0' });
  await client.connect(transport);
  const calls: ToolCallRecord[] = [];
  let seq = 0;
  return {
    calls,
    async call(tool, args = {}) {
      const rec: ToolCallRecord = { id: `t${++seq}`, tool, args, ok: false, summary: '', ms: 0 };
      onCall?.(rec, 'start');
      const t0 = Date.now();
      try {
        const res = (await client.callTool({ name: tool, arguments: args })) as {
          isError?: boolean;
          structuredContent?: Record<string, unknown>;
          content?: { type: string; text?: string }[];
        };
        rec.ms = Date.now() - t0;
        const text = res.content?.find((c) => c.type === 'text')?.text ?? '';
        rec.summary = text.split('\n')[0];
        if (res.isError) {
          const error = (res.structuredContent?.error as { code: string; message: string; hint?: string }) ?? { code: 'ERROR', message: text };
          rec.ok = false;
          rec.error_code = error.code;
          calls.push(rec);
          onCall?.(rec, 'end');
          return { ok: false, error };
        }
        rec.ok = true;
        rec.result = res.structuredContent;
        calls.push(rec);
        onCall?.(rec, 'end');
        return { ok: true, data: res.structuredContent as never };
      } catch (e) {
        rec.ms = Date.now() - t0;
        rec.summary = e instanceof Error ? e.message : String(e);
        rec.error_code = 'TRANSPORT';
        calls.push(rec);
        onCall?.(rec, 'end');
        return { ok: false, error: { code: 'TRANSPORT', message: rec.summary } };
      }
    },
    close: () => client.close(),
  };
}
