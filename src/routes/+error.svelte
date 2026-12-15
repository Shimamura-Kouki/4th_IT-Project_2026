<script lang="ts">
  import { page } from '$app/state';
</script>
<svelte:head><title>エラー | Browser Video Transcoding Hub</title></svelte:head>
<h1>{page.status} - エラーが発生しました</h1>
<p>{page.error?.message ?? '問題が発生しました。'}</p>
<p><a class="btn" href="/">トップへ戻る</a> <button class="secondary" onclick={() => history.back()}>1つ前の画面に戻る</button></p>
