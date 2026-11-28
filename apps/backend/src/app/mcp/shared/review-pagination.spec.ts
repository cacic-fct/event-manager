import { BadRequestException } from '@nestjs/common';
import { reviewWindow } from './review-pagination';

describe('reviewWindow', () => {
  it('keeps existing page order and supports oldest-first batch pages', () => {
    expect(reviewWindow(2)).toEqual({ where: {}, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 40 });
    expect(reviewWindow(1, 'oldest')).toEqual({ where: {}, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: 20 });
  });

  it('resumes strictly after the last timestamp and ID', () => {
    const timestamp = new Date().toISOString();
    const id = '00000000-0000-4000-8000-000000000001';
    expect(reviewWindow(0, timestamp + '/' + id)).toEqual({
      where: { OR: [{ createdAt: { gt: new Date(timestamp) } }, { createdAt: new Date(timestamp), id: { gt: id } }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: 0,
    });
    expect(() => reviewWindow(0, 'invalid')).toThrow(BadRequestException);
  });
});
