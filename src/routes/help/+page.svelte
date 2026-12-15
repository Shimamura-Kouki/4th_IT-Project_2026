<script lang="ts">
  let q = $state('');
  const sections = [
    { id:'encode', title:'エンコードのしかた', body:'トップページでファイルを選んでエンコード開始を押します。設定は自動生成され、quantizer（QP）が使えない環境では variable＋ビットレートへ切り替えてお知らせします。' },
    { id:'codecs', title:'コーデックと容器', body:'映像は H.264 / H.265 / VP8 / VP9 / AV1 に対応します。容器はコーデックから自動で決まり（H.264/H.265はMP4、VP8/VP9/AV1はWebMが既定）、変更できます。音声は MP4 では AAC、WebM では Opus が既定です。' },
    { id:'qp', title:'QPとビットレート', body:'既定は quantizer（QP）で、H.264 は QP28 です。ビットレート方式の既定値は「画素数 × fps × コーデック係数」で決まります。' },
    { id:'privacy', title:'プライバシー', body:'動画ファイルはブラウザから送信されません。AIを使う場合は、送信前に内容を確認します（次段階）。' },
    { id:'offline', title:'オフライン時', body:'オフラインでもブラウザ内エンコードは使えます。サーバー機能は使えないと表示されます。' },
  ];
  const filtered = $derived(q.trim() ? sections.filter(s => (s.title + s.body).toLowerCase().includes(q.trim().toLowerCase())) : sections);
</script>
<svelte:head><title>ヘルプ | Browser Video Transcoding Hub</title></svelte:head>
<h1>ヘルプ</h1>
<nav aria-label="目次"><ul>{#each sections as s}<li><a href={`#${s.id}`}>{s.title}</a></li>{/each}</ul></nav>
<label>ヘルプ内を検索 <input bind:value={q} /></label>
{#each filtered as s}<section id={s.id} class="panel"><h2>{s.title}</h2><p>{s.body}</p></section>{/each}
{#if filtered.length === 0}<p>該当するヘルプはありません。</p>{/if}
<p><a href="/">エンコード画面へ</a> ・ <a href="/presets">プリセット一覧へ</a> ・ <a href="https://github.com/Shimamura-Kouki/4th_IT-Project_2026/issues" target="_blank" rel="noreferrer">問い合わせ（GitHub Issue）</a></p>
<p class="hint">問い合わせ先は公開の場です。APIキーや個人情報は書かないでください。APIキーが未入力のときはAI欄は出しません（次段階）。</p>
