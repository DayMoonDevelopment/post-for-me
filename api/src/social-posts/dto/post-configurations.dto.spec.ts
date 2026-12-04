import 'reflect-metadata';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import {
  AccountConfigurationDetailsDto,
  YoutubeConfigurationDto,
} from './post-configurations.dto';

describe.each([YoutubeConfigurationDto, AccountConfigurationDetailsDto])(
  '%s subscriber notification validation',
  (ConfigurationDto) => {
    it.each([true, false, null, undefined])('accepts %s', async (value) => {
      const dto = Object.assign(new ConfigurationDto(), {
        notify_subscribers: value,
      });
      expect(await validate(dto)).toEqual([]);
    });

    it.each(['false', 'true', 0, 1, {}, []])('rejects %s', async (value) => {
      const dto = Object.assign(new ConfigurationDto(), {
        notify_subscribers: value,
      });
      const errors = await validate(dto);
      const notificationError = errors.find(
        (error) => error.property === 'notify_subscribers',
      );
      expect(notificationError?.constraints?.isBoolean).toBe(
        'notify_subscribers must be a boolean value',
      );
    });
  },
);
