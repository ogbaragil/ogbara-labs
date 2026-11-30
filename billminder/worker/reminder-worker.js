import { ensureVapidKeys, sendPush, vapidSubject } from "./webpush.js";

const DEFAULT_SUPABASE_URL =
  "https://qfjudxzxyvqraogwskwc.supabase.co";

export default {
  /**
   * Runs automatically from the Cloudflare Cron Trigger.
   */
  async scheduled(controller, env, ctx) {
    const runDate = new Date(
      controller.scheduledTime || Date.now()
    );

    // Two schedules (wrangler.reminders.toml): the 15-minute one only sends
    // queued household invites; any other (the daily 9am run) sends the
    // reminder digests, then any queued invites too.
    if (controller.cron === INVITE_CRON) {
      ctx.waitUntil(runInviteEmails(env, runDate));
      return;
    }
    ctx.waitUntil(
      runReminders(env, runDate)
        .finally(() => runInviteEmails(env, runDate))
        .finally(() => runHousekeeping(env, runDate))
    );
  },

  /**
   * Allows manual testing at:
   *
   * https://YOUR-WORKER.workers.dev/run-reminders
   */
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return jsonResponse({
        ok: true,
        service: "Cleared reminder worker",
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname !== "/run-reminders") {
      return jsonResponse(
        {
          error: "Not found."
        },
        404
      );
    }

    /**
     * Required protection for manual runs.
     *
     * REMINDER_CRON_SECRET must be set as a Worker
     * secret, and the request must contain:
     *
     * Authorization: Bearer YOUR_SECRET
     *
     * Without the secret, manual runs are disabled.
     * The scheduled cron run is not affected.
     */
    if (!env.REMINDER_CRON_SECRET) {
      return jsonResponse(
        {
          error:
            "Manual runs are disabled. Set REMINDER_CRON_SECRET on this Worker to enable them."
        },
        503
      );
    }

    const expected =
      `Bearer ${env.REMINDER_CRON_SECRET}`;

    const received =
      request.headers.get("Authorization");

    if (received !== expected) {
      return jsonResponse(
        {
          error: "Unauthorized."
        },
        401
      );
    }

    try {
      const result = await runReminders(
        env,
        new Date()
      );

      return jsonResponse(result);
    } catch (error) {
      console.error(
        "[Reminders] Manual run failed:",
        error
      );

      return jsonResponse(
        {
          ok: false,
          error:
            error?.message ||
            "Reminder run failed."
        },
        500
      );
    }
  }
};


/* ============================================================
   MAIN REMINDER PROCESS (Phase 3)
   ============================================================

   Once a day, each person with email reminders on gets ONE digest email
   listing every bill that needs a reminder today. Each bill can be in one
   "stage":

     Bills you pay yourself (and automatic debits that didn't go through):
       lead      - inside the person's lead time (1, 3 or 7 days before)
       due       - due today
       overdue1  - 1 to 6 days overdue   (if overdue nudges are on)
       overdue7  - 7 to 14 days overdue  (if overdue nudges are on)

     Automatic debits (direct debit, PayTo, card auto-charge):
       auto_lead    - heads-up, inside the lead time or on the day
       auto_confirm - "Did it come out?", 1 to 6 days after the debit date,
                      only while it hasn't been confirmed in the app

   Catch-up: stages are windows, not exact dates, so a missed run, a bill
   added late, a bill rescheduled closer, or a failed send is picked up on
   the next run. Nothing older than LOOKBACK_DAYS is ever reminded about.

   No duplicates: before sending, each (bill, person, stage, due date) is
   recorded in reminder_log. Only newly recorded items go into the email;
   if the send fails the records are removed so the next run retries.

   Routing: every household member with email reminders on gets every
   household bill, whatever its "Paid by" says. Each person can turn their
   own reminders off in the app's settings.

   Dry run: with REMINDER_DRY_RUN = "true" the Worker records and sends
   nothing; it only logs what each digest would contain.
   ============================================================ */

