import { Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  ENGAGEMENT_STATUS,
  ENGAGEMENT_SIGN_OFF_STATUS,
  type EngagementSignOffCheck,
  type EngagementSignOffReadiness,
} from '@hsdg/contracts';
import { DatabaseService } from '../../../database/database.service';
import type { RlsContext } from '../../../database/rls-context';
import { selectEngagementDetail } from '../engagement-detail.query';
import type { EngagementDetail } from '../engagements.types';

/** What the checks count, beyond the engagement detail itself. */
export interface SignOffFacts {
  /** Client items / dependencies still pending or partly received. */
  clientItemsOutstanding: number;
  /** Filings (compliance instances) in the engagement's financial year. */
  filingsTotal: number;
  /** …of which still open (neither completed nor waived). */
  filingsOpen: number;
  /** Active (not archived) documents on file. */
  documents: number;
  /** Seconds of time logged on the engagement. */
  secondsLogged: number;
  /** Invoices raised (not void). */
  invoices: number;
}

type ReadinessEngagement = Pick<
  EngagementDetail,
  | 'id'
  | 'status'
  | 'engagementPartnerId'
  | 'engagementManagerId'
  | 'effectiveReviewModel'
  | 'isSignedOff'
  | 'signedOffByName'
  | 'signedOffAt'
  | 'openTaskCount'
  | 'openReviewPointCount'
> & { team: readonly unknown[] };

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function hoursText(seconds: number): string {
  const h = seconds / 3600;
  return `${Number(h.toFixed(1))} hour${h === 1 ? '' : 's'}`;
}

/**
 * The partner's "is everything filled in?" list. Open tasks and open review
 * points block sign-off (the server refuses it); everything else is a warning
 * the signer can accept. Pure — tested.
 */
export function buildSignOffChecks(
  e: ReadinessEngagement,
  f: SignOffFacts,
): EngagementSignOffCheck[] {
  const { ok, warn, block } = ENGAGEMENT_SIGN_OFF_STATUS;
  const checks: EngagementSignOffCheck[] = [];
  const tasks = e.openTaskCount;
  checks.push({
    key: 'open_tasks',
    label: 'Tasks',
    status: tasks > 0 ? block : ok,
    detail: tasks > 0 ? `${plural(tasks, 'task')} still open` : 'Every task is done',
    count: tasks,
    tab: 'work',
  });
  const points = e.openReviewPointCount;
  checks.push({
    key: 'review_points',
    label: 'Review points',
    status: points > 0 ? block : ok,
    detail: points > 0 ? `${plural(points, 'review point')} still open` : 'No open review points',
    count: points,
  });
  const items = f.clientItemsOutstanding;
  checks.push({
    key: 'client_items',
    label: 'From the client',
    status: items > 0 ? warn : ok,
    detail:
      items > 0
        ? `${plural(items, 'item')} still awaited from the client`
        : 'Nothing awaited from the client',
    count: items,
    tab: 'work',
  });
  checks.push({
    key: 'filings',
    label: 'Filings',
    status: f.filingsOpen > 0 ? warn : ok,
    detail:
      f.filingsTotal === 0
        ? 'No filings for this year'
        : f.filingsOpen > 0
          ? `${f.filingsOpen} of ${f.filingsTotal} filings not lodged`
          : `All ${plural(f.filingsTotal, 'filing')} lodged`,
    count: f.filingsOpen,
    tab: 'compliance',
  });
  checks.push({
    key: 'documents',
    label: 'Documents',
    status: f.documents > 0 ? ok : warn,
    detail: f.documents > 0 ? `${plural(f.documents, 'document')} on file` : 'No documents on file',
    count: f.documents,
    tab: 'documents',
  });
  checks.push({
    key: 'time',
    label: 'Time',
    status: f.secondsLogged > 0 ? ok : warn,
    detail: f.secondsLogged > 0 ? `${hoursText(f.secondsLogged)} logged` : 'No hours logged',
    tab: 'time',
  });
  const team = e.team.length;
  checks.push({
    key: 'team',
    label: 'Team',
    status: team > 0 ? ok : warn,
    detail: team > 0 ? `${plural(team, 'person', 'people')} on the team` : 'No one is on the team',
    count: team,
    tab: 'team',
  });
  checks.push({
    key: 'invoice',
    label: 'Invoice',
    status: f.invoices > 0 ? ok : warn,
    detail: f.invoices > 0 ? `${plural(f.invoices, 'invoice')} raised` : 'No invoice raised yet',
    count: f.invoices,
    tab: 'invoices',
  });
  return checks;
}

