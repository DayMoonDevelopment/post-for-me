import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  AccountConfigurationDetailsDto,
  TiktokBusinessConfigurationDto,
} from './post-configurations.dto';

for (const dto of [
  TiktokBusinessConfigurationDto,
  AccountConfigurationDetailsDto,
]) {
  describe(`${dto.name} TikTok Business publishing options`, () => {
    it.each([0, 1])('preserves cover %i and explicit false', async (index) => {
      const input = {
        photo_cover_index: index,
        location_id: '99999999999999999999',
        location_name: 'London',
        is_ai_generated: false,
        is_draft: false,
        auto_add_music: false,
      };
      const config: unknown = await new ValidationPipe({
        transform: true,
      }).transform(input, { type: 'body', metatype: dto });
      expect(config).toMatchObject(input);
    });

    it('documents cover and location options on both configuration surfaces', () => {
      for (const field of [
        'photo_cover_index',
        'location_id',
        'location_name',
      ]) {
        const metadata = Reflect.getMetadata(
          'swagger/apiModelProperties',
          dto.prototype,
          field,
        ) as { required: boolean; description: string };
        expect(metadata.required).toBe(false);
        expect(metadata.description).toContain('TikTok');
      }
    });
  });
}
