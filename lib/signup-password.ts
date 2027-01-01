// Supabase 이메일 가입 정책. 비밀번호 재설정의 별도 기준에는 적용하지 않는다.
const MIN_SIGNUP_LENGTH = 6;

export function getSignupPasswordRules(password: string) {
  return [
    {
      label: `${MIN_SIGNUP_LENGTH}자 이상`,
      met: Array.from(password).length >= MIN_SIGNUP_LENGTH,
    },
    { label: "영문 대문자", met: /[A-Z]/.test(password) },
    { label: "영문 소문자", met: /[a-z]/.test(password) },
    { label: "숫자", met: /[0-9]/.test(password) },
    // Supabase의 기호 집합은 공백을 제외한 ASCII 문장 부호다.
    {
      label: "특수문자",
      met: /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(password),
    },
  ];
}

export function getSignupError(error: {
  status?: number;
  code?: string;
  message: string;
}) {
  // SDK는 응답을 받지 못한 요청의 status를 0으로 둔다.
  if (error.status === 0) {
    return {
      field: "form",
      message:
        "서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.",
    };
  }

  if (
    error.code === "weak_password" ||
    /^password should (contain|be at least)\b/i.test(error.message)
  ) {
    return {
      field: "password",
      message:
        "이 비밀번호는 사용할 수 없습니다. 다른 비밀번호를 입력해 주세요.",
    };
  }

  switch (error.code) {
    case "email_address_invalid":
    case "email_address_not_authorized":
      return {
        field: "form",
        message: "사용할 수 있는 이메일 주소를 입력해 주세요.",
      };
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return {
        field: "form",
        message: "요청이 많습니다. 잠시 후 다시 시도해 주세요.",
      };
    default:
      return {
        field: "form",
        message:
          "가입을 완료하지 못했습니다. 입력 내용을 확인하고 다시 시도해 주세요.",
      };
  }
}
