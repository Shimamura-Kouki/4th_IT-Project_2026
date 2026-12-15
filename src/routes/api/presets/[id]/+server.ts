import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = async () =>
  json({ error: { code: 'database_not_configured', message: '共有プリセット機能は次段階です（DATABASE_URL未設定）。' } }, { status: 503 });
