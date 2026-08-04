import { NewsFetcherService } from './news-fetcher.service';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const rssDoc = (items: string) =>
  `<?xml version="1.0"?><rss><channel><title>Feed</title>${items}</channel></rss>`;

const plainItem = (title: string, url: string, pubDate: string) =>
  `<item><title>${title}</title><link>${url}</link><pubDate>${pubDate}</pubDate></item>`;

const cdataItem = (title: string, url: string, pubDate: string) =>
  `<item><title><![CDATA[${title}]]></title><link><![CDATA[${url}]]></link><pubDate>${pubDate}</pubDate></item>`;

describe('NewsFetcherService', () => {
  let service: NewsFetcherService;

  beforeEach(() => {
    service = new NewsFetcherService();
    jest.clearAllMocks();
    delete process.env.NEWS_RSS_FEEDS;
  });

  it('merges headlines from all sources', async () => {
    mockedAxios.get.mockImplementation((url: string) =>
      Promise.resolve({
        data: rssDoc(
          plainItem(
            `Story from ${new URL(url).hostname}`,
            `${url}/story-1`,
            'Tue, 04 Aug 2026 10:00:00 GMT',
          ),
        ),
      }),
    );

    const headlines = await service.fetchHeadlines();

    expect(mockedAxios.get).toHaveBeenCalledTimes(4);
    expect(headlines).toHaveLength(4);
  });

  it('parses CDATA-wrapped titles and links (ESPN format)', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: rssDoc(
        cdataItem(
          'Record transfer completed',
          'https://espn.com/story/1',
          'Tue, 4 Aug 2026 08:41:01 EST',
        ),
      ),
    });
    mockedAxios.get.mockResolvedValue({ data: rssDoc('') });

    const headlines = await service.fetchHeadlines();

    expect(headlines).toHaveLength(1);
    expect(headlines[0].headline).toBe('Record transfer completed');
    expect(headlines[0].url).toBe('https://espn.com/story/1');
  });

  it('parses non-standard timezone abbreviations like BST', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: rssDoc(
        cdataItem(
          'Sky story',
          'https://skysports.com/1',
          'Tue, 04 Aug 2026 16:30:00 BST',
        ),
      ),
    });
    mockedAxios.get.mockResolvedValue({ data: rssDoc('') });

    const headlines = await service.fetchHeadlines();

    expect(headlines).toHaveLength(1);
    expect(headlines[0].date.toISOString()).toBe('2026-08-04T15:30:00.000Z');
  });

  it('dedupes identical URLs and near-identical titles across sources', async () => {
    const item = plainItem(
      'Haaland breaks record!',
      'https://a.com/1',
      'Tue, 04 Aug 2026 10:00:00 GMT',
    );
    const sameTitleOtherUrl = plainItem(
      'Haaland breaks record',
      'https://b.com/1',
      'Tue, 04 Aug 2026 11:00:00 GMT',
    );
    mockedAxios.get
      .mockResolvedValueOnce({ data: rssDoc(item) })
      .mockResolvedValueOnce({ data: rssDoc(item + sameTitleOtherUrl) })
      .mockResolvedValue({ data: rssDoc('') });

    const headlines = await service.fetchHeadlines();

    expect(headlines).toHaveLength(1);
  });

  it('returns remaining sources when one source fails', async () => {
    mockedAxios.get
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({
        data: rssDoc(
          plainItem('Story', 'https://ok.com/1', 'Tue, 04 Aug 2026 10:00:00 GMT'),
        ),
      });

    const headlines = await service.fetchHeadlines();

    expect(headlines.length).toBeGreaterThan(0);
  });

  it('returns empty array only when all sources fail', async () => {
    mockedAxios.get.mockRejectedValue(new Error('down'));

    const headlines = await service.fetchHeadlines();

    expect(headlines).toEqual([]);
  });

  it('filters out non-football sports headlines', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: rssDoc(
        plainItem('England cricket win', 'https://a.com/c', 'Tue, 04 Aug 2026 10:00:00 GMT') +
          plainItem('Arsenal win derby', 'https://a.com/f', 'Tue, 04 Aug 2026 10:00:00 GMT'),
      ),
    });
    mockedAxios.get.mockResolvedValue({ data: rssDoc('') });

    const headlines = await service.fetchHeadlines();

    expect(headlines).toHaveLength(1);
    expect(headlines[0].headline).toBe('Arsenal win derby');
  });

  it('caps per-source items and sorts newest first', async () => {
    const manyItems = Array.from({ length: 20 }, (_, i) =>
      plainItem(
        `Story number ${i}`,
        `https://a.com/${i}`,
        `Tue, 04 Aug 2026 ${String(i).padStart(2, '0')}:00:00 GMT`,
      ),
    ).join('');
    mockedAxios.get.mockResolvedValueOnce({ data: rssDoc(manyItems) });
    mockedAxios.get.mockResolvedValue({ data: rssDoc('') });

    const headlines = await service.fetchHeadlines();

    expect(headlines).toHaveLength(12);
    expect(headlines[0].date.getTime()).toBeGreaterThan(
      headlines[headlines.length - 1].date.getTime(),
    );
  });

  it('uses NEWS_RSS_FEEDS env override when set', async () => {
    process.env.NEWS_RSS_FEEDS =
      'https://custom.com/feed.xml, https://other.com/rss';
    mockedAxios.get.mockResolvedValue({ data: rssDoc('') });

    await service.fetchHeadlines();

    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://custom.com/feed.xml',
      expect.anything(),
    );
  });
});
