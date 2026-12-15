<script lang="ts">
  import { onMount } from 'svelte';
  import { CODECS, type VideoCodecId } from '$lib/settings';
  interface Group { id: string; title: string; fingerprint: string; postCount: number; latestAt: string|null; hasVerified: boolean; videoCodec: string; container: string; audioCodec: string; representativeId: string }
  let items = $state<Group[]>([]); let loading = $state(false); let error = $state(''); let notice = $state('');
  let q = $state(''); let sort = $state<'popular'|'new'>('popular'); let pageSize = $state(20);
  let codecs = $state<Record<string, boolean>>({}); let cursor = $state<string|null>(null); let hasMore = $state(false); let searched = $state(false);
  onMount(() => { try { const p = Number(localStorage.getItem('bvth-page-size')); if ([20,50,100].includes(p)) pageSize = p; const u = new URLSearchParams(location.search); if (u.get('q')) q = u.get('q')!; } catch {} void load(true); });
  async function load(reset = false) {
    loading = true; error = '';
    try {
      const u = new URLSearchParams({ sort, limit: String(pageSize) });
      if (q.trim()) u.set('q', q.trim()); // 264.A/265.B: URLに残すのは検索語だけ
      const sel = Object.entries(codecs).filter(([,v]) => v).map(([k]) => k);
      if (sel.length) u.set('codec', sel.join(','));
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
<form onsubmit={(e) => { e.preventDefault(); void load(true); }} style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:end">
  <label style="flex:1;min-width:200px">検索 <input bind:value={q} placeholder="タイトル・説明・コーデックなど" style="width:100%" /></label>
  <label>並び順 <select bind:value={sort}><option value="popular">人気順</option><option value="new">新着順</option></select></label>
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
<ul style="list-style:none;padding:0">
  {#each items as g (g.id)}
    <li class="panel"><a href={`/presets/${g.representativeId}`} style="font-weight:700">{g.title}</a>
      <span class="hint"> {g.videoCodec} / {g.container} / {g.audioCodec} ・ 投稿{g.postCount}件 {#if g.hasVerified}・認証済み投稿あり{/if}</span>
      <p><a class="btn" href={`/?preset=${g.representativeId}`}><span class="material-symbols-rounded">movie</span> この設定でエンコード</a></p></li>
  {/each}
</ul>
{#if hasMore && !error}<p><button disabled={loading} onclick={() => void load()}>もっと見る</button></p>{/if}
{#if notice}<p role="status">{notice}</p>{/if}
<p class="hint">第一段階では画面と未設定時フォールバックのみです。投稿・検索の実データは次段階で接続します。</p>
