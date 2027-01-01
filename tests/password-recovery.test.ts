import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthWeakPasswordError,
} from "@supabase/supabase-js";
import {
  createPasswordRecovery,
  INVALID_RECOVERY_LINK,
  passwordUpdateFailureMessage,
  RECOVERY_ALREADY_OPEN,
  RECOVERY_STORAGE_UNAVAILABLE,
  recoveryFailureMessage,
} from "../lib/password-recovery";

const allowClaim = async () => true;

type Auth = Parameters<typeof createPasswordRecovery>[0];

function mockAuth() {
  const calls = { exchanges: 0, updates: [] as string[], users: 0, signOut: 0 };
  const state = {
    exchangeError: null as unknown,
    exchangeThrows: false,
    redirectType: "recovery" as string | null,
    hasSession: true,
    currentUser: "recovery-user" as string | null,
    userError: null as unknown,
    updateError: null as unknown,
    flowId: undefined as string | undefined,
  };
  const auth: Auth & { signOut: () => Promise<void> } = {
    async exchangeCodeForSession(_code, options) {
      calls.exchanges++;
      state.flowId = options?.flowId;
      if (state.exchangeThrows) {
        throw new Error("network error");
      }
      return {
        data: {
          session: state.hasSession ? { user: { id: "recovery-user" } } : null,
          user: { id: "recovery-user" },
          redirectType: state.redirectType,
        },
        error: state.exchangeError,
      };
    },
    async getUser() {
      calls.users++;
      return {
        data: { user: state.currentUser ? { id: state.currentUser } : null },
        error: state.userError,
      };
    },
    async updateUser({ password }) {
      calls.updates.push(password);
      return { error: state.updateError };
    },
    async signOut() {
      calls.signOut++;
    },
  };
  return { auth, calls, state };
}

test("arbitrary code cannot turn an existing session into recovery or log it out", async () => {
  const { auth, calls, state } = mockAuth();
  state.exchangeError = new Error("invalid code");
  const initialize = createPasswordRecovery(auth, allowClaim);
  await assert.rejects(initialize("arbitrary"), {
    message: INVALID_RECOVERY_LINK,
  });
  await assert.rejects(initialize("arbitrary"), {
    message: INVALID_RECOVERY_LINK,
  });
  assert.equal(calls.exchanges, 1);
  assert.equal(calls.users, 0);
  assert.deepEqual(calls.updates, []);
  assert.equal(calls.signOut, 0);
});

test("missing code, ordinary sign-in code, and missing session all fail closed", async () => {
  const missing = mockAuth();
  await assert.rejects(createPasswordRecovery(missing.auth, allowClaim)(null));
  assert.equal(missing.calls.exchanges, 0);
  for (const kind of ["ordinary", "missing-session"] as const) {
    const { auth, state, calls } = mockAuth();
    if (kind === "ordinary") {
      state.redirectType = null;
    } else {
      state.hasSession = false;
    }
    await assert.rejects(createPasswordRecovery(auth, allowClaim)("code"), {
      message: INVALID_RECOVERY_LINK,
    });
    assert.deepEqual(calls.updates, []);
    assert.equal(calls.signOut, 0);
  }
});

test("StrictMode duplicate initialization shares pending and settled exchange", async () => {
  const { auth, calls } = mockAuth();
  const exchange = auth.exchangeCodeForSession;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  auth.exchangeCodeForSession = async (...args) => {
    await gate;
    return exchange(...args);
  };
  const initialize = createPasswordRecovery(auth, allowClaim);
  const first = initialize("valid-code");
  const second = initialize("valid-code");
  assert.equal(first, second);
  release();
  const recovery = await first;
  assert.equal(await initialize("valid-code"), recovery);
  await recovery.updatePassword("Strong-password-123");
  assert.equal(calls.exchanges, 1);
  assert.deepEqual(calls.updates, ["Strong-password-123"]);
  assert.equal(calls.signOut, 0);
  await assert.rejects(recovery.updatePassword("second-password"));
  assert.equal(calls.updates.length, 1);
});

test("flow ID is passed to the PKCE exchange", async () => {
  const { auth, state } = mockAuth();
  await createPasswordRecovery(auth, allowClaim)("code", "flow-id");
  assert.equal(state.flowId, "flow-id");
});

test("exchange exceptions fail closed and do not retry or log out", async () => {
  const { auth, state, calls } = mockAuth();
  state.exchangeThrows = true;
  const initialize = createPasswordRecovery(auth, allowClaim);
  await assert.rejects(initialize("code"), { message: INVALID_RECOVERY_LINK });
  await assert.rejects(initialize("code"), { message: INVALID_RECOVERY_LINK });
  assert.equal(calls.exchanges, 1);
  assert.equal(calls.signOut, 0);
});

