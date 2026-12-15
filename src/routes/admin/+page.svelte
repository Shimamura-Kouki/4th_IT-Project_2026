<script lang="ts">
  import { onMount } from 'svelte';
  import { formatBytes, formatJst } from '$lib/format';

  interface AdminPost {
    id: string;
    title: string;
    description: string | null;
    videoCodec: string;
    audioCodec: string;
    container: string;
    authorType: string;
    authorName?: string;
    authorHash?: string | null;
    createdAt: string;
    likeCount: number;
  }
  interface DeletionLog {
    id: string;
    postId: string;
    postTitle: string;
    adminName: string | null;
    deletedAt: string;
  }

  let items = $state<AdminPost[]>([]);
  let cursor = $state<string | null>(null);
  let q = $state('');
  let pageSize = $state(20);
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  // 96.A 確認2回 + 432.A 2回目は投稿タイトルを入力させる。
  let deleteTarget = $state<AdminPost | null>(null);
  let confirmStep = $state<1 | 2>(1);
  let confirmTitle = $state('');
  let deleting = $state(false);

  interface QuarantineItem {
    id: string;
    originalId: string;
    title: string;
    reason: string;
    settings: unknown;
    authorType: string | null;
    originalCreatedAt: string | null;
    quarantinedAt: string;
  }
  let quarantine = $state<QuarantineItem[]>([]);
  let quarantineError = $state('');
  let quarantineBusy = $state(false);

  // 513.A/837.A: 容量の残量は管理者ページを開いたときに取得する。
  let capacity = $state<{ known: boolean; usedBytes: number | null; limitBytes: number | null; remainingBytes: number | null; remainingPercent: number | null; guestStopped: boolean; reason: string | null } | null>(null);
  let capacityError = $state('');
  // 44.A: ユーザー別履歴の絞り込み（管理者のみ）。
  let authorFilter = $state<{ hash: string; name: string } | null>(null);
  let logs = $state<DeletionLog[]>([]);
  let logQ = $state('');
  let logError = $state('');
  let loadingLogs = $state(false);

  onMount(async () => {
    try {
      const p = Number(localStorage.getItem('bvth-page-size'));
      if ([20, 50, 100].includes(p)) pageSize = p;
    } catch {}
    await Promise.all([load(true), loadLogs(), loadQuarantine(), loadCapacity()]);
  });

  async function load(reset = false) {
    loading = true;
    error = '';
    try {
      const u = new URLSearchParams({ limit: String(pageSize) });
      if (q.trim()) u.set('q', q.trim());
      if (authorFilter) u.set('authorHash', authorFilter.hash);
      if (!reset && cursor) u.set('cursor', cursor);
      const r = await fetch(`/api/admin/presets?${u}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '投稿一覧を取得できませんでした。'} [${b?.error?.code ?? r.status}]`);
      items = reset ? (b.items ?? []) : [...items, ...(b.items ?? [])];
      cursor = b.nextCursor ?? null;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  async function loadCapacity() {
    capacityError = '';
    try {
      const r = await fetch('/api/admin/capacity');
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '容量の残量を取得できませんでした。'} [${b?.error?.code ?? r.status}]`);
      capacity = b.capacity ?? null;
    } catch (e) {
      capacityError = (e as Error).message;
    }
  }

  function showAuthorHistory(post: AdminPost) {
    if (!post.authorHash) return;
    authorFilter = { hash: post.authorHash, name: post.authorName ?? '投稿者' };
    cursor = null;
    void load(true);
  }

  async function loadLogs() {
    loadingLogs = true;
    logError = '';
    try {
      const u = new URLSearchParams({ limit: String(pageSize) });
      if (logQ.trim()) u.set('q', logQ.trim());
      const r = await fetch(`/api/admin/deletion-logs?${u}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '削除ログを取得できませんでした。'} [${b?.error?.code ?? r.status}]`);
      logs = b.items ?? [];
    } catch (e) {
      logError = (e as Error).message;
    } finally {
      loadingLogs = false;
    }
  }

  async function loadQuarantine() {
    quarantineError = '';
    try {
      const r = await fetch('/api/admin/quarantine');
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '隔離した投稿を取得できませんでした。'} [${b?.error?.code ?? r.status}]`);
      quarantine = b.items ?? [];
    } catch (e) {
      quarantineError = (e as Error).message;
    }
  }

  async function restoreQuarantine(item: QuarantineItem) {
    // 831.A: 隔離した投稿は通常の投稿へ戻せる
    if (quarantineBusy || !confirm(`「${item.title}」を通常の投稿へ戻しますか？戻すときに旧形式からの移行を試みます。`)) return;
    quarantineBusy = true;
    try {
      const r = await fetch(`/api/admin/quarantine/${encodeURIComponent(item.id)}`, { method: 'POST' });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '戻せませんでした。'} [${b?.error?.code ?? r.status}]`);
      notice = `「${item.title}」を通常の投稿へ戻しました。`;
      await Promise.all([loadQuarantine(), load(true)]);
    } catch (e) {
      notice = (e as Error).message;
    } finally {
      quarantineBusy = false;
    }
  }

  async function deleteQuarantine(item: QuarantineItem) {
    // 830.A: 隔離した投稿は管理者が消せる
    if (quarantineBusy || !confirm(`隔離した投稿「${item.title}」を削除しますか？元に戻せません。`)) return;
    quarantineBusy = true;
    try {
      const r = await fetch(`/api/admin/quarantine/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '削除できませんでした。'} [${b?.error?.code ?? r.status}]`);
      notice = `隔離した投稿「${item.title}」を削除しました。`;
      await loadQuarantine();
    } catch (e) {
      notice = (e as Error).message;
    } finally {
      quarantineBusy = false;
    }
  }

  function startDelete(post: AdminPost) {
    deleteTarget = post;
    confirmStep = 1;
    confirmTitle = '';
    notice = '';
  }

  async function executeDelete() {
    if (!deleteTarget || deleting) return;
    deleting = true;
    try {
      const r = await fetch(`/api/admin/presets/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: confirmTitle })
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '削除できませんでした。'} [${b?.error?.code ?? r.status}]`);
      items = items.filter((i) => i.id !== deleteTarget?.id);
      // 433.A: 削除のあとは削除したと出す。434.A: 取り消せない。
      notice = `「${b.deletedTitle ?? deleteTarget.title}」を削除しました。削除は取り消せません。`;
      deleteTarget = null;
      await loadLogs();
    } catch (e) {
      notice = (e as Error).message;
    } finally {
      deleting = false;
    }
  }
</script>
<svelte:head><title>管理者ページ | Browser Video Transcoding Hub</title></svelte:head>
<h1>管理者ページ</h1>
<p class="hint">投稿の削除は個別投稿のみで、物理削除です（取り消せません）。管理者は30日制限を受けません。削除ログは90日で消えます。</p>
{#if notice}<p role="status">{notice}</p>{/if}

<section class="panel" aria-label="容量の残量">
  <h2><span class="material-symbols-rounded">database</span> 容量の残量</h2>
  {#if capacityError}
    <p class="err" role="alert">{capacityError}</p>
    <button type="button" onclick={() => void loadCapacity()}>再試行する</button>
  {:else if capacity?.known}
    <p role="status">使用量 {formatBytes(capacity.usedBytes)} / 上限 {formatBytes(capacity.limitBytes)}
      ・ 残量 {formatBytes(capacity.remainingBytes)}（{capacity.remainingPercent}%）</p>
    {#if capacity.guestStopped}
      <p class="warn" role="status">残量が少ないためゲスト投稿を停止中です（残量30%まで回復すると自動再開します）。認証済み投稿はできます。</p>
    {:else}
      <p class="hint">ゲスト投稿は通常通り受け付けています（残量20%未満で停止、30%で再開）。</p>
    {/if}
  {:else if capacity}
    <p class="warn" role="status">容量を確認できません。{capacity.reason ?? ''} 確認できない間は全員の投稿を止めています。</p>
  {:else}
    <p role="status">容量の残量を取得中です…</p>
  {/if}
</section>

<section aria-label="投稿一覧">
  <h2>投稿一覧（新しい順）</h2>
  {#if authorFilter}
    <p role="status">「{authorFilter.name}」の投稿履歴を表示中です。
      <button class="secondary" type="button" onclick={() => { authorFilter = null; cursor = null; void load(true); }}>絞り込みを解除する</button></p>
  {/if}
  <form onsubmit={(e) => { e.preventDefault(); void load(true); }} style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:end">
    <label style="flex:1;min-width:200px">検索 <input bind:value={q} placeholder="タイトル・説明・コーデック・投稿ID" style="width:100%" /></label>
    <label>表示件数
      <select bind:value={pageSize} onchange={() => { try { localStorage.setItem('bvth-page-size', String(pageSize)); } catch {} void load(true); void loadLogs(); }}>
        <option>20</option><option>50</option><option>100</option>
      </select>
    </label>
    <button type="submit"><span class="material-symbols-rounded">search</span> 検索する</button>
  </form>
  {#if loading}<p role="status">読み込み中です…</p>{/if}
  {#if error}
    <div class="panel"><p class="err" role="alert">{error}</p><button type="button" onclick={() => void load(true)}>再試行する</button></div>
  {:else if items.length === 0 && !loading}
    <p>投稿はまだありません。</p>
  {:else}
    <ul style="list-style:none;padding:0">
      {#each items as post (post.id)}
        <li class="panel">
          <a href={`/presets/${post.id}`} style="font-weight:700">{post.title}</a>
          <span class="hint">
            {post.videoCodec} / {post.container} / {post.audioCodec}
            ・ 投稿者: {post.authorName ?? (post.authorType === 'openrouter' ? '認証済みユーザー' : 'ゲスト')}
            ・ いいね{post.likeCount}件 ・ {formatJst(post.createdAt)}
          </span>
          {#if post.description}<p>{post.description}</p>{/if}
          <p class="hint">投稿ID: {post.id}</p>
          <p>
            {#if post.authorHash}
              <button class="secondary" type="button" onclick={() => showAuthorHistory(post)}>
                <span class="material-symbols-rounded">history</span> この投稿者の履歴を見る
              </button>
            {/if}
            <button class="secondary" type="button" onclick={() => startDelete(post)}>
              <span class="material-symbols-rounded">delete</span> この投稿を削除する
            </button>
          </p>
        </li>
      {/each}
    </ul>
    {#if cursor}<p><button type="button" disabled={loading} onclick={() => void load()}>もっと見る</button></p>{/if}
  {/if}
</section>

{#if deleteTarget}
  <section class="panel" aria-label="削除の確認">
    {#if confirmStep === 1}
      <h2>削除の確認（1回目）</h2>
      <p>「{deleteTarget.title}」を削除しますか？物理削除のため、元に戻せません。</p>
      <p style="display:flex;gap:.5rem;flex-wrap:wrap">
        <button type="button" onclick={() => (confirmStep = 2)}>削除の確認へ進む</button>
        <button class="secondary" type="button" onclick={() => (deleteTarget = null)}>キャンセル</button>
      </p>
    {:else}
      <h2>削除の確認（2回目）</h2>
      <p>確認のため、投稿タイトル「{deleteTarget.title}」をそのまま入力してください。</p>
      <label>投稿タイトル <input bind:value={confirmTitle} style="width:100%" /></label>
      <p style="display:flex;gap:.5rem;flex-wrap:wrap">
        <button type="button" disabled={deleting || confirmTitle !== deleteTarget.title} onclick={() => void executeDelete()}>
          削除を実行する
        </button>
        <button class="secondary" type="button" disabled={deleting} onclick={() => (deleteTarget = null)}>キャンセル</button>
      </p>
    {/if}
  </section>
{/if}

<section aria-label="削除ログ">
  <h2>削除ログ（新しい順）</h2>
  <form onsubmit={(e) => { e.preventDefault(); void loadLogs(); }} style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:end">
    <label style="flex:1;min-width:200px">検索 <input bind:value={logQ} placeholder="投稿タイトル・管理者" style="width:100%" /></label>
    <button type="submit"><span class="material-symbols-rounded">search</span> 検索する</button>
  </form>
  {#if loadingLogs}<p role="status">読み込み中です…</p>{/if}
  {#if logError}
    <div class="panel"><p class="err" role="alert">{logError}</p><button type="button" onclick={() => void loadLogs()}>再試行する</button></div>
  {:else if logs.length === 0 && !loadingLogs}
    <p>削除ログはまだありません。</p>
  {:else}
    <ul style="list-style:none;padding:0">
      {#each logs as log (log.id)}
        <li class="panel">
          <span style="font-weight:700">{log.postTitle}</span>
          <span class="hint"> ・ 削除日時: {formatJst(log.deletedAt)} ・ 管理者: {log.adminName ?? '管理者'}</span>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<section aria-label="隔離した投稿">
  <h2>隔離した投稿（旧形式から移行できなかった投稿）</h2>
  <p class="hint">取得時の遅延移行に失敗した投稿はここに隔離されます。通常の投稿へ戻すか、削除できます。</p>
  {#if quarantineError}
    <div class="panel"><p class="err" role="alert">{quarantineError}</p><button type="button" onclick={() => void loadQuarantine()}>再試行する</button></div>
  {:else if quarantine.length === 0}
    <p>隔離した投稿はありません。</p>
  {:else}
    <ul style="list-style:none;padding:0">
      {#each quarantine as item (item.id)}
        <li class="panel">
          <span style="font-weight:700">{item.title}</span>
          <span class="hint"> ・ 隔離日時: {formatJst(item.quarantinedAt)}{#if item.originalCreatedAt} ・ 元の投稿日時: {formatJst(item.originalCreatedAt)}{/if}</span>
          <p class="err">理由: {item.reason}</p>
          <p class="hint">元の投稿ID: {item.originalId}</p>
          <details><summary>元の設定JSON</summary><pre style="white-space:pre-wrap">{JSON.stringify(item.settings, null, 2)}</pre></details>
          <p style="display:flex;gap:.5rem;flex-wrap:wrap">
            <button type="button" disabled={quarantineBusy} onclick={() => void restoreQuarantine(item)}>
              <span class="material-symbols-rounded">restore</span> 通常の投稿へ戻す
            </button>
            <button class="secondary" type="button" disabled={quarantineBusy} onclick={() => void deleteQuarantine(item)}>
              <span class="material-symbols-rounded">delete</span> 隔離した投稿を削除する
            </button>
          </p>
        </li>
      {/each}
    </ul>
  {/if}
</section>
