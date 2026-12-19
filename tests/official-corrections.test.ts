import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyOfficialBranchResult } from "../scripts/apply-official-branches";
import { verifyOfficialSuyuResult } from "../scripts/apply-official-suyu";
import type {
  StoreRefreshRow,
  StoreRefreshUpdates,
} from "../lib/store-refresh";

const updatedAt = "2026-11-04T12:00:00.000Z";
const correctedAddress = "서울특별시 강북구 도봉로 308, 9층";
const placeFields = ["naver_place_id", "kakao_place_id"] as const;

function row(): StoreRefreshRow {
  return {
    id: 2257,
    name: "고메스퀘어수유점",
    address: "서울특별시 강북구 도봉로 번동",
    phone_number: "02-6956-6275",
    position_lat: 37.635,
    position_lng: 127.025,
    position_x: 127.025,
    position_y: 37.635,
    naver_rating: 4.5,
    kakao_rating: 4,
    naver_place_id: "123456",
    kakao_place_id: "654321",
    business_hours: null,
    refill_items: [{ name: "기존 메뉴", price: "12,000원" }],
    created_at: "2025-07-07T00:00:00.000Z",
    updated_at: "2025-07-07T00:00:00.000Z",
    geom: { type: "Point", coordinates: [127.025, 37.635] },
    image_urls: ["https://example.com/existing.jpg"],
    extra_column: { preserved: [1, 2] },
  };
}

const scripts: Array<{
  name: string;
  updates: StoreRefreshUpdates;
  verify(
    before: StoreRefreshRow,
    updates: StoreRefreshUpdates,
    after: StoreRefreshRow,
  ): void;
}> = [
  {
    name: "official branches",
    updates: { address: correctedAddress, phone_number: "02-6956-6276" },
    verify(before, updates, after) {
      verifyOfficialBranchResult(
        before,
        updates,
        after,
        structuredClone(after),
        updatedAt,
      );
    },
  },
  {
    name: "official Suyu",
    updates: {
      address: correctedAddress,
      business_hours: {
        days: Array.from({ length: 7 }, () => ({
          status: "open" as const,
          periods: [{ start: "11:00", end: "21:30" }],
          breaks: [],
          lastOrder: "20:30",
        })),
        note: null,
      },
      refill_items: [
        {
          name: "성인 평일 런치 (17시 이전 퇴장)",
          type: "",
          order: 0,
          price: "27,900원",
          price_numeric: 27900,
          is_recommended: false,
        },
      ],
    },
    verify(before, updates, after) {
      verifyOfficialSuyuResult(before, updates, after, updatedAt);
    },
  },
];

function triggerResult(
  before: StoreRefreshRow,
  updates: StoreRefreshUpdates,
): StoreRefreshRow {
  return {
    ...structuredClone(before),
    ...structuredClone(updates),
    updated_at: updatedAt,
    naver_place_id: null,
    kakao_place_id: null,
  };
}

function changed(value: unknown): unknown {
  if (typeof value === "number") return value + 1;
  if (typeof value === "string") return value + "-unexpected";
  if (Array.isArray(value)) return [...value, "unexpected"];
  if (value && typeof value === "object") return { ...value, unexpected: true };
  return "unexpected";
}

