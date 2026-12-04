import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  AccountConfigurationDetailsDto,
  TiktokConfigurationDto,
} from './post-configurations.dto';

for (const dto of [TiktokConfigurationDto, AccountConfigurationDetailsDto]) {
  describe(`${dto.name} TikTok photo cover`, () => {
    const transform = async (input: object) =>
      (await new ValidationPipe({ transform: true }).transform(input, {
        type: 'body',
        metatype: dto,
      })) as InstanceType<typeof dto>;

    it.each([0, 1, 31, undefined])(
      'preserves cover index %s',
      async (value) => {
        const input = value === undefined ? {} : { photo_cover_index: value };
        expect((await transform(input)).photo_cover_index).toBe(value);
      },
    );

    it.each([-1, 0.5, '1', true, null])(
      'rejects cover index %s',
      async (value) => {
        await expect(transform({ photo_cover_index: value })).rejects.toThrow();
      },
    );

    it.each([true, false, undefined])(
      'preserves AI disclosure %s',
      async (value) => {
        const input = value === undefined ? {} : { is_ai_generated: value };
        expect((await transform(input)).is_ai_generated).toBe(value);
      },
    );
  });
}
