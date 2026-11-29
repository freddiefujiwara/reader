import { describe, expect, it } from 'vitest';
import {
  PRIVATE_FEED_CATEGORY,
  isPrivateFeedId,
  privateFeedId,
  privateFeedRecord,
  privateItemLink,
  privateItemToEntry,
  privateItemsToEntries,
  privateSourceId,
} from '../src/lib/privateFeed.js';

describe('privateFeedId / isPrivateFeedId / privateSourceId', () => {
  it('prefixes source ids and round-trips', () => {
    expect(privateFeedId('gmail')).toBe('private:gmail');
    expect(isPrivateFeedId('private:gmail')).toBe(true);
    expect(isPrivateFeedId('gmail')).toBe(false);
    expect(isPrivateFeedId('')).toBe(false);
    expect(isPrivateFeedId(null)).toBe(false);
    expect(privateSourceId('private:gmail')).toBe('gmail');
    expect(privateSourceId('gmail')).toBe('');
  });

  it('rejects empty or non-string source ids', () => {
    expect(privateFeedId('')).toBe('');
    expect(privateFeedId(null)).toBe('');
    expect(privateFeedId(42)).toBe('');
  });
});

describe('privateFeedRecord', () => {
  it('builds a normal-shaped feed record in the 個人 category', () => {
    const record = privateFeedRecord({ id: 'gmail', title: 'Gmail' });
    expect(record).toMatchObject({
      id: 'private:gmail',
      title: 'Gmail',
      url: '',
      category: PRIVATE_FEED_CATEGORY,
      sortDirection: 'desc',
      syncDeletes: true,
      pastGuard: 'skip',
      pruneExempt: 'off',
    });
    expect(PRIVATE_FEED_CATEGORY).toBe('個人');
  });

  it('falls back to the source id for a missing title', () => {
    expect(privateFeedRecord({ id: 'gmail' }).title).toBe('gmail');
  });

  it('returns null without a usable source id', () => {
    expect(privateFeedRecord(null)).toBe(null);
    expect(privateFeedRecord({})).toBe(null);
    expect(privateFeedRecord({ id: '' })).toBe(null);
  });
});

describe('privateItemToEntry', () => {
  const item = {
    id: 'hash-id',
    guid: '18c123abc',
    title: '件名',
    author: '差出人',
    date: '2026-11-29T01:02:03.000Z',
    summary: '本文の抜粋',
  };

  it('converts an item into an ingest entry keyed by guid', () => {
    expect(privateItemToEntry(item)).toEqual({
      guid: '18c123abc',
      link: 'https://mail.google.com/mail/u/0/#inbox/18c123abc',
      title: '件名',
      publishedAt: '2026-11-29T01:02:03.000Z',
      summary: '本文の抜粋',
      content: '',
      author: '差出人',
    });
  });

  it('falls back to the item id and the inbox link when guid is absent', () => {
    const entry = privateItemToEntry({ id: 'hash-id', title: '件名' });
    expect(entry.guid).toBe('hash-id');
    expect(entry.link).toBe('https://mail.google.com/mail/u/0/#inbox');
    expect(privateItemLink({})).toBe('https://mail.google.com/mail/u/0/#inbox');
  });

  it('drops items without any stable key', () => {
    expect(privateItemToEntry(null)).toBe(null);
    expect(privateItemToEntry({ title: '件名' })).toBe(null);
    expect(privateItemsToEntries([item, null, { title: 'x' }])).toHaveLength(1);
    expect(privateItemsToEntries(null)).toEqual([]);
  });
});
