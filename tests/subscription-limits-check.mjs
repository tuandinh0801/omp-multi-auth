import assert from "node:assert/strict";

function normalizeCodexUsageWindow(window) {
  if (!window || typeof window !== "object" || Array.isArray(window)) return undefined;
  return {
    usedPercent: typeof window.used_percent === "number" ? window.used_percent : 0,
    windowSeconds: typeof window.limit_window_seconds === "number" ? window.limit_window_seconds : 0,
    resetAt: typeof window.reset_at === "number" ? window.reset_at : undefined,
  };
}

function matchesUsageWindow(window, expectedSeconds) {
  if (!window) return false;
  return Math.abs(window.windowSeconds - expectedSeconds) <= 120;
}

function parseCodexUsageSnapshot(data) {
  const rateLimit = data?.rate_limit || {};
  const windows = [
    normalizeCodexUsageWindow(rateLimit.primary_window),
    normalizeCodexUsageWindow(rateLimit.secondary_window),
  ].filter(Boolean);
  return {
    planType: typeof data?.plan_type === "string" ? data.plan_type : "unknown",
    email: typeof data?.email === "string" ? data.email : "",
    fiveHour: windows.find((window) => matchesUsageWindow(window, 5 * 60 * 60)),
    weekly: windows.find((window) => matchesUsageWindow(window, 7 * 24 * 60 * 60)),
  };
}

function getCodexWindowRemaining(window) {
  if (!window) return undefined;
  return Math.max(0, Math.min(100, 100 - window.usedPercent));
}

function classifyCodexQuotaKind(snapshot) {
  const values = [getCodexWindowRemaining(snapshot.fiveHour), getCodexWindowRemaining(snapshot.weekly)]
    .filter((value) => value !== undefined);
  if (values.length === 0) return { kind: "error", score: 0 };
  const bottleneck = Math.min(...values);
  if (bottleneck <= 5) return { kind: "blocked", score: bottleneck };
  if (bottleneck <= 15) return { kind: "low", score: bottleneck };
  if (bottleneck <= 30) return { kind: "watch", score: bottleneck };
  return { kind: "ready", score: bottleneck };
}

function formatResetShort(resetAt) {
  if (!resetAt) return "--";
  const diffMs = resetAt * 1000 - Date.now();
  if (diffMs <= 0) return "now";
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d${hours}h`;
  if (hours > 0) return `${hours}h${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

function formatRemainingPercent(value) {
  if (value === undefined) return "--";
  return `${value}%`;
}

function formatCurrentModelQuota(result, _model) {
  if (result.kind === "missing-auth" || result.kind === "error") {
    return undefined;
  }

  if (result.codexSnapshot) {
    const s = result.codexSnapshot;
    const five = getCodexWindowRemaining(s.fiveHour);
    const week = getCodexWindowRemaining(s.weekly);
    let windowLabel;
    let remaining;
    let resetAt;

    if (five !== undefined && week !== undefined) {
      if (five <= week) {
        windowLabel = "5h";
        remaining = five;
        resetAt = s.fiveHour?.resetAt;
      } else {
        windowLabel = "7d";
        remaining = week;
        resetAt = s.weekly?.resetAt;
      }
    } else if (five !== undefined) {
      windowLabel = "5h";
      remaining = five;
      resetAt = s.fiveHour?.resetAt;
    } else if (week !== undefined) {
      windowLabel = "7d";
      remaining = week;
      resetAt = s.weekly?.resetAt;
    }

    if (windowLabel === undefined || remaining === undefined) return undefined;
    return `${windowLabel} ${formatRemainingPercent(remaining)} ${formatResetShort(resetAt)}`;
  }

  return undefined;
}

function subDisplayName(entry) {
  const providerNames = {
    "openai-codex": "ChatGPT Plus/Pro (Codex)",
    anthropic: "Anthropic (Claude Pro/Max)",
  };
  const providerName = `${providerNames[entry.provider] || entry.provider} #${entry.index}`;
  if (!entry.label) return providerName;
  return `${entry.label} — ${providerName}`;
}

function runWindowClassificationChecks() {
  const resetAt = Math.floor(Date.now() / 1000) + 3600;
  const snapshot = parseCodexUsageSnapshot({
    plan_type: "pro",
    email: "test@example.com",
    rate_limit: {
      // Intentionally reversed from the human-friendly order.
      primary_window: {
        used_percent: 35,
        limit_window_seconds: 7 * 24 * 60 * 60,
        reset_at: resetAt + 6 * 24 * 60 * 60,
      },
      secondary_window: {
        used_percent: 10,
        limit_window_seconds: 5 * 60 * 60,
        reset_at: resetAt,
      },
    },
  });

  assert.equal(snapshot.planType, "pro");
  assert.equal(snapshot.email, "test@example.com");
  assert.equal(snapshot.fiveHour.windowSeconds, 5 * 60 * 60);
  assert.equal(snapshot.weekly.windowSeconds, 7 * 24 * 60 * 60);
  assert.equal(getCodexWindowRemaining(snapshot.fiveHour), 90);
  assert.equal(getCodexWindowRemaining(snapshot.weekly), 65);
}

function runSeverityChecks() {
  assert.equal(
    classifyCodexQuotaKind({ fiveHour: { usedPercent: 20 }, weekly: { usedPercent: 40 } }).kind,
    "ready",
  );
  assert.equal(
    classifyCodexQuotaKind({ fiveHour: { usedPercent: 75 }, weekly: { usedPercent: 20 } }).kind,
    "watch",
  );
  assert.equal(
    classifyCodexQuotaKind({ fiveHour: { usedPercent: 88 }, weekly: { usedPercent: 15 } }).kind,
    "low",
  );
  assert.equal(
    classifyCodexQuotaKind({ fiveHour: { usedPercent: 97 }, weekly: { usedPercent: 10 } }).kind,
    "blocked",
  );
  assert.equal(classifyCodexQuotaKind({}).kind, "error");
}

function runDisplayNameChecks() {
  assert.equal(
    subDisplayName({ provider: "openai-codex", index: 2 }),
    "ChatGPT Plus/Pro (Codex) #2",
  );
  assert.equal(
    subDisplayName({ provider: "openai-codex", index: 3, label: "Outlook" }),
    "Outlook — ChatGPT Plus/Pro (Codex) #3",
  );
}

function runModelMatchChecks() {
  const resetAt = Math.floor(Date.now() / 1000) + 3600;
  const codexSnapshot = {
    planType: "pro",
    email: "a@b.com",
    fiveHour: { usedPercent: 20, windowSeconds: 18000, resetAt },
    weekly: { usedPercent: 40, windowSeconds: 604800, resetAt: resetAt + 10000 },
  };

  // Error/missing-auth returns undefined
  assert.equal(
    formatCurrentModelQuota(
      { account: { baseProvider: "openai-codex" }, kind: "missing-auth", codexSnapshot },
      { id: "gpt-4o", name: "GPT-4o", provider: "openai-codex" },
    ),
    undefined,
  );

  // Codex status formatting
  const codexFormatted = formatCurrentModelQuota(
    {
      account: { baseProvider: "openai-codex", providerName: "openai-codex", displayName: "Codex" },
      kind: "ready",
      codexSnapshot,
    },
    { id: "gpt-4o", name: "GPT-4o", provider: "openai-codex" },
  );
  assert.ok(codexFormatted?.startsWith("7d 60%"));
}

runWindowClassificationChecks();
runSeverityChecks();
runDisplayNameChecks();
runModelMatchChecks();
console.log("subscription limit checks passed");
