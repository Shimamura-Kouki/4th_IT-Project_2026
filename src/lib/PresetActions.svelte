<script lang="ts">
  import {
    addBrowserFavorite,
    getGuestId,
    loadBrowserFavorites,
    removeBrowserFavorite,
    saveBrowserFavorites,
    FAVORITES_LIMIT
  } from '$lib/browserFavorites';
  import type { EncodeSettings } from '$lib/settings';

  interface Props {
    fingerprint: string;
    representativeId: string;
    title: string;
    videoCodec: string;
    audioCodec: string;
    container: string;
    settings: EncodeSettings;
    likeCount?: number;
    liked?: boolean;
    browserFavorited?: boolean;
    serverFavorited?: boolean;
    authenticated?: boolean;
    onNotice?: (message: string) => void;
    onFavoriteRemoved?: (fingerprint: string) => void;
  }
  let {
    fingerprint,
    representativeId,
    title,
    videoCodec,
    audioCodec,
    container,
    settings,
    likeCount = 0,
    liked = false,
    browserFavorited = false,
    serverFavorited = false,
    authenticated = false,
    onNotice,
    onFavoriteRemoved
  }: Props = $props();

  // 親から渡された初期値をこの部品の状態として引き継ぐ（key付きで再生成される前提）。
  // svelte-ignore state_referenced_locally
  let count = $state(likeCount);
  // svelte-ignore state_referenced_locally
  let isLiked = $state(liked);
  // svelte-ignore state_referenced_locally
  let inBrowser = $state(browserFavorited);
  // svelte-ignore state_referenced_locally
  let inServer = $state(serverFavorited);
  let busy = $state(false);
  const favorited = $derived(inBrowser || inServer);

  function notice(message: string) {
    onNotice?.(message);
  }

  async function toggleLike() {
    if (busy) return;
    busy = true;
    try {
      // 575.A グループ単位、576.A 取消可、579.A ゲスト可、580 サーバーのみ保存。
      const res = await fetch('/api/presets/likes', {
        method: isLiked ? 'DELETE' : 'POST',
        headers: { 'content-type': 'application/json', 'x-guest-id': getGuestId() },
        body: JSON.stringify({ fingerprint })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${body?.error?.message ?? 'いいねできませんでした。'} [${body?.error?.code ?? res.status}]`);
      isLiked = Boolean(body.liked);
      count = Number(body.likeCount ?? count);
      notice(isLiked ? 'いいねしました。' : 'いいねを取り消しました。');
    } catch (e) {
      notice((e as Error).message);
    } finally {
      busy = false;
    }
  }

  async function toggleFavorite() {
    if (busy) return;
    busy = true;
    try {
      // 405.A: ボタンでそのまま付け外し、確認は出さない。412.A: 付けた・外したと出す。
      if (favorited) {
        const { items, broken } = loadBrowserFavorites();
        if (!broken && saveBrowserFavorites(removeBrowserFavorite(items, fingerprint))) inBrowser = false;
        if (authenticated && inServer) {
          const res = await fetch(`/api/presets/favorites?fingerprint=${encodeURIComponent(fingerprint)}`, { method: 'DELETE' });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(`${body?.error?.message ?? 'サーバー分のお気に入りを取り消せませんでした。'} [${body?.error?.code ?? res.status}]`);
          inServer = false;
        }
        notice('お気に入りから外しました。');
        onFavoriteRemoved?.(fingerprint);
        return;
      }
      // 180: ログイン時はブラウザ+サーバー双方、ゲストはブラウザのみ。191.B 合わせない。
      const { items, broken } = loadBrowserFavorites();
      if (broken) {
        notice('ブラウザ分のお気に入りデータが壊れているため、追加できませんでした。データはそのまま残しています。');
        return;
      }
      const result = addBrowserFavorite(items, {
        fingerprint,
        representativeId,
        title,
        videoCodec,
        audioCodec,
        container,
        settings,
        addedAt: new Date().toISOString()
      });
      if (result.limitReached) {
        notice(`お気に入りは${FAVORITES_LIMIT}件までです。これ以上追加できません。`);
        return;
      }
      if (!saveBrowserFavorites(result.items)) {
        notice('ブラウザにお気に入りを保存できませんでした。');
        return;
      }
      inBrowser = true;
      if (authenticated) {
        const res = await fetch('/api/presets/favorites', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fingerprint })
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          notice(`ブラウザ分には追加しましたが、サーバー分に追加できませんでした: ${body?.error?.message ?? res.status} [${body?.error?.code ?? 'http_error'}]`);
          return;
        }
        inServer = true;
      }
      notice('お気に入りに追加しました。');
    } catch (e) {
      notice((e as Error).message);
    } finally {
      busy = false;
    }
  }
</script>

<span style="display:inline-flex;gap:.5rem;flex-wrap:wrap;align-items:center">
  <button
    class="secondary"
    type="button"
    disabled={busy}
    aria-pressed={isLiked}
    aria-label={isLiked ? 'いいねを取り消す' : 'いいねする'}
    onclick={() => void toggleLike()}
  >
    <span class="material-symbols-rounded">{isLiked ? 'thumb_up' : 'thumb_up'}</span>
    いいね {count}{#if isLiked}（いいね済み）{/if}
  </button>
  <button
    class="secondary"
    type="button"
    disabled={busy}
    aria-pressed={favorited}
    aria-label={favorited ? 'お気に入りから外す' : 'お気に入りに追加する'}
    onclick={() => void toggleFavorite()}
  >
    <span class="material-symbols-rounded">{favorited ? 'favorite' : 'favorite_border'}</span>
    {favorited ? 'お気に入り済み' : 'お気に入り'}
  </button>
</span>
