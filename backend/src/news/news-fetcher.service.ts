import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import type { NewsHeadline } from '../common/interfaces/news.interface';

interface NewsFeedSource {
  name: string;
  url: string;
}

/**
 * Free, key-less football RSS feeds. Override with NEWS_RSS_FEEDS
 * (comma-separated URLs) without a redeploy of this list.
 */
const DEFAULT_SOURCES: NewsFeedSource[] = [
  { name: 'bbc', url: 'https://feeds.bbci.co.uk/sport/football/rss.xml' },
  { name: 'skysports', url: 'https://www.skysports.com/rss/12040' },
  { name: 'guardian', url: 'https://www.theguardian.com/football/rss' },
  { name: 'espn', url: 'https://www.espn.com/espn/rss/soccer/news' },
];

const PER_SOURCE_MAX = 12;
const MAX_HEADLINES = 40;

// Timezone abbreviations JS Date can't parse (RSS pubDate is not always RFC-compliant).
const TZ_OFFSETS: Record<string, string> = {
  BST: '+0100',
  GMT: '+0000',
  CET: '+0100',
  CEST: '+0200',
  EST: '-0500',
  EDT: '-0400',
};

@Injectable()
export class NewsFetcherService {
  private readonly logger = new Logger(NewsFetcherService.name);

  /**
   * Fetches football headlines from all configured RSS sources in parallel.
   * A single failing source degrades volume, not availability — returns []
   * only when every source fails.
   */
  async fetchHeadlines(): Promise<NewsHeadline[]> {
    const sources = this.getSources();
    const results = await Promise.allSettled(
      sources.map((s) => this.fetchSource(s)),
    );

    const merged: NewsHeadline[] = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        merged.push(...r.value);
      } else {
        this.logger.warn(
          `[fetchHeadlines] Source ${sources[i].name} failed: ${(r.reason as Error)?.message}`,
        );
      }
    });

    const deduped = this.dedupe(merged);
    deduped.sort((a, b) => b.date.getTime() - a.date.getTime());
    const headlines = deduped.slice(0, MAX_HEADLINES);
    this.logger.debug(
      `[fetchHeadlines] ${headlines.length} headlines from ${sources.length} sources (${merged.length} pre-dedupe)`,
    );
    return headlines;
  }

  private getSources(): NewsFeedSource[] {
    const env = process.env.NEWS_RSS_FEEDS?.trim();
    if (!env) return DEFAULT_SOURCES;
    return env
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean)
      .map((url) => {
        let name = url;
        try {
          name = new URL(url).hostname;
        } catch {
          /* keep raw url as name */
        }
        return { name, url };
      });
  }

  private async fetchSource(source: NewsFeedSource): Promise<NewsHeadline[]> {
    const { data } = await axios.get<string>(source.url, {
      timeout: 10000,
      headers: { 'User-Agent': 'Stepover/1.0' },
    });

    const items = this.parseRssItems(data).slice(0, PER_SOURCE_MAX);
    this.logger.debug(`[fetchSource] ${source.name}: ${items.length} headlines`);
    return items;
  }

  private parseRssItems(xml: string): NewsHeadline[] {
    const items: NewsHeadline[] = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    const titleRegex = /<title>([\s\S]*?)<\/title>/i;
    const linkRegex = /<link>([\s\S]*?)<\/link>/i;
    const pubDateRegex = /<pubDate>(.*?)<\/pubDate>/i;

    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(xml)) !== null) {
      const block = match[1];
      const titleMatch = block.match(titleRegex);
      const linkMatch = block.match(linkRegex);
      const pubMatch = block.match(pubDateRegex);

      const headline = titleMatch ? this.stripCdata(titleMatch[1]) : '';
      const url = linkMatch ? this.stripCdata(linkMatch[1]) : '';
      const date = pubMatch ? this.parsePubDate(pubMatch[1]) : new Date();

      if (headline && this.isFootballRelevant(headline)) {
        items.push({ headline, url, date });
      }
    }

    return items;
  }

  private stripCdata(value: string): string {
    const cdata = value.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
    return (cdata ? cdata[1] : value).trim();
  }

  private parsePubDate(raw: string): Date {
    const normalized = raw
      .trim()
      .replace(/\b([A-Z]{3,4})$/, (tz) => TZ_OFFSETS[tz] ?? tz);
    const date = new Date(normalized);
    return isNaN(date.getTime()) ? new Date() : date;
  }

  private dedupe(headlines: NewsHeadline[]): NewsHeadline[] {
    const seenUrls = new Set<string>();
    const seenTitles = new Set<string>();
    return headlines.filter((h) => {
      const titleKey = h.headline
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (seenUrls.has(h.url) || seenTitles.has(titleKey)) return false;
      if (h.url) seenUrls.add(h.url);
      seenTitles.add(titleKey);
      return true;
    });
  }

  private isFootballRelevant(headline: string): boolean {
    const lower = headline.toLowerCase();
    const skip = ['cricket', 'rugby', 'tennis', 'golf', 'formula', 'cycling'];
    return !skip.some((s) => lower.includes(s));
  }
}
