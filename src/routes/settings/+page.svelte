<script lang="ts">
  let msg = $state('');
  function clearLast() { try { localStorage.removeItem('bvth-last-settings'); msg = '前回使った設定を消しました。'; } catch { msg = '消せませんでした。'; } }
  function clearBrowser() {
    if (!confirm('ブラウザに保存した設定・お気に入りなどを消しますか？下書きと保存済み設定の一部が対象です。')) return;
    try { ['bvth-last-settings','bvth-my-settings','bvth-search-history'].forEach(k => localStorage.removeItem(k)); msg = 'ブラウザ保存データを消しました。'; } catch { msg = '消せませんでした。'; }
  }
</script>
<svelte:head><title>設定 | Browser Video Transcoding Hub</title></svelte:head>
<h1>設定</h1>
<section class="panel"><h2>クラウドAI接続（次段階）</h2>
  <label>OpenRouter APIキー <input type="password" disabled placeholder="次段階で入力できるようになります" autocomplete="off" /></label>
  <p class="hint">キーは伏せ字で表示し、初期状態ではメモリのみ保持します。サーバーやデータベースには保存しません。モデル選択UIは次段階です。</p></section>
<section class="panel"><h2>ローカルAI（次段階）</h2><p class="hint">PCのメモリとGPUの有無で軽量／標準モデルを使い分ける予定です。モデル管理は次段階です。</p></section>
<section class="panel"><h2>ブラウザ保存データ</h2>
  <p><button onclick={clearLast}>前回使った設定を消す</button> <button class="secondary" onclick={clearBrowser}>ブラウザ保存データをまとめて消す</button></p>
  {#if msg}<p role="status">{msg}</p>{/if}</section>
<section class="panel"><h2>アカウント</h2><p class="hint">ログイン・アカウント削除は次段階です。</p></section>
