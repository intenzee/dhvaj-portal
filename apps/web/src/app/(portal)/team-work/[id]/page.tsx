'use client';

import { useParams } from 'next/navigation';
import { PersonScreen } from '@/components/team-work/person-screen';

/** Change list 13 — one person's work. */
export default function TeamWorkPersonPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  return <PersonScreen employeeId={id} />;
}
