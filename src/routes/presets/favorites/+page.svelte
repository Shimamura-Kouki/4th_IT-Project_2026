<script lang="ts">
  import { onMount } from 'svelte';
  import {
    loadBrowserFavorites,
    removeBrowserFavorite,
    saveBrowserFavorites,
    type BrowserFavorite
  } from '$lib/browserFavorites';
  import { formatJst } from '$lib/format';
  import type { EncodeSettings } from '$lib/settings';

  interface ServerFavorite {
    representativeId: string;
    title: string;
    fingerprint: string;
    postCount: number;
    likeCount: number;
    videoCodec: string;
    audioCodec: string;
    container: string;
    settings: EncodeSettings;
    favoritedAt: string;
  }

  // 191.B: ブラウザ分とサーバー分は合わせず、別々に表示する。
  let browserItems = $state<BrowserFavorite[]>([]);
  let browserBroken = $state(false);
  let serverItems = $state<ServerFavorite[]>([]);
  let serverTotal = $state(0);
  let serverError = $state('');
  let authenticated = $state(false);
  let notice = $state('');
  let q = $state('');
  let pageSize = $state(20);
  let browserShown = $state(20);
  let serverCursor = $state<string | null>(null);
  let loadingServer = $state(false);

  onMount(async () => {
    try {
      const p = Number(localStorage.getItem('bvth-page-size'));
      if ([20, 50, 100].includes(p)) pageSize = p;
    } catch {}
    browserShown = pageSize;
    const loaded = loadBrowserFavorites();
    browserItems = loaded.items;
    browserBroken = loaded.broken;
    try {
      const s = await fetch('/api/auth/openrouter/session');
      if (s.ok) authenticated = Boolean((await s.json()).authenticated);
    } catch {}
    if (authenticated) await loadServer(true);
  });

  async function loadServer(reset = false) {
    loadingServer = true;
    serverError = '';
    try {
      const u = new URLSearchParams({ limit: String(pageSize) });
      if (q.trim()) u.set('q', q.trim());
      if (!reset && serverCursor) u.set('cursor', serverCursor);
      const r = await fetch(`/api/presets/favorites?${u}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? 'サーバー分のお気に入りを取得できませんでした。'} [${b?.error?.code ?? r.status}]`);
      serverItems = reset ? (b.items ?? []) : [...serverItems, ...(b.items ?? [])];
      serverTotal = Number(b.total ?? serverItems.length);
      serverCursor = b.nextCursor ?? null;
    } catch (e) {
      serverError = (e as Error).message;
    } finally {
      loadingServer = false;
    }
  }

  const filteredBrowser = $derived(
    browserItems.filter((f) => {
      const needle = q.trim().toLowerCase();
      if (!needle) return true;
      return f.title.toLowerCase().includes(needle) || f.videoCodec.toLowerCase().includes(needle);
    })
  );

  function removeBrowser(fingerprint: string) {
    // 405.A: 確認なしで取り消せる。412.A: 外したと出す。
    const next = removeBrowserFavorite(browserItems, fingerprint);
    if (saveBrowserFavorites(next)) {
      browserItems = next;
      notice = 'ブラウザ分のお気に入りから外しました。';
    } else {
      notice = 'ブラウザ分のお気に入りを保存できませんでした。';
    }
  }

  async function removeServer(fingerprint: string) {
    try {
      const r = await fetch(`/api/presets/favorites?fingerprint=${encodeURIComponent(fingerprint)}`, { method: 'DELETE' });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '取り消せませんでした。'} [${b?.error?.code ?? r.status}]`);
      serverItems = serverItems.filter((f) => f.fingerprint !== fingerprint);
      serverTotal = Math.max(0, serverTotal - 1);
      notice = 'サーバー分のお気に入りから外しました。';
    } catch (e) {
      notice = (e as Error).message;
    }
  }

  function exportJson(items: Array<{ title: string; settings: EncodeSettings }>, filename: string) {
    // 410.A/541.A: 書き出しは設定とタイトルだけ。
    const blob = new Blob([JSON.stringify(items.map((i) => ({ title: i.title, settings: i.settings })), null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }
</script>
<svelte:head><title>お気に入り | Browser Video Transcoding Hub</title></svelte:head>
<h1>お気に入り</h1>
<p class="hint">お気に入りはグループ単位で、付けたのが新しい順に表示します。ブラウザ分とサーバー分は別々に扱います。</p>
<form
  onsubmit={(e) => { e.preventDefault(); browserShown = pageSize; if (authenticated) void loadServer(true); }}
  style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:end"
>
  <label style="flex:1;min-width:200px">検索 <input bind:value={q} placeholder="タイトル・コーデックなど" style="width:100%" /></label>
  <label>表示件数
    <select bind:value={pageSize} onchange={() => { try { localStorage.setItem('bvth-page-size', String(pageSize)); } catch {} browserShown = pageSize; if (authenticated) void loadServer(true); }}>
      <option>20</option><option>50</option><option>100</option>
    </select>
  </label>
  <button type="submit"><span class="material-symbols-rounded">search</span> 検索する</button>
</form>
{#if notice}<p role="status">{notice}</p>{/if}

<section aria-label="ブラウザ分のお気に入り">
  <h2>ブラウザ分（{filteredBrowser.length}件）</h2>
  {#if browserBroken}
    <p class="err" role="alert">ブラウザ分のお気に入りデータが壊れています。データはそのまま残しています。</p>
  {:else if filteredBrowser.length === 0}
    <p>ブラウザ分のお気に入りはまだありません。</p>
  {:else}
    <ul style="list-style:none;padding:0">
      {#each filteredBrowser.slice(0, browserShown) as f (f.fingerprint)}
        <li class="panel">
          <a href={`/presets/${f.representativeId}`} style="font-weight:700">{f.title}</a>
          <span class="hint"> {f.videoCodec} / {f.container} / {f.audioCodec} ・ 追加: {formatJst(f.addedAt)}</span>
          <p style="display:flex;gap:.5rem;flex-wrap:wrap">
            <a class="btn" href={`/?preset=${encodeURIComponent(f.representativeId)}`}><span class="material-symbols-rounded">movie</span> この設定でエンコード</a>
            <button class="secondary" type="button" onclick={() => removeBrowser(f.fingerprint)}>
              <span class="material-symbols-rounded">favorite</span> お気に入りから外す
            </button>
          </p>
        </li>
      {/each}
    </ul>
    {#if filteredBrowser.length > browserShown}
      <p><button type="button" onclick={() => (browserShown += pageSize)}>もっと見る</button></p>
    {/if}
    <p><button class="secondary" type="button" onclick={() => exportJson(browserItems, 'favorites-browser.json')}>ブラウザ分をJSONで書き出す</button></p>
  {/if}
</section>

{#if authenticated}
  <section aria-label="サーバー分のお気に入り">
    <h2>サーバー分（{serverTotal}件）</h2>
    {#if loadingServer}<p role="status">読み込み中です…</p>{/if}
    {#if serverError}
      <div class="panel">
        <p class="err" role="alert">{serverError}</p>
        <button type="button" onclick={() => void loadServer(true)}>再試行する</button>
      </div>
    {:else if serverItems.length === 0 && !loadingServer}
      <p>サーバー分のお気に入りはまだありません。</p>
    {:else}
      <ul style="list-style:none;padding:0">
        {#each serverItems as f (f.fingerprint)}
          <li class="panel">
            <a href={`/presets/${f.representativeId}`} style="font-weight:700">{f.title}</a>
            <span class="hint"> {f.videoCodec} / {f.container} / {f.audioCodec} ・ 投稿{f.postCount}件 ・ いいね{f.likeCount}件 ・ 追加: {formatJst(f.favoritedAt)}</span>
            <p style="display:flex;gap:.5rem;flex-wrap:wrap">
              <a class="btn" href={`/?preset=${encodeURIComponent(f.representativeId)}`}><span class="material-symbols-rounded">movie</span> この設定でエンコード</a>
              <button class="secondary" type="button" onclick={() => void removeServer(f.fingerprint)}>
                <span class="material-symbols-rounded">favorite</span> お気に入りから外す
              </button>
            </p>
          </li>
        {/each}
      </ul>
      {#if serverCursor}
        <p><button type="button" disabled={loadingServer} onclick={() => void loadServer()}>もっと見る</button></p>
      {/if}
      {#if serverItems.length}
        <p><button class="secondary" type="button" onclick={() => exportJson(serverItems, 'favorites-server.json')}>サーバー分をJSONで書き出す</button></p>
      {/if}
    {/if}
  </section>
{/if}
<p><a href="/presets">プリセット一覧へ</a></p>
