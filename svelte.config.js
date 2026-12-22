import adapterVercel from '@sveltejs/adapter-vercel';
import adapterNode from '@sveltejs/adapter-node';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		// nodeアダプタはE2E/ローカル用。ffmpeg.wasm（約32MB）の事前圧縮でビルドが極端に遅くなるため切る。本番はadapter-vercel。
		adapter: process.env.ADAPTER === 'node' ? adapterNode({ precompress: false }) : adapterVercel({ runtime: 'nodejs22.x' })
	}
};

export default config;
