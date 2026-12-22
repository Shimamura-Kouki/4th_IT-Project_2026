<script lang="ts">
  import { LOCAL_MODELS } from '$lib/ai';
  import { aiState, aiUnavailableReason, cancelAiRequest, currentModelId, effectiveTier, setProvider } from '$lib/aiStore.svelte';

  let { compact = false }: { compact?: boolean } = $props();
  const reason = $derived(aiUnavailableReason());
</script>

<div class="panel" aria-label="AI接続状態">
  <p style="margin:.2rem 0">
    <span class="material-symbols-rounded">smart_toy</span>
    <strong>AI:</strong>
    <label style="display:inline;font-weight:400"><input type="radio" name="ai-provider-{compact ? 'c' : 'f'}" checked={aiState.provider === 'cloud'} onchange={() => setProvider('cloud')} /> クラウドAI（OpenRouter）</label>
    <label style="display:inline;font-weight:400"><input type="radio" name="ai-provider-{compact ? 'c' : 'f'}" checked={aiState.provider === 'local'} onchange={() => setProvider('local')} /> ローカルAI（ブラウザ内）</label>
  </p>
  <p class="hint" style="margin:.2rem 0">
    使用中モデル: {currentModelId()}
    {#if aiState.provider === 'local'}（{LOCAL_MODELS[effectiveTier()].label} / {LOCAL_MODELS[effectiveTier()].license}）{/if}
    ・ <a href="/settings">設定画面で変更</a>
  </p>
  {#if reason}<p class="warn" role="status" style="margin:.2rem 0">{reason}</p>{/if}
  {#if aiState.busy}
    <p role="status" style="margin:.2rem 0">{aiState.statusText || 'AIが応答中です…'}
      <button class="secondary" type="button" onclick={cancelAiRequest}>応答待ちを止める</button></p>
  {/if}
</div>