const AUTO_METHODS = ["direct_debit", "payto", "card_auto"];
const INVITE_CRON = "*/15 * * * *";
const INVITE_MAX_ATTEMPTS = 3;
const INVITE_MAX_AGE_DAYS = 7;
const LOOKBACK_DAYS = 14;
const DEFAULT_APP_URL = "https://cleared.ogbara.com.au";

async function runReminders(env, runDate) {
  validateConfig(env);
  const dryRun = String(env.REMINDER_DRY_RUN || "").toLowerCase() === "true";

  console.log(
    `[Reminders] Starting ${dryRun ? "DRY RUN" : "reminder run"} at ${runDate.toISOString()}`
  );

  const settings = await supabaseFetch(
    env,
    "/rest/v1/user_settings" +
      "?select=user_id,email,first_name,email_reminders,reminder_lead_days,timezone,overdue_nudges"
  ).then(readJsonResponse);

  console.log(
    `[Reminders] Checking ${settings.length} user(s)`
  );

  let emailsSent = 0;
  let itemsSent = 0;
  let alreadySent = 0;
  const errors = [];

  for (const setting of settings) {
    try {
      const outcome = await remindUser(env, setting, runDate, dryRun);
      if (outcome.sent) emailsSent += 1;
      itemsSent += outcome.items;
      alreadySent += outcome.alreadySent;
    } catch (error) {
      console.error(
        `[Reminders] Error for ${setting.user_id}:`,
        error?.message || error
      );
      errors.push({
        userId: setting.user_id,
        message: error?.message || "Reminder processing failed."
      });
    }
  }

  console.log(
    `[Reminders] Finished. Emails=${emailsSent}, Items=${itemsSent}, AlreadySent=${alreadySent}, Errors=${errors.length}${dryRun ? " (dry run: nothing sent)" : ""}`
  );

  return {
    ok: errors.length === 0,
    dryRun,
    runAt: runDate.toISOString(),
    usersChecked: settings.length,
    emailsSent,
    itemsSent,
    alreadySent,
    errors
  };
}

async function remindUser(env, setting, runDate, dryRun) {
  const leadDays = Number(setting.reminder_lead_days || 0);
  const timezone = setting.timezone || "Australia/Melbourne";
  const today = localDateString(runDate, timezone);
  const overdueNudges = setting.overdue_nudges !== false;

  // Channels: email when the person has email reminders on; phone
  // notifications for each device where they've turned them on.
  const devices = await fetchPushSubscriptions(env, setting.user_id);
  const channels = [];
  if (setting.email_reminders) channels.push("email");
  if (devices.length) channels.push("push");
  if (!channels.length) return { sent: false, items: 0, alreadySent: 0 };

  const scope = await fetchUserScope(env, setting.user_id);
  const bills = await fetchCandidateBills(
    env,
    setting.user_id,
    scope.householdId,
    addDaysToDateString(today, -LOOKBACK_DAYS),
    addDaysToDateString(today, Math.max(leadDays, 0))
  );

  const items = [];
  for (const bill of bills) {
    const stage = reminderStage(bill, today, leadDays, overdueNudges);
    if (stage) items.push({ bill, stage });
  }

  console.log(
    `[Reminders] ${setting.user_id}: today ${today} (${timezone}), lead ${leadDays}, ${items.length} item(s) in a reminder window, channels ${channels.join("+")}`
  );

  if (!items.length) return { sent: false, items: 0, alreadySent: 0 };

  if (dryRun) {
    const preview = buildDigest(env, setting, items, today);
    console.log(
      `[Reminders] DRY RUN for ${setting.user_id} (${channels.join("+")}${devices.length ? `, ${devices.length} device(s)` : ""}): would send "${preview.subject}" — ` +
        items.map((item) => `${item.bill.biller} [${item.stage}, due ${item.bill.due_date}]`).join("; ")
    );
    return { sent: false, items: items.length, alreadySent: 0 };
  }

  let sentAny = false;
  let itemsSent = 0;
  let alreadySent = 0;
  let firstError = null;

  for (const channel of channels) {
    // Record first; only rows that weren't already there come back.
    const claimed = await claimReminders(env, setting.user_id, items, channel);
    const claimedKeys = new Set(claimed.map((row) => `${row.bill_id}|${row.stage}`));
    const toSend = items.filter((item) => claimedKeys.has(`${item.bill.id}|${item.stage}`));
    alreadySent += items.length - toSend.length;
    if (!toSend.length) continue;

    try {
      if (channel === "email") {
        const result = await sendEmail(env, setting, buildDigest(env, setting, toSend, today));
        console.log(`[Reminders] ${setting.user_id}: email digest sent with ${toSend.length} item(s). Resend ID: ${result?.id || "unknown"}`);
      } else {
        const delivered = await sendPushDigest(env, setting.user_id, devices, toSend);
        console.log(`[Reminders] ${setting.user_id}: notification delivered to ${delivered} of ${devices.length} device(s)`);
      }
      sentAny = true;
      itemsSent += toSend.length;
    } catch (sendError) {
      // Undo this channel's records so the next run retries them.
      await releaseReminders(env, claimed.map((row) => row.id)).catch((rollbackError) => {
        console.error(
          `[Reminders] Could not release ${channel} reminder records for ${setting.user_id}:`,
          rollbackError?.message || rollbackError
        );
      });
      console.error(`[Reminders] ${channel} failed for ${setting.user_id}:`, sendError?.message || sendError);
      firstError = firstError || sendError;
    }
  }

  // One channel failing doesn't stop the other; report it after both ran.
  if (firstError && !sentAny) throw firstError;
  return { sent: sentAny, items: itemsSent, alreadySent };
}

