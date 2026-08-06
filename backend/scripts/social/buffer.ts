/**
 * Minimal Buffer GraphQL client.
 *
 * The Buffer MCP server is fine for interactive work, but a cron job has no MCP
 * host, so scheduled runs talk to https://api.buffer.com directly. Generate a
 * key at https://publish.buffer.com/settings/api and set BUFFER_API_KEY.
 */
const ENDPOINT = 'https://api.buffer.com';

export interface BufferChannel {
  id: string;
  name: string;
  service: string;
  isDisconnected: boolean;
}

export interface CreatedPost {
  id: string;
  status: string;
  dueAt: string | null;
}

/** Discriminated union returned by createPost — success or one of six errors. */
type PostActionPayload =
  | { __typename: 'PostActionSuccess'; post: CreatedPost }
  | {
      __typename:
        | 'NotFoundError'
        | 'UnauthorizedError'
        | 'UnexpectedError'
        | 'RestProxyError'
        | 'LimitReachedError'
        | 'InvalidInputError';
      message: string;
    };

/** One image slide of a carousel. */
export interface ImageAsset {
  url: string;
  altText: string;
}

export type PostMode = 'addToQueue' | 'shareNext' | 'customScheduled' | 'shareNow';

export interface CreatePostOptions {
  channelId: string;
  text: string;
  images: ImageAsset[];
  /** Drafts never publish on their own — the default, deliberately. */
  saveToDraft?: boolean;
  mode?: PostMode;
  /** ISO 8601 with offset; required when mode is customScheduled. */
  dueAt?: string;
  /** 'notification' pings you to publish; 'automatic' publishes unattended. */
  schedulingType?: 'notification' | 'automatic';
  /** Instagram hides hashtags better in the first comment than in the caption. */
  firstComment?: string;
}

export class BufferClient {
  constructor(private readonly apiKey: string) {
    if (!apiKey) {
      throw new Error(
        'BUFFER_API_KEY is not set. Generate one at https://publish.buffer.com/settings/api ' +
          'and add it to backend/.env',
      );
    }
  }

  private async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!res.ok) {
      throw new Error(`Buffer API HTTP ${res.status}: ${await res.text()}`);
    }

    const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (body.errors?.length) {
      throw new Error(`Buffer API error: ${body.errors.map((e) => e.message).join('; ')}`);
    }
    if (!body.data) throw new Error('Buffer API returned no data');
    return body.data;
  }

  async getOrganizationId(): Promise<string> {
    const data = await this.gql<{ account: { organizations: { id: string; name: string }[] } }>(
      `query { account { organizations { id name } } }`,
      {},
    );
    const orgs = data.account.organizations;
    if (!orgs.length) throw new Error('Buffer account has no organizations');
    return orgs[0].id;
  }

  async listChannels(organizationId: string): Promise<BufferChannel[]> {
    const data = await this.gql<{ channels: BufferChannel[] }>(
      `query($input: ChannelsInput!) {
         channels(input: $input) { id name service isDisconnected }
       }`,
      { input: { organizationId } },
    );
    return data.channels;
  }

  /** Resolves the connected channel for a service, e.g. 'instagram'. */
  async findChannel(organizationId: string, service: string): Promise<BufferChannel> {
    const channels = await this.listChannels(organizationId);
    const match = channels.find((c) => c.service === service && !c.isDisconnected);
    if (!match) {
      const available = channels.map((c) => `${c.service} (${c.name})`).join(', ') || 'none';
      throw new Error(`No connected '${service}' channel in Buffer. Connected: ${available}`);
    }
    return match;
  }

  async createPost(options: CreatePostOptions): Promise<CreatedPost> {
    const {
      channelId,
      text,
      images,
      saveToDraft = true,
      mode = 'addToQueue',
      dueAt,
      schedulingType = 'notification',
      firstComment,
    } = options;

    if (!images.length) throw new Error('Instagram posts require at least one image');

    // createPost returns a union: one success member plus six error members,
    // all of which carry `message`. Errors come back as HTTP 200 with a typed
    // payload rather than in the top-level `errors` array, so they have to be
    // unwrapped here or every failure would look like a success.
    const data = await this.gql<{ createPost: PostActionPayload }>(
      `mutation($input: CreatePostInput!) {
         createPost(input: $input) {
           __typename
           ... on PostActionSuccess { post { id status dueAt } }
           ... on NotFoundError { message }
           ... on UnauthorizedError { message }
           ... on UnexpectedError { message }
           ... on RestProxyError { message }
           ... on LimitReachedError { message }
           ... on InvalidInputError { message }
         }
       }`,
      {
        input: {
          channelId,
          text,
          assets: images.map((img) => ({
            image: { url: img.url, metadata: { altText: img.altText } },
          })),
          metadata: {
            instagram: {
              type: 'post',
              shouldShareToFeed: true,
              ...(firstComment ? { firstComment } : {}),
            },
          },
          mode,
          ...(dueAt ? { dueAt } : {}),
          schedulingType,
          saveToDraft,
          needsApproval: false,
        },
      },
    );

    const result = data.createPost;
    if (result.__typename !== 'PostActionSuccess') {
      throw new Error(`${result.__typename}: ${result.message}`);
    }
    return result.post;
  }
}
