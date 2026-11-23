import { useQuery } from '@tanstack/react-query';
import { MAX_PAGE_LIMIT, type Paginated } from '@hsdg/contracts';
import { apiFetch } from './api';
import type { EmployeeRow } from './types';

/** A guard against a runaway loop if the API ever misreports its total. */
const MAX_PAGES = 50;

/**
 * Every active employee the caller can see, paging GET /employees past its
 * per-request cap (a picker must not stop at the first 100). `fetchPage` is
 * injectable for tests.
 */
export async function fetchAllActiveEmployees(
  fetchPage: (path: string) => Promise<Paginated<EmployeeRow>> = (p) =>
    apiFetch<Paginated<EmployeeRow>>(p),
): Promise<EmployeeRow[]> {
  const all: EmployeeRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchPage(
      `/employees?status=active&limit=${MAX_PAGE_LIMIT}&offset=${page * MAX_PAGE_LIMIT}`,
    );
    all.push(...res.items);
    if (res.items.length < MAX_PAGE_LIMIT || all.length >= res.total) break;
  }
  return all;
}

/** Active staff for the team pickers, sorted by name. */
export function useActiveEmployees(enabled = true) {
  return useQuery({
    queryKey: ['employees', 'active', 'all'],
    queryFn: async () =>
      (await fetchAllActiveEmployees()).sort((a, b) => a.fullName.localeCompare(b.fullName)),
    enabled,
    staleTime: 60_000,
  });
}
