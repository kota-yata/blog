import { existsSync } from 'fs';
import { getPosts } from './getPosts';
import { getHomeUrl, getPostUrl } from '$lib/i18n';
import type { Lang } from '$lib/types';

const xml = (lang: Lang, posts: postMeta[]) => `<?xml version="1.0" encoding="UTF-8" ?>
<rss xmlns:dc="https://purl.org/dc/elements/1.1/" xmlns:content="https://purl.org/rss/1.0/modules/content/" xmlns:atom="https://www.w3.org/2005/Atom" version="2.0">
<channel>
  <title>Kota Yatagai${lang === 'en' ? ' (English)' : ''}</title>
  <language>${lang}</language>
  <link>https://blog.kota-yata.com${getHomeUrl(lang)}</link>
  <description><![CDATA[Technical posts by Kota Yatagai]]></description>
  ${posts.map(
    post => {
      // Date format adaptation for sugokunaritai-gakusei-group/sgg-feed
      const dateSplitted: number[] = post.meta.date.split('-').map((s) => parseInt(s));
      const date = new Date(dateSplitted[0], dateSplitted[1] - 1, dateSplitted[2], 0, 0, 0, 0);
      const image = [post.meta.ogp, post.path].find(name => name && existsSync(`static/ogp/${name}.png`));
      return `
        <item>
          <title><![CDATA[${post.meta.title}]]></title>
          <description><![CDATA[${post.meta.description}]]></description>
          <category>${post.meta.category}</category>
          <author>kota-yata</author>
          <link>https://blog.kota-yata.com${getPostUrl(lang, post.path)}</link>
          <guid isPermaLink="true">https://blog.kota-yata.com${getPostUrl(lang, post.path)}</guid>
          <pubDate><![CDATA[${date.toUTCString()}]]></pubDate>
          ${image ? `<enclosure url="https://blog.kota-yata.com/ogp/${image}.png" length="0" type="image/png"/>` : ''}
          <dc:creator>Kota Yatagai</dc:creator>
        </item>
      `;
    }
  ).join('')}
</channel>
</rss>`;

export const rss = (lang: Lang): Response => {
  const headers = {
    'Cache-Control': 'max-age=0, s-maxage=600',
    'Content-Type': 'application/xml',
  };
  const body = xml(lang, getPosts(lang));
  return new Response(body, { headers });
};
