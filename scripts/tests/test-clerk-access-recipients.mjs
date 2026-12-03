/**
 * Who clerk-access-notify emails about a new clerk access request (H-F2),
 * without a database or a network.
 *
 *   The email names the clerk and carries their address, staff ID and note.
 *   It goes to the magistrates can_manage_clerk_access() lets review the
 *   request (0144, 0151): a sitting flagged can_manage_clerks, the sole
 *   sitting of any type, or the unique current primary (regular). That
 *   predicate also requires the reviewer's account to be active (0200),
 *   but deactivation does not end court assignments (0201), so the function
 *   kept emailing a departed magistrate who can no longer open the app.
 *   - each of the three reviewer rules picks the right sittings;
 *   - a deactivated magistrate is never emailed, even as the sole sitting;
 *   - a deactivated sitting still counts toward "sole" and "unique
 *     primary", as it does in Postgres, so no one else is promoted to
 *     reviewer by it;
 *   - a reviewer with no email on file is skipped, and each person is
 *     emailed once.
 *
 *   npm run test:clerk-access-recipients
 */
import { clerkRequestRecipients } from "../../supabase/functions/_shared/clerk-access-recipients.ts";

let failures = 0;
function check(label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"} - ${label}`);
  if (!pass) {
    console.log("  expected:", JSON.stringify(expected));
    console.log("  actual:  ", JSON.stringify(actual));
    failures += 1;
  }
}

const seat = (profile_id, assignment_type = "regular", can_manage_clerks = false) => ({
  profile_id,
  assignment_type,
  can_manage_clerks,
});
const person = (id, is_active = true, email = `${id}@example.test`) => ({
  id,
  email,
  full_name: `Magistrate ${id}`,
  is_active,
});
const emails = (recipients) => recipients.map((r) => r.email).sort();

check(
  "the sole sitting reviews, whatever its type",
  emails(clerkRequestRecipients([seat("a", "acting")], [person("a")])),
  ["a@example.test"],
);
check(
  "the unique primary reviews while acting magistrates also sit",
  emails(
    clerkRequestRecipients(
      [seat("p"), seat("x", "acting"), seat("y", "relief")],
      [person("p"), person("x"), person("y")],
    ),
  ),
  ["p@example.test"],
);
check(
  "with two primaries, only a sitting flagged can_manage_clerks reviews",
  emails(
    clerkRequestRecipients(
      [seat("p"), seat("q", "regular", true), seat("x", "acting")],
      [person("p"), person("q"), person("x")],
    ),
  ),
  ["q@example.test"],
);
check(
  "H-F2 a deactivated sole sitting is not emailed",
  emails(clerkRequestRecipients([seat("d")], [person("d", false)])),
  [],
);
check(
  "H-F2 a deactivated primary is not emailed, and still counts, so the acting magistrate is not promoted",
  emails(
    clerkRequestRecipients([seat("d"), seat("x", "acting")], [person("d", false), person("x")]),
  ),
  [],
);
check(
  "H-F2 a deactivated flagged sitting is not emailed; the active unique primary still is",
  emails(
    clerkRequestRecipients(
      [seat("p"), seat("f", "acting", true)],
      [person("p"), person("f", false)],
    ),
  ),
  ["p@example.test"],
);
check(
  "a reviewer with no email is skipped",
  emails(clerkRequestRecipients([seat("a")], [person("a", true, null)])),
  [],
);
check(
  "a person sitting twice is emailed once",
  clerkRequestRecipients([seat("a", "regular", true), seat("a", "acting", true)], [person("a")])
    .length,
  1,
);
check("no sitting, no email", emails(clerkRequestRecipients([], [person("a")])), []);

console.log(
  failures > 0 ? `\n${failures} failure(s).` : "\nAll clerk access recipient tests passed.",
);
process.exit(failures > 0 ? 1 : 0);
