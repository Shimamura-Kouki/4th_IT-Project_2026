<script lang="ts">
  // 635.B/639.A/645.B/646.A/647.A/654.A: エラーの出た場所にAI解説ボタンを置き、結果はその場に残す。
  import { diagnosisPrompt } from '$lib/ai';
  import { aiState, aiUnavailableReason, runAi, translationEnabled, currentModelId } from '$lib/aiStore.svelte';

  let { kind, message, code = 'unknown', context = '' }:
    { kind: string; message: string; code?: string; context?: string } = $props();

  let result = $state('');
  let original = $state('');
  let translated = $state(false);
  let error = $state('');
  let running = $state(false);

  async function explain() {
    running = true; error = '';
    try {
      const r = await runAi({
        title: 'AI解説の送信確認',
        messages: diagnosisPrompt(kind, message, code, context, translationEnabled(currentModelId()))
      });
      result = r.text; original = r.originalText ?? ''; translated = r.translated;
    } catch (e) {
      error = `${(e as Error).message} [${(e as { code?: string }).code ?? 'ai_failed'}]`;
    } finally { running = false; }
  }
</script>

<div>
  <button class="secondary" type="button" disabled={running || aiState.busy} onclick={() => void explain()}>
    <span class="material-symbols-rounded">smart_toy</span> {running ? 'AIが応答中です…' : 'AIに解説してもらう'}
  </button>
  {#if aiUnavailableReason()}<span class="hint"> {aiUnavailableReason()}</span>{/if}
  {#if error}
    <p class="err" role="alert">{error}
      <button class="secondary" type="button" disabled={running} onclick={() => void explain()}>再試行する</button></p>
  {/if}
  {#if result}
    <div class="panel" aria-label="AI解説結果">
      {#if translated}<p class="hint">翻訳して表示しています。</p>{/if}
      <p style="white-space:pre-wrap">{result}</p>
      {#if original}<details><summary>翻訳前の原文</summary><p style="white-space:pre-wrap">{original}</p></details>{/if}
    </div>
  {/if}
</div>
