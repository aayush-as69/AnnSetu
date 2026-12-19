import { sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { weekdayAverage } from "@/lib/engine/planning";

// ---- Daily receiving capacity -------------------------------------------------------------
// capacity_remaining = capacity_meals_per_day minus meals already committed to the recipient
// today: allocations still in flight, plus deliveries completed since the start of the IST day.
const IST_OFFSET_MS = 5.5 * 3600 * 1000;
export const istDay = (now) => new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
export const istDayStart = (now) => new Date(Date.parse(`${istDay(now)}T00:00:00Z`) - IST_OFFSET_MS);
const IN_FLIGHT = [
  "RESERVED",
  "VOLUNTEER_ASSIGNED",
  "REASSIGNING",
  "PICKUP_CONFIRMED",
  "IN_TRANSIT",
  "HANDOVER_PENDING",
];

// Locks the NGO rows first (id order, like matching) so the recount sees committed reservations.
export async function recomputeCapacity(exec, mode, { orgId = null, now = new Date() } = {}) {
  const since = istDayStart(now);
  await exec.execute(
    sql`select id from organizations where mode = ${mode} and kind = 'ngo' and (${orgId}::uuid is null or id = ${orgId}::uuid) order by id for update`,
  );
  const inFlight = sql.join(
    IN_FLIGHT.map((x) => sql`${x}`),
    sql`, `,
  );
  const res = await exec.execute(sql`
    update organizations o set capacity_remaining = greatest(0, o.capacity_meals_per_day - coalesce((
      select sum(case when a.state in ('DELIVERED','COMPLETED') then coalesce(a.accepted_meals, a.meals) else a.meals end)
      from allocations a
      where a.recipient_org_id = o.id and a.mode = o.mode
        and (a.state in (${inFlight}) or (a.state in ('DELIVERED','COMPLETED') and a.delivered_at >= ${since}))
    ), 0))
    where o.mode = ${mode} and o.kind = 'ngo' and (${orgId}::uuid is null or o.id = ${orgId}::uuid)`);
  return res.rowCount ?? 0;
}

// Runs at most once per IST day per mode; the settings row is claimed in the same transaction.
export async function resetDailyCapacity(mode, now = new Date()) {
  const day = istDay(now);
  return db.transaction(async (tx) => {
    const claimed = await tx.execute(sql`
      insert into settings (mode, key, value, updated_at) values (${mode}, 'capacity_reset_day', to_jsonb(${day}::text), now())
      on conflict (mode, key) do update set value = excluded.value, updated_at = now()
      where settings.value is distinct from excluded.value
      returning 1`);
    if (!claimed.rows.length) return { reset: false, day };
    const organizations = await recomputeCapacity(tx, mode, { now });
    const recurring = await applyRecurringNeeds(tx, mode, now);
    return { reset: true, day, organizations, recurring };
  });
}

// Monday = bit 0 ... Sunday = bit 6, for the IST calendar day.
export const weekdayBit = (now) => 1 << (new Date(now.getTime() + IST_OFFSET_MS).getUTCDay() + 6) % 7;

// For every NGO with at least one active recurring need: today's demand is the sum of needs
// scheduled for today minus meals already in flight to it, the service windows preserve gaps in
// today's windows, and the planned figure is written to demand_log so the forecast learns from
// it. On a day with no scheduled need the demand is 0. An NGO whose last need was deleted or
// paused (it still has service windows from an earlier reset) goes back to no demand, so food is
// not sent against a request that no longer exists. NGOs that never used recurring needs keep
// the demand they set by hand.
// Runs inside resetDailyCapacity after recomputeCapacity, which has already locked the NGO rows.
export async function applyRecurringNeeds(exec, mode, now = new Date()) {
  const day = istDay(now);
  const bit = weekdayBit(now);
  const yesterday = weekdayBit(new Date(+now - 86400000));
  const time = new Date(+now + IST_OFFSET_MS).toISOString().slice(11, 16);
  const inFlight = sql.join(
    IN_FLIGHT.map((x) => sql`${x}`),
    sql`, `,
  );
  await exec.execute(
    sql`update organizations o set service_windows=null, demand_meals=0 where mode=${mode} and service_windows is not null and not exists(select 1 from ngo_recurring_needs n where n.org_id=o.id and n.mode=o.mode and n.active)`,
  );
  const res = await exec.execute(sql`
    with planned as (
      select org_id,
        coalesce(sum(meals) filter (where weekdays & ${bit}::int <> 0), 0)::int as meals,
 coalesce(sum(meals) filter(where weekdays & ${yesterday}::int <> 0 and window_end < window_start and window_end >= ${time}::time),0)::int as carry,
        (array_agg(window_start order by window_start,id) filter(where weekdays & ${bit}::int <> 0))[1] as ws,
 (array_agg(window_end order by window_start,id) filter(where weekdays & ${bit}::int <> 0))[1] as we,
 coalesce(jsonb_agg(jsonb_build_object('id',id,'start',to_char(window_start,'HH24:MI'),'end',to_char(window_end,'HH24:MI'),'meals',meals,'weekdays',weekdays) order by window_start,id),'[]'::jsonb) as windows
      from ngo_recurring_needs where mode = ${mode} and active group by org_id
    ), flying as (
      select recipient_org_id as org_id, sum(meals)::int as meals from allocations
      where mode = ${mode} and state in (${inFlight}) group by 1
    ), upd as (
      update organizations o set
        service_windows=p.windows, demand_meals = greatest(0, p.meals + p.carry - coalesce(f.meals, 0)),
        open_from = coalesce(to_char(p.ws, 'HH24:MI'), o.open_from),
        open_to = coalesce(to_char(p.we, 'HH24:MI'), o.open_to)
      from planned p left join flying f on f.org_id = p.org_id
      where o.id = p.org_id and o.mode = ${mode} and o.kind = 'ngo'
      returning o.id, p.meals
    )
    insert into demand_log (mode, org_id, day, meals) select ${mode}, id, ${day}, meals from upd
    on conflict (mode, org_id, day) do update set meals = excluded.meals`);
  return res.rowCount ?? 0;
}
export async function forecasts({ mode, role, orgId }) {
  const { rows } = await pool.query(
    `with history as (
 select day::date as d, sum(meals)::int as meals from demand_log where $4 and mode=$1 and ($2::uuid is null or org_id=$2) group by 1
 union all
 select (created_at at time zone 'Asia/Kolkata')::date as d,sum(meals_total)::int from donations where not $4 and mode=$1 and state not in ('DRAFT','REJECTED') and ($3::uuid is null or donor_org_id=$3) group by 1)
 select d,sum(meals)::int as meals, (now() at time zone 'Asia/Kolkata')::date-d as age from history where d between (now() at time zone 'Asia/Kolkata')::date-56 and (now() at time zone 'Asia/Kolkata')::date-1 group by d order by d`,
    [mode, role === "ngo" ? orgId : null, role === "donor" ? orgId : null, role === "ngo"],
  );
  // Same weekday over the last four weeks (ages 7, 14, 21, 28).
  return weekdayAverage(new Map(rows.map((r) => [Number(r.age), Number(r.meals)])));
}
export async function monthly(mode) {
  // Only closed IST calendar months. Store immutable aggregates, including per-location breakdown.
  const result = await pool.query(
    `with entries as (
 select d.donor_org_id org_id,to_char(a.completed_at at time zone 'Asia/Kolkata','YYYY-MM') as month,coalesce(b.name,'Main kitchen') as branch,count(*) as deliveries,sum(a.accepted_meals) as accepted,sum(coalesce(a.rejected_meals,0)) as rejected
 from allocations a join donations d on d.id=a.donation_id and d.mode=a.mode
 left join branches b on b.id=d.branch_id and b.org_id=d.donor_org_id
 where a.mode=$1 and a.state='COMPLETED' and a.accepted_meals>0 and a.completed_at < (date_trunc('month',now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')
 group by 1,2,3)
 insert into monthly_reports(mode,org_id,month,summary) select $1,org_id,month,jsonb_build_object('accepted',sum(accepted),'deliveries',sum(deliveries),'branches',jsonb_agg(to_jsonb(entries) - 'org_id' - 'month' order by branch))
 from entries group by org_id,month on conflict do nothing`,
    [mode],
  );
  return result.rowCount;
}
