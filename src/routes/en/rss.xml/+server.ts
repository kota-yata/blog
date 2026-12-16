import { rss } from '$lib/posts/rss';

export const prerender = true;
export const trailingSlash = 'never';
export const GET = (): Response => rss('en');
