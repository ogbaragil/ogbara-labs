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

    ctx.waitUntil(runReminders(env, runDate));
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

   Routing: a bill marked "Paid by" one household member only goes to that
   person. "Either" or blank goes to everyone in the household.

   Dry run: with REMINDER_DRY_RUN = "true" the Worker records and sends
   nothing; it only logs what each digest would contain.
   ============================================================ */

const AUTO_METHODS = ["direct_debit", "payto", "card_auto"];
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
      "?email_reminders=eq.true" +
      "&select=user_id,email,first_name,reminder_lead_days,timezone,overdue_nudges"
  ).then(readJsonResponse);

  console.log(
    `[Reminders] Found ${settings.length} user(s) with reminders enabled`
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
    if (!isForRecipient(bill, setting.user_id, scope.memberIds)) continue;
    const stage = reminderStage(bill, today, leadDays, overdueNudges);
    if (stage) items.push({ bill, stage });
  }

  console.log(
    `[Reminders] ${setting.user_id}: today ${today} (${timezone}), lead ${leadDays}, ${items.length} item(s) in a reminder window`
  );

  if (!items.length) return { sent: false, items: 0, alreadySent: 0 };

  if (dryRun) {
    const preview = buildDigest(env, setting, items, today);
    console.log(
      `[Reminders] DRY RUN for ${setting.user_id}: would send "${preview.subject}" — ` +
        items.map((item) => `${item.bill.biller} [${item.stage}, due ${item.bill.due_date}]`).join("; ")
    );
    return { sent: false, items: items.length, alreadySent: 0 };
  }

  // Record first; only rows that weren't already there come back.
  const claimed = await claimReminders(env, setting.user_id, items);
  const claimedKeys = new Set(claimed.map((row) => `${row.bill_id}|${row.stage}`));
  const toSend = items.filter((item) => claimedKeys.has(`${item.bill.id}|${item.stage}`));
  const alreadySent = items.length - toSend.length;

  if (!toSend.length) {
    console.log(`[Reminders] ${setting.user_id}: everything already sent`);
    return { sent: false, items: 0, alreadySent };
  }

  try {
    const digest = buildDigest(env, setting, toSend, today);
    const result = await sendEmail(env, setting, digest);
    console.log(
      `[Reminders] ${setting.user_id}: digest sent with ${toSend.length} item(s). Resend ID: ${result?.id || "unknown"}`
    );
    return { sent: true, items: toSend.length, alreadySent };
  } catch (sendError) {
    // Undo the records so the next run retries these items.
    await releaseReminders(env, claimed.map((row) => row.id)).catch((rollbackError) => {
      console.error(
        `[Reminders] Could not release reminder records for ${setting.user_id}:`,
        rollbackError?.message || rollbackError
      );
    });
    throw sendError;
  }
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

// A bill marked "Paid by" a current household member goes only to them.
function isForRecipient(bill, userId, memberIds) {
  const paidBy = String(bill.paid_by || "");
  if (!paidBy || paidBy === "either") return true;
  if (paidBy === userId) return true;
  return !memberIds.includes(paidBy);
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
  const householdId = membership[0]?.household_id || null;
  if (!householdId) return { householdId: null, memberIds: [userId] };

  const members = await supabaseFetch(
    env,
    `/rest/v1/household_members?household_id=eq.${encodeURIComponent(householdId)}&select=user_id`
  ).then(readJsonResponse);
  return { householdId, memberIds: members.map((m) => m.user_id) };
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
async function claimReminders(env, userId, items) {
  const rows = items.map((item) => ({
    bill_id: item.bill.id,
    user_id: userId,
    stage: item.stage,
    due_date: item.bill.due_date,
    channel: "email"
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
