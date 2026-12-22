// 容量閾値（71.A/279.A/280.A/281.A/282.B/283.B/513.A/837.A/887.B/912.A）
// - 閾値はNeonストレージ使用量。残量20%未満でゲスト新規投稿を停止、30%まで回復したら自動再開（71.A）。
// - 容量は投稿のたびに確認する（281.A）。確認できないときは全員の投稿を止める（282.B/283.B）。
// - 残量は管理者ページを開いたときに取得して出す（513.A/837.A）。
//
// 使用量はPostgreSQLの pg_database_size(current_database()) で取得する。
// 上限は Neon API から自動取得する（887.B/912.A）。環境変数 NEON_STORAGE_LIMIT_BYTES は使わない。
// 取得に使うのは NEON_API_KEY（Project-scoped key）と NEON_PROJECT_ID のみ。
// 未設定・取得失敗時は「確認できない」として全投稿を止める（283.B）。値は取得/設定しない。
import { err } from './presets';

type Sql = { query: (q: string, params?: unknown[]) => Promise<unknown> };

/** 71.A: 残量がこれを下回ったらゲスト投稿を停止する。 */
export const GUEST_STOP_REMAINING_RATIO = 0.2;
/** 71.A: 残量がここまで回復したら自動再開する。 */
export const GUEST_RESUME_REMAINING_RATIO = 0.3;

export interface CapacityStatus {
	/** 使用量・上限の両方が分かったか。falseなら確認不能（283.Bで全員停止）。 */
	known: boolean;
	usedBytes: number | null;
	limitBytes: number | null;
	remainingBytes: number | null;
	/** 残量割合（0〜1）。確認不能時はnull。 */
	remainingRatio: number | null;
	/** ヒステリシス適用後のゲスト停止状態。 */
	guestStopped: boolean;
	/** 確認不能の理由（管理ページ表示用）。 */
	reason: string | null;
}

/**
 * 71.Aのヒステリシス判定。停止中は残量30%以上で再開し、20〜30%の間は前の状態を保つ。
 * 上限が不正・使用量が分からない場合は known=false。
 */
export function evaluateCapacity(
	usedBytes: number | null,
	limitBytes: number | null,
	wasGuestStopped: boolean
): CapacityStatus {
	if (
		usedBytes === null ||
		limitBytes === null ||
		!Number.isFinite(usedBytes) ||
		!Number.isFinite(limitBytes) ||
		limitBytes <= 0 ||
		usedBytes < 0
	) {
		return {
			known: false,
			usedBytes,
			limitBytes,
			remainingBytes: null,
			remainingRatio: null,
			guestStopped: true,
			reason:
				limitBytes === null || !(limitBytes > 0)
					? 'ストレージ上限をNeon APIから確認できません（NEON_API_KEY / NEON_PROJECT_ID が未設定、または取得に失敗しました）。'
					: 'ストレージ使用量を取得できませんでした。'
		};
	}
	const remainingBytes = Math.max(0, limitBytes - usedBytes);
	const remainingRatio = remainingBytes / limitBytes;
	const guestStopped = wasGuestStopped
		? remainingRatio < GUEST_RESUME_REMAINING_RATIO
		: remainingRatio < GUEST_STOP_REMAINING_RATIO;
	return { known: true, usedBytes, limitBytes, remainingBytes, remainingRatio, guestStopped, reason: null };
}

