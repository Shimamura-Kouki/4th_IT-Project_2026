<script lang="ts">
  import { onMount } from 'svelte';
  import { formatJst } from '$lib/format';

  interface MineItem {
    id: string;
    title: string;
    description: string | null;
    videoCodec: string;
    audioCodec: string;
    container: string;
    createdAt: string;
    likeCount: number;
    editable: boolean;
    settings: Record<string, unknown>;
    group?: { postCount: number };
  }

  let items = $state<MineItem[]>([]);
  let total = $state(0);
  let cursor = $state<string | null>(null);
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  let q = $state('');
  let pageSize = $state(20);
  let authenticated = $state<boolean | null>(null);
  let configured = $state(false);

  onMount(async () => {
    try {
      const p = Number(localStorage.getItem('bvth-page-size'));
      if ([20, 50, 100].includes(p)) pageSize = p;
    } catch {}
    try {
      const s = await fetch('/api/auth/openrouter/session');
      if (s.ok) {
        const b = await s.json();
        authenticated = Boolean(b.authenticated);
        configured = Boolean(b.configured);
      } else authenticated = false;
    } catch { authenticated = false; }
    if (authenticated) await load(true);
  });

  async function load(reset = false) {
    loading = true;
    error = '';
    try {
      const u = new URLSearchParams({ limit: String(pageSize) });
      if (q.trim()) u.set('q', q.trim());
      if (!reset && cursor) u.set('cursor', cursor);
      const r = await fetch(`/api/presets/mine?${u}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '自分の投稿を取得できませんでした。'} [${b?.error?.code ?? r.status}]`);
      items = reset ? (b.items ?? []) : [...items, ...(b.items ?? [])];
      total = Number(b.total ?? items.length);
      cursor = b.nextCursor ?? null;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  async function deleteOwn(item: MineItem) {
    // 420.A: 削除は取り消せない。
    if (!confirm(`「${item.title}」を削除しますか？削除は取り消せません。`)) return;
    try {
      const r = await fetch(`/api/presets/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '削除できませんでした。'} [${b?.error?.code ?? r.status}]`);
      items = items.filter((i) => i.id !== item.id);
      total = Math.max(0, total - 1);
      notice = '投稿を削除しました。';
    } catch (e) {
      notice = (e as Error).message;
    }
  }

  function exportJson() {
    // 585.A: 自分の投稿はJSONで書き出せる。
    const blob = new Blob([JSON.stringify(items.map((i) => ({ title: i.title, settings: i.settings })), null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my-presets.json';
    a.click();
    URL.revokeObjectURL(url);
  }
</script>
<svelte:head><title>自分の投稿 | Browser Video Transcoding Hub</title></svelte:head>
<h1>自分の投稿</h1>
{#if authenticated === null}
  <p>読み込み中です…</p>
{:else if !authenticated}
  <p>自分の投稿の確認には OpenRouter でのログインが必要です。ゲストは自分の投稿を編集・削除できません。</p>
  {#if configured}
    <p><a class="btn" href="/api/auth/openrouter/login?redirect=%2Fpresets%2Fmine">OpenRouterでログイン</a></p>
  {:else}
    <p class="hint">OpenRouter認証は未設定です。</p>
  {/if}
  <p><a href="/presets">プリセット一覧へ</a></p>
{:else}
  <p class="hint">新しい順に表示します（{total}件）。編集は各投稿の詳細画面から行えます。編集・削除は投稿日から30日後の日の終わり（日本時間）までです。</p>
  <form
    onsubmit={(e) => { e.preventDefault(); void load(true); }}
    style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:end"
  >
    <label style="flex:1;min-width:200px">検索 <input bind:value={q} placeholder="タイトル・説明・コーデックなど" style="width:100%" /></label>
    <label>表示件数
      <select bind:value={pageSize} onchange={() => { try { localStorage.setItem('bvth-page-size', String(pageSize)); } catch {} void load(true); }}>
        <option>20</option><option>50</option><option>100</option>
      </select>
    </label>
    <button type="submit"><span class="material-symbols-rounded">search</span> 検索する</button>
  </form>
  {#if notice}<p role="status">{notice}</p>{/if}
  {#if loading}<p role="status">読み込み中です…</p>{/if}
  {#if error}
    <div class="panel">
      <p class="err" role="alert">{error}</p>
      <button type="button" onclick={() => void load(true)}>再試行する</button>
    </div>
  {:else if items.length === 0 && !loading}
    <p>自分の投稿はまだありません。</p>
  {:else}
    <ul style="list-style:none;padding:0">
      {#each items as item (item.id)}
        <li class="panel">
          <a href={`/presets/${item.id}`} style="font-weight:700">{item.title}</a>
          <span class="hint">
            {item.videoCodec} / {item.container} / {item.audioCodec} ・ いいね{item.likeCount}件 ・ {formatJst(item.createdAt)}
          </span>
          {#if item.description}<p>{item.description}</p>{/if}
          <p style="display:flex;gap:.5rem;flex-wrap:wrap">
            <a class="btn" href={`/?preset=${encodeURIComponent(item.id)}`}><span class="material-symbols-rounded">movie</span> この設定でエンコード</a>
            {#if item.editable}
              <!-- 262.A: 期限切れにはボタンを出さない。編集入口は詳細だけ（417.B）。 -->
              <button class="secondary" type="button" onclick={() => void deleteOwn(item)}>
                <span class="material-symbols-rounded">delete</span> 削除する
              </button>
            {/if}
          </p>
        </li>
      {/each}
    </ul>
    {#if cursor}<p><button type="button" disabled={loading} onclick={() => void load()}>もっと見る</button></p>{/if}
    {#if items.length}
      <p><button class="secondary" type="button" onclick={exportJson}>表示中の投稿をJSONで書き出す</button></p>
    {/if}
  {/if}
{/if}
