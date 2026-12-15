<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { CODECS } from '$lib/settings';
  let data = $state<Record<string, any> | null>(null); let error = $state('');
  onMount(async () => {
    try {
      const r = await fetch(`/api/presets/${encodeURIComponent(page.params.id ?? '')}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(b?.error?.message ?? '取得できませんでした'), { code: b?.error?.code ?? 'http_error' });
      data = b.post ?? b;
    } catch (e) {
      error = `${(e as Error).message} [${(e as { code?: string }).code ?? 'unknown'}]`;
    }
  });
</script>
<svelte:head><title>プリセット詳細 | Browser Video Transcoding Hub</title></svelte:head>
<p><a href="/presets">← 一覧へ戻る</a></p>
<h1>プリセット詳細</h1>
{#if error}<p class="err" role="alert">{error}</p><p class="hint">共有機能だけ利用できません。ブラウザ内エンコードはそのまま使えます。</p>
{:else if data}
  <div class="panel">
    <h2>{data.title}</h2>
    {#if data.description}<p>{data.description}</p>{/if}
    <p class="hint">{CODECS[data.videoCodec as keyof typeof CODECS]?.label ?? data.videoCodec} / {data.container} / {String(data.audioCodec).toUpperCase()} ・ 投稿{data.group?.postCount ?? 1}件 {#if data.group?.hasVerified}・認証済み投稿あり{/if}</p>
    <p><a class="btn" href={`/?preset=${encodeURIComponent(data.id)}`}><span class="material-symbols-rounded">movie</span> この設定でエンコード</a></p>
    <details><summary>設定JSON</summary><pre>{JSON.stringify(data.settings, null, 2)}</pre></details>
  </div>
{:else}<p>読み込み中です…</p>{/if}
