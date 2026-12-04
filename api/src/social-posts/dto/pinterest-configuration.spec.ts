import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import {
  AccountConfigurationDetailsDto,
  PinterestConfigurationDto,
  PlatformConfigurationsDto,
} from './post-configurations.dto';

describe.each([PinterestConfigurationDto, AccountConfigurationDetailsDto])(
  '%s Pinterest configuration',
  (Dto) => {
    it.each([
      {},
      {
        board_section_id: '123',
        parent_pin_id: '456',
        dominant_color: '#6E7874',
      },
      { ai_disclosures: { values: [] } },
      { ai_disclosures: { values: ['AI_MODIFIED', 'SYNTHETIC_PERFORMER'] } },
      { media_source: { source_type: 'multiple_image_urls', index: 0 } },
      { media_source: { source_type: 'multiple_image_urls' } },
    ])('accepts %j', async (input) => {
      expect(await validate(plainToInstance(Dto, input))).toEqual([]);
    });

    it.each([
      { board_section_id: 123 },
      { board_section_id: 'abc' },
      { parent_pin_id: null },
      { dominant_color: 'blue' },
      { ai_disclosures: false },
      { ai_disclosures: { values: ['UNKNOWN'] } },
      { ai_disclosures: {} },
      { media_source: { source_type: 'pin_url' } },
      { media_source: { source_type: 'multiple_image_urls', index: false } },
      { media_source: { source_type: 'multiple_image_urls', index: -1 } },
      { media_source: { source_type: 'multiple_image_urls', index: 0.5 } },
    ])('rejects %j', async (input) => {
      expect(
        (await validate(plainToInstance(Dto, input))).length,
      ).toBeGreaterThan(0);
    });
  },
);

it('validates nested Pinterest platform options', async () => {
  const dto = plainToInstance(PlatformConfigurationsDto, {
    pinterest: { ai_disclosures: { values: ['UNKNOWN'] } },
  });
  expect((await validate(dto)).length).toBeGreaterThan(0);
});
