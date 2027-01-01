import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCoordinates } from "../lib/coordinate-input";
import { coordinateSchema } from "../lib/validations";

test("client coordinates match the API schema and strip unrelated filters", () => {
  const values = [
    undefined,
    null,
    false,
    "0",
    "37.5",
    [],
    {},
    NaN,
    Infinity,
    -Infinity,
    -180.0001,
    -180,
    -90.0001,
    -90,
    -0,
    0,
    37.5,
    90,
    90.0001,
    127,
    180,
    180.0001,
  ];
  for (const latitude of values) {
    for (const longitude of values) {
      const input = { latitude, longitude, query: "test", maxDistance: 5 };
      const expected = coordinateSchema.safeParse(input);
      const actual = parseCoordinates(input);
      assert.equal(actual.success, expected.success);
      if (actual.success && expected.success) {
        assert.deepEqual(actual.data, expected.data);
      }
    }
  }
});

test("client coordinates reject missing pairs and non-object input", () => {
  for (const input of [
    undefined,
    null,
    "0,0",
    {},
    { latitude: 0 },
    { longitude: 0 },
    Object.assign([], { latitude: 0, longitude: 0 }),
  ]) {
    assert.equal(parseCoordinates(input).success, false);
  }
});
