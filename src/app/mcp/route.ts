import { handleMcp } from '@/server/mcp/http';

export const runtime = 'nodejs';
export const maxDuration = 60;

export const POST = (req: Request) => handleMcp(req);
export const GET = (req: Request) => handleMcp(req);
export const DELETE = (req: Request) => handleMcp(req);
export const OPTIONS = (req: Request) => handleMcp(req);
