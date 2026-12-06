import { describe, expect, test } from 'vitest';
import { stateOf } from '../src/location.ts';

describe('stateOf', () => {
  test('postcode ranges', () => {
    expect(['2000', '2600', '2620', '3000', '4000', '5000', '6000', '7000', '0800', '0200', '2913'].map(stateOf))
      .toEqual(['NSW', 'ACT', 'NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'ACT']);
    expect(['0100', '123', 'abcd'].map(stateOf)).toEqual([null, null, null]);
  });
});