test("update errors remain retryable without consuming the code again", async () => {
  const { auth, state, calls } = mockAuth();
  const recovery = await createPasswordRecovery(auth, allowClaim)("code");
  state.updateError = new Error("password rejected");
  await assert.rejects(
    recovery.updatePassword("rejected"),
    /password rejected/,
  );
  state.updateError = null;
  await recovery.updatePassword("accepted");
  assert.deepEqual(calls.updates, ["rejected", "accepted"]);
  assert.equal(calls.exchanges, 1);
});

test("account switches, sign-out, and user validation errors block updates", async () => {
  for (const currentUser of ["other-user", null, "recovery-user"]) {
    const { auth, state, calls } = mockAuth();
    const recovery = await createPasswordRecovery(auth, allowClaim)("code");
    state.currentUser = currentUser;
    if (currentUser === "recovery-user") {
      state.userError = new Error("expired");
    }
    await assert.rejects(recovery.updatePassword("new-password"), {
      message: INVALID_RECOVERY_LINK,
    });
    assert.deepEqual(calls.updates, []);
  }
});

test("concurrent submissions cannot update twice", async () => {
  const { auth, calls } = mockAuth();
  const recovery = await createPasswordRecovery(auth, allowClaim)("code");
  const first = recovery.updatePassword("first");
  await assert.rejects(recovery.updatePassword("second"), /진행 중/);
  await first;
  assert.deepEqual(calls.updates, ["first"]);
});

test("page keeps recoverable errors separate from form eligibility and has one exchange owner", () => {
  const page = readFileSync("app/reset-password/page.tsx", "utf8");
  const client = readFileSync("lib/supabase/client.ts", "utf8");
  assert.match(page, /recovery && !linkError \? \(/);
  assert.doesNotMatch(
    page,
    /auth\.(signOut|exchangeCodeForSession|updateUser)/,
  );
  assert.doesNotMatch(page, /err\.message/);
  assert.match(client, /detectSessionInUrl: false/);
});

test("independent recovery tabs sharing a claim exchange once and never change a password", async () => {
  const { auth, calls } = mockAuth();
  const claimed = new Set<string>();
  const claim = async (code: string) => {
    if (claimed.has(code)) {
      return false;
    }
    claimed.add(code);
    return true;
  };
  const first = createPasswordRecovery(auth, claim);
  const second = createPasswordRecovery(auth, claim);
  const results = await Promise.allSettled([
    first("shared", "flow-a"),
    second("shared", "flow-b"),
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.equal(
    recoveryFailureMessage(results[1].reason),
    RECOVERY_ALREADY_OPEN,
  );
  assert.equal(calls.exchanges, 1);
  assert.equal(calls.signOut, 0);
  assert.deepEqual(calls.updates, []);
});

test("recovery cannot exchange without coordination and never displays internal errors", async () => {
  const { auth, calls } = mockAuth();
  const init = createPasswordRecovery(auth, async () => {
    throw new Error("storage details");
  });
  await assert.rejects(init("fixture"), {
    message: RECOVERY_STORAGE_UNAVAILABLE,
  });
  assert.equal(
    recoveryFailureMessage(new Error("internal")),
    INVALID_RECOVERY_LINK,
  );
  assert.equal(
    recoveryFailureMessage(new Error(RECOVERY_STORAGE_UNAVAILABLE)),
    RECOVERY_STORAGE_UNAVAILABLE,
  );
  assert.equal(calls.exchanges, 0);
  assert.equal(calls.signOut, 0);
  assert.deepEqual(calls.updates, []);
});

test("비밀번호 변경이 거절된 이유를 한국어로 안내한다", () => {
  assert.match(
    passwordUpdateFailureMessage(
      new AuthWeakPasswordError("Password should contain", 422, ["characters"]),
    ),
    /대소문자, 숫자, 특수문자/,
  );
  assert.match(
    passwordUpdateFailureMessage(
      new AuthApiError(
        "New password should be different from the old password.",
        422,
        "same_password",
      ),
    ),
    /기존 비밀번호와 같습니다/,
  );
  assert.match(
    passwordUpdateFailureMessage(
      new AuthApiError("Rate limit", 429, "over_request_rate_limit"),
    ),
    /요청이 많습니다/,
  );
  assert.match(
    passwordUpdateFailureMessage(
      new AuthRetryableFetchError("Failed to fetch", 0),
    ),
    /인터넷 연결/,
  );
});

test("재설정 안내는 그대로 보여 주고 모르는 영문 오류는 숨긴다", async () => {
  const { auth, state } = mockAuth();
  const recovery = await createPasswordRecovery(auth, allowClaim)("code");
  const failure = (password: string) =>
    recovery
      .updatePassword(password)
      .then(
        () => assert.fail("변경되면 안 된다"),
        passwordUpdateFailureMessage,
      );

  state.updateError = new AuthApiError("Internal", 500, "unexpected_failure");
  const first = failure("first");
  assert.match(await failure("second"), /진행 중/);
  assert.match(await first, /^비밀번호를 변경하지 못했습니다/);

  state.currentUser = null;
  assert.equal(await failure("third"), INVALID_RECOVERY_LINK);
});
