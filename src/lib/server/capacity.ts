// 容量閾値（71.A/279.A/280.A/281.A/282.B/283.B/513.A/837.A）。
// - 閾値はNeonストレージ使用量。残量20%未満でゲスト新規投稿を停止、30%まで回復したら自動再開（71.A）。
// - 容量は投稿のたびに確認する（281.A）。確認できないときは全員の投稿を止める（282.B/283.B）。
// - 残量は管理者ページを開いたときに取得して出す（513.A/837.A）。
//
// 使用量はPostgreSQLの pg_database_size(current_database()) で取得する。
// ただし「上限（Neonプランのストレージ容量）」はDB接続だけでは分からないため、
// 環境変数 NEON_STORAGE_LIMIT_BYTES（バイト数）で与える。未設定・取得失敗時は
// 「確認できない」として全投稿を止める（283.B）。上限の決め方は要確認（質問として報告済み）。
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
	/** 確認不能の理由（管理者ページ表示用）。 */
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
					? 'ストレージ上限（NEON_STORAGE_LIMIT_BYTES）が未設定のため残量を確認できません。'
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

export function storageLimitBytes(): number | null {
	const raw = process.env.NEON_STORAGE_LIMIT_BYTES?.trim();
	if (!raw) return null;
	const n = Number(raw);
	return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * 現在の容量状態を取得し、ヒステリシス状態をDB（capacity_state）に保存する。
 * サーバーレスでも停止・再開の判定が共有されるよう、状態はプロセス内に持たない。
 */
export async function getCapacityStatus(sql: Sql): Promise<CapacityStatus> {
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
	const status = evaluateCapacity(usedBytes, storageLimitBytes(), wasGuestStopped);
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
export async function assertCapacityForPost(sql: Sql, authorType: 'guest' | 'openrouter'): Promise<CapacityStatus> {
	const status = await getCapacityStatus(sql);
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

/** 管理者ページ・エラー詳細に出してよい形（513.A）。 */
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
