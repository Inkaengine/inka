import { describe, expect, it } from 'vitest';
import { asShown } from './columns';

const columns = {
  status: { type: 'string', titles: { publish: { title: 'Published' } } },
  tags: { type: 'array', titles: { a: { title: 'Apples' } } },
  modified: { type: 'date' },
  review_state: {
    type: 'string',
    titles: { private: { title: 'Private [private]' } },
  },
};

describe('a row of Contents', () => {
  it('says a value as its index does', () => {
    const row = asShown(
      { '@id': '/a', status: 'publish', tags: ['a', 'b'], modified: '2026' },
      columns,
    );
    expect(row).toEqual({
      '@id': '/a',
      status: 'Published',
      tags: ['Apples', 'b'],
      modified: '2026',
    });
  });

  it("leaves Plone's state, which Volto's row draws itself", () => {
    const row = asShown({ review_state: 'private' }, columns);
    expect(row.review_state).toBe('private');
  });
});
