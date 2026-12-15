import adapterVercel from '@sveltejs/adapter-vercel';
import adapterNode from '@sveltejs/adapter-node';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		adapter: process.env.ADAPTER === 'node' ? adapterNode() : adapterVercel({ runtime: 'nodejs22.x' })
	}
};

export default config;
