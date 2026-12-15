import { neon } from '@neondatabase/serverless';

export const hasDatabase = () => Boolean(process.env.DATABASE_URL);

export function getSql() {
	const url = process.env.DATABASE_URL;
	if (!url) return null;
	return neon(url);
}

export function dbUnavailable() {
	return {
		status: 503 as const,
		body: {
			error: {
				code: 'database_not_configured',
				message: '共有プリセット機能は未設定です（DATABASE_URL未設定）。ブラウザ内エンコードは利用できます。'
			}
		}
	};
}
