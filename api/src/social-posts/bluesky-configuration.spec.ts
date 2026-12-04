import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { validateBlueskyConfiguration } from './bluesky-configuration';
import {
  BlueskyConfigurationDto,
  AccountConfigurationDetailsDto,
} from './dto/post-configurations.dto';

describe('Bluesky public configuration', () => {
  it.each([
    {},
    { allow_quotes: false },
    { allow_quotes: true },
    { langs: ['x-private', 'i-klingon', 'zh-Hant'] },
    { langs: [], tags: [], self_labels: [], video_captions: [] },
    { external: { uri: 'https://example.com', title: '', description: '' } },
    { reply_controls: { allow: [] } },
  ])('accepts defaults and explicit empty values: %j', (config) => {
    expect(validateBlueskyConfiguration(config)).toEqual([]);
  });

  it.each([
    { langs: ['en', 'fr', 'de', 'es'] },
    { langs: ['not a language'] },
    { tags: Array(9).fill('tag') },
    { tags: ['x'.repeat(65)] },
    { self_labels: ['experimental'] },
    { quote: { uri: 'https://bsky.app/post/123', cid: 'bad' } },
    { reply: { parent: {} } },
    { external: { uri: 'ftp://example.com', title: '', description: '' } },
    { video_captions: [{ lang: 'en', url: 'file:///caption.vtt' }] },
    { reply_controls: { allow: [{ type: 'list' }] } },
    { reply_controls: { allow: Array(6).fill({ type: 'mention' }) } },
    { allow_quotes: null },
    { allow_quotes: 0 },
    { langs: null },
  ])('rejects invalid configuration: %j', (config) => {
    expect(validateBlueskyConfiguration(config).length).toBeGreaterThan(0);
  });

  it.each([BlueskyConfigurationDto, AccountConfigurationDetailsDto])(
    'documents all stable options on %s',
    (dto) => {
      const properties = Reflect.getMetadata(
        'swagger/apiModelPropertiesArray',
        dto.prototype,
      ) as string[];
      for (const name of [
        'langs',
        'self_labels',
        'tags',
        'reply',
        'quote',
        'external',
        'video_captions',
        'reply_controls',
        'allow_quotes',
      ]) {
        expect(properties).toContain(`:${name}`);
      }
    },
  );
});
