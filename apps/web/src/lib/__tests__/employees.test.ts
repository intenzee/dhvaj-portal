import { fetchAllActiveEmployees } from '../employees';

describe('every active employee', () => {
  it('pages until the total is reached', async () => {
    const page = jest.fn(async (path: string) => {
      const offset = Number(new URL(path, 'http://x').searchParams.get('offset'));
      const n = offset === 0 ? 100 : offset === 100 ? 100 : 5;
      return {
        items: Array.from({ length: n }, (_, i) => ({ id: `e${offset + i}` })) as never[],
        total: 205,
        limit: 100,
        offset,
      };
    });
    const all = await fetchAllActiveEmployees(page);
    expect(all).toHaveLength(205);
    expect(page.mock.calls.map((c) => c[0])).toEqual([
      '/employees?status=active&limit=100&offset=0',
      '/employees?status=active&limit=100&offset=100',
      '/employees?status=active&limit=100&offset=200',
    ]);
  });

  it('stops after one short page', async () => {
    const page = jest.fn(async () => ({
      items: [{ id: 'a' }] as never[],
      total: 1,
      limit: 100,
      offset: 0,
    }));
    expect(await fetchAllActiveEmployees(page)).toHaveLength(1);
    expect(page).toHaveBeenCalledTimes(1);
  });
});
