# 소셜 로그인 버튼 자산

두 로고는 로그인과 회원가입 화면에서 해당 계정으로 로그인하는 기능을 표시하는 용도로만 사용한다. 상표와 로고의 권리는 각 제공자에게 있다. 저장소의 MIT 라이선스는 이들 상표를 다른 용도로 사용할 권리를 부여하지 않는다. 버튼을 변경하거나 다른 서비스에 재사용할 때는 각 제공자의 최신 가이드를 확인한다.

## Google

- [Google 로그인 브랜드 가이드](https://developers.google.com/identity/branding-guidelines)와 [공식 버튼 묶음](https://developers.google.com/static/identity/images/signin-assets.zip)
- 원본은 `Android + Web/SVG/Light/Theme=Light, Show text=No, Shape=Square, Platform=Android+Web.svg`다.
- `public/brand/google-sign-in.svg`는 버튼 프레임과 디자인 도구용 메타데이터를 제외하고 원본의 20×20 로고 영역을 사용한다. 경로, 마스크, 색상과 그라데이션 효과를 유지한다. 버튼 배경은 흰색으로 고정하고 한국어 로그인 문구를 함께 표시한다.
- 원본 SVG의 SHA-256은 `6587b180203a99da15c0a041018e15c94ffd9556c4b9855bdc69806081a93791`이다.

## 카카오

- [카카오 로그인 디자인 가이드](https://developers.kakao.com/docs/latest/ko/kakaologin/design-guide), [공식 리소스](https://developers.kakao.com/tool/resource/login), [서비스 약관](https://developers.kakao.com/terms/latest/ko/site-terms)
- 전체 다운로드 중 `Kakao Login/SVG/kakao_login_kr_medium.svg`의 첫 번째 경로가 말풍선 심볼이다. `app/login/social-login-buttons.tsx`에서 이 경로와 비율을 그대로 사용한다.
- 맞춤형 버튼의 색상 규정에 맞춰 배경은 `#FEE500`, 심볼은 검정, 레이블은 검정 85%로 지정한다.
- 원본 SVG의 SHA-256은 `ab90ab44616f14a671844cd991b3fbb33277f42c5bb2cc5a9422344a854c9398`이다.