/* ============================================================
   PHONE NOTIFICATIONS (Phase 3 step 8)
   ============================================================ */

async function fetchPushSubscriptions(env, userId) {
  return supabaseFetch(
    env,
    `/rest/v1/push_subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=id,endpoint,p256dh,auth,failure_count`
  ).then(readJsonResponse);
}

// One notification per morning, summarising the same items as the email.
// Succeeds if at least one device accepted it. Devices whose subscription is
// gone are removed; repeated failures (5) remove them too.
async function sendPushDigest(env, userId, devices, items) {
  const keys = await ensureVapidKeys((path, options) => supabaseFetch(env, path, options));
  const subject = digestSubject(items).replace(/^Cleared: /, "");
  const names = Array.from(new Set(items.map((item) => item.bill.biller)));
  const body = `${subject[0].toUpperCase()}${subject.slice(1)} · ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3} more` : ""}`;
  const url = items.length === 1 ? `/?bill=${encodeURIComponent(items[0].bill.client_bill_id || items[0].bill.id)}` : "/";
  const message = { title: "Cleared", body, url, tag: "cleared-daily" };

  let delivered = 0;
  for (const device of devices) {
    let result;
    try {
      result = await sendPush(device, message, keys, vapidSubject(env));
    } catch (error) {
      result = { ok: false, gone: false, status: 0 };
    }
    if (result.ok) {
      delivered += 1;
      await supabaseFetch(env, `/rest/v1/push_subscriptions?id=eq.${encodeURIComponent(device.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ last_success_at: new Date().toISOString(), failure_count: 0 })
      }).catch(() => {});
    } else if (result.gone || Number(device.failure_count || 0) + 1 >= 5) {
      await supabaseFetch(env, `/rest/v1/push_subscriptions?id=eq.${encodeURIComponent(device.id)}`, {
        method: "DELETE",
        headers: { Prefer: "return=minimal" }
      }).catch(() => {});
    } else {
      await supabaseFetch(env, `/rest/v1/push_subscriptions?id=eq.${encodeURIComponent(device.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ failure_count: Number(device.failure_count || 0) + 1 })
      }).catch(() => {});
    }
  }
  if (!delivered) throw new Error(`No device accepted the notification for user ${userId}.`);
  return delivered;
}

/* ============================================================
   WHICH STAGE IS A BILL IN TODAY?
   ============================================================ */

function reminderStage(bill, today, leadDays, overdueNudges) {
  if (bill.status !== "unpaid") return null;
  const daysUntil = daysBetween(today, bill.due_date);
  const automatic = AUTO_METHODS.includes(bill.payment_method) && !bill.debit_missed;

  if (automatic) {
    if (daysUntil >= 0 && daysUntil <= leadDays) return "auto_lead";
    if (daysUntil <= -1 && daysUntil >= -6) return "auto_confirm";
    return null;
  }

  if (daysUntil === 0) return "due";
  if (daysUntil > 0 && daysUntil <= leadDays) return "lead";
  if (!overdueNudges) return null;
  if (daysUntil <= -1 && daysUntil >= -6) return "overdue1";
  if (daysUntil <= -7 && daysUntil >= -LOOKBACK_DAYS) return "overdue7";
  return null;
}

function daysBetween(fromDate, toDate) {
  const [fy, fm, fd] = fromDate.split("-").map(Number);
  const [ty, tm, td] = String(toDate).split("-").map(Number);
  return Math.round(
    (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000
  );
}

/* ============================================================
   SUPABASE LOOKUPS
   ============================================================ */

async function fetchUserScope(env, userId) {
  const membership = await supabaseFetch(
    env,
    `/rest/v1/household_members?user_id=eq.${encodeURIComponent(userId)}&select=household_id&limit=1`
  ).then(readJsonResponse);
  return { householdId: membership[0]?.household_id || null };
}

async function fetchCandidateBills(env, userId, householdId, fromDate, toDate) {
  const scope = householdId
    ? `or=(user_id.eq.${encodeURIComponent(userId)},household_id.eq.${encodeURIComponent(householdId)})`
    : `user_id=eq.${encodeURIComponent(userId)}`;
  return supabaseFetch(
    env,
    `/rest/v1/bills?${scope}` +
      `&status=eq.unpaid` +
      `&due_date=gte.${encodeURIComponent(fromDate)}` +
      `&due_date=lte.${encodeURIComponent(toDate)}` +
      `&select=id,client_bill_id,biller,amount,amount_due_now,due_date,status,payment_method,debit_missed,debit_account_label,biller_code,reference,paid_by` +
      `&order=due_date.asc&limit=500`
  ).then(readJsonResponse);
}

// Records the items; returns only the rows newly created (not already sent).
async function claimReminders(env, userId, items, channel = "email") {
  const rows = items.map((item) => ({
    bill_id: item.bill.id,
    user_id: userId,
    stage: item.stage,
    due_date: item.bill.due_date,
    channel
  }));
  return supabaseFetch(
    env,
    "/rest/v1/reminder_log?on_conflict=bill_id,user_id,stage,due_date,channel",
    {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify(rows)
    }
  ).then(readJsonResponse);
}

async function releaseReminders(env, ids) {
  if (!ids.length) return;
  const response = await supabaseFetch(
    env,
    `/rest/v1/reminder_log?id=in.(${ids.map(Number).join(",")})`,
    { method: "DELETE", headers: { Prefer: "return=minimal" } }
  );
  if (!response.ok) throw new Error(`Release failed with HTTP ${response.status}.`);
}

/* ============================================================
   THE DIGEST EMAIL
   ============================================================ */

const SECTIONS = [
  { stage: "due", title: "To pay today" },
  { stage: "overdue1", title: "Overdue" },
  { stage: "overdue7", title: "Still overdue" },
  { stage: "lead", title: "Coming up" },
  { stage: "auto_confirm", title: "Did these come out?" },
  { stage: "auto_lead", title: "Debiting automatically" }
];

function buildDigest(env, setting, items, today) {
  const appUrl = String(env.APP_URL || DEFAULT_APP_URL).replace(/\/+$/, "");
  const firstName = String(setting.first_name || "").trim();
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";

  const sections = SECTIONS
    .map((section) => ({
      ...section,
      items: items.filter((item) => item.stage === section.stage)
    }))
    .filter((section) => section.items.length);

  const subject = digestSubject(items);

  const lineFor = (item) => {
    const bill = item.bill;
    const amount = formatMoney(Number(bill.amount_due_now ?? bill.amount ?? 0));
    const when = describeWhen(item.stage, bill.due_date, today);
    const details = [];
    if (item.stage === "auto_lead" && bill.debit_account_label) details.push(`from ${bill.debit_account_label}`);
    if (item.stage === "auto_confirm") details.push("tap to confirm in Cleared");
    if (!item.stage.startsWith("auto") && bill.biller_code) details.push(`BPAY ${bill.biller_code}`);
    if (!item.stage.startsWith("auto") && bill.reference) details.push(`Ref ${bill.reference}`);
    return {
      text: `${bill.biller} — ${amount} — ${when}${details.length ? ` (${details.join(", ")})` : ""}`,
      link: `${appUrl}/?bill=${encodeURIComponent(bill.client_bill_id || bill.id)}`,
      bill,
      amount,
      when,
      details
    };
  };

  const textBody = [
    greeting,
    "",
    ...sections.flatMap((section) => [
      section.title.toUpperCase(),
      ...section.items.map((item) => {
        const line = lineFor(item);
        return `- ${line.text}\n  ${line.link}`;
      }),
      ""
    ]),
    "Automatic debits only need a reply if the money didn't come out.",
    "",
    `Open Cleared: ${appUrl}`,
    "You can change reminder timing or turn reminders off in Cleared's settings."
  ].join("\n");

  const htmlSections = sections.map((section) => `
    <h2 style="font-size:15px;margin:22px 0 8px;color:#222222;">${escapeHtml(section.title)}</h2>
    ${section.items.map((item) => {
      const line = lineFor(item);
      return `
      <a href="${escapeHtml(line.link)}" style="display:block;text-decoration:none;color:#222222;background:#f7f7f5;border-radius:12px;padding:12px 14px;margin:0 0 8px;">
        <strong style="font-size:15px;">${escapeHtml(line.bill.biller)}</strong>
        <span style="float:right;font-size:15px;font-weight:bold;">${escapeHtml(line.amount)}</span>
        <div style="font-size:13px;color:#666666;margin-top:4px;">${escapeHtml(line.when)}${line.details.length ? ` · ${escapeHtml(line.details.join(" · "))}` : ""}</div>
      </a>`;
    }).join("")}`).join("");

  const htmlBody = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f5f5f3;font-family:Arial,Helvetica,sans-serif;color:#222222;">
    <div style="max-width:560px;margin:0 auto;padding:28px 18px;">
      <div style="background:#ffffff;border-radius:18px;padding:26px;">
        <p style="margin:0 0 6px;font-size:13px;font-weight:bold;color:#16a34a;">CLEARED</p>
        <h1 style="font-size:20px;line-height:1.3;margin:0 0 6px;">${escapeHtml(subject.replace(/^Cleared: /, ""))}</h1>
        <p style="color:#666666;font-size:14px;margin:0;">${escapeHtml(greeting)} here's what needs your attention today.</p>
        ${htmlSections}
        <p style="margin:22px 0 0;"><a href="${escapeHtml(appUrl)}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 18px;border-radius:10px;">Open Cleared</a></p>
        <p style="color:#888888;font-size:12px;line-height:1.5;margin:22px 0 0;">Automatic debits only need a reply if the money didn't come out. You can change reminder timing or turn reminders off in Cleared's settings.</p>
      </div>
    </div>
  </body>
</html>`;

  return { subject, textBody, htmlBody };
}

function digestSubject(items) {
  const count = (stages) => items.filter((item) => stages.includes(item.stage)).length;
  const parts = [];
  const today = count(["due"]);
  const overdue = count(["overdue1", "overdue7"]);
  const soon = count(["lead"]);
  const confirm = count(["auto_confirm"]);
  const auto = count(["auto_lead"]);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (today) parts.push(`${plural(today, "bill", "bills")} due today`);
  if (overdue) parts.push(`${overdue} overdue`);
  if (soon) parts.push(`${plural(soon, "bill", "bills")} coming up`);
  if (confirm) parts.push(`${plural(confirm, "debit", "debits")} to confirm`);
  if (auto) parts.push(`${plural(auto, "automatic debit", "automatic debits")}`);
  return `Cleared: ${parts.join(", ")}`;
}

function describeWhen(stage, dueDate, today) {
  const days = daysBetween(today, dueDate);
  const date = formatDateForEmail(dueDate);
  if (stage === "auto_confirm") return `was due to come out ${date}`;
  if (stage === "auto_lead") return days === 0 ? "debits today" : days === 1 ? "debits tomorrow" : `debits ${date}`;
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow";
  if (days > 1) return `due ${date} (in ${days} days)`;
  const overdue = Math.abs(days);
  return `${overdue} day${overdue === 1 ? "" : "s"} overdue (was due ${date})`;
}

/* ============================================================
   HOUSEKEEPING (Phase 4a) — once a day, after the reminders
   ============================================================
   Keeps the server-only logs small:
     client_errors   older than 30 days
     reminder_log    older than 400 days
     bill_deletions  older than 400 days (apps only look back 180 days)
   Each delete is independent; a failure is logged and skipped.
   ============================================================ */

const HOUSEKEEPING = [
  { table: "client_errors", column: "created_at", days: 30 },
  { table: "reminder_log", column: "sent_at", days: 400 },
  { table: "bill_deletions", column: "deleted_at", days: 400 }
];

async function runHousekeeping(env, runDate) {
  for (const job of HOUSEKEEPING) {
    try {
      const cutoff = new Date(runDate.getTime() - job.days * 86400000).toISOString();
      const response = await supabaseFetch(
        env,
        `/rest/v1/${job.table}?${job.column}=lt.${encodeURIComponent(cutoff)}`,
        { method: "DELETE", headers: { Prefer: "return=minimal" } }
      );
      if (!response.ok) console.error(`[Housekeeping] ${job.table}: HTTP ${response.status}`);
    } catch (error) {
      console.error(`[Housekeeping] ${job.table}:`, error?.message || error);
    }
  }
}

/* ============================================================
   HOUSEHOLD INVITE EMAILS (Phase 3 step 7)
   ============================================================

   The app queues an invite (household_invites.send_email = true). Every 15
   minutes this sends each queued, still-pending invite once: it first marks
   emailed_at (only if still empty, so two runs can't both send it), and on a
   failed send clears it again and counts the attempt (up to 3).
   ============================================================ */

async function runInviteEmails(env, runDate) {
  try {
    validateConfig(env);
    const since = new Date(runDate.getTime() - INVITE_MAX_AGE_DAYS * 86400000).toISOString();
    const invites = await supabaseFetch(
      env,
      "/rest/v1/household_invites" +
        "?status=eq.pending&send_email=is.true&emailed_at=is.null" +
        `&email_attempts=lt.${INVITE_MAX_ATTEMPTS}` +
        `&created_at=gte.${encodeURIComponent(since)}` +
        "&select=id,inviter_id,invite_email,token,email_attempts&order=created_at.asc&limit=20"
    ).then(readJsonResponse);

    if (!invites.length) return { sent: 0 };
    let sent = 0;

    for (const invite of invites) {
      const claimed = await supabaseFetch(
        env,
        `/rest/v1/household_invites?id=eq.${encodeURIComponent(invite.id)}&emailed_at=is.null&status=eq.pending`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ emailed_at: new Date().toISOString() })
        }
      ).then(readJsonResponse);
      if (!claimed.length) continue; // revoked, accepted or already sent meanwhile

      try {
        const inviter = await supabaseFetch(
          env,
          `/rest/v1/user_settings?user_id=eq.${encodeURIComponent(invite.inviter_id)}&select=first_name,email&limit=1`
        ).then(readJsonResponse);
        await sendInviteEmail(env, invite, inviter[0] || {});
        sent += 1;
        console.log(`[Invites] Sent invite ${invite.id}`);
      } catch (error) {
        console.error(`[Invites] Invite ${invite.id} failed:`, error?.message || error);
        await supabaseFetch(
          env,
          `/rest/v1/household_invites?id=eq.${encodeURIComponent(invite.id)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ emailed_at: null, email_attempts: Number(invite.email_attempts || 0) + 1 })
          }
        ).catch(() => {});
      }
    }
    console.log(`[Invites] Finished. Sent=${sent} of ${invites.length}`);
    return { sent };
  } catch (error) {
    console.error("[Invites] Run failed:", error?.message || error);
    return { sent: 0, error: true };
  }
}

async function sendInviteEmail(env, invite, inviter) {
  const to = String(invite.invite_email || "").trim();
  if (!isEmail(to)) throw new Error("Invalid invite email address.");
  if (env.RESEND_ALLOWED_TO && to.toLowerCase() !== env.RESEND_ALLOWED_TO.trim().toLowerCase()) {
    throw new Error("Invite recipient is blocked by RESEND_ALLOWED_TO.");
  }

  const appUrl = String(env.APP_URL || DEFAULT_APP_URL).replace(/\/+$/, "");
  const link = `${appUrl}/?invite=${encodeURIComponent(invite.token)}`;
  const name = String(inviter.first_name || "").trim() || String(inviter.email || "").split("@")[0] || "Someone";
  const subject = `${name} invited you to share bills on Cleared`;
  const text = [
    "Hi,",
    "",
    `${name} has invited you to share their household bills on Cleared, so you both see the same bills, payments and reminders.`,
    "",
    `Accept the invitation: ${link}`,
    "",
    `Sign in (or create an account) with this email address, ${to}, to join.`,
    "If you weren't expecting this, you can ignore this email."
  ].join("\n");
  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f5f5f3;font-family:Arial,Helvetica,sans-serif;color:#222222;">
    <div style="max-width:560px;margin:0 auto;padding:28px 18px;">
      <div style="background:#ffffff;border-radius:18px;padding:26px;">
        <p style="margin:0 0 6px;font-size:13px;font-weight:bold;color:#16a34a;">CLEARED</p>
        <h1 style="font-size:20px;line-height:1.3;margin:0 0 10px;">${escapeHtml(subject)}</h1>
        <p style="font-size:15px;line-height:1.5;margin:0 0 18px;">${escapeHtml(name)} has invited you to share their household bills, so you both see the same bills, payments and reminders.</p>
        <p style="margin:0 0 18px;"><a href="${escapeHtml(link)}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:10px;">Accept invitation</a></p>
        <p style="color:#666666;font-size:13px;line-height:1.5;margin:0;">Sign in (or create an account) with this email address, ${escapeHtml(to)}, to join. If you weren't expecting this, you can ignore this email.</p>
      </div>
    </div>
  </body>
</html>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.RESEND_FROM_EMAIL, to: [to], subject, text, html })
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(`Resend email failed with HTTP ${response.status}${result?.name ? ` (${result.name})` : ""}.`);
  }
}

/* ============================================================
   SEND EMAIL THROUGH RESEND
   ============================================================ */

async function sendEmail(env, setting, digest) {
  const to = String(setting.email || "").trim();

  if (!isEmail(to)) {
    throw new Error(`Invalid reminder email address for user ${setting.user_id}.`);
  }

  /**
   * Optional test safety:
   * If RESEND_ALLOWED_TO is set, emails can only go to that address.
   */
  if (
    env.RESEND_ALLOWED_TO &&
    to.toLowerCase() !== env.RESEND_ALLOWED_TO.trim().toLowerCase()
  ) {
    throw new Error(`Recipient for user ${setting.user_id} is blocked by RESEND_ALLOWED_TO.`);
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: [to],
      subject: digest.subject,
      text: digest.textBody,
      html: digest.htmlBody
    })
  });

  const result = await response.json().catch(() => null);

  if (!response.ok) {
    /**
     * Resend error messages can quote the recipient
     * address, so log only the status and error name.
     */
    console.error(
      `[Reminders] Resend rejected email for user ${setting.user_id}: HTTP ${response.status}` +
        (result?.name ? ` (${result.name})` : "")
    );
    throw new Error(
      `Resend email failed with HTTP ${response.status}` +
        (result?.name ? ` (${result.name}).` : ".")
    );
  }

  return result;
}


/* ============================================================
   CONFIGURATION
   ============================================================ */

function validateConfig(env) {
  if (!getServiceRoleKey(env)) {
    throw new Error(
      "Missing Supabase service role secret. Add SUPABASE_SERVICE_ROLE_KEY to this Worker."
    );
  }

  if (!env.RESEND_API_KEY) {
    throw new Error(
      "Missing RESEND_API_KEY."
    );
  }

  if (!env.RESEND_FROM_EMAIL) {
    throw new Error(
      "Missing RESEND_FROM_EMAIL."
    );
  }

  if (!getSupabaseUrl(env)) {
    throw new Error(
      "Missing Supabase URL."
    );
  }
}


function getServiceRoleKey(env) {
  /**
   * Supports either variable name.
   *
   * Recommended:
   * SUPABASE_SERVICE_ROLE_KEY
   */
  return (
    env.SUPABASE_SERVICE_ROLE_KEY ||
    env.SUPABASE_SERVICE_ROLE ||
    ""
  );
}


function getSupabaseUrl(env) {
  return (
    env.VITE_SUPABASE_URL ||
    env.SUPABASE_URL ||
    DEFAULT_SUPABASE_URL
  ).replace(/\/+$/, "");
}


/* ============================================================
   SUPABASE HELPERS
   ============================================================ */

function supabaseFetch(
  env,
  path,
  options = {}
) {
  const supabaseUrl =
    getSupabaseUrl(env);

  const key =
    getServiceRoleKey(env);

  return fetch(
    `${supabaseUrl}${path}`,
    {
      ...options,

      headers: {
        apikey: key,

        Authorization:
          `Bearer ${key}`,

        "Content-Type":
          "application/json",

        ...(options.headers || {})
      }
    }
  );
}


async function readJsonResponse(
  response
) {
  const payload =
    await response
      .json()
      .catch(() => null);

  if (!response.ok) {
    console.error(
      "[Reminders] Supabase error:",
      JSON.stringify(payload)
    );

    throw new Error(
      payload?.message ||
      payload?.error ||
      payload?.hint ||
      `Supabase request failed with HTTP ${response.status}.`
    );
  }

  return payload || [];
}


/* ============================================================
   DATE HELPERS
   ============================================================ */

function localDateString(
  date,
  timezone
) {
  const parts =
    new Intl.DateTimeFormat(
      "en-CA",
      {
        timeZone:
          timezone ||
          "Australia/Melbourne",

        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }
    ).formatToParts(date);

  const values =
    Object.fromEntries(
      parts.map(
        (part) => [
          part.type,
          part.value
        ]
      )
    );

  return (
    `${values.year}-` +
    `${values.month}-` +
    `${values.day}`
  );
}


function addDaysToDateString(
  value,
  days
) {
  const [
    year,
    month,
    day
  ] = value
    .split("-")
    .map(Number);

  const date =
    new Date(
      Date.UTC(
        year,
        month - 1,
        day
      )
    );

  date.setUTCDate(
    date.getUTCDate() +
    Number(days || 0)
  );

  return date
    .toISOString()
    .slice(0, 10);
}


function formatDateForEmail(
  value
) {
  if (!value) {
    return "";
  }

  const [
    year,
    month,
    day
  ] = value
    .split("-")
    .map(Number);

  return new Intl.DateTimeFormat(
    "en-AU",
    {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Australia/Melbourne"
    }
  ).format(
    new Date(
      Date.UTC(
        year,
        month - 1,
        day,
        12
      )
    )
  );
}


/* ============================================================
   GENERAL HELPERS
   ============================================================ */

function formatMoney(value) {
  return new Intl.NumberFormat(
    "en-AU",
    {
      style: "currency",
      currency: "AUD"
    }
  ).format(value);
}


function isEmail(value) {
  return (
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  ).test(value);
}


function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}


function jsonResponse(
  payload,
  status = 200
) {
  return new Response(
    JSON.stringify(
      payload,
      null,
      2
    ),
    {
      status,

      headers: {
        "Content-Type":
          "application/json",

        "Cache-Control":
          "no-store"
      }
    }
  );
}