/**
 * Who may sign off and whether they can now — the same rules as
 * EngagementReviewsService.signOff: the accountable EP when the review model
 * requires it, else any engagement lead (EP or manager); only while active,
 * not yet signed off, with nothing blocking. Pure — tested.
 */
export function buildSignOffReadiness(
  e: ReadinessEngagement,
  f: SignOffFacts,
  employeeId: string | null | undefined,
): EngagementSignOffReadiness {
  const checks = buildSignOffChecks(e, f);
  const requiresEpSignoff = e.effectiveReviewModel.requiresEpSignoff;
  const isEp = !!employeeId && employeeId === e.engagementPartnerId;
  const isManager = !!employeeId && employeeId === e.engagementManagerId;
  const isSigner = isEp || (!requiresEpSignoff && isManager);
  const blocked = checks.some((c) => c.status === ENGAGEMENT_SIGN_OFF_STATUS.block);
  return {
    engagementId: e.id,
    isSignedOff: e.isSignedOff,
    signedOffByName: e.signedOffByName,
    signedOffAt: e.signedOffAt,
    requiresEpSignoff,
    isSigner,
    canSignOff: isSigner && !blocked && !e.isSignedOff && e.status === ENGAGEMENT_STATUS.active,
    checks,
  };
}

/** GET /engagements/:id/sign-off-readiness — read-only, under the caller's RLS. */
@Injectable()
export class SignOffReadinessService {
  constructor(private readonly db: DatabaseService) {}

  readiness(ctx: RlsContext, id: string): Promise<EngagementSignOffReadiness> {
    return this.db.withRlsContext(ctx, async (client) => {
      const engagement = await selectEngagementDetail(client, id);
      if (!engagement) throw new NotFoundException('Engagement not found.');
      const facts = await this.facts(client, id);
      return buildSignOffReadiness(engagement, facts, ctx.employeeId);
    });
  }

  private async facts(client: PoolClient, id: string): Promise<SignOffFacts> {
    const { rows } = await client.query<{
      client_items: number;
      filings_total: number;
      filings_open: number;
      documents: number;
      seconds: string;
      invoices: number;
    }>(
      `SELECT
         (SELECT count(*) FROM hsdg.client_dependencies cd
           WHERE cd.engagement_id = eng.id
             AND cd.status IN ('pending', 'partially_received'))::int AS client_items,
         (SELECT count(*) FROM hsdg.compliance_instances ci
           WHERE ci.engagement_id = eng.id
             AND hsdg.financial_year_of(ci.reference_date) = eng.financial_year)::int
           AS filings_total,
         (SELECT count(*) FROM hsdg.compliance_instances ci
           WHERE ci.engagement_id = eng.id AND ci.status = 'open'
             AND hsdg.financial_year_of(ci.reference_date) = eng.financial_year)::int
           AS filings_open,
         (SELECT count(*) FROM hsdg.documents d
           WHERE d.engagement_id = eng.id AND d.status = 'active')::int AS documents,
         (SELECT COALESCE(sum(t.duration_seconds), 0) FROM hsdg.effective_time_entries t
           WHERE t.engagement_id = eng.id)::text AS seconds,
         (SELECT count(*) FROM hsdg.invoices i
           WHERE i.engagement_id = eng.id AND i.status <> 'void')::int AS invoices
       FROM hsdg.engagements eng WHERE eng.id = $1`,
      [id],
    );
    const r = rows[0];
    return {
      clientItemsOutstanding: r?.client_items ?? 0,
      filingsTotal: r?.filings_total ?? 0,
      filingsOpen: r?.filings_open ?? 0,
      documents: r?.documents ?? 0,
      secondsLogged: Number(r?.seconds ?? 0),
      invoices: r?.invoices ?? 0,
    };
  }
}
