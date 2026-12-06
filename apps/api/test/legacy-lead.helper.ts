import type { Client } from 'pg';

/**
 * Change list 3: a stream lead must hold the Manager, Partner or Managing Partner
 * role — but a lead chosen before that rule stays. Suites that exercise what a
 * lead does (a Senior or an Article leading a line) write the lead the way such
 * an existing lead sits in the data: past the trigger's role check.
 */
export async function asLegacyLead<T>(su: Client, write: () => Promise<T>): Promise<T> {
  await su.query(
    `ALTER TABLE hsdg.engagement_services DISABLE TRIGGER engagement_services_stream_lead`,
  );
  try {
    return await write();
  } finally {
    await su.query(
      `ALTER TABLE hsdg.engagement_services ENABLE TRIGGER engagement_services_stream_lead`,
    );
  }
}
