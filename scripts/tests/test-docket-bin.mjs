/**
 * Docket bin countdown: the label a binned matter shows until it is purged
 * seven days after binning (purge_expired_docket_matters).
 *
 *   npm run test:docket-bin
 */
import {
  docketBinDaysLabel,
  docketBinDaysRemaining,
  docketBinPurgeAt,
  isDocketMatterBinned,
} from "../../src/lib/docket-bin.ts";

let failures = 0;
function check(label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"} — ${label}`);
  if (!pass) {
    console.log("  expected:", JSON.stringify(expected));
    console.log("  actual:  ", JSON.stringify(actual));
    failures += 1;
  }
}

const DELETED = "2026-06-01T12:00:00Z";
const at = (ms) => new Date(Date.parse(DELETED) + ms);
const DAY = 86_400_000;

check("binned this instant: 7 days left", docketBinDaysLabel(DELETED, at(0)), "7 days left");
check(
  "5 days and 1 second later: 2 days left",
  docketBinDaysLabel(DELETED, at(5 * DAY + 1000)),
  "2 days left",
);
check("6 days later: last day", docketBinDaysLabel(DELETED, at(6 * DAY)), "Last day");
check(
  "6 days 23 h 59 min later: still the last day",
  docketBinDaysLabel(DELETED, at(7 * DAY - 60_000)),
  "Last day",
);
check(
  "exactly 7 days later: purge pending",
  docketBinDaysLabel(DELETED, at(7 * DAY)),
  "Purge pending",
);
check(
  "8 days later: purge pending, never negative",
  docketBinDaysRemaining(DELETED, at(8 * DAY)),
  0,
);
check(
  "purge is exactly 604 800 000 ms after binning",
  docketBinPurgeAt(DELETED).getTime() - Date.parse(DELETED),
  604_800_000,
);
check(
  "an unreadable timestamp never prints NaN",
  docketBinDaysLabel("not-a-date", at(0)),
  "Purge pending",
);
check("not binned without deleted_at", isDocketMatterBinned({}), false);
check("not binned with null", isDocketMatterBinned({ deleted_at: null }), false);
check("not binned with an empty string", isDocketMatterBinned({ deleted_at: "" }), false);
check("binned with a timestamp", isDocketMatterBinned({ deleted_at: DELETED }), true);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
