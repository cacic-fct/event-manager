import { z } from 'zod';
import { mcpIdSchema, parseMcpInput } from './schemas';

const cursorSchema = z.tuple([z.iso.datetime(), mcpIdSchema]);

/** The unified inbox reads each authorized source from its last displayed row. */
export function reviewWindow(page: number, from?: string) {
  const direction: 'asc' | 'desc' = from === undefined ? 'desc' : 'asc';
  const orderBy = [{ createdAt: direction }, { id: direction }];
  if (from === undefined || from === 'oldest') return { where: {}, orderBy, skip: page * 20 };
  const [timestamp, id] = parseMcpInput(cursorSchema, typeof from === 'string' ? from.split('/') : from);
  const createdAt = new Date(timestamp);
  return { where: { OR: [{ createdAt: { gt: createdAt } }, { createdAt, id: { gt: id } }] }, orderBy, skip: 0 };
}
