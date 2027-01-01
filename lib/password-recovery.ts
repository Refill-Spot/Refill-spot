export const INVALID_RECOVERY_LINK =
  "비밀번호 재설정 링크가 만료되었거나 유효하지 않습니다. 새 링크를 요청해주세요.";

export const RECOVERY_ALREADY_OPEN =
  "이미 연 재설정 링크입니다. 먼저 연 탭에서 비밀번호 재설정을 계속해 주세요.";
export const RECOVERY_STORAGE_UNAVAILABLE =
  "중복 요청을 확인할 수 없어 재설정을 시작하지 않았습니다. 사이트 데이터 저장을 허용한 뒤 처음 요청한 브라우저에서 링크를 열어 주세요.";

const UPDATE_IN_PROGRESS = "비밀번호 변경이 진행 중입니다.";

export function recoveryFailureMessage(error: unknown) {
  if (
    error instanceof Error &&
    (error.message === RECOVERY_ALREADY_OPEN ||
      error.message === RECOVERY_STORAGE_UNAVAILABLE)
  ) {
    return error.message;
  }
  return INVALID_RECOVERY_LINK;
}

export function passwordUpdateFailureMessage(
  error: Error & { status?: number; code?: string },
) {
  if (
    error.message === INVALID_RECOVERY_LINK ||
    error.message === UPDATE_IN_PROGRESS
  ) {
    return error.message;
  }
  // SDK는 응답을 받지 못한 요청의 status를 0으로 둔다.
  if (error.status === 0) {
    return "서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.";
  }

  switch (error.code) {
    case "weak_password":
      return "이 비밀번호는 사용할 수 없습니다. 대소문자, 숫자, 특수문자를 모두 넣어 다른 비밀번호를 입력해 주세요.";
    case "same_password":
      return "새 비밀번호가 기존 비밀번호와 같습니다. 다른 비밀번호를 입력해 주세요.";
    case "over_request_rate_limit":
      return "요청이 많습니다. 잠시 후 다시 시도해 주세요.";
    default:
      return "비밀번호를 변경하지 못했습니다. 잠시 후 다시 시도해 주세요.";
  }
}

type RecoveryAuth = {
  exchangeCodeForSession: (
    code: string,
    options?: { flowId?: string },
  ) => Promise<{
    data: {
      session: { user: { id: string } } | null;
      user: { id: string } | null;
      redirectType?: string | null;
    };
    error: unknown;
  }>;
  getUser: () => Promise<{
    data: { user: { id: string } | null };
    error: unknown;
  }>;
  updateUser: (attributes: { password: string }) => Promise<{ error: unknown }>;
};

export type PasswordRecovery = {
  updatePassword: (password: string) => Promise<void>;
};

// One owner per browser client. Keep settled failures too: an already consumed
// PKCE code must not be exchanged again by StrictMode or a component remount.
export function createPasswordRecovery(
  auth: RecoveryAuth,
  claim: (code: string) => Promise<boolean>,
) {
  const attempts = new Map<string, Promise<PasswordRecovery>>();

  return function initialize(
    code: string | null,
    flowId: string | null = null,
  ): Promise<PasswordRecovery> {
    if (!code) {
      return Promise.reject(new Error(INVALID_RECOVERY_LINK));
    }
    const key = JSON.stringify([code, flowId]);
    const previous = attempts.get(key);
    if (previous) {
      return previous;
    }

    const attempt = (async (): Promise<PasswordRecovery> => {
      // Coordinate independent tabs as well as effect remounts in one tab.
      let claimed;
      try {
        claimed = await claim(code);
      } catch {
        throw new Error(RECOVERY_STORAGE_UNAVAILABLE);
      }
      if (!claimed) {
        throw new Error(RECOVERY_ALREADY_OPEN);
      }
      let result;
      try {
        result = await auth.exchangeCodeForSession(
          code,
          flowId ? { flowId } : undefined,
        );
      } catch {
        throw new Error(INVALID_RECOVERY_LINK);
      }
      const { data, error } = result;
      // Neither a query parameter nor an existing signed-in session is proof.
      // redirectType comes from the SDK's stored PKCE recovery verifier.
      if (
        error ||
        data.redirectType !== "recovery" ||
        !data.user ||
        data.session?.user.id !== data.user.id
      ) {
        throw new Error(INVALID_RECOVERY_LINK);
      }
      const recoveryUserId = data.user.id;
      let updating = false;
      let completed = false;

      return {
        async updatePassword(password) {
          if (completed) {
            throw new Error(INVALID_RECOVERY_LINK);
          }
          if (updating) {
            throw new Error(UPDATE_IN_PROGRESS);
          }
          updating = true;
          try {
            // Refuse to change another account after a tab/session switch.
            const current = await auth.getUser();
            if (current.error || current.data.user?.id !== recoveryUserId) {
              throw new Error(INVALID_RECOVERY_LINK);
            }
            const { error: updateError } = await auth.updateUser({ password });
            if (updateError) {
              throw updateError;
            }
            completed = true;
          } finally {
            updating = false;
          }
        },
      };
    })();
    attempts.set(key, attempt);
    return attempt;
  };
}
