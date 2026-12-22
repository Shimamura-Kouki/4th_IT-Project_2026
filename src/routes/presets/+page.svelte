<script lang="ts">
  import { onMount } from 'svelte';
  import { CODECS } from '$lib/settings';
  import type { EncodeSettings } from '$lib/settings';
  import PresetActions from '$lib/PresetActions.svelte';
  import { getGuestId, loadBrowserFavorites } from '$lib/browserFavorites';
  interface Group { id: string; title: string; fingerprint: string; postCount: number; likeCount: number; latestAt: string|null; hasVerified: boolean; videoCodec: string; container: string; audioCodec: string; representativeId: string; settings: EncodeSettings; authorName?: string }
  let items = $state<Group[]>([]); let loading = $state(false); let error = $state(''); let notice = $state('');
  let q = $state(''); let sort = $state<'popular'|'new'>('popular'); let pageSize = $state(20); let measured = $state<'all'|'with'|'without'>('all');
  let codecs = $state<Record<string, boolean>>({}); let cursor = $state<string|null>(null); let hasMore = $state(false); let searched = $state(false);
  let authenticated = $state(false);
  let browserFavs = $state<Set<string>>(new Set());
  let serverFavs = $state<Set<string>>(new Set());
  let likedSet = $state<Set<string>>(new Set());
  onMount(() => {
    try { const p = Number(localStorage.getItem('bvth-page-size')); if ([20,50,100].includes(p)) pageSize = p; const u = new URLSearchParams(location.search); if (u.get('q')) q = u.get('q')!; } catch {}
    browserFavs = new Set(loadBrowserFavorites().items.map((f) => f.fingerprint));
    void loadMarks();
    void load(true);
  });
  // 795.A/796.A: いいね済み・お気に入り済みの表示用に自分の分を取得する。
  async function loadMarks() {
    try {
      const s = await fetch('/api/auth/openrouter/session');
      if (s.ok) authenticated = Boolean((await s.json()).authenticated);
    } catch {}
    try {
      const r = await fetch('/api/presets/likes', { headers: { 'x-guest-id': getGuestId() } });
      if (r.ok) likedSet = new Set(((await r.json()).items ?? []).map((i: { fingerprint: string }) => i.fingerprint));
    } catch {}
    if (authenticated) {
      try {
        const r = await fetch('/api/presets/favorites?limit=100');
        if (r.ok) serverFavs = new Set(((await r.json()).items ?? []).map((i: { fingerprint: string }) => i.fingerprint));
      } catch {}
    }
  }
  async function load(reset = false) {
    loading = true; error = '';
    try {
      const u = new URLSearchParams({ sort, limit: String(pageSize) });
      if (q.trim()) u.set('q', q.trim()); // 264.A/265.B: URLに残すのは検索語だけ
      const sel = Object.entries(codecs).filter(([,v]) => v).map(([k]) => k);
      if (sel.length) u.set('codec', sel.join(','));
      if (measured !== 'all') u.set('measured', measured); // 709.A 実測値の有無で絞り込み
      if (!reset && cursor) u.set('cursor', cursor);
      const res = await fetch(`/api/presets?${u}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(body?.error?.message ?? `取得に失敗しました (${res.status})`), { code: body?.error?.code ?? 'http_error' });
      items = reset ? (body.items ?? []) : [...items, ...((body.items ?? []) as Group[])];
      cursor = body.nextCursor ?? null; hasMore = !!body.nextCursor; searched = true;
      history.replaceState({}, '', q.trim() ? `/presets?q=${encodeURIComponent(q.trim())}` : '/presets');
    } catch (e) { error = `${(e as Error).message} [${(e as {code?:string}).code ?? 'unknown'}]`; }
    finally { loading = false; }
  }
</script>
<svelte:head><title>プリセット一覧 | Browser Video Transcoding Hub</title></svelte:head>
<h1>公開プリセット</h1>
<p style="display:flex;gap:1rem;flex-wrap:wrap">
  <a href="/presets/favorites"><span class="material-symbols-rounded">favorite</span> お気に入り</a>
  <a href="/presets/mine"><span class="material-symbols-rounded">person</span> 自分の投稿</a>
</p>
<form onsubmit={(e) => { e.preventDefault(); void load(true); }} style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:end">
  <label style="flex:1;min-width:200px">検索 <input bind:value={q} placeholder="タイトル・説明・コーデックなど" style="width:100%" /></label>
  <label>並び順 <select bind:value={sort}><option value="popular">人気順</option><option value="new">新着順</option></select></label>
  <label>実測値 <select bind:value={measured}><option value="all">すべて</option><option value="with">実測値あり</option><option value="without">実測値なし</option></select></label>
  <label>表示件数 <select bind:value={pageSize} onchange={() => { try { localStorage.setItem('bvth-page-size', String(pageSize)); } catch {} void load(true); }}><option>20</option><option>50</option><option>100</option></select></label>
  <button type="submit"><span class="material-symbols-rounded">search</span> 検索する</button>
</form>
<fieldset><legend>コーデックで絞り込む（複数可）</legend>
  {#each Object.values(CODECS) as c}<label style="display:inline-flex;gap:.3rem;margin-right:.8rem"><input type="checkbox" bind:checked={codecs[c.id]} /> {c.label}</label>{/each}
  <button class="secondary" type="button" onclick={() => { codecs = {}; void load(true); }}>絞り込みをクリア</button>
</fieldset>
{#if loading}<p role="status">読み込み中です…</p>{/if}
{#if error}<div class="panel"><p class="err" role="alert">{error}</p><p class="hint">共有機能だけ利用できません。ブラウザ内エンコードはそのまま使えます。</p><button onclick={() => void load()}>再試行する</button></div>{/if}
{#if searched && !loading && !error && items.length === 0}<p>0件</p>{/if}
{#if notice}<p role="status">{notice}</p>{/if}
<ul style="list-style:none;padding:0">
  {#each items as g (g.fingerprint)}
    <li class="panel"><a href={`/presets/${g.representativeId}`} style="font-weight:700">{g.title}</a>
      <span class="hint"> {g.videoCodec} / {g.container} / {g.audioCodec} ・ 投稿{g.postCount}件 ・ いいね{g.likeCount ?? 0}件 {#if g.hasVerified}・認証済み投稿あり{/if} ・ 投稿者: {g.authorName ?? 'ゲスト'}</span>
      <p style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:center">
        <a class="btn" href={`/?preset=${g.representativeId}`}><span class="material-symbols-rounded">movie</span> この設定でエンコード</a>
        <PresetActions
          fingerprint={g.fingerprint}
          representativeId={g.representativeId}
          title={g.title}
          videoCodec={g.videoCodec}
          audioCodec={g.audioCodec}
          container={g.container}
          settings={g.settings}
          likeCount={g.likeCount ?? 0}
          liked={likedSet.has(g.fingerprint)}
          browserFavorited={browserFavs.has(g.fingerprint)}
          serverFavorited={serverFavs.has(g.fingerprint)}
          {authenticated}
          onNotice={(m) => (notice = m)}
        />
      </p></li>
  {/each}
</ul>
{#if hasMore && !error}<p><button disabled={loading} onclick={() => void load()}>もっと見る</button></p>{/if}
<p class="hint">共有データベース未設定時はこの一覧を利用できません（ブラウザ内エンコードは利用できます）。</p>
