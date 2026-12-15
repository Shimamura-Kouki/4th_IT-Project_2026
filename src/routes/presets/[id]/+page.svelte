<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  let data = $state<Record<string, unknown> | null>(null); let error = $state('');
  onMount(async () => {
    try { const r = await fetch(`/api/presets/${page.params.id}`); const b = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(b?.error?.message ?? '取得できませんでした'), { code: b?.error?.code ?? 'http_error' }); data = b; }
    catch (e) { error = `${(e as Error).message} [${(e as {code?:string}).code ?? 'unknown'}]`; }
  });
</script>
<svelte:head><title>プリセット詳細 | Browser Video Transcoding Hub</title></svelte:head>
<p><a href="/presets">← 一覧へ戻る</a></p>
<h1>プリセット詳細</h1>
{#if error}<p class="err" role="alert">{error}</p><p class="hint">第一段階では実データ未接続です。共有URLは次段階で有効になります。</p>{:else if data}<pre>{JSON.stringify(data, null, 2)}</pre><p><a class="btn" href="/">この設定でエンコード</a></p>{:else}<p>読み込み中です…</p>{/if}
