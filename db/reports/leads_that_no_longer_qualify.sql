-- Change list 1 and 3 — leads chosen before roles decided who may lead.
--
-- Migration 1774300000000 makes the Engagement Manager a Manager-role holder and
-- a stream lead a Manager, Partner or Managing Partner. Leads already in place
-- stay (the rules check only a new or changed lead); these two read-only queries
-- list the ones that would not be accepted today, for the firm to reassign.
--
-- Run as the migrator (or any role that can read every engagement), e.g.
--   psql "$DATABASE_MIGRATE_URL" -f db/reports/leads_that_no_longer_qualify.sql
-- Nothing is written.

BEGIN READ ONLY;
SELECT set_config('hsdg.role', 'system', true);

-- 1. Engagements whose Manager does not hold the Manager role.
SELECT eng.engagement_code,
       ent.legal_name      AS client,
       emp.full_name       AS engagement_manager,
       eng.status
  FROM hsdg.engagements eng
  JOIN hsdg.employees emp ON emp.id = eng.engagement_manager_id
  LEFT JOIN hsdg.entities ent ON ent.id = eng.entity_id
 WHERE eng.status NOT IN ('closed', 'cancelled', 'withdrawn', 'declined', 'completed')
   AND NOT hsdg.can_be_engagement_manager(emp.id)
 ORDER BY eng.engagement_code;

-- 2. Stream lines whose lead holds none of Manager, Partner, Managing Partner.
SELECT eng.engagement_code,
       ent.legal_name      AS client,
       s.name              AS service,
       emp.full_name       AS stream_lead,
       eng.status
  FROM hsdg.engagement_services es
  JOIN hsdg.engagements eng ON eng.id = es.engagement_id
  JOIN hsdg.services s ON s.id = es.service_id
  JOIN hsdg.employees emp ON emp.id = es.lead_employee_id
  LEFT JOIN hsdg.entities ent ON ent.id = eng.entity_id
 WHERE es.status <> 'cancelled'
   AND eng.status NOT IN ('closed', 'cancelled', 'withdrawn', 'declined', 'completed')
   AND NOT hsdg.can_be_stream_lead(emp.id)
 ORDER BY eng.engagement_code, s.name;

ROLLBACK;