for (const script of scripts) {
  test(`${script.name}: real post-write validator accepts trigger-invalidated place IDs without mutating fixtures`, () => {
    const before = row();
    const after = triggerResult(before, script.updates);
    const snapshot = structuredClone({
      before,
      updates: script.updates,
      after,
    });
    assert.doesNotThrow(() => script.verify(before, script.updates, after));
    assert.deepEqual({ before, updates: script.updates, after }, snapshot);
  });

  test(`${script.name}: already-null place IDs remain valid after an identity correction`, () => {
    const before = { ...row(), naver_place_id: null, kakao_place_id: null };
    assert.doesNotThrow(() =>
      script.verify(
        before,
        script.updates,
        triggerResult(before, script.updates),
      ),
    );
  });

  for (const field of Object.keys(row()).filter(
    (field) => !(field in script.updates) && field !== "updated_at",
  )) {
    test(`${script.name}: untouched ${field} still rejects unexpected changes`, () => {
      const before = row();
      const after = triggerResult(before, script.updates);
      after[field] = changed(after[field]);
      assert.throws(
        () => script.verify(before, script.updates, after),
        new RegExp(field),
      );
    });

    test(`${script.name}: untouched ${field} cannot disappear from the full read-back`, () => {
      const before = row();
      const after = triggerResult(before, script.updates);
      delete after[field];
      assert.throws(
        () => script.verify(before, script.updates, after),
        new RegExp(field),
      );
    });
  }

  for (const field of Object.keys(script.updates)) {
    test(`${script.name}: requested ${field} must match the write exactly`, () => {
      const before = row();
      const after = triggerResult(before, script.updates);
      after[field] = changed(after[field]);
      assert.throws(
        () => script.verify(before, script.updates, after),
        new RegExp(field),
      );
    });
  }

  for (const field of placeFields) {
    test(`${script.name}: setting unchanged identity values cannot invalidate ${field}`, () => {
      const before = row();
      for (const identity of ["address", "phone_number"] as const) {
        if (Object.hasOwn(script.updates, identity))
          before[identity] = script.updates[identity]!;
      }
      const after: StoreRefreshRow = {
        ...structuredClone(before),
        ...structuredClone(script.updates),
        updated_at: updatedAt,
      };
      assert.doesNotThrow(() => script.verify(before, script.updates, after));
      after[field] = null;
      assert.throws(
        () => script.verify(before, script.updates, after),
        new RegExp(field),
      );
    });
  }

  test(`${script.name}: an unexpected added column is not ignored`, () => {
    const before = row();
    const after = {
      ...triggerResult(before, script.updates),
      unexpected_column: true,
    };
    assert.throws(
      () => script.verify(before, script.updates, after),
      /unexpected_column/,
    );
  });

  test(`${script.name}: untouched numeric fields retain strict equality`, () => {
    const before = { ...row(), naver_rating: 0 };
    const after = {
      ...triggerResult(before, script.updates),
      naver_rating: -0,
    };
    assert.throws(
      () => script.verify(before, script.updates, after),
      /naver_rating/,
    );
  });

  test(`${script.name}: the written timestamp must be read back`, () => {
    const before = row();
    for (const timestamp of [
      before.updated_at,
      "invalid",
      "2026-11-04T12:00:01.000Z",
    ]) {
      const after = {
        ...triggerResult(before, script.updates),
        updated_at: timestamp,
      };
      assert.throws(
        () => script.verify(before, script.updates, after),
        /updated_at/,
      );
    }
  });
}

test("official branches: either address-only or phone-only changes permit trigger invalidation", () => {
  const before = row();
  for (const update of [
    { address: correctedAddress, phone_number: before.phone_number! },
    { address: before.address, phone_number: "02-6956-6276" },
  ]) {
    const after = triggerResult(before, update);
    assert.doesNotThrow(() =>
      verifyOfficialBranchResult(
        before,
        update,
        after,
        structuredClone(after),
        updatedAt,
      ),
    );
  }
});

test("official branches: independent read-back must still equal the update response", () => {
  const before = row();
  const update = scripts[0].updates;
  const after = triggerResult(before, update);
  for (const patch of [
    { naver_place_id: before.naver_place_id },
    { naver_rating: 1 },
  ]) {
    const fresh = { ...structuredClone(after), ...patch };
    assert.throws(
      () => verifyOfficialBranchResult(before, update, after, fresh, updatedAt),
      /Read-back differs/,
    );
  }
});

test("official Suyu: menu verification retains exact numeric equality", () => {
  const before = row();
  const update = scripts[1].updates;
  const after = triggerResult(before, update);
  const menus = structuredClone(update.refill_items!);
  menus[0].price_numeric += 1e-10;
  after.refill_items = menus;
  assert.throws(
    () => verifyOfficialSuyuResult(before, update, after, updatedAt),
    /refill_items/,
  );
});
