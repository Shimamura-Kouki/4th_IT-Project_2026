<script lang="ts">
  import '../app.css';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import type { Snippet } from 'svelte';
  let { children }: { children: Snippet } = $props();
  let offline = $state(false);
  let notice = $state('');
  let menuOpen = $state(false);
  let auth = $state<{ configured: boolean; authenticated: boolean; admin: boolean; user: { name: string | null } | null }>({ configured: false, authenticated: false, admin: false, user: null });
  async function refreshAuth() {
    try {
      const res = await fetch('/api/auth/openrouter/session');
      if (res.ok) auth = await res.json();
    } catch { /* オフライン時はゲスト表示のまま */ }
  }
  async function logout() {
    try { await fetch('/api/auth/openrouter/logout', { method: 'POST' }); } catch {}
    auth = { ...auth, authenticated: false, admin: false, user: null };
  }
  function toggleTheme() {
    const dark = document.documentElement.dataset.theme !== 'dark';
    if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
    try { localStorage.setItem('bvth-theme', dark ? 'dark' : 'light'); } catch {}
  }
  onMount(() => {
    void refreshAuth();
    offline = !navigator.onLine;
    const on = () => { offline = false; notice = 'オンラインに戻りました。'; setTimeout(() => (notice = ''), 4000); };
    const off = () => { offline = true; };
    addEventListener('online', on); addEventListener('offline', off);
    if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => {});
    return () => { removeEventListener('online', on); removeEventListener('offline', off); };
  });
</script>

<svelte:head><title>Browser Video Transcoding Hub</title></svelte:head>
<header style="border-bottom:1px solid var(--line);padding:.6rem 1rem;display:flex;gap:1rem;align-items:center;flex-wrap:wrap">
  <a href="/" style="font-weight:800;text-decoration:none;color:var(--fg);font-size:1.05rem">Browser Video Transcoding Hub</a>
  <button class="secondary" aria-expanded={menuOpen} aria-label="メニューを開閉" onclick={() => (menuOpen = !menuOpen)} style="margin-left:auto"><span class="material-symbols-rounded">menu</span></button>
  <nav aria-label="共通メニュー" style="display:{menuOpen ? 'flex' : 'none'};gap:.8rem;align-items:center;flex-wrap:wrap">
    <a href="/" aria-current={page.url.pathname === '/' ? 'page' : undefined} style="font-weight:{page.url.pathname === '/' ? 800 : 400}">エンコード</a>
    <a href="/presets" aria-current={page.url.pathname.startsWith('/presets') ? 'page' : undefined} style="font-weight:{page.url.pathname.startsWith('/presets') ? 800 : 400}">プリセット一覧</a>
    {#if auth.admin}<a href="/admin" aria-current={page.url.pathname === '/admin' ? 'page' : undefined} style="font-weight:{page.url.pathname === '/admin' ? 800 : 400}">管理者ページ</a>{/if}
    <button class="secondary" onclick={toggleTheme} aria-label="ダークモード切替"><span class="material-symbols-rounded">dark_mode</span></button>
    {#if auth.configured && auth.authenticated}
      <span class="hint" title="OpenRouter認証済み"><span class="material-symbols-rounded">verified</span> {auth.user?.name ?? 'OpenRouter認証済み'}</span>
      <button class="secondary" onclick={() => void logout()} aria-label="ログアウト">ログアウト</button>
    {:else if auth.configured}
      <a href={`/api/auth/openrouter/login?redirect=${encodeURIComponent(page.url.pathname + page.url.search)}`}>OpenRouterでログイン</a>
    {:else}
      <span class="hint" title="OpenRouter認証は未設定">ゲスト投稿（OpenRouter認証は未設定）</span>
    {/if}
  </nav>
</header>
{#if offline}<p role="status" style="margin:0;padding:.4rem 1rem;background:var(--panel)"><span class="material-symbols-rounded">cloud_off</span> オフラインです。ローカルAIとブラウザ内エンコードだけ使えます。サーバー機能は使えません（溜めて送信はしません）。</p>{/if}
{#if notice}<p role="status" style="margin:0;padding:.4rem 1rem;background:var(--panel)">{notice}</p>{/if}
<main style="max-width:980px;margin:0 auto;padding:1rem">{@render children()}</main>
<footer style="border-top:1px solid var(--line);padding:1rem;font-size:.85rem;color:var(--muted);display:flex;gap:1rem;flex-wrap:wrap">
  <span>Browser Video Transcoding Hub v0.1.0</span>
  <a href="https://github.com/Shimamura-Kouki/4th_IT-Project_2026/issues" target="_blank" rel="noreferrer">問い合わせ（GitHub Issue）</a>
  <span>MIT License</span>
  <span>※問い合わせ先は公開の場です。個人情報やAPIキーは書かないでください。</span>
</footer>