function parsePositiveIntLike(value: unknown): number | null {
	const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
	return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/**
 * 887.B/912.A: Neon API からストレージ上限（バイト）を自動取得する。
 * 使うのは NEON_API_KEY と NEON_PROJECT_ID のみ。未設定/失敗時は null（=確認不能として全員停止）。
 */
export async function neonStorageLimitBytes(fetchFn: typeof fetch = fetch): Promise<number | null> {
	const key = process.env.NEON_API_KEY?.trim();
	const projectId = process.env.NEON_PROJECT_ID?.trim();
	if (!key || !projectId) return null;
	try {
		const res = await fetchFn(`https://console.neon.tech/api/v2/projects/${encodeURIComponent(projectId)}`, {
			headers: {
				Authorization: `Bearer ${key}`,
				Accept: 'application/json'
			},
			signal: AbortSignal.timeout(5000)
		});
		if (!res.ok) return null;
		const data = (await res.json()) as any;
		const project = data?.project ?? data;
		// 912.A: project-scoped key + project id。上限は quota/settings から取得する。
		const candidates = [
			project?.branch_logical_size_limit_bytes,
			project?.settings?.quota?.logical_size_bytes,
			project?.quota?.logical_size_bytes,
			project?.settings?.quota?.logical_size,
			project?.quota?.logical_size,
			project?.synthetic_storage_size_limit_bytes,
			project?.logical_size_limit_bytes
		];
		for (const c of candidates) {
			const n = parsePositiveIntLike(c);
			if (n !== null) return n;
		}
		return null;
	} catch {
		return null;
	}
}

/**
 * 現在の容量状態を取得し、ヒステリシス状態をDB（capacity_state）に保存する。
 * サーバーレスでも停止・再開の判定が共有されるよう、状態はプロセス内に持たない。
 */
export async function getCapacityStatus(sql: Sql, fetchFn: typeof fetch = fetch): Promise<CapacityStatus> {
	let usedBytes: number | null = null;
	let wasGuestStopped = false;
	try {
		const rows = (await sql.query(
			`SELECT pg_database_size(current_database())::bigint AS used_bytes,
				COALESCE((SELECT guest_stopped FROM capacity_state WHERE id = 1), FALSE) AS guest_stopped`
		)) as Array<{ used_bytes: string | number; guest_stopped: boolean }>;
		if (rows.length) {
			usedBytes = Number(rows[0].used_bytes);
			wasGuestStopped = Boolean(rows[0].guest_stopped);
		}
	} catch {
		usedBytes = null;
	}
	const limitBytes = await neonStorageLimitBytes(fetchFn);
	const status = evaluateCapacity(usedBytes, limitBytes, wasGuestStopped);
	if (status.known && status.guestStopped !== wasGuestStopped) {
		try {
			await sql.query(
				`INSERT INTO capacity_state (id, guest_stopped, updated_at) VALUES (1, $1, NOW())
				 ON CONFLICT (id) DO UPDATE SET guest_stopped = EXCLUDED.guest_stopped, updated_at = NOW()`,
				[status.guestStopped]
			);
		} catch {
			// 状態保存に失敗しても判定結果自体は返す。次回投稿時に再判定する。
		}
	}
	return status;
}

/**
 * 281.A: 投稿のたびに容量を確認する。
 * 確認不能なら全員停止（283.B）、ゲスト停止中ならゲストだけ止めてログインを案内する（279.A/280.A）。
 */
export async function assertCapacityForPost(sql: Sql, authorType: 'guest' | 'openrouter', fetchFn: typeof fetch = fetch): Promise<CapacityStatus> {
	const status = await getCapacityStatus(sql, fetchFn);
	if (!status.known) {
		throw Object.assign(
			err('capacity_unknown', '容量を確認できないため、投稿を一時停止しています。しばらくしてからお試しください。', 503),
			{ details: { capacity: publicCapacity(status) } }
		);
	}
	if (authorType === 'guest' && status.guestStopped) {
		throw Object.assign(
			err(
				'capacity_guest_stopped',
				'容量の残量が少ないため、ゲスト投稿を停止中です。OpenRouterでログインすれば投稿できます。',
				503
			),
			{ details: { capacity: publicCapacity(status) } }
		);
	}
	return status;
}

/** 管理ページ・エラー詳細に出してよい形（513.A）。 */
export function publicCapacity(status: CapacityStatus) {
	return {
		known: status.known,
		usedBytes: status.usedBytes,
		limitBytes: status.limitBytes,
		remainingBytes: status.remainingBytes,
		remainingPercent: status.remainingRatio === null ? null : Math.round(status.remainingRatio * 1000) / 10,
		guestStopped: status.guestStopped,
		reason: status.reason
	};
}
