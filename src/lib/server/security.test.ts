import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	createPkceState,
	createSessionCookie,
	isAdmin,
	oauthConfigured,
	readPkceState,
	readSession,
	validateRedirect
} from './auth';
import { formatWait, hashGuestToken, hashUserId } from './rateLimit';
import { turnstileConfigured, verifyTurnstile } from './turnstile';

const keys = ['OPENROUTER_CLIENT_ID', 'OPENROUTER_CLIENT_SECRET', 'ADMIN_OPENROUTER_USER_ID', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
	for (const k of keys) {
		saved[k] = process.env[k];
		delete process.env[k];
	}
});

afterEach(() => {
	for (const k of keys) {
		const v = saved[k];
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	vi.unstubAllGlobals();
});

describe('OAuth / セッション', () => {
	it('未設定時は oauthConfigured が false', () => {
		expect(oauthConfigured()).toBe(false);
		process.env.OPENROUTER_CLIENT_ID = 'cid';
		expect(oauthConfigured()).toBe(false);
		process.env.OPENROUTER_CLIENT_SECRET = 'secret';
		expect(oauthConfigured()).toBe(true);
	});

	it('PKCE state/verifier は署名付き Cookie で往復し、改竄は拒否する', () => {
		process.env.OPENROUTER_CLIENT_SECRET = 'secret';
		const pkce = createPkceState('/presets?sort=new');
		const restored = readPkceState(pkce.cookie);
		expect(restored?.state).toBe(pkce.state);
		expect(restored?.verifier).toBe(pkce.verifier);
		expect(restored?.redirectTo).toBe('/presets?sort=new');
		expect(readPkceState(`${pkce.cookie.slice(0, -2)}xx`)).toBeNull();
	});

	it('リダイレクトは相対パスのみ許可する', () => {
		expect(validateRedirect('/presets?sort=new')).toBe('/presets?sort=new');
		expect(validateRedirect('https://example.com/')).toBe('/');
		expect(validateRedirect('//example.com/')).toBe('/');
		expect(validateRedirect(null)).toBe('/');
	});

	it('セッションは改竄不可で、APIキーを平文で露出しない', () => {
		process.env.OPENROUTER_CLIENT_SECRET = 'secret';
		const raw = createSessionCookie('user_123', 'sk-or-v1-supersecret', '表示名');
		expect(raw).not.toContain('sk-or-v1-supersecret');
		const s = readSession(raw);
		expect(s?.userId).toBe('user_123');
		expect(s?.key).toBe('sk-or-v1-supersecret');
		expect(readSession(`${raw.slice(0, -2)}xx`)).toBeNull();
	});

	it('管理者は環境変数の単一IDとのみ照合し、未設定時は常に無効', () => {
		process.env.OPENROUTER_CLIENT_SECRET = 'secret';
		const session = { userId: 'user_123', key: 'k', name: null };
		expect(isAdmin(session)).toBe(false);
		process.env.ADMIN_OPENROUTER_USER_ID = 'user_123';
		expect(isAdmin(session)).toBe(true);
		expect(isAdmin({ ...session, userId: 'user_other' })).toBe(false);
	});
});

describe('レート制限とゲスト識別', () => {
	it('ゲスト識別子はハッシュ化し、元の値を残さない', () => {
		const a = hashGuestToken('browser-token-12345678');
		const b = hashGuestToken('browser-token-12345678');
		expect(a).toBe(b);
		expect(a).not.toContain('browser-token');
		expect(hashGuestToken('other-token-12345678')).not.toBe(a);
		expect(hashUserId('user_123')).not.toBe(hashGuestToken('user_123'));
	});

	it('待ち時間は1分未満を秒、1分以上は分の切り上げで出す', () => {
		expect(formatWait(5)).toBe('5秒');
		expect(formatWait(59)).toBe('59秒');
		expect(formatWait(61)).toBe('2分');
		expect(formatWait(3600)).toBe('60分');
	});
});

describe('Turnstile（ゲスト投稿のみ・fail closed）', () => {
	it('未設定時は投稿を止める', async () => {
		expect(turnstileConfigured()).toBe(false);
		await expect(verifyTurnstile('token')).rejects.toMatchObject({ code: 'turnstile_unavailable', status: 503 });
	});

	it('検証成功は通過、通信障害・5xx・失敗応答は遮断する', async () => {
		process.env.TURNSTILE_SITE_KEY = 'site';
		process.env.TURNSTILE_SECRET_KEY = 'secret';
		expect(turnstileConfigured()).toBe(true);
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true }) }));
		await expect(verifyTurnstile('token')).resolves.toBeUndefined();

		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
		await expect(verifyTurnstile('token')).rejects.toMatchObject({ code: 'turnstile_unavailable', status: 503 });

		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }));
		await expect(verifyTurnstile('token')).rejects.toMatchObject({ code: 'turnstile_unavailable', status: 503 });

		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: false }) }));
		await expect(verifyTurnstile('token')).rejects.toMatchObject({ code: 'turnstile_failed', status: 400 });
	});
});
