import { Button } from "@/components/ui/button";

type SocialLoginButtonsProps = {
  loading: boolean;
  onGoogleSignIn: () => void;
  onKakaoSignIn: () => void;
};

// Provider artwork and usage rules are documented in ./BRAND_ASSETS.md.
export function SocialLoginButtons({
  loading,
  onGoogleSignIn,
  onKakaoSignIn,
}: SocialLoginButtonsProps) {
  return (
    <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(min(100%,9.5rem),1fr))] gap-3">
      <Button
        type="button"
        variant="outline"
        onClick={onGoogleSignIn}
        disabled={loading}
        className="h-11 gap-2.5 rounded-xl border-[#747775] bg-white px-3 text-[#1F1F1F] hover:bg-white hover:text-[#1F1F1F] hover:shadow-sm"
        style={{ fontFamily: '"Google Sans", Roboto, Arial, sans-serif' }}
      >
        <span
          aria-hidden="true"
          className="size-5 shrink-0 bg-[url('/brand/google-sign-in.svg')] bg-contain bg-center bg-no-repeat"
        />
        Google로 로그인
      </Button>
      <Button
        type="button"
        onClick={onKakaoSignIn}
        disabled={loading}
        className="h-11 rounded-xl bg-[#FEE500] px-3 text-black/[0.85] hover:bg-[#FEE500] hover:shadow-sm"
      >
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox="60 15 16 16"
          fill="#000"
        >
          <path d="M68.001 16.5225C64.4222 16.5225 61.5225 19.0037 61.5225 22.0641C61.5225 24.0312 62.7219 25.7596 64.5292 26.7423L63.9181 29.2113C63.8954 29.285 63.9132 29.364 63.9619 29.4184C63.9975 29.457 64.0461 29.478 64.0931 29.478C64.1337 29.478 64.1742 29.464 64.2082 29.4341L66.834 27.5144C67.2117 27.5723 67.6007 27.6039 67.9994 27.6039C71.5767 27.6039 74.478 25.1226 74.478 22.0623C74.478 19.002 71.5783 16.5225 68.001 16.5225Z" />
        </svg>
        카카오 로그인
      </Button>
    </div>
  );
}
