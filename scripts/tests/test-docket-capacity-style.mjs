/**
 * Docket capacity bands: the traffic light each day and category shows.
 * <50% green, 50-99% amber, exactly 100% full, over 100% over capacity,
 * and an unconfigured category neutral, never full.
 *
 *   npm run test:docket-capacity-style
 */
import { capacityStatusLabel, getCapacityStyle } from "../../src/lib/docket-capacity.ts";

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

const band = (count, capacity) => getCapacityStyle(count, capacity).band;

check("no capacity set (null) is neutral", band(0, null), "not_set");
check("no capacity set (undefined) is neutral", band(3, undefined), "not_set");
check(
  "not set has no background and no label",
  [getCapacityStyle(0, null).bg, getCapacityStyle(0, null).label],
  ["transparent", null],
);
check("an empty day is green", band(0, 10), "green");
check("4 of 10 is green", band(4, 10), "green");
check("5 of 10 is amber (50% is inclusive)", band(5, 10), "amber");
check("9 of 10 is amber", band(9, 10), "amber");
check("10 of 10 is full", band(10, 10), "full");
check(
  "3 of 3 is full, labelled and bold",
  [band(3, 3), getCapacityStyle(3, 3).label, getCapacityStyle(3, 3).bold],
  ["full", "FULL", true],
);
check(
  "11 of 10 is over capacity",
  [band(11, 10), getCapacityStyle(11, 10).label],
  ["over_capacity", "OVER CAPACITY"],
);
check("a zero capacity with nothing listed is full, never NaN green", band(0, 0), "full");
check("a zero capacity with one listed is over capacity", band(1, 0), "over_capacity");

check("status label: not set", capacityStatusLabel("not_set"), "Capacity not set");
check("status label: full", capacityStatusLabel("full"), "Full");
check("status label: over capacity", capacityStatusLabel("over_capacity"), "Over capacity");
check("status label: amber reads Filling", capacityStatusLabel("amber"), "Filling");
check("status label: the SQL's available", capacityStatusLabel("available"), "Available");
check("status label: anything unknown", capacityStatusLabel("mystery"), "Available");

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
