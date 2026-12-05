import 'reflect-metadata';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import {
  AccountConfigurationDetailsDto,
  LinkedinConfigurationDto,
  type LinkedinControlsDto,
} from './post-configurations.dto';

describe('LinkedIn configuration validation', () => {
  it.each([true, false, undefined])(
    'preserves reshare control %s on platform and account configurations',
    async (value) => {
      for (const dto of [
        LinkedinConfigurationDto,
        AccountConfigurationDetailsDto,
      ] as ClassConstructor<LinkedinControlsDto>[]) {
        const input = plainToInstance(dto, {
          is_reshare_disabled_by_author: value,
          visibility: 'CONNECTIONS',
        });
        expect(await validate(input)).toEqual([]);
        expect(input.is_reshare_disabled_by_author).toBe(value);
      }
    },
  );
  it('validates nested poll and article data', async () => {
    const valid = plainToInstance(LinkedinConfigurationDto, {
      poll: { question: 'Which?', options: ['A', 'B'], duration: 'ONE_DAY' },
    });
    expect(await validate(valid)).toEqual([]);
    for (const poll of [
      { question: '', options: ['A', 'B'], duration: 'ONE_DAY' },
      { question: 'Which?', options: ['A'], duration: 'ONE_DAY' },
      { question: 'Which?', options: ['A', 'B'], duration: 0 },
      {
        question: 'Which?',
        options: ['A', 'x'.repeat(31)],
        duration: 'ONE_DAY',
      },
    ])
      expect(
        await validate(plainToInstance(LinkedinConfigurationDto, { poll })),
      ).not.toEqual([]);
    expect(
      await validate(
        plainToInstance(LinkedinConfigurationDto, {
          article: { url: 'javascript:alert(1)' },
        }),
      ),
    ).not.toEqual([]);
    expect(
      await validate(
        plainToInstance(AccountConfigurationDetailsDto, {
          article: {
            url: 'https://example.com',
            thumbnail_url: 'ftp://example.com',
          },
        }),
      ),
    ).not.toEqual([]);
  });
  it.each([0, 'false'])(
    'rejects non-boolean reshare control %s',
    async (value) => {
      expect(
        await validate(
          plainToInstance(LinkedinConfigurationDto, {
            is_reshare_disabled_by_author: value,
          }),
        ),
      ).not.toEqual([]);
    },
  );
  it.each(['CONTAINER', 'LOGGED_IN', 0])(
    'rejects unsupported visibility %s',
    async (value) => {
      expect(
        await validate(
          plainToInstance(LinkedinConfigurationDto, { visibility: value }),
        ),
      ).not.toEqual([]);
    },
  );
});
