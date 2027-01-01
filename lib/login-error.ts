export function getLoginErrorMessage(error: {
  status?: number;
  code?: string;
}) {
  // SDK는 응답을 받지 못한 요청의 status를 0으로 둔다.
  if (error.status === 0) {
    return "로그인 서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.";
  }

  switch (error.code) {
    case "invalid_credentials":
      return "이메일 또는 비밀번호가 맞지 않습니다. Google이나 카카오로 가입했다면 해당 버튼으로 로그인해 주세요.";
    case "email_not_confirmed":
      return "이메일 인증이 끝나지 않았습니다. 가입할 때 받은 메일의 인증 링크를 눌러 주세요.";
    case "over_request_rate_limit":
      return "로그인 시도가 많습니다. 잠시 후 다시 시도해 주세요.";
    case "user_banned":
      return "이용이 제한된 계정입니다.";
    default:
      return "로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.";
  }
}
