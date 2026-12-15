import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
// 第一段階のスタブ: DATABASE_URL 未設定でも落ちず、503 {error:{code,message}}（103.A）を返す。
const unavailable = () => json({ error: { code: 'database_not_configured', message: '共有プリセット機能は次段階です（DATABASE_URL未設定）。ブラウザ内エンコードは利用できます。' } }, { status: 503 });
export const GET: RequestHandler = async () => unavailable();
export const POST: RequestHandler = async () => unavailable();
